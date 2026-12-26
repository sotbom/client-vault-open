// Client Vault: a vault in the person's own Cloudflare account (cloud/own).
//
// Like an account, but with nobody in between: no name and no password at the
// service. The first device makes the vault key. How a device opens is its own
// choice, and only that device knows about it:
//   password  the vault key is kept, locked by the password (Argon2id)
//   pin       locked by the PIN and then by the device's own key store
//   once      locked by the device's key store alone
// When a device can't open its copy any more, the recovery key can.
(function (g) {
  'use strict';
  const C = g.CVCore, { Accounts } = g.CVAccount, WORKER = 'client-vault-sync';

  // People see and type only the part that is theirs, like vault-k3m9x2p4qr.
  function cleanAddress(s) {
    const t = String(s || '').trim().toLowerCase().replace(/^https:\/\//, '').replace(/\/.*$/, '').replace(/\.workers\.dev$/, '').replace(new RegExp('^' + WORKER + '\\.'), '');
    return /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(t) ? t : '';
  }
  const urlOf = (address) => `https://${WORKER}.${address}.workers.dev`;
  // The app's page may not talk to the web itself, so requests go through `send`.
  const fetcher = (send) => async (url, o) => {
    const r = await send({ method: o.method, url, key: (o.headers.authorization || '').replace(/^Bearer /, ''), type: o.headers['content-type'] || '', body: typeof o.body === 'string' ? new TextEncoder().encode(o.body) : o.body || null });
    return new Response(r.body, { status: r.status });
  };

  class Own extends Accounts {
    constructor(o) { super({ ...o, api: null }); this.own = true; this.slot = 'own'; this.prefix = 'cv-o-'; this.send = o.send; this.makeApi = o.makeApi || ((base) => g.CVSync.makeApi(base, fetcher(this.send))); }
    async boot() { await super.boot(); if (this.rec) this.api = this.makeApi(urlOf(this.rec.address)); return this.rec; }
    get address() { return this.rec?.address || ''; }

    // A new, empty vault. `pass` is the one-time setup pass of a fresh service.
    async create({ address, pass }) {
      const uid = C.newId(16), vk = C.random(32), r = await this.freshRecovery(uid, vk), api = this.makeApi(urlOf(address));
      const s = await api.call('POST', 'setup', { token: pass, json: { uid, recAuth: r.recAuth, recWrap: r.recWrap, device: this.device }, slow: true });
      await this.begin({ uid, address, recWrap: r.recWrap, savedKey: false }, vk, s.token, api);
      return { recoveryKey: r.key };
    }
    // Another device, or this one after it lost its key.
    async join({ address, recoveryKey }) {
      const at = cleanAddress(address); if (!at) throw C.fail('bad_address');
      const k = await C.fromRecovery(recoveryKey), api = this.makeApi(urlOf(at)), r = await api.call('POST', 'recover', { json: { recAuth: k.proof, device: this.device }, slow: true });
      const vk = await C.unwrapVault(k.wrapKey, r.uid, 'recovery', r.recWrap);
      await this.begin({ uid: r.uid, address: at, recWrap: r.recWrap, savedKey: true }, vk, r.token, api);
    }
    // With a code that another device in the vault shows, or left in the old vault.
    async joinCode({ address, code }) {
      const at = cleanAddress(address); if (!at) throw C.fail('bad_address');
      const k = await C.fromCode(code), api = this.makeApi(urlOf(at)), r = await api.call('POST', 'join', { json: { proof: k.proof, device: this.device }, slow: true });
      const vk = await C.unwrapVault(k.wrapKey, r.uid, 'code', r.box);
      await this.begin({ uid: r.uid, address: at, recWrap: r.recWrap, savedKey: true }, vk, r.token, api);
    }
    // kind: 'device' works once, within ten minutes. 'move' is for the devices of a vault that moved here.
    async invite(kind = 'device') {
      const code = C.newCode(), k = await C.fromCode(code), r = await this.post('invites', { kind, proof: k.proof, box: await C.wrapVault(k.wrapKey, this.rec.uid, 'code', this.vk) });
      return { code, expires: r.expires };
    }
    // Which version of the service this vault has. The app can put in a newer one.
    async version() { return (await this.api.call('GET', 'hello', { token: this.token })).version || 1; }
    async begin(rec, vk, token, api) {
      if (this.rec && this.rec.uid !== rec.uid) await this.forget();
      this.api = api; await this.keep({ mode: 'password', wrap: null, pinBox: null, pinSalt: null, box: null, tries: 0, why: '', ...rec });
      await this.enter(vk, token);
      // Until they choose, so that closing the app now doesn't lock them out.
      if (await this.protects()) await this.setMethod('once');
    }

    get asks() { const r = this.rec, k = !!this.keys; return !r ? '' : r.mode === 'pin' && r.pinBox && k ? 'pin' : r.mode === 'once' && r.box && k ? 'nothing' : r.mode === 'password' && r.wrap ? 'password' : 'recovery'; }
    async unlock(password) { await this.enter(await this.vaultKey(password)); }
    async vaultKey(password) { const r = this.rec, p = await C.fromPassword(this.kdf, password, r.salt, r.kdf); try { return await C.unwrapVault(p.wrapKey, r.uid, 'password', r.wrap); } catch (e) { throw C.fail('wrong_password'); } }
    async check(password) { (await this.vaultKey(password)).fill(0); }
    async checkPin(pin) { (await this.pinVault(pin)).fill(0); }
    // The recovery key opens this device's copy even with no connection.
    async unlockRecovery(recoveryKey) {
      const r = this.rec; try { await this.join({ address: r.address, recoveryKey }); }
      catch (e) {
        if (e.code !== 'offline' || !r.recWrap || r.why === 'removed') throw e;
        const k = await C.fromRecovery(recoveryKey); let vk; try { vk = await C.unwrapVault(k.wrapKey, r.uid, 'recovery', r.recWrap); } catch (x) { throw C.fail('wrong_recovery'); }
        await this.enter(vk);
      }
    }
    async setMethod(mode, secret) {
      if (mode !== 'password') { await super.setMethod(mode, secret); return this.keep({ salt: null, kdf: null, wrap: null }); }
      const bad = C.passwordProblem(secret, ''); if (bad) throw C.fail('weak_password', bad);
      const a = await this.fresh(secret, this.rec.uid, this.vk); await this.keep({ salt: a.salt, kdf: a.kdf, wrap: a.wrap }); return super.setMethod('password');
    }
    async newRecovery() { const r = await this.freshRecovery(this.rec.uid, this.vk); await this.post('recovery', { recAuth: r.recAuth, recWrap: r.recWrap }); await this.keep({ savedKey: false, recWrap: r.recWrap }); return r.key; }
    // Empties the cloud and tells the other devices. Answers whether locked files
    // are left there, because Cloudflare stopped for the day.
    async deleteAccount() {
      let r = { next: '' }; for (let i = 0; i < 2000; i++) { r = await this.api.call('POST', 'delete', { token: this.token, json: { next: r.next || '' }, slow: true }); if (r.ok) break; }
      await this.signOut(); return { left: !!r.left };
    }
    // Removed from another device: nothing kept here may open the vault.
    async shutOut(why) { if (why === 'deleted') return this.forget(); if (why === 'removed') { await this.keep({ wrap: null, pinBox: null, pinSalt: null, box: null, recWrap: null, why }); try { await this.keys?.forget?.(); } catch (e) { /* gone */ } } await this.setToken(''); }
    // These belong to an account with a password at the service.
    signUp() { throw new Error('not here'); } signIn() { throw new Error('not here'); } recover() { throw new Error('not here'); } resume() { throw new Error('not here'); } changePassword() { throw new Error('not here'); }
  }
  // VERSION is the oldest service this app works with, not the newest there is.
  g.CVOwn = { Own, cleanAddress, urlOf, fetcher, WORKER, VERSION: 2 };
})(globalThis);
