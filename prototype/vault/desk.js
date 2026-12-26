// Client Vault: between the page and the shelf. Notices what changed in the
// page, saves it, and puts changes from other devices into the page.
(function (g) {
  'use strict';
  const { Ledger, msgOut } = g.CVState;

  class Desk {
    // app: what Ledger needs, plus late(list) (messages to add to a project) and drawn() (redraw)
    constructor(app) { this.app = app; this.shelf = null; this.ledger = null; this.queue = []; this.chain = Promise.resolve(); this.timer = 0; this.pays = new Map(); this.freed = new Set(); this.onSaved = null; this.onError = null; }
    // Work on the vault happens one step at a time.
    lock(f) { const p = this.chain.then(f); this.chain = p.catch(() => {}); return p; }

    // Opens a shelf and fills the page from it. The page must be empty, except
    // for settings from before the app saved anything (old = true).
    open(shelf, { old = false } = {}) {
      return this.lock(async () => {
        this.shelf = shelf; this.queue = []; this.pays.clear();
        const L = this.ledger = new Ledger(this.app, shelf.dev, (b) => shelf.refOf(b));
        const first = old ? L.commit({ old: true }) : [], { ops, bad } = await shelf.load();
        L.take(ops); if (first.length) await shelf.save(first);
        await this.payloads(L.ents.keys());
        const late = L.place(L.ents.keys(), this.need); if (late.length) { this.app.late(late); await this.write(); }
        this.freed = new Set(); if (shelf.box && (await shelf.db.keys('meta')).some((k) => String(k).startsWith('free|'))) for (const r of this.files()) if (await shelf.isFree(await shelf.key(r.h))) this.freed.add(r.h);
        return { bad };
      });
    }
    close() { clearTimeout(this.timer); this.shelf = null; this.ledger = null; }
    get need() { return { holder: (r) => this.shelf.holder(r), payload: (r) => this.pays.get(r.h) }; }
    async payloads(keys) {
      const L = this.ledger;
      for (const k of new Set([...keys, ...L.waiting])) {
        if (k[0] !== 'i') continue;
        const e = L.ents.get(k), v = e && e.j && JSON.parse(e.j); if (!v || !v.pay || v.done || this.pays.has(v.pay.h)) continue;
        if (await this.shelf.hasFile(v.pay)) try { this.pays.set(v.pay.h, JSON.parse(await (await this.shelf.readFile(v.pay)).text())); } catch (x) { /* shown once it is here */ }
      }
    }
    // Stores files and long texts that the page got since last time.
    async stow() {
      const { S } = this.app, put = async (b) => { if (b && !this.shelf.refOf(b)) await this.shelf.putFile(b); };
      for (const st of Object.values(S.store)) for (const a of [...st.atts.values()]) await put(a.blob);
      for (const it of [...S.inbox]) {
        if (it.done) continue;
        if (it.media) for (const b of [...it.media.values()]) await put(b);
        if (it.blob) await put(it.blob);
        const body = it._pay ? null : it.p ? it.p.msgs.filter((m) => !m.pasted).map((m) => msgOut(m)) : it.kind === 'text' && it.text.length > 20000 ? it.text : null;
        if (body !== null) it._pay = await this.shelf.putFile(new Blob([JSON.stringify(body)], { type: 'application/json' }));
      }
    }
    // Removes something for good, everywhere: change() takes it out of the page.
    // Files that nothing else uses go from this device now, and from the cloud
    // and the other devices with the next sync.
    remove(change, wipe) {
      return this.lock(async () => {
        await this.write(); const before = this.ledger.uses(); change(); await this.write({ wipe: wipe || false });
        const after = this.ledger.uses(); let n = 0; for (const [h, x] of before) if (!after.has(h)) { await this.shelf.drop(x.ref, true); n += x.ref.n; }
        if (!this.shelf.box) await this.shelf.fold(this.ledger); this.onSaved?.(1); return n;
      });
    }
    // Things the page already let go of: their files go too, unless something
    // else uses them.
    release(refs) {
      const list = refs.filter(Boolean); if (!this.shelf) return Promise.resolve(0);
      return this.lock(async () => { await this.write(); const used = this.ledger.uses(); let n = 0; for (const r of list) if (!used.has(r.h)) { await this.shelf.drop(r, true); n += r.n; } this.onSaved?.(1); return n; });
    }
    // What this device itself holds of these files, in bytes.
    async here(refs) { let n = 0; for (const r of refs) if (await this.shelf.hasFile(r)) n += r.n; return n; }
    // Files that another device removed leave this one too. One that is still
    // used here is offered to the cloud again, in case it was deleted there.
    async tidy(before) {
      const after = this.ledger.uses();
      for (const [h, x] of before) { const y = after.get(h); if (!y) await this.shelf.drop(x.ref, false); else if (y.n < x.n) await this.shelf.again(x.ref); }
    }
    async write(opt) {
      await this.stow(); this.queue.push(...this.ledger.commit(opt));
      const n = this.queue.length; if (n) { const q = this.queue; await this.shelf.save(q); this.queue = this.queue.slice(q.length); }
      return n;
    }
    // Saves soon. Many small edits in a row become one save.
    touch(ms = 700) { if (!this.shelf) return; clearTimeout(this.timer); this.timer = setTimeout(() => this.save().catch(() => {}), ms); }
    save(opt) {
      clearTimeout(this.timer); if (!this.shelf) return Promise.resolve(0);
      return this.lock(async () => { if (!this.shelf) return 0; try { const n = await this.write(opt); this.onError?.(null); if (n) { if (!this.shelf.box || opt?.wipe) await this.shelf.fold(this.ledger); this.onSaved?.(n); } return n; } catch (e) { this.onError?.(e); throw e; } });
    }
    // Changes from another device, or content that just arrived.
    merge(ops) {
      return this.lock(async () => {
        if (!this.shelf) return; const L = this.ledger;
        await this.stow(); this.queue.push(...L.commit()); const less = ops.some((o) => Array.isArray(o) && (o[2] === null || o[2]?.x || o[2]?.g || o[2]?.gn || o[2]?.done)), before = less ? L.uses() : null, keys = L.take(ops); await this.payloads(keys);
        this.queue.push(...L.commit());
        if (!keys.size && !L.waiting.size) return;
        const late = L.place(keys, this.need); if (late.length) this.app.late(late);
        await this.write(); if (before) await this.tidy(before); this.app.drawn();
      });
    }
    fold() { return this.lock(async () => { if (this.shelf) { await this.write(); await this.shelf.fold(this.ledger); } }); }
    files() { return this.ledger ? [...this.ledger.uses().values()].map((x) => x.ref) : []; }
    isPayload(ref) { return ref.t === 'application/json'; }
  }
  g.CVDesk = { Desk };
})(globalThis);
