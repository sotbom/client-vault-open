// Client Vault: talking to the service, and keeping devices in step.
// Only encrypted text and encrypted pieces of files pass through here.
(function (g) {
  'use strict';
  const C = g.CVCore;

  function makeApi(base, fetcher) {
    const root = String(base || '').replace(/\/+$/, '') + '/v1/';
    async function call(method, path, { token, json, raw, bytes, slow } = {}) {
      const headers = {}; if (token) headers.authorization = 'Bearer ' + token;
      if (json !== undefined) headers['content-type'] = 'application/json'; else if (raw) headers['content-type'] = 'application/octet-stream';
      const stop = new AbortController(), timer = setTimeout(() => stop.abort(), slow ? 180000 : 30000);
      try {
        let r; try { r = await (fetcher || g.fetch.bind(g))(root + path, { method, headers, body: json !== undefined ? JSON.stringify(json) : raw, signal: stop.signal, cache: 'no-store', credentials: 'omit', redirect: 'error' }); }
        catch (e) { throw C.fail('offline', 'No connection'); }
        if (r.ok && bytes) { try { return new Uint8Array(await r.arrayBuffer()); } catch (e) { throw C.fail('offline', 'No connection'); } }
        let j = {}; try { j = await r.json(); } catch (e) { if (r.ok) throw C.fail('offline', 'No connection'); }
        if (!r.ok) throw Object.assign(C.fail(j.error || 'server', 'The service answered ' + r.status), { status: r.status, retry: j.retry });
        return j;
      } finally { clearTimeout(timer); }
    }
    return { base: String(base || ''), call };
  }

  // One run at a time: read what is new, send what is ours, then files.
  //   host.merge(ops) puts other devices' changes in the page
  //   host.wants(ref) says whether this device keeps a copy of a file up front
  //   host.files() lists the files the vault refers to
  //   host.signedOut(code) is told when the session has ended
  class Sync {
    constructor({ api, shelf, token, host }) { Object.assign(this, { api, shelf, token, host }); this.state = { busy: false, error: '', last: null, waiting: 0, files: 0, skipped: 0, lost: 0 }; this.timer = 0; this.tries = 0; this.off = false; this.again = false; shelf.fetch = (ref) => this.fetchFile(ref); shelf.stream = (ref) => this.streamFile(ref); }
    set(x) { Object.assign(this.state, x); this.host.changed?.(this.state); }
    call(m, p, o = {}) { return this.api.call(m, p, { ...o, token: this.token }); }
    kick(ms = 0) { if (this.off) return; clearTimeout(this.timer); this.timer = setTimeout(() => this.run().catch(() => {}), ms); }
    stop() { this.off = true; clearTimeout(this.timer); }

    async run() {
      if (this.off || !this.token) return;
      if (this.running) { this.again = true; return this.running; }
      this.running = (async () => {
        this.set({ busy: true });
        try {
          await this.pull(); await this.push();
          // A full cloud stops only what is sent, not what arrives.
          let full = null; try { await this.upload(); } catch (e) { if (!/^full_/.test(e.code)) throw e; full = e; }
          await this.pull(); if (await this.dropped() && full) this.again = true; await this.download(); if (full) throw full;
          this.tries = 0; this.set({ error: '', last: new Date(), retry: 0 }); await this.host.settled?.();
        } catch (e) {
          const code = e.code || 'server'; this.set({ error: code });
          if (e.status === 401) { this.token = ''; this.host.signedOut(code); }
          else { this.tries++; this.kick(Math.min(15 * 60e3, (e.retry ? e.retry * 1000 : 5000 * 2 ** Math.min(this.tries, 7)) + Math.random() * 2000)); }
          throw e;
        } finally { this.running = null; await this.count(); this.set({ busy: false }); if (this.again) { this.again = false; this.kick(500); } }
      })();
      return this.running;
    }
    // Everything that others changed is here, and what changed here is sent.
    // Files can wait, so this works with a full cloud too.
    async level() {
      while (this.running) await this.running.catch(() => {}); if (this.off || !this.token) throw C.fail('offline', 'No connection');
      this.running = (async () => { try { await this.push(); await this.pull(); } finally { this.running = null; if (this.again) { this.again = false; this.kick(500); } } })(); return this.running;
    }
    async count() { const up = await this.shelf.db.entries('up'), lost = up.filter(([, f]) => f.lost).length; this.set({ waiting: (await this.shelf.unsent()).length, files: up.length - lost, lost }); }

    async pull() {
      const { shelf } = this;
      for (let more = true; more && !this.off;) {
        const r = await this.call('GET', 'changes?since=' + shelf.cursor), have = new Set(await shelf.db.keys('chg')), rows = [], mine = [], ops = [];
        let skipped = 0;
        for (const c of r.changes) {
          if (have.has(c.id)) { mine.push(c.id); continue; }
          // Anything that doesn't open with this vault's key, in its own place, is left out.
          try { const o = await shelf.box.openChange(c.id, c.body); if (!Array.isArray(o)) throw 0; ops.push(...o); rows.push(c); } catch (e) { skipped++; }
        }
        if (skipped) { const n = ((await shelf.db.get('meta', 'skipped')) || 0) + skipped; await shelf.db.write([['put', 'meta', 'skipped', n]]); this.set({ skipped: n }); }
        await shelf.markSent(mine);
        if (this.off) return;
        await shelf.receive(rows, r.next);
        if (ops.length) await this.host.merge(ops);
        more = r.more;
      }
    }
    async push() {
      const rows = await this.shelf.unsent();
      while (rows.length && !this.off) {
        const part = []; let n = 0; while (rows.length && part.length < 50 && (!part.length || n + rows[0].body.length < 500_000)) { n += rows[0].body.length; part.push(rows.shift()); }
        await this.call('POST', 'changes', { json: { changes: part }, slow: true });
        await this.shelf.markSent(part.map((c) => c.id));
      }
    }
    async upload() {
      const { shelf } = this, list = await shelf.db.entries('up'); this.set({ files: list.filter(([, f]) => !f.lost).length });
      for (let i = 0; i < list.length; i += 80) {
        const { have } = await this.call('POST', 'blobs/check', { json: { ids: list.slice(i, i + 80).map(([b]) => b) } });
        for (const [bid, f] of list.slice(i, i + 80)) {
          if (this.off) return;
          // While a vault moves here, a file that this device never held comes
          // straight from the old cloud, piece by piece (move.js).
          if (!have[bid]) try { for (let k = 0; k < f.n; k++) await this.call('PUT', `blobs/${bid}/${k}?n=${f.n}`, { raw: f.src ? await this.host.source(f.src, bid, k, f.n) : await shelf.db.get('part', `${bid}/${k}`), slow: true }); }
          catch (e) { if (e.code !== 'no_source') throw e; if (!f.lost) { await shelf.db.write([['put', 'up', bid, { ...f, lost: 1 }]]); this.set({ files: this.state.files - 1 }); } continue; }
          await shelf.db.write([['del', 'up', bid]]); if (!f.lost) this.set({ files: this.state.files - 1 });
        }
      }
    }
    // Deletes files from the cloud that this device removed from the vault. The
    // change itself was sent just before, so no device still expects them. A
    // service from before this can't do it yet: they wait until it is updated.
    async dropped() {
      const { shelf } = this, list = await shelf.drops(); if (!list.length || this.off) { this.set({ stuck: 0 }); return 0; }
      const used = new Set(await Promise.all(this.host.files().map((r) => shelf.key(r.h)))), back = list.filter((b) => used.has(b)), ids = list.filter((b) => !used.has(b));
      if (back.length) await shelf.dropped(back);
      try { await this.dropBlobs(ids, (part) => shelf.dropped(part)); this.set({ stuck: 0 }); return ids.length; }
      catch (e) { if (e.code !== 'not_found') throw e; this.set({ stuck: ids.length }); return 0; }
    }
    async dropBlobs(ids, done) {
      for (let i = 0; i < ids.length && !this.off; i += 40) { const part = ids.slice(i, i + 40); while ((await this.call('POST', 'blobs/drop', { json: { ids: part }, slow: true })).more && !this.off); await done?.(part); }
    }
    // Files in the cloud that nothing in the vault uses: left behind by things
    // that were discarded before the app could delete them. The list is read
    // first and the changes after it: a device sends a change before its files,
    // so whatever is in the list and in use is known by then.
    async leftovers() {
      const all = []; for (let after = ''; ;) { const r = await this.call('GET', 'blobs?after=' + after); all.push(...r.files); if (!r.next) break; after = r.next; }
      await this.level(); if (await this.shelf.db.get('meta', 'skipped')) return { ids: [], bytes: 0 }; // a change that couldn't be read may use one
      const used = new Set(await Promise.all(this.host.files().map((r) => this.shelf.key(r.h)))), out = all.filter(([b]) => !used.has(b));
      return { ids: out.map(([b]) => b), bytes: out.reduce((s, [, n]) => s + n, 0) };
    }
    // Leaves these files to the cloud, if it really has them. Says which stay.
    async freeUp(refs) {
      await this.run().catch((e) => { if (!/^full_/.test(e.code)) throw e; }); const { shelf } = this; let bytes = 0; const kept = [];
      for (let i = 0; i < refs.length; i += 80) {
        const list = refs.slice(i, i + 80), ids = await Promise.all(list.map((r) => shelf.key(r.h))), { have } = await this.call('POST', 'blobs/check', { json: { ids } });
        for (const [j, r] of list.entries()) { if (!have[ids[j]] || await shelf.db.get('up', ids[j])) { kept.push(r); continue; } if (await shelf.hasFile(r)) bytes += r.n; await shelf.free(r); }
      }
      return { bytes, kept };
    }
    async streamFile(ref) {
      const bid = await this.shelf.key(ref.h), n = Math.max(1, Math.ceil(ref.n / C.PART)), parts = [];
      if (!this.token || this.off) throw C.fail('missing', 'This file is in your Cloud storage. Connect to see it.');
      for (let i = 0; i < n; i++) parts.push(await this.shelf.box.openPart(bid, i, n, await this.call('GET', `blobs/${bid}/${i}`, { bytes: true, slow: true })));
      return new Blob(parts, { type: ref.t });
    }
    async download() {
      let first = null;
      for (const ref of this.host.files()) {
        if (this.off) return;
        if (!this.host.wants(ref) || await this.shelf.hasFile(ref) || await this.shelf.isFree(await this.shelf.key(ref.h))) continue;
        // A file that isn't there yet is still on its way from the other device.
        try { await this.fetchFile(ref); await this.host.arrived?.(ref); } catch (e) { if (e.code === 'not_found' || e.code === 'tampered') continue; first = e; break; }
      }
      if (first) throw first;
    }
    async fetchFile(ref) {
      const bid = await this.shelf.key(ref.h), n = Math.max(1, Math.ceil(ref.n / C.PART));
      if (!this.token || this.off) throw C.fail('missing', 'This file is not on this device yet');
      for (let i = 0; i < n; i++) if (!(await this.shelf.db.get('part', `${bid}/${i}`))) await this.shelf.receivePart(bid, i, n, await this.call('GET', `blobs/${bid}/${i}`, { bytes: true, slow: true }));
      await this.shelf.receivedFile(bid, n);
    }
  }
  g.CVSync = { makeApi, Sync };
})(globalThis);
