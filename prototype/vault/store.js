// Client Vault: where the vault is kept on this device (IndexedDB).
//
// Two kinds of shelf:
//  - no account: one plain shelf, readable by the app on this device only;
//  - an account: one shelf per person, where everything is encrypted with that
//    person's vault key before it is written.
// Changes are written as they happen (chg). Once there are many, they are
// folded into one picture of the vault (snap) in a single transaction, so a
// crash can never leave half of either.
(function (g) {
  'use strict';
  const C = g.CVCore, STORES = ['meta', 'chg', 'snap', 'file', 'part', 'up'];

  /* ---------- the database, and the same thing in memory for tests ---------- */
  const done = (r) => new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
  async function openIdb(name) {
    const rq = g.indexedDB.open(name, 1);
    rq.onupgradeneeded = () => { for (const s of STORES) rq.result.createObjectStore(s); };
    const db = await done(rq);
    db.onversionchange = () => db.close();
    return {
      name,
      get: (s, k) => done(db.transaction(s).objectStore(s).get(k)),
      keys: (s) => done(db.transaction(s).objectStore(s).getAllKeys()),
      async entries(s) { const t = db.transaction(s).objectStore(s), [k, v] = await Promise.all([done(t.getAllKeys()), done(t.getAll())]); return k.map((x, i) => [x, v[i]]); },
      // all or nothing, and on disk before it answers
      write(list) {
        if (!list.length) return Promise.resolve();
        return new Promise((ok, no) => {
          const t = db.transaction([...new Set(list.map((x) => x[1]))], 'readwrite', { durability: 'strict' });
          t.oncomplete = () => ok(); t.onerror = () => no(t.error); t.onabort = () => no(t.error || new Error('The device refused to save'));
          for (const [op, s, k, v] of list) { const o = t.objectStore(s); if (op === 'put') o.put(v, k); else if (op === 'del') o.delete(k); else o.clear(); }
        });
      },
      close: () => db.close(),
    };
  }
  const dropIdb = (name) => new Promise((ok) => { const r = g.indexedDB.deleteDatabase(name); r.onsuccess = r.onerror = r.onblocked = () => ok(); });
  function memory() {
    const all = new Map();
    return {
      open: async (name) => {
        if (!all.has(name)) all.set(name, Object.fromEntries(STORES.map((s) => [s, new Map()])));
        const d = all.get(name);
        return {
          name, get: async (s, k) => d[s].get(k), keys: async (s) => [...d[s].keys()], entries: async (s) => [...d[s]],
          write: async (list) => { for (const [op, s, k, v] of list) if (op === 'put') d[s].set(k, v); else if (op === 'del') d[s].delete(k); else d[s].clear(); },
          close() {}, raw: d,
        };
      },
      drop: async (name) => { all.delete(name); }, all,
    };
  }

  /* ---------- a stand-in for a stored file ---------- */
  // Knows its size and type at once; its bytes are read (and unlocked) only
  // when something needs them.
  class Held { constructor(shelf, ref) { this.shelf = shelf; this.ref = ref; this.size = ref.n; this.type = ref.t; } get() { return this.shelf.readFile(this.ref); } }

  const FOLD = 80, OPS_BYTES = 300000;
  // splits a long list of changes into pieces of a sensible size
  function split(ops) { const out = []; let cur = [], n = 0; for (const o of ops) { const z = JSON.stringify(o).length; if (cur.length && (n + z > OPS_BYTES || cur.length >= 4000)) { out.push(cur); cur = []; n = 0; } cur.push(o); n += z; } if (cur.length) out.push(cur); return out; }

  class Shelf {
    constructor(db, box) { this.db = db; this.box = box || null; this.refs = new WeakMap(); this.held = new Map(); this.sent = 0; this.fetch = null; this.stream = null; this.bad = new Set(); this.cut = new Set(); }
    static async open(db, box) { const s = new Shelf(db, box); s.dev = await db.get('meta', 'dev'); if (!s.dev) { s.dev = C.newId(8); await db.write([['put', 'meta', 'dev', s.dev]]); } s.cursor = (await db.get('meta', 'cursor')) || 0; return s; }

    async load() {
      const ops = [], bad = [], gen = await this.db.get('meta', 'gen');
      if (gen) for (let i = 0; i < gen.n; i++) { const row = await this.db.get('snap', i); try { ops.push(...(this.box ? await this.box.openLocal(`snap|${gen.id}|${i}|${gen.n}`, row) : row)); } catch (e) { bad.push('snap ' + i); } }
      for (const [id, r] of await this.db.entries('chg')) { if (r.sent) this.sent++; try { ops.push(...(this.box ? await this.box.openChange(id, r.body) : r.body)); } catch (e) { bad.push(id); } }
      this.bad = new Set(bad); return { ops, bad };
    }
    // Saves changes made here. They stay marked as not sent until the service has them.
    async save(ops, more = []) {
      const rows = [...more];
      for (const part of split(ops)) { const id = C.newId(16); rows.push(['put', 'chg', id, { sent: 0, body: this.box ? await this.box.sealChange(id, part) : part }]); }
      await this.db.write(rows);
    }
    // Saves changes from the service together with how far we have read.
    async receive(rows, cursor) {
      await this.db.write([...rows.map((r) => ['put', 'chg', r.id, { sent: 1, body: r.body }]), ['put', 'meta', 'cursor', cursor]]);
      this.sent += rows.length; this.cursor = cursor;
    }
    // Which chat was being cleaned up: read without a value, null forgets it.
    async place(v) {
      if (v === undefined) { const r = await this.db.get('meta', 'place'); return r ? (this.box ? await this.box.openLocal('place', r) : r) : null; }
      await this.db.write([v ? ['put', 'meta', 'place', this.box ? await this.box.sealLocal('place', v) : v] : ['del', 'meta', 'place']]);
    }
    async unsent() { return (await this.db.entries('chg')).filter(([, r]) => !r.sent).map(([id, r]) => ({ id, body: r.body })); }
    async markSent(ids) { const rows = []; for (const id of ids) { const r = await this.db.get('chg', id); if (r && !r.sent) rows.push(['put', 'chg', id, { ...r, sent: 1 }]); } await this.db.write(rows); this.sent += rows.length; }
    // Folds sent changes into one picture. all() must hold everything saved so far.
    async fold(ledger, force) {
      if ([...this.bad].some((b) => b.startsWith('snap '))) return false; // never replace what could not be read
      const rows = await this.db.entries('chg'), out = rows.filter(([id, r]) => (r.sent || !this.box) && !this.bad.has(id)).map(([id]) => id);
      if (!force && out.length < FOLD) return false;
      const parts = split(ledger.all()), id = C.newId(8), put = [];
      for (let i = 0; i < parts.length; i++) put.push(['put', 'snap', i, this.box ? await this.box.sealLocal(`snap|${id}|${i}|${parts.length}`, parts[i]) : parts[i]]);
      await this.db.write([['clear', 'snap'], ...put, ['put', 'meta', 'gen', { id, n: parts.length }], ...out.map((x) => ['del', 'chg', x])]);
      this.sent = 0; return true;
    }

    /* ---------- files ---------- */
    refOf(blob) { if (blob instanceof Held) return blob.ref; const r = this.refs.get(blob); return r && this.cut.has(r.h) ? undefined : r; }
    holder(ref) { let h = this.held.get(ref.h); if (!h) this.held.set(ref.h, h = new Held(this, ref)); return h; }
    async key(h) { return this.box ? this.box.fileId(h) : h; }
    // The name of a file is a hash over its pieces, so the same file is stored once.
    async putFile(blob) {
      const known = this.refOf(blob); if (known) return known;
      const n = Math.max(1, Math.ceil(blob.size / C.PART)), sums = [];
      for (let i = 0; i < n; i++) sums.push(await C.contentHash(await blob.slice(i * C.PART, (i + 1) * C.PART).arrayBuffer()));
      const ref = { h: await C.contentHash(new TextEncoder().encode(sums.join('|') + '|' + blob.size)), n: blob.size, t: blob.type || '' }, bid = await this.key(ref.h);
      if (!(await this.db.get('file', bid))) {
        if (!this.box) await this.db.write([['put', 'file', bid, { n: 1, blob }]]);
        else {
          for (let i = 0; i < n; i++) await this.db.write([['put', 'part', `${bid}/${i}`, await this.box.sealPart(bid, i, n, new Uint8Array(await blob.slice(i * C.PART, (i + 1) * C.PART).arrayBuffer()))]]);
          await this.db.write([['put', 'file', bid, { n }], ['put', 'up', bid, { n, size: blob.size }]]);
        }
      }
      this.cut.delete(ref.h); if (this.box) await this.db.write([['del', 'meta', 'drop|' + bid]]);
      this.refs.set(blob, ref);
      return ref;
    }
    async hasFile(ref) { return !!(await this.db.get('file', await this.key(ref.h))); }
    async readFile(ref) {
      const bid = await this.key(ref.h); let f = await this.db.get('file', bid);
      // Freed up on this device: shown from the cloud, and not kept again.
      if (!f && this.stream && await this.isFree(bid)) return this.stream(ref);
      if (!f) { if (!this.fetch) throw C.fail('missing', 'This file is not on this device yet'); await this.fetch(ref); f = await this.db.get('file', bid); if (!f) throw C.fail('missing', 'This file is not on this device yet'); }
      if (!this.box) return f.blob.type === ref.t ? f.blob : new Blob([f.blob], { type: ref.t });
      const parts = []; for (let i = 0; i < f.n; i++) { const box = await this.db.get('part', `${bid}/${i}`); if (!box) throw C.fail('missing', 'Part of this file is missing'); parts.push(await this.box.openPart(bid, i, f.n, box)); }
      return new Blob(parts, { type: ref.t });
    }
    // Keeps a piece that came from the service, after checking that it opens.
    async receivePart(bid, i, n, box) { await this.box.openPart(bid, i, n, box); await this.db.write([['put', 'part', `${bid}/${i}`, box]]); }
    /* ---------- making room ---------- */
    async isFree(bid) { return !!(await this.db.get('meta', 'free|' + bid)); }
    async bytesOf(bid, n) { const rows = [['del', 'file', bid]]; for (let i = 0; i < n; i++) rows.push(['del', 'part', `${bid}/${i}`]); return rows; }
    // Takes a file off this device that nothing in the vault uses any more.
    // cloud: this device also asks the service to delete it, after the change
    // that removed it has been sent.
    async drop(ref, cloud) {
      const bid = await this.key(ref.h), n = Math.max(1, Math.ceil(ref.n / C.PART)); this.cut.add(ref.h); this.held.delete(ref.h);
      await this.db.write([...(await this.bytesOf(bid, n)), ['del', 'up', bid], ['del', 'meta', 'free|' + bid], ...(cloud && this.box ? [['put', 'meta', 'drop|' + bid, 1]] : [])]);
    }
    // The device keeps the file's place in the vault, and the cloud its content.
    // Only for files that the service has just said it holds.
    async free(ref) { const bid = await this.key(ref.h), n = Math.max(1, Math.ceil(ref.n / C.PART)); await this.db.write([['put', 'meta', 'free|' + bid, 1], ...(await this.bytesOf(bid, n))]); }
    async unfree(ref) { await this.db.write([['del', 'meta', 'free|' + (await this.key(ref.h))]]); }
    async drops() { return (await this.db.keys('meta')).filter((k) => String(k).startsWith('drop|')).map((k) => k.slice(5)); }
    async dropped(ids) { await this.db.write(ids.map((b) => ['del', 'meta', 'drop|' + b])); }
    // Asks the service again whether it has this file, and sends it if not.
    async again(ref) { if (!this.box) return; const bid = await this.key(ref.h), f = await this.db.get('file', bid); if (f && !(await this.db.get('up', bid))) await this.db.write([['put', 'up', bid, { n: f.n, size: ref.n }]]); }
    async receivedFile(bid, n) { await this.db.write([['put', 'file', bid, { n }]]); }
  }
  g.CVStore = { openIdb, dropIdb, memory, Shelf, Held, split };
})(globalThis);
