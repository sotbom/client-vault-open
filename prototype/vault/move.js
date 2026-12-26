// Client Vault: bringing a vault into the person's own Cloudflare.
//
// The old vault (one with an account, or one kept on this device only) is read
// and never changed, except for one locked note that tells the person's other
// devices where to go. Everything is copied on the device: items with the time
// they were last changed, files locked again piece by piece with the new key.
// So the copy can stop and go on at any moment, can be done again on another
// device, and the later change wins wherever both have the same thing.
//
// What the copy needs from the old vault (its key and its pass) is kept in the
// new one, locked with the new key, until the person is done with the old one.
(function (g) {
  'use strict';
  const C = g.CVCore, { Shelf } = g.CVStore, { refsIn } = g.CVAccount, NOTE = 'z:move';

  // The newest state of every item in a list of changes.
  function latest(ops) { const m = new Map(); for (const o of ops) { const c = m.get(o[0]); if (!c || c[1] < o[1]) m.set(o[0], o); } return m; }
  // The note in an old vault, if it moved: { a: address, u: vault, c: code }
  function noteIn(ledger) { const e = ledger && ledger.ents.get(NOTE); if (!e || !e.j) return null; const v = JSON.parse(e.j); return v && g.CVOwn.cleanAddress(v.a) === v.a && v.a && C.cleanCode(v.c) && typeof v.u === 'string' ? v : null; }

  class Move {
    // own: the open vault in the own cloud. api: the old service. changed(st): told how it goes.
    constructor({ own, stores, api, changed }) { Object.assign(this, { own, stores, api, changed: changed || (() => {}) }); this.src = null; this.from = null; this.st = { phase: '', n: 0, of: 0 }; this.stopped = false; }
    get to() { return this.own.shelf; }
    set(x) { Object.assign(this.st, x); this.changed(this.st); }

    // src: { kind: 'acct', uid, vk (bytes), token } or { kind: 'local' }
    async attach(src) { this.src = { ...src, ...(src.vk ? { vk: C.b64u(src.vk) } : {}), state: 'copy', left: !!src.left, at: Date.now() }; await this.keep(); await this.own.keep({ from: src.kind }); }
    async keep(x) { Object.assign(this.src, x); await this.to.db.write([['put', 'meta', 'src', await this.to.box.sealLocal('src', this.src)]]); }
    // Goes on with a move that was started, also after the app was closed.
    async resume() { const r = await this.to.db.get('meta', 'src'); if (!r) return false; try { this.src = await this.to.box.openLocal('src', r); } catch (e) { return false; } this.set({ phase: this.src.state, ...(this.src.sum || {}) }); return true; }
    stop() { this.stopped = true; this.from?.db.close(); this.from = null; }

    async open() {
      if (this.from) return this.from; const s = this.src;
      if (s.kind === 'local') return this.from = await Shelf.open(await this.stores.open('cv-local'), null);
      return this.from = await Shelf.open(await this.stores.open('cv-u-' + s.uid), await C.openVault(s.uid, C.unb64u(s.vk)));
    }
    async read() { const { ops, bad } = await (await this.open()).load(), m = latest(ops); for (const k of [...m.keys()]) if (k[0] === 'z') m.delete(k); return { m, bad }; }

    /* ---------- files, one piece at a time ---------- */
    async part(ref, i) {
      const from = await this.open(), bid = await from.key(ref.h), n = Math.max(1, Math.ceil(ref.n / C.PART));
      if (!from.box) { const f = await from.db.get('file', bid); if (!f) throw C.fail('no_source'); return new Uint8Array(await f.blob.slice(i * C.PART, (i + 1) * C.PART).arrayBuffer()); }
      let box = await from.db.get('part', `${bid}/${i}`);
      if (!box) {
        if (!this.src.token) throw C.fail('no_source');
        try { box = await this.api.call('GET', `blobs/${bid}/${i}`, { token: this.src.token, bytes: true, slow: true }); } catch (e) { throw C.fail(e.code === 'offline' || e.status >= 500 || e.status === 429 ? 'offline' : 'no_source'); }
      }
      try { return await from.box.openPart(bid, i, n, box); } catch (e) { throw C.fail('no_source'); }
    }
    async source(ref, bid, i, n) { return this.to.box.sealPart(bid, i, n, await this.part(ref, i)); }
    // Puts a file in the new vault on this device.
    async bring(ref, up) {
      const { to } = this, bid = await to.key(ref.h), n = Math.max(1, Math.ceil(ref.n / C.PART));
      for (let i = 0; i < n; i++) if (!(await to.db.get('part', `${bid}/${i}`))) await to.db.write([['put', 'part', `${bid}/${i}`, await this.source(ref, bid, i, n)]]);
      await to.db.write([['put', 'file', bid, { n }], ...(up ? [['put', 'up', bid, { n, size: ref.n }]] : [])]);
    }

    /* ---------- the copy ---------- */
    // Safe to repeat. Brings what the new vault doesn't have, or has in an older state.
    async copy(desk) {
      const { to } = this, from = await this.open(), { m } = await this.read(), have = () => desk.ledger.ents;
      const need = [...m.values()].filter(([k, s]) => { const e = have().get(k); return !e || e.s < s; });
      if (!need.length && this.src.state === 'done') return 0;
      const refs = refsIn([...m.values()].filter(([k, s]) => { const e = have().get(k); return !e || e.s <= s; }));
      this.set({ phase: 'copy', n: 0, of: refs.length });
      for (const ref of refs) {
        if (this.stopped) return 0; const bid = await to.key(ref.h);
        if (!(await to.hasFile(ref)) && !(await to.db.get('up', bid))) {
          if (await from.hasFile(ref)) try { await this.bring(ref, true); } catch (e) { if (e.code !== 'no_source' && e.code !== 'offline') throw e; await this.later(ref, bid); }
          else await this.later(ref, bid);
        }
        this.set({ n: this.st.n + 1 });
      }
      if (this.stopped) return 0;
      if (need.length) { await to.save(need); await desk.merge(need); }
      await this.keep({ state: 'up' }); this.set({ phase: 'up' }); return need.length;
    }
    later(ref, bid) { return this.to.db.write([['put', 'up', bid, { n: Math.max(1, Math.ceil(ref.n / C.PART)), size: ref.n, src: ref }]]); }

    // After each sync: leave the note once the items are up, and check
    // everything once the files are up too.
    async settled(desk, sync) {
      if (!this.src || this.stopped || this.src.state === 'copy' || (await this.to.unsent()).length) return;
      if (!this.src.left) await this.leave().catch((e) => { if (e.code === 'offline') throw e; });
      const up = await this.to.db.entries('up'), left = up.filter(([, f]) => !f.lost).length, sum = this.src.sum;
      if (this.src.state === 'done' && !(sum && sum.missing && sum.lost !== up.length)) return; // a missing file may have come from another device
      this.set({ phase: 'up', n: left });
      if (!left) await this.check(desk, sync);
    }
    async leave() {
      const s = this.src; if (s.kind !== 'acct') return this.keep({ left: true });
      if (!s.token) return;
      const from = await this.open(), { code } = await this.own.invite('move'), { ops } = await from.load(), clock = new g.CVState.Clock(from.dev); for (const o of ops) clock.see(o[1]);
      const id = C.newId(16), body = await from.box.sealChange(id, [[NOTE, clock.next(), { a: this.own.address, u: this.own.rec.uid, c: code, t: Date.now() }]]);
      await this.api.call('POST', 'changes', { token: s.token, json: { changes: [{ id, body }] }, slow: true });
      await from.db.write([['put', 'chg', id, { sent: 0, body }]]); await this.keep({ left: true });
      this.api.call('POST', 'moved', { token: s.token, json: {} }).catch(() => {}); // for the owner's list of who has moved
    }
    // Nothing may be missing: every item with the same or a later change, and
    // every file really in the new cloud.
    async check(desk, sync) {
      const { m, bad } = await this.read(), ents = desk.ledger.ents;
      if ([...m.values()].some(([k, s]) => { const e = ents.get(k); return !e || e.s < s; })) { await this.copy(desk); return sync.kick(300); }
      const now = refsIn(desk.ledger.all()), old = new Set(refsIn([...m.values()]).map((r) => r.h)), refs = now.filter((r) => old.has(r.h)), gone = [];
      for (let i = 0; i < refs.length; i += 80) { const list = refs.slice(i, i + 80), ids = await Promise.all(list.map((r) => this.to.key(r.h))), { have } = await sync.call('POST', 'blobs/check', { json: { ids } }); list.forEach((r, j) => { if (!have[ids[j]]) gone.push(r.h); }); }
      const names = []; for (const [, , v] of desk.ledger.all()) if (v && v.r && gone.includes(v.r.h) && v.n) names.push(v.n);
      const live = (c) => [...m.values()].filter(([k, , v]) => k[0] === c && v && !v.x).length;
      const sum = { clients: live('c'), messages: live('m'), items: [...m.values()].filter(([k, , v]) => k[0] === 'i' && v && !v.done).length, files: refs.length - gone.length, missing: gone.length, names: [...new Set(names)].slice(0, 5), unread: bad.length, lost: (await this.to.db.keys('up')).length };
      await this.keep({ state: 'done', sum, doneAt: Date.now() }); this.set({ phase: 'done', ...sum });
    }
    // The old copy of a vault that was kept on this device only is not locked, so it can go once all is well.
    async dropLocal() { if (this.src.kind !== 'local' || this.src.state !== 'done') return; const from = await this.open(); await from.db.write(['chg', 'snap', 'file', 'part', 'up'].map((s) => ['clear', s]).concat([['del', 'meta', 'gen']])); await this.keep({ kind: 'gone' }); }
  }
  g.CVMove = { Move, noteIn, NOTE };
})(globalThis);
