// A pretend device for the tests: the page's own data code and the real vault
// code, on an in-memory store, talking to the real service code.
import { readFileSync } from 'node:fs';
import { scryptSync } from 'node:crypto';
import { makeEnv } from '../../cloud/worker/test/helpers/env.js';
import { accounts as service } from '../../cloud/worker/src/accounts.js';

const root = new URL('../../', import.meta.url);
for (const f of ['core', 'state', 'store', 'sync', 'account', 'own', 'cloud', 'move', 'desk']) (0, eval)(readFileSync(new URL(`prototype/vault/${f}.js`, root), 'utf8'));
const { CVCore, CVStore, CVSync, CVAccount, CVDesk, CVOwn, CVCloud, CVMove } = globalThis;
const html = readFileSync(new URL('prototype/index.html', root), 'utf8');
const cut = (a, b) => { const i = html.indexOf(a), j = html.indexOf(b, i); if (i < 0 || j < 0) throw new Error('not found: ' + a); return html.slice(i, j); };
const code = [cut('/* ---------- helpers', '/* ---------- vault builder'), cut('/* ---------- vault builder', '/* ---------- markdown reading view'), cut('// web: what', 'function segHtml'), cut('function planPaste', 'function pastePreview'), cut("// The file's name, from the pattern", 'async function dcDownload'), cut('/* ---------- a quick draft', '// In a draft the marks'), cut('const LEAVE = {', 'function leave('), cut('function wfStore', 'const wfSig'), "const item = id => S.inbox.find(x => x.id === id);", 'return { S, vaultFiles, importFiles, DEF, DCDEF, newDc, mkey, addMsgs, fileItem, addChatItem, addTextItem, addLinkItem, addFileItem, parseChat, ensureClient, ensureProject, doPaste, setOwner, nameKey, meIn, knowMe, tapMe, myNames, setNames, pastMe, learnPast, aiExport, vaultSrc, buildAi, aiNameWith, soloText, restOf, setIn, setKind, setLink, linkState, linkHides, inRules, leaveHas, assignHtml: freshen, pickClient, clientOf, isGroup, freeClient, renameClient, renameProject, apartClients, cutTitle, autoOf, wfItem, wfSrc, aiNameOf, quickNew, quickRead, quickAdd, quickDraft, quickKeep, QD_ASK, getSET: () => SET, setSET: v => { SET = v; }, getOWN: () => OWN, setOWN: v => { OWN = v; } };'].join('\n');

// Tests that aren't about Argon2 use a quick stand-in; vault.test.mjs checks the real one on CI.
export const quickKdf = async (pw, salt, ops) => new Uint8Array(scryptSync(pw, salt, 32, { N: 256, r: 8, p: ops }));
export { CVCore, CVStore, CVSync, CVAccount, CVOwn, CVCloud, CVMove };

export class Cloud {
  constructor() { this.env = makeEnv(); this.now = Date.now(); this.log = []; this.offline = false; this.set('invite', 'AAAAA-BBBBB'); }
  set(k, v) { this.env.db.prepare('INSERT INTO config (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(k, v); }
  all(sql, ...a) { return this.env.db.prepare(sql).all(...a); }
  fetcher(ip) {
    return async (url, o) => {
      if (this.offline) throw new TypeError('no network');
      const body = typeof o.body === 'string' ? o.body : o.body ? new Uint8Array(o.body) : undefined;
      this.log.push({ url, method: o.method, headers: o.headers, body });
      return service(new Request(url, { method: o.method, headers: { ...o.headers, 'cf-connecting-ip': ip }, body, duplex: 'half' }), this.env, this.now);
    };
  }
}
// A stand-in for Android's or Windows' key store: tied to one device.
export function keyStore() {
  const xor = 0x5a; let live = true;
  return { available: async () => live, seal: async (u) => 'k1.' + CVCore.b64u(u.map((x) => x ^ xor)), open: async (s) => { if (!live || !s.startsWith('k1.')) throw new Error('gone'); return CVCore.unb64u(s.slice(3)).map((x) => x ^ xor); }, forget: async () => {}, lose() { live = false; } };
}

export class Device {
  constructor(cloud, { ip = '1.1.1.1', keys = keyStore(), kdf = quickKdf, disk = CVStore.memory(), name = 'Phone' } = {}) { Object.assign(this, { cloud, ip, keys, kdf, disk, name }); this.start(); }
  // like opening the app: memory is empty, only the disk is left
  start() {
    const stub = { documentElement: { dataset: {} } }, store = new Map(), P = this.P = new Function('document', 'localStorage', 'CVState', 'CVStore', 'toast', 'desk', 'WFST', 'render', code)(stub, { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) }, globalThis.CVState, CVStore, () => {}, { shelf: 1, touch() {} }, new Map(), () => {});
    this.api = CVSync.makeApi('https://cloud.test', this.cloud.fetcher(this.ip));
    this.acct = new CVAccount.Accounts({ api: this.api, stores: { open: this.disk.open, drop: this.disk.drop }, kdf: this.kdf, keys: this.keys, device: this.name });
    this.desk = new CVDesk.Desk({ S: P.S, SET: P.getSET, OWN: P.getOWN, DEF: P.DEF, DCDEF: P.DCDEF, mkey: P.mkey, late: (l) => { for (const { pid, me, msgs } of l) P.addMsgs(P.S.store[pid], msgs, me, new Map(), 'Pasted'); }, auto: P.autoOf, drawn: () => P.apartClients() });
    this.sync = null; this.out = [];
    return this;
  }
  get S() { return this.P.S; }
  clear() { const { P } = this; P.S.clients = []; P.S.store = {}; P.S.inbox = []; P.setSET({ ...P.DEF, rules: {}, who: {}, whoIn: {}, dc: P.newDc() }); P.setOWN({}); }
  async local() { await this.acct.boot(); await this.desk.open(await this.acct.local(), { old: true }); return this; }
  async use() {
    this.desk.close(); this.clear(); await this.desk.open(this.acct.shelf);
    this.sync = new CVSync.Sync({ api: this.api, shelf: this.acct.shelf, token: this.acct.token, host: { merge: (o) => this.desk.merge(o), files: () => this.desk.files(), wants: () => true, arrived: (r) => (this.desk.isPayload(r) ? this.desk.merge([]) : 0), settled: () => this.desk.fold(), signedOut: async (c) => { this.out.push(c); await this.acct.shutOut(c); } } });
    this.sync.kick = () => {}; return this;
  }
  async signUp(login, password = 'correct horse battery', extra = {}) { if (!this.acct.dev) await this.acct.boot(); if (this.desk.shelf) await this.desk.save(); const r = await this.acct.signUp({ login, password, code: 'aaaaa bbbbb', ...extra }); await this.use(); return r; }
  async signIn(login, password = 'correct horse battery', extra = {}) { if (!this.acct.dev) await this.acct.boot(); if (this.desk.shelf) await this.desk.save(); await this.acct.signIn({ login, password, ...extra }); return this.use(); }
  async reopen(how) { this.start(); await this.acct.boot(); if (how) { await how(this.acct); await this.use(); } return this; }
  // the vault in the person's own Cloudflare, on the same device beside the account
  async own(cf) { this.cf = cf; this.acct = new CVOwn.Own({ stores: { open: this.disk.open, drop: this.disk.drop }, kdf: this.kdf, keys: this.keys, device: this.name, send: cf.send }); await this.acct.boot(); return this; }
  async useOwn() {
    await this.use(); this.sync.api = this.acct.api; const mv = this.mv = new CVMove.Move({ own: this.acct, stores: { open: this.disk.open }, api: this.api });
    if (!(await mv.resume())) this.mv = null; this.hook(); return this;
  }
  hook() { const { sync } = this, fetch = this.acct.shelf.fetch; sync.host.source = (...a) => this.mv.source(...a); sync.host.settled = () => this.mv?.settled(this.desk, sync); this.acct.shelf.fetch = async (r) => { try { await fetch(r); } catch (e) { if (!this.mv) throw e; await this.mv.bring(r); } }; }
  // from the open old vault into the open or new one in the own cloud, as the page does it
  async moveInto(cf, open, extra = {}) {
    await this.desk.save(); const old = this.acct, src = old.rec ? { kind: 'acct', uid: old.rec.uid, vk: old.vk.slice(), token: old.token, ...extra } : { kind: 'local' };
    await this.own(cf); await open(this.acct); await this.use(); this.sync.api = this.acct.api;
    this.mv = new CVMove.Move({ own: this.acct, stores: { open: this.disk.open }, api: this.api }); await this.mv.attach(src); this.hook(); return this;
  }
  async go() { await this.desk.save(); await this.sync.run(); return this; }
  // what the person sees, in a form two devices can be compared by
  view() {
    const { S } = this, d = (x) => +x, f = (b) => (b ? b.size + b.type : null);
    return JSON.stringify({
      clients: S.clients.map((c) => [c.name, c.projects.map((p) => [p.name, [...S.store[p.id].msgs.values()].map((m) => [d(m.ts), m.sender, m.text, m.attach, m.me]).sort(), [...S.store[p.id].atts.values()].map((a) => [a.name, a.kind, f(a.blob), a.caption]).sort(), S.store[p.id].links.map((l) => l.url).sort(), S.store[p.id].notes.map((n) => n.text).sort()])]).sort(),
      inbox: S.inbox.map((i) => [i.id, i.kind, i.name, !!i.done, i.p && !i.done ? i.p.msgs.length : 0]).sort(), set: Object.fromEntries(['vault', 'me', 'rules', 'who', 'whoIn', 'dc'].map((k) => [k, k === 'who' ? Object.entries(this.P.getSET().who).sort() : this.P.getSET()[k]])), own: this.P.getOWN(),
    });
  }
}
export const CHAT = `18/12/2026, 9:41 pm - Ali Raza: Can we move the CAN connector? https://example.com/part
18/12/2026, 9:42 pm - Ali Raza: IMG-1.jpg (file attached)
Enclosure photo
18/12/2026, 9:50 pm - Me: Yes, tonight`;
// A chat as the app opens it, with the names it suggests …
export function openChat(dev, name, text = CHAT, media = [['IMG-1.jpg', new Blob([new Uint8Array(5000).fill(7)], { type: 'image/jpeg' })]]) {
  dev.P.addChatItem(`WhatsApp Chat with ${name}.txt`, dev.P.parseChat(text, 'dmy'), new Map(media), name); return dev.S.inbox[0];
}
// … and with names typed over them, for the tests that aren't about names.
export function importChat(dev, name = 'Acme Robotics', text, media) {
  const it = openChat(dev, name, text, media); if (it.client === '__new') { it.newClient = name; it.newProject = 'General'; } return it;
}
