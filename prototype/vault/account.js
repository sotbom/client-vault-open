// Client Vault: signing up, signing in, and unlocking on this device.
//
// How the app asks for a sign-in is a choice per device:
//   password  nothing that opens the vault is kept; the password is asked every time
//   pin       the vault key is kept, locked by the PIN and then by the device's
//             own key store (Android Keystore, Windows DPAPI); five wrong tries
//             delete it, and the password is needed again
//   once      the vault key is kept, locked by the device's key store
// The cloud copy never depends on this choice: it only ever knows the password
// and the recovery key.
(function (g) {
  'use strict';
  const C = g.CVCore, { Shelf } = g.CVStore, TRIES = 5;
  const LOCAL = 'cv-local', DEVICE = 'cv-device';

  // Every file an item refers to.
  function refsIn(ops) {
    const out = new Map(), add = (r) => { if (r && typeof r.h === 'string') out.set(r.h, r); };
    for (const [, , v] of ops) if (v && typeof v === 'object') { add(v.r); add(v.pay); for (const m of v.md || []) add(m[1]); }
    return [...out.values()];
  }
  async function copyShelf(from, to) {
    const { ops } = await from.load();
    for (const r of refsIn(ops)) { let b; try { b = await from.readFile(r); } catch (e) { if (e.code === 'missing') continue; throw e; } await to.putFile(b); }
    if (ops.length) await to.save(ops);
    return ops.length;
  }
  const clearShelf = (shelf) => shelf.db.write(['chg', 'snap', 'file', 'part', 'up'].map((s) => ['clear', s]).concat([['del', 'meta', 'gen']]));

  class Accounts {
    // What a move to another vault needs of this one (move.js).
    async source(secret) {
      if (!this.rec) return { kind: 'local' };
      const uid = this.rec.uid, vk = await this.peek(secret); let token = this.token;
      if (!token) try { const db = await this.stores.open(this.prefix + uid), t = await db.get('meta', 'token'); if (t) token = await (await C.openVault(uid, vk)).openLocal('token', t); db.close(); } catch (e) { /* without it, only what is on this device comes along */ }
      return { kind: 'acct', uid, vk, token };
    }
    // The vault key by itself, to bring this vault into another one. `secret` is
    // the password or PIN, when this device asks for one.
    async peek(secret) {
      const r = this.rec; if (this.vk) return this.vk.slice();
      if (this.asks === 'nothing') try { return await this.keys.open(r.box); } catch (e) { throw C.fail('keys_lost'); }
      if (this.asks === 'pin') return this.pinVault(secret);
      const p = await C.fromPassword(this.kdf, secret, r.salt, r.kdf); try { return await C.unwrapVault(p.wrapKey, r.uid, 'password', r.wrap); } catch (e) { throw C.fail('wrong_password'); }
    }
    constructor({ api, stores, kdf, keys, device }) { Object.assign(this, { api, stores, kdf, keys: keys || null, device: device || 'This device', slot: 'acct', prefix: 'cv-u-' }); this.rec = null; this.vk = null; this.token = ''; this.shelf = null; }

    async boot() { this.dev = await this.stores.open(DEVICE); this.rec = (await this.dev.get('meta', this.slot)) || null; return this.rec; }
    async keep(x) { this.rec = x === null ? null : { ...this.rec, ...x }; await this.dev.write([this.rec ? ['put', 'meta', this.slot, this.rec] : ['del', 'meta', this.slot]]); }
    local() { return this.stores.open(LOCAL).then((db) => Shelf.open(db, null)); }
    post(path, json) { return this.api.call('POST', path, { json, token: this.token || undefined, slow: true }); }
    async protects() { try { return !!(this.keys && await this.keys.available()); } catch (e) { return false; } }

    async fresh(password, uid, vk) {
      const salt = C.newId(16), p = await C.fromPassword(this.kdf, password, salt, C.KDF);
      return { salt, kdf: C.KDF, auth: p.proof, wrap: await C.wrapVault(p.wrapKey, uid, 'password', vk) };
    }
    async freshRecovery(uid, vk) { const key = C.newRecoveryKey(), r = await C.fromRecovery(key); return { key, recAuth: r.proof, recWrap: await C.wrapVault(r.wrapKey, uid, 'recovery', vk) }; }

    // Opens this person's shelf with the vault key, and brings along what was
    // on the device before the account, if they asked for that.
    async enter(vk, token) {
      this.vk = vk; const uid = this.rec.uid, box = await C.openVault(uid, vk), db = await this.stores.open(this.prefix + uid);
      this.shelf = await Shelf.open(db, box);
      if (token) await db.write([['put', 'meta', 'token', await box.sealLocal('token', token)]]);
      else { const t = await db.get('meta', 'token'); token = ''; if (t) try { token = await box.openLocal('token', t); } catch (e) { /* sign in again */ } }
      this.token = token;
      // Safe to repeat: if the app closed half way, the same items and files land in the same place.
      if (this.rec.adopt) { const from = await this.local(); await copyShelf(from, this.shelf); await this.keep({ adopt: false }); await clearShelf(from); }
      return this.shelf;
    }

    async signUp({ login, password, code, adopt = true }) {
      const name = C.normLogin(login); if (!name) throw C.fail('bad_login');
      const bad = C.passwordProblem(password, name); if (bad) throw C.fail('weak_password', bad);
      const uid = C.newId(16), vk = C.random(32), a = await this.fresh(password, uid, vk), r = await this.freshRecovery(uid, vk);
      const s = await this.post('signup', { login: name, uid, code, salt: a.salt, kdf: a.kdf, auth: a.auth, wrap: a.wrap, recAuth: r.recAuth, recWrap: r.recWrap, device: this.device });
      await this.keep({ uid, login: name, owner: !!s.owner, salt: a.salt, kdf: a.kdf, wrap: a.wrap, mode: 'password', adopt, savedKey: false });
      await this.enter(vk, s.token);
      return { recoveryKey: r.key, owner: !!s.owner };
    }
    async online(name, password) {
      const pre = await this.post('prelogin', { login: name }), kdf = C.checkKdf(pre.kdf), p = await C.fromPassword(this.kdf, password, pre.salt, kdf);
      const s = await this.post('login', { login: name, auth: p.proof, device: this.device });
      return { s, salt: pre.salt, kdf, vk: await C.unwrapVault(p.wrapKey, s.uid, 'password', s.wrap) };
    }
    async signIn({ login, password, adopt = false }) {
      const name = C.normLogin(login); if (!name) throw C.fail('wrong_login');
      const { s, salt, kdf, vk } = await this.online(name, password);
      await this.keep({ uid: s.uid, login: name, owner: !!s.owner, salt, kdf, wrap: s.wrap, mode: 'password', adopt, savedKey: true });
      await this.enter(vk, s.token);
    }
    async recover({ login, recoveryKey, password, adopt = false }) {
      const name = C.normLogin(login); if (!name) throw C.fail('wrong_recovery');
      const bad = C.passwordProblem(password, name); if (bad) throw C.fail('weak_password', bad);
      const old = await C.fromRecovery(recoveryKey), r = await this.post('recover', { login: name, recAuth: old.proof });
      const vk = await C.unwrapVault(old.wrapKey, r.uid, 'recovery', r.recWrap), a = await this.fresh(password, r.uid, vk), n = await this.freshRecovery(r.uid, vk);
      const s = await this.post('recover/finish', { login: name, recAuth: old.proof, device: this.device, next: { salt: a.salt, kdf: a.kdf, auth: a.auth, wrap: a.wrap, recAuth: n.recAuth, recWrap: n.recWrap } });
      if (this.rec && this.rec.uid !== r.uid) this.rec = null;
      await this.keep({ uid: r.uid, login: name, owner: !!s.owner, salt: a.salt, kdf: a.kdf, wrap: a.wrap, mode: 'password', pinBox: null, box: null, tries: 0, why: '', adopt: adopt || !!this.rec?.adopt, savedKey: false });
      await this.enter(vk, s.token);
      return { recoveryKey: n.key };
    }

    /* ---------- unlocking on this device ---------- */
    async unlock(password) {
      const r = this.rec;
      if (r.wrap) {
        const p = await C.fromPassword(this.kdf, password, r.salt, r.kdf); let vk = null;
        try { vk = await C.unwrapVault(p.wrapKey, r.uid, 'password', r.wrap); } catch (e) { /* maybe changed on another device: ask the service below */ }
        if (vk) {
          await this.keep({ tries: 0, why: '' }); await this.enter(vk); await this.rebox();
          if (!this.token) try { const s = await this.post('login', { login: r.login, auth: p.proof, device: this.device }); await this.setToken(s.token); } catch (e) { /* offline: the vault opens anyway */ }
          return;
        }
      }
      try {
        const pre = await this.post('prelogin', { login: r.login });
        if (r.wrap && pre.salt === r.salt) throw C.fail('wrong_password');
        const { s, salt, kdf, vk } = await this.online(r.login, password);
        if (s.uid !== r.uid) throw C.fail('wrong_password');
        await this.keep({ salt, kdf, wrap: s.wrap, owner: !!s.owner, tries: 0, why: '' }); await this.enter(vk, s.token); await this.rebox();
      } catch (e) { throw e.code === 'wrong_login' ? C.fail('wrong_password') : e.code === 'offline' ? C.fail(r.wrap ? 'wrong_password' : 'offline_first') : e; }
    }
    // "Only once" goes back to that after the password was needed again.
    async rebox() { if (this.rec.mode === 'once' && !this.rec.box) try { await this.setMethod('once'); } catch (e) { /* the password works */ } }
    // The vault key behind the PIN. Counts the tries.
    async pinVault(pin) {
      const r = this.rec, tries = (r.tries || 0) + 1;
      if (!r.pinBox || tries > TRIES) { await this.dropPin(); throw C.fail('pin_locked'); }
      await this.keep({ tries }); // counted before the try, so closing the app doesn't win a free one
      let inner; try { inner = await this.keys.open(r.pinBox); } catch (e) { await this.dropPin(); throw C.fail('keys_lost'); }
      let vk; try { vk = await C.open(await C.pinKey(this.kdf, pin, r.pinSalt), 'pin|' + r.uid, inner); }
      catch (e) { if (e.code !== 'tampered') throw e; if (tries >= TRIES) { await this.dropPin(); throw C.fail('pin_locked'); } throw Object.assign(C.fail('wrong_pin'), { left: TRIES - tries }); }
      await this.keep({ tries: 0 }); return vk;
    }
    async unlockPin(pin) { await this.enter(await this.pinVault(pin)); }
    async unlockQuiet() { let vk; try { vk = await this.keys.open(this.rec.box); } catch (e) { await this.keep({ box: null }); throw C.fail('keys_lost'); } await this.enter(vk); }
    async dropPin() { await this.keep({ pinBox: null, pinSalt: null }); try { await this.keys?.forget?.(); } catch (e) { /* gone already */ } }
    // What the lock screen should ask for right now.
    get asks() { const r = this.rec; return !r ? '' : !r.wrap ? 'password' : r.mode === 'pin' && r.pinBox && this.keys ? 'pin' : r.mode === 'once' && r.box && this.keys ? 'nothing' : 'password'; }

    async check(password) { const r = this.rec, p = await C.fromPassword(this.kdf, password, r.salt, r.kdf); try { const vk = await C.unwrapVault(p.wrapKey, r.uid, 'password', r.wrap); vk.fill(0); } catch (e) { throw C.fail('wrong_password'); } return p.proof; }
    async setMethod(mode, pin) {
      if (mode === 'password') { await this.keep({ mode, pinBox: null, pinSalt: null, box: null, tries: 0 }); try { await this.keys?.forget?.(); } catch (e) { /* nothing kept */ } return; }
      if (!(await this.protects())) throw C.fail('no_keys');
      if (mode === 'pin') {
        const bad = C.pinProblem(pin); if (bad) throw C.fail('weak_pin', bad);
        const pinSalt = C.newId(16), inner = await C.seal(await C.pinKey(this.kdf, pin, pinSalt), 'pin|' + this.rec.uid, this.vk);
        await this.keep({ mode, pinSalt, pinBox: await this.keys.seal(inner), box: null, tries: 0 });
      } else await this.keep({ mode: 'once', box: await this.keys.seal(this.vk), pinBox: null, pinSalt: null, tries: 0 });
    }

    /* ---------- the account ---------- */
    async setToken(t) { this.token = t; await this.shelf.db.write([t ? ['put', 'meta', 'token', await this.shelf.box.sealLocal('token', t)] : ['del', 'meta', 'token']]); }
    // The session ran out: the vault stays open, only syncing waits for this.
    async resume(password) { const { s } = await this.online(this.rec.login, password).catch((e) => { throw e.code === 'wrong_login' ? C.fail('wrong_password') : e; }); await this.setToken(s.token); }
    async changePassword(old, next) {
      const bad = C.passwordProblem(next, this.rec.login); if (bad) throw C.fail('weak_password', bad);
      const auth = await this.check(old), a = await this.fresh(next, this.rec.uid, this.vk);
      await this.post('password', { auth, next: a });
      await this.keep({ salt: a.salt, kdf: a.kdf, wrap: a.wrap });
    }
    async newRecovery(password) { const auth = await this.check(password), r = await this.freshRecovery(this.rec.uid, this.vk); await this.post('recovery', { auth, recAuth: r.recAuth, recWrap: r.recWrap }); await this.keep({ savedKey: false }); return r.key; }
    // Another device changed the password or removed this one: nothing kept
    // here may open the vault any more. The encrypted copy stays for the next sign-in.
    async shutOut(why) {
      if (why === 'deleted') return this.forget();
      if (why === 'password_changed' || why === 'removed') { await this.keep({ wrap: null, pinBox: null, pinSalt: null, box: null, why }); await this.setToken(''); try { await this.keys?.forget?.(); } catch (e) { /* gone */ } }
      else await this.setToken('');
    }
    async forget() {
      const uid = this.rec?.uid; await this.keep(null); try { await this.keys?.forget?.(); } catch (e) { /* gone */ }
      this.shelf?.db.close(); this.shelf = null; this.vk?.fill(0); this.vk = null; this.token = ''; if (uid) await this.stores.drop(this.prefix + uid);
    }
    async signOut() { if (this.token) try { await this.post('logout', {}); } catch (e) { /* it runs out by itself */ } await this.forget(); }
    // Deletes the cloud copy. What is in the vault stays on this device, without
    // an account, so it is copied (files still in the cloud included) first.
    // keep: false leaves nothing here either.
    async deleteAccount(password, keep = true) {
      const auth = await this.check(password); await this.api.call('GET', 'me', { token: this.token });
      if (!keep) { for (let i = 0; i < 50; i++) if ((await this.post('delete', { auth })).ok) break; return this.forget(); }
      const to = await this.local(), had = (await to.load()).ops.length;
      try {
        await copyShelf(this.shelf, to);
        for (let i = 0; i < 50; i++) if ((await this.post('delete', { auth })).ok) break;
      } catch (e) { if (!had) await clearShelf(to); throw e; }
      await this.forget();
    }
  }
  g.CVAccount = { Accounts, copyShelf, clearShelf, refsIn, TRIES };
})(globalThis);
