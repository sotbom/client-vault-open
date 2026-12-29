// Client Vault: what is in the vault, as many small items that two devices can
// change at the same time.
//
// The page keeps its data in S (clients, projects, messages, files, inbox) and
// SET (settings). This file turns that into items, each with a key:
//   c: client   p: project   m: message   a: attachment   l: link   n: note
//   i: inbox item   j: message pasted into an inbox chat   o: "whose message"
//   s: setting (also whose Cloudflare account it is)   r: chat-to-client rule   d: declutter choice
//   w: a name that is the user   x: who that name is in one chat
//   h: a chat put away in the archive
// Every item carries a stamp (time, counter, device). When two devices changed
// the same item, the later stamp wins on both, in whatever order the changes
// arrive. Messages, files, links and notes have keys made from their content,
// so adding on two devices always keeps both. Only inbox items, choices and
// rules can be removed by leaving them out; clients and messages go only with
// "Clear everything", so a slip in the page can never delete them.
(function (g) {
  'use strict';
  const hash = (s) => { let a = 0xdeadbeef, b = 0x41c6ce57; for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); a = Math.imul(a ^ c, 2654435761); b = Math.imul(b ^ c, 1597334677); } a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909); b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909); return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36); };
  const id2 = (s) => hash(s) + hash('2' + s); // 106 bits, for keys that must not meet by chance

  class Clock {
    constructor(dev) { this.dev = dev; this.ms = 0; this.n = 0; }
    next() { const t = Date.now(); if (t > this.ms) { this.ms = t; this.n = 0; } else this.n++; return this.ms.toString(36).padStart(9, '0') + this.n.toString(36).padStart(5, '0') + '-' + this.dev; }
    see(s) { const ms = parseInt(s.slice(0, 9), 36), n = parseInt(s.slice(9, 14), 36); if (ms > this.ms || (ms === this.ms && n > this.n)) { this.ms = ms; this.n = n; } }
    old() { return '0'.repeat(14) + '-' + this.dev; } // older than any real change
  }
  const STAMP = /^[0-9a-z]{14}-[A-Za-z0-9_-]{4,24}$/;
  const LOOSE = new Set(['i', 'j', 'o', 'r', 'd', 'w', 'x', 'h']);  // may be removed by leaving them out
  const kindOfKey = (k) => k.slice(0, k.indexOf(':'));
  const SHARED = ['vault', 'order', 'me', 'system', 'typeFolders', 'work', 'aiName', 'aiFmt', 'sendTo', 'cloud', 'login'];
  const DCMAP = { l: 'labels', a: 'aliases', m: 'linkMode', t: 'kindOn', u: 'tools' }, DCSET = { k: 'keep', w: 'words', n: 'names', o: 'drop', f: 'files', x: 'noFiles' }, DCONE = ['meLabel', 'links', 'web', 'inImage', 'inDoc', 'inVideo', 'inAudio', 'amounts', 'projects'];

  /* ---------- one message, small ---------- */
  function msgOut(m, att) {
    const v = { t: m.ts.getTime() };
    if (m.sender) v.f = m.sender; if (m.text) v.x = m.text; if (m.system) v.s = 1;
    if (m.attach) { v.a = att ? att.n0 || att.name : m.attach; if (att || m._ak) v.k = att ? att._k : m._ak; }
    if (m.omitted) v.o = m.omitted; if (m.deleted) v.d = 1; if (m.edited) v.e = 1; if (m.noYear) v.y = 1; if (m.me) v.me = 1; if (m.pasted) v.p = m.pasted; if (m.names?.length) v.n = m.names;
    return v;
  }
  const msgIn = (v) => ({ ts: new Date(v.t), sender: v.f || '', text: v.x || '', system: !!v.s, attach: v.a || null, omitted: v.o || null, deleted: !!v.d, edited: !!v.e, noYear: !!v.y, ...(v.p ? { pasted: v.p } : {}), ...(v.n ? { names: v.n } : {}) });
  const attKey = (ref, name) => (ref ? 'h' : 'x') + id2((ref ? ref.h : '') + '|' + name);

  // Two different files can share a name when they were added on two devices.
  // Both are kept, and every device numbers them in the same order. Messages
  // follow their own file.
  function settleNames(st) {
    const list = [...st.atts.values()], byKey = new Map(list.filter((a) => a._k).map((a) => [a._k, a])), own = new Map();
    for (const m of st.msgs.values()) if (m.attach || m._ak) { const a = m._ak ? byKey.get(m._ak) : st.atts.get(m.attach); if (a) own.set(m, a); }
    list.sort((a, b) => (a._k || '~') < (b._k || '~') ? -1 : 1); st.atts.clear();
    const used = new Set(list.filter((a) => a.n0 === undefined).map((a) => a.name));
    for (const a of list) {
      if (a.n0 !== undefined) { const dot = a.n0.lastIndexOf('.'); let n = a.n0, i = 2; while (used.has(n)) { n = dot > 0 ? `${a.n0.slice(0, dot)}-${i}${a.n0.slice(dot)}` : `${a.n0}-${i}`; i++; } used.add(n); a.name = n; }
      st.atts.set(a.name, a);
    }
    for (const [m, a] of own) m.attach = a.name;
  }

  /* ---------- the ledger ---------- */
  class Ledger {
    // app: { S, SET(), OWN(), DEF, DCDEF, mkey }   refOf(blob) -> {h, n, t} or undefined while it is still being stored
    constructor(app, dev, refOf) { this.app = app; this.clock = new Clock(dev); this.refOf = refOf; this.ents = new Map(); this.base = new Map(); this.waiting = new Set(); this.mc = new WeakMap(); }

    flatten() {
      const { S, DEF, DCDEF, mkey } = this.app, SET = this.app.SET(), OWN = this.app.OWN(), out = new Map(), held = new Set();
      const put = (k, v) => out.set(k, JSON.stringify(v));
      S.clients.forEach((c, i) => { c.created ??= new Date(Date.now() + i); put('c:' + c.id, { n: c.name, a: +c.created }); for (const p of c.projects) put('p:' + p.id, { c: c.id, n: p.name, a: +p.created }); });
      for (const c of S.clients) for (const p of c.projects) {
        const st = S.store[p.id]; if (!st) continue;
        for (const a of st.atts.values()) {
          const ref = a.blob ? this.refOf(a.blob) : null;
          if (a.blob && !ref) { if (a._k) held.add(`a:${p.id}:${a._k}`); continue; }
          a.n0 ??= a.name; a._k ??= attKey(ref, a.n0);
          put(`a:${p.id}:${a._k}`, { n: a.n0 || a.name, k: a.kind, t: +a.ts, f: a.sender || '', c: a.caption || '', s: a.src || '', ...(ref ? { r: ref } : a.gone ? { g: 1 } : {}) });
        }
        for (const [k, m] of st.msgs) {
          const key = `m:${p.id}:${k}`, att = m.attach && st.atts.get(m.attach);
          if (att && !att._k) { held.add(key); continue; }
          const c0 = this.mc.get(m);
          if (c0 && c0.me === m.me && c0.at === (att ? att._k : '') && c0.a === m.attach) { out.set(key, c0.j); continue; }
          const j = JSON.stringify(msgOut(m, att)); this.mc.set(m, { me: m.me, at: att ? att._k : '', a: m.attach, j }); out.set(key, j);
        }
        for (const l of st.links) put(`l:${p.id}:${id2(l.url)}`, { u: l.url, t: +l.ts, f: l.sender || '', c: l.context || '', s: l.src || '' });
        for (const n of st.notes) { n._k ??= id2(+n.ts + '|' + n.text); put(`n:${p.id}:${n._k}`, { t: +n.ts, x: n.text }); }
      }
      S.inbox.forEach((it, i) => {
        it.at ??= Date.now() - i; const key = 'i:' + it.id;
        if (it.done) { put(key, { k: it.kind, n: it.name, a: it.at, done: it.done, me: it.me || [] }); return; }
        const v = { k: it.kind, n: it.name, a: it.at, cl: it.client, pr: it.project, nc: it.newClient || '', np: it.newProject || '' };
        // Names that the app suggests are worked out on each device. au says which
        // are still untouched (1 client, 2 project), beside what older apps show.
        const au = it.p && this.app.auto ? this.app.auto(it) : undefined; if (au !== undefined) v.au = au;
        if (au & 1) { v.cl = '__new'; v.nc = it.kind === 'chat' ? it.name : ''; } if (au & 2) { v.pr = '__new'; v.np = 'General'; }
        const hold = () => { held.add(key); for (const k of this.base.keys()) if (k.startsWith(`j:${it.id}:`)) held.add(k); };
        if (it.kind === 'chat' || it.kind === 'copied') {
          if (!it._pay) return hold();
          const media = []; for (const [n, b] of it.media || []) { const r = this.refOf(b); if (!r) return hold(); media.push([n, r]); }
          Object.assign(v, { fn: it.fname || '', me: it.me, pay: it._pay, fmt: [it.p.format, it.p.order, it.p.copied ? 1 : 0, it.p.warn.length], md: media, ...(it.gone?.length ? { gn: it.gone } : {}) });
          for (const m of it.p.msgs) if (m.pasted) put(`j:${it.id}:${mkey(m)}`, msgOut(m));
        } else if (it.kind === 'file') { const r = this.refOf(it.blob); if (!r) return hold(); Object.assign(v, { r, z: it.size, fk: it.fkind, cp: it.caption || '' }); }
        else if (it.kind === 'link') Object.assign(v, { u: it.url, nt: it.note || '' });
        else if (it._pay) v.pay = it._pay; else if (it.text.length > 20000) return hold(); else v.x = it.text;
        put(key, v);
      });
      // A setting still at its default says nothing, so a new device never
      // overrides what was chosen on another one.
      const chosen = (key, v, def) => { if (this.base.has(key) || JSON.stringify(v) !== JSON.stringify(def)) put(key, v); };
      for (const k of SHARED) chosen('s:' + k, SET[k], DEF[k]);
      for (const [n, r] of Object.entries(SET.rules || {})) put('r:' + n, { c: r.client, p: r.project });
      for (const [n, w] of Object.entries(SET.who || {})) put('w:' + n, { n: w.n, on: w.on ? 1 : 0, ...(w.c ? { c: w.c } : {}) });
      for (const [n, x] of Object.entries(SET.whoIn || {})) put('x:' + n, x ? 1 : 0);
      for (const n of Object.keys(SET.arch || {})) put('h:' + n, 1);
      const D = SET.dc || {};
      for (const [x, f] of Object.entries(DCMAP)) for (const [n, v] of Object.entries(D[f] || {})) put(`d:${x}:${n}`, v);
      for (const [x, f] of Object.entries(DCSET)) for (const n of D[f] || []) put(`d:${x}:${n}`, 1);
      for (const f of DCONE) chosen('d:1:' + f, D[f], DCDEF[f]);
      for (const [k, w] of Object.entries(OWN)) put('o:' + k, w);
      return { out, held };
    }

    // What changed in the page since last time, as changes to save and send.
    // wipe: true for "Clear everything", or the ids of deleted clients and projects.
    commit({ wipe = false, old = false } = {}) {
      const { out, held } = this.flatten(), ops = [], stamp = () => old ? this.clock.old() : this.clock.next();
      for (const [k, j] of out) if (this.base.get(k) !== j) { const s = stamp(); this.ents.set(k, { s, j }); ops.push([k, s, JSON.parse(j)]); }
      for (const [k, j] of this.base) {
        if (out.has(k)) continue;
        const kind = kindOfKey(k);
        const meant = wipe === true || (wipe && wipe.has(kind === 'c' || kind === 'p' ? k.slice(2) : k.split(':')[1]));
        if (held.has(k) || !(meant || LOOSE.has(kind))) { out.set(k, j); continue; }
        // A removed client or project leaves its name behind, so work added to
        // it on another device meanwhile can bring it back.
        const was = JSON.parse(j), v = kind === 'c' ? { x: 1, n: was.n, a: was.a } : kind === 'p' ? { x: 1, c: was.c, n: was.n, a: was.a } : null, s = stamp();
        this.ents.set(k, { s, j: v && JSON.stringify(v) }); ops.push([k, s, v]);
      }
      this.base = out; return ops;
    }

    // Takes in changes from storage or another device. Returns the keys that changed.
    take(ops) {
      const keys = new Set();
      for (const op of ops) {
        if (!Array.isArray(op) || typeof op[0] !== 'string' || !/^[a-z]:/.test(op[0]) || !STAMP.test(op[1])) continue;
        const [k, s, v] = op; this.clock.see(s);
        const cur = this.ents.get(k); if (cur && cur.s >= s) continue;
        this.ents.set(k, { s, j: v === null || v === undefined ? null : JSON.stringify(v) }); keys.add(k);
      }
      return keys;
    }

    // Puts changed items into the page's data. Call commit() first when the
    // page may hold edits, and place() before anything else can change it.
    //   need: { holder(ref) -> file stand-in, payload(ref) -> stored text or undefined }
    place(keys, need) {
      const { S, mkey } = this.app, SET = this.app.SET(), OWN = this.app.OWN(), val = (k) => { const e = this.ents.get(k); return e && e.j ? JSON.parse(e.j) : null; };
      // When a client or project changes, what is inside it is placed again:
      // it may have arrived earlier, or outlived a "Clear everything".
      const all = new Set(keys); for (const k of this.waiting) all.add(k);
      if (all.size < this.ents.size) {
        const cs = new Set(), ps = new Set(); for (const k of keys) if (k[0] === 'c') cs.add(k.slice(2)); else if (k[0] === 'p') ps.add(k.slice(2));
        if (cs.size) for (const [k, e] of this.ents) if (k[0] === 'p' && e.j && cs.has(JSON.parse(e.j).c)) { all.add(k); ps.add(k.slice(2)); }
        if (ps.size) for (const [k, e] of this.ents) if (e.j && 'maln'.includes(k[0]) && ps.has(k.slice(2, k.indexOf(':', 2)))) all.add(k);
      }
      const by = {}; for (const k of all) (by[kindOfKey(k)] ??= []).push(k);
      const cutKey = (k) => { const a = k.indexOf(':'), b = k.indexOf(':', a + 1); return [k.slice(a + 1, b), k.slice(b + 1)]; };
      const client = (id, revive) => {
        let c = S.clients.find((x) => x.id === id); if (c) return c;
        const v = val('c:' + id); if (!v || (v.x && !revive)) return null;
        c = { id, name: v.n, created: new Date(v.a), projects: [] }; S.clients.push(c); S.clients.sort((a, b) => a.created - b.created); return c;
      };
      const project = (id, revive) => {
        for (const c of S.clients) { const p = c.projects.find((x) => x.id === id); if (p) return p; }
        const v = val('p:' + id); if (!v || (v.x && !revive)) return null;
        const c = client(v.c, revive || !v.x); if (!c) return null;
        const p = { id, name: v.n, created: new Date(v.a) }; c.projects.push(p); c.projects.sort((a, b) => a.created - b.created);
        S.store[id] ??= { msgs: new Map(), atts: new Map(), links: [], notes: [] }; return p;
      };
      const drop = (id) => { for (const c of S.clients) c.projects = c.projects.filter((p) => p.id !== id); delete S.store[id]; };
      for (const k of by.c || []) { const id = k.slice(2), v = val(k); if (!v || v.x) { for (const p of (S.clients.find((x) => x.id === id) || { projects: [] }).projects) delete S.store[p.id]; S.clients = S.clients.filter((x) => x.id !== id); } else { const c = client(id); if (c) c.name = v.n; } }
      for (const k of by.p || []) { const id = k.slice(2), v = val(k); if (!v || v.x) drop(id); else { const p = project(id); if (p) p.name = v.n; } }

      // Work that arrives for a project someone cleared brings the project back.
      const store = (pid, alive) => { if (alive) project(pid, true); return S.store[pid]; };
      const touched = new Set();
      for (const k of by.a || []) {
        const [pid, ak] = cutKey(k), v = val(k), st = store(pid, !!v); if (!st) continue; touched.add(pid);
        let a = [...st.atts.values()].find((x) => x._k === ak);
        if (!v) { if (a) st.atts.delete(a.name); continue; }
        if (!a) { a = { _k: ak, n0: v.n, name: v.n }; if (st.atts.has(a.name)) a.name = '\n' + ak; st.atts.set(a.name, a); } // settleNames gives it a proper name
        a.kind = v.k; a.ts = new Date(v.t); a.sender = v.f; a.caption = v.c; a.src = v.s;
        a.gone = !v.r && !!v.g; if (!v.r) a.blob = null; else if (!a.blob || this.refOf(a.blob)?.h !== v.r.h) a.blob = need.holder(v.r);
      }
      for (const k of by.m || []) {
        const [pid, mk] = cutKey(k), v = val(k), st = store(pid, !!v); if (!st) continue; touched.add(pid);
        if (!v) { st.msgs.delete(mk); continue; }
        const m = { ...msgIn(v), _k: mk, me: !!v.me }; if (v.k) m._ak = v.k; st.msgs.set(mk, m);
      }
      for (const pid of touched) if (S.store[pid]) settleNames(S.store[pid]);
      for (const k of by.l || []) {
        const [pid, lk] = cutKey(k), v = val(k), st = store(pid, !!v); if (!st) continue; touched.add(pid);
        const i = st.links.findIndex((x) => id2(x.url) === lk); if (!v) { if (i >= 0) st.links.splice(i, 1); continue; }
        const l = { url: v.u, ts: new Date(v.t), sender: v.f, context: v.c, src: v.s }; if (i >= 0) st.links[i] = l; else st.links.push(l);
      }
      for (const k of by.n || []) {
        const [pid, nk] = cutKey(k), v = val(k), st = store(pid, !!v); if (!st) continue; touched.add(pid);
        const i = st.notes.findIndex((x) => x._k === nk); if (!v) { if (i >= 0) st.notes.splice(i, 1); continue; }
        if (i < 0) st.notes.push({ ts: new Date(v.t), text: v.x, _k: nk });
      }
      for (const pid of touched) { const st = S.store[pid]; if (!st) continue; st.msgs = new Map([...st.msgs].sort((a, b) => a[1].ts - b[1].ts)); st.links.sort((a, b) => a.ts - b.ts); st.notes.sort((a, b) => a.ts - b.ts); }

      for (const k of by.s || []) { const f = k.slice(2), v = val(k); if (SHARED.includes(f) && v !== null) SET[f] = v; }
      for (const k of by.r || []) { const n = k.slice(2), v = val(k); if (v) SET.rules[n] = { client: v.c, project: v.p }; else delete SET.rules[n]; }
      for (const [x, f] of [['w', 'who'], ['x', 'whoIn']]) for (const k of by[x] || []) { const n = k.slice(2), v = val(k); SET[f] ??= {}; if (v === null) delete SET[f][n]; else SET[f][n] = v; }
      for (const k of by.d || []) {
        const x = k[2], n = k.slice(4), v = val(k), D = SET.dc;
        if (DCMAP[x]) { D[DCMAP[x]] ??= {}; if (v === null) delete D[DCMAP[x]][n]; else D[DCMAP[x]][n] = v; }
        else if (DCSET[x]) { const a = D[DCSET[x]] ??= [], i = a.indexOf(n); if (v === null) { if (i >= 0) a.splice(i, 1); } else if (i < 0) a.push(n); }
        else if (x === '1' && DCONE.includes(n) && v !== null) D[n] = v;
      }
      for (const k of by.h || []) { const n = k.slice(2); SET.arch ??= {}; if (val(k)) SET.arch[n] = 1; else delete SET.arch[n]; }
      for (const k of by.o || []) { const n = k.slice(2), v = val(k); if (v) OWN[n] = v; else delete OWN[n]; }

      const items = new Set(by.i || []); for (const k of by.j || []) items.add('i:' + cutKey(k)[0]);
      for (const k of items) this.placeItem(k, val, need, mkey);
      if (items.size) S.inbox.sort((a, b) => b.at - a.at);
      const f = this.flatten(); for (const k of f.held) if (this.base.has(k)) f.out.set(k, this.base.get(k));
      this.base = f.out;
      return this.adopt();
    }
    placeItem(key, val, need, mkey) {
      const { S } = this.app, id = key.slice(2), v = val(key); let it = S.inbox.find((x) => x.id === id); this.waiting.delete(key);
      if (!v) { if (it) S.inbox = S.inbox.filter((x) => x !== it); return; }
      if (v.done) { if (!it) S.inbox.push(it = { id, kind: v.k, name: v.n }); it.at = v.a; it.done = v.done; it.me = v.me || []; return; }
      const chat = v.k === 'chat' || v.k === 'copied', stored = v.pay ? need.payload(v.pay) : null;
      if (v.pay && stored === undefined) { this.waiting.add(key); return; } // its content is still on the way
      const fresh = !it; if (fresh) it = { id };
      Object.assign(it, { kind: v.k, name: v.n, at: v.a, client: v.cl, project: v.pr, newClient: v.nc, newProject: v.np, done: undefined, au: v.au, sug: undefined });
      if (chat) {
        const extra = []; for (const [k, e] of this.ents) if (k.startsWith(`j:${id}:`) && e.j) extra.push(msgIn(JSON.parse(e.j)));
        const have = new Set(), msgs = []; for (const m of [...(it.p && (!v.pay || it._pay?.h === v.pay.h) ? it.p.msgs : stored.map(msgIn)), ...extra]) { const k = mkey(m); if (m.pasted && have.has(k)) continue; have.add(k); msgs.push(m); }
        msgs.sort((a, b) => a.ts - b.ts);
        const f = v.fmt || [];
        it.p = { format: f[0], order: f[1], copied: !!f[2], warn: Array(f[3] || 0).fill('a line with a date that could not be read'), msgs, people: [...new Set(msgs.filter((m) => !m.system && m.sender).map((m) => m.sender))] };
        it._pay = v.pay; it.me = v.me || []; if (v.k === 'chat') it.fname = v.fn; it.media ??= new Map(); for (const [n, r] of v.md || []) if (!it.media.get(n)) it.media.set(n, need.holder(r)); it.gone = v.gn || []; for (const n of it.gone) it.media.delete(n);
      } else if (v.k === 'file') { it.blob ??= need.holder(v.r); it.size = v.z; it.fkind = v.fk; it.caption = v.cp; }
      else if (v.k === 'link') { it.url = v.u; it.note = v.nt; }
      else { it.text = v.pay ? stored : v.x; if (v.pay) it._pay = v.pay; }
      if (fresh) S.inbox.push(it);
    }
    // Messages pasted into an inbox chat on one device while another device was
    // filing that chat: they join the project instead of being left behind.
    adopt() {
      const { S } = this.app, late = new Map();
      for (const [k, e] of this.ents) {
        if (k[0] !== 'j' || !e.j) continue;
        const b = k.indexOf(':', 2), it = S.inbox.find((x) => x.id === k.slice(2, b)), pid = it && it.done && it.done.pid, st = pid && S.store[pid], mk = k.slice(b + 1);
        if (st && !st.msgs.has(mk)) { if (!late.has(pid)) late.set(pid, { pid, me: it.me || [], msgs: [] }); late.get(pid).msgs.push(msgIn(JSON.parse(e.j))); }
      }
      return [...late.values()];
    }
    // How often each file is used by what is in the vault.
    uses() {
      const n = new Map(), add = (r) => { if (r && typeof r.h === 'string') { const x = n.get(r.h); if (x) x.n++; else n.set(r.h, { ref: r, n: 1 }); } };
      for (const [k, e] of this.ents) { if (!e.j || (k[0] !== 'a' && k[0] !== 'i')) continue; const v = JSON.parse(e.j); add(v.r); add(v.pay); for (const m of v.md || []) add(m[1]); }
      return n;
    }
    all() { return [...this.ents].map(([k, e]) => [k, e.s, e.j ? JSON.parse(e.j) : null]); }
    get empty() { return !this.app.S.clients.length && !this.app.S.inbox.length; }
  }

  g.CVState = { Ledger, Clock, SHARED, id2, msgOut, msgIn };
})(globalThis);
