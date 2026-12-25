// A pretend Cloudflare: the parts of its API that the app's setup uses, and the
// workers.dev address, running the real cloud/own/worker.js. Answers follow
// Cloudflare's API pages. A real account can still differ.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import own from '../../cloud/own/worker.js';
import { d1 } from '../../cloud/worker/test/helpers/env.js';

export const ACCOUNT = 'a'.repeat(32), KEY = 'Tk'.repeat(20);
export const code = readFileSync(new URL('../../cloud/own/worker.js', import.meta.url), 'utf8');
export const schema = readFileSync(new URL('../../cloud/own/schema.sql', import.meta.url), 'utf8');
const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const td = new TextDecoder(), te = new TextEncoder();

export class Cloudflare {
  constructor(o = {}) { Object.assign(this, { sub: '', accounts: [{ id: ACCOUNT, name: 'Someone' }], key: KEY, dbs: new Map(), kvs: new Map(), scripts: new Map(), log: [], fail: null, notReady: 2, n: 0, now: Date.now(), offline: false, kvFull: false }, o); }
  ok(result) { return [200, { success: true, errors: [], result }]; }
  no(status, c, message) { return [status, { success: false, errors: [{ code: c, message }], result: null }]; }
  send = async ({ method, url, key, type, body }) => {
    if (this.offline) throw Object.assign(new Error('offline'), { code: 'offline' });
    const u = new URL(url); this.log.push({ method, url, key, type, body: body ? Buffer.from(body).toString('latin1') : '' });
    if (u.host !== 'api.cloudflare.com') return this.visit(u, { method, key, body });
    const [status, j] = this.api(method, u, key, type, body); return { status, body: te.encode(JSON.stringify(j)) };
  };
  api(method, u, key, type, body) {
    const p = u.pathname.replace('/client/v4', ''), at = method + ' ' + p.replace(ACCOUNT, 'A'), json = () => JSON.parse(td.decode(body)); let m;
    if (key !== this.key) return this.no(401, 1000, 'Invalid API Token');
    const f = this.fail && this.fail(at); if (f) return this.no(...f);
    if (at === 'GET /user/tokens/verify') return this.ok({ id: 'x', status: 'active' });
    if (at === 'GET /accounts') return this.ok(this.accounts);
    if (!p.startsWith('/accounts/' + ACCOUNT + '/')) return this.no(403, 9109, 'Unauthorized to access requested resource');
    if (at === 'GET /accounts/A/d1/database') return this.ok([...this.dbs].map(([id, d]) => ({ uuid: id, name: d.name })).filter((d) => d.name.includes(u.searchParams.get('name') || '')));
    if (at === 'POST /accounts/A/d1/database') { const id = uuid(++this.n); this.dbs.set(id, { name: json().name, db: new DatabaseSync(':memory:') }); return this.ok({ uuid: id }); }
    if ((m = /^POST \/accounts\/A\/d1\/database\/([\w-]+)\/query$/.exec(at)) && this.dbs.has(m[1])) { const { db } = this.dbs.get(m[1]), { sql } = json(); if (/^\s*SELECT/.test(sql)) return this.ok([{ success: true, results: db.prepare(sql).all() }]); db.exec(sql); return this.ok([{ success: true, results: [] }]); }
    if ((m = /^DELETE \/accounts\/A\/d1\/database\/([\w-]+)$/.exec(at))) return this.dbs.delete(m[1]) ? this.ok(null) : this.no(404, 7404, 'not found');
    if (at === 'GET /accounts/A/storage/kv/namespaces') return this.ok([...this.kvs].map(([id, k]) => ({ id, title: k.title })));
    if (at === 'POST /accounts/A/storage/kv/namespaces') { const id = (++this.n + '').padStart(32, 'b'); this.kvs.set(id, { title: json().title, map: new Map() }); return this.ok({ id }); }
    if ((m = /^DELETE \/accounts\/A\/storage\/kv\/namespaces\/(\w+)$/.exec(at))) return this.kvs.delete(m[1]) ? this.ok(null) : this.no(404, 10013, 'not found');
    if (at === 'GET /accounts/A/workers/subdomain') return this.sub ? this.ok({ subdomain: this.sub }) : this.no(404, 10007, 'This account does not have a workers.dev subdomain');
    if (at === 'PUT /accounts/A/workers/subdomain') { this.sub = json().subdomain; return this.ok({ subdomain: this.sub }); }
    if ((m = /^PUT \/accounts\/A\/workers\/scripts\/([\w-]+)$/.exec(at))) {
      const b = /boundary=(.+)$/.exec(type)[1], parts = td.decode(body).split('--' + b).slice(1, -1).map((x) => { const i = x.indexOf('\r\n\r\n'); return { head: x.slice(0, i), text: x.slice(i + 4, -2) }; });
      const meta = JSON.parse(parts.find((x) => /name="metadata"/.test(x.head)).text), main = parts.find((x) => x.head.includes(`name="${meta.main_module}"`));
      if (!/application\/javascript\+module/.test(main.head) || main.text !== code) return this.no(400, 10021, 'bad module');
      this.scripts.set(m[1], { meta, on: false, asked: 0 }); return this.ok({ id: m[1] });
    }
    if ((m = /^POST \/accounts\/A\/workers\/scripts\/([\w-]+)\/subdomain$/.exec(at))) { this.scripts.get(m[1]).on = json().enabled; return this.ok({ enabled: true }); }
    if ((m = /^DELETE \/accounts\/A\/workers\/scripts\/([\w-]+)$/.exec(at))) return this.scripts.delete(m[1]) ? this.ok(null) : this.no(404, 10007, 'not found');
    return this.no(404, 7003, 'Could not route to ' + p);
  }
  async visit(u, { method, key, body }) {
    const [name, sub] = u.host.split('.'), s = this.scripts.get(name);
    if (sub !== this.sub || !s || !s.on) return { status: 404, body: te.encode('There is nothing here yet') };
    if (s.asked++ < this.notReady) { if (s.asked === 1) throw Object.assign(new Error('offline'), { code: 'offline' }); return { status: 404, body: te.encode('There is nothing here yet') }; }
    const by = (n) => s.meta.bindings.find((b) => b.name === n), kv = this.kvs.get(by('FILES').namespace_id).map;
    const env = { DB: d1(this.dbs.get(by('DB').id).db), SETUP: by('SETUP').text, FILES: { put: async (k, v) => { if (this.kvFull) throw new Error('KV put() limit exceeded for the day.'); kv.set(k, new Uint8Array(v)); }, get: async (k) => { const v = kv.get(k); return v ? v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength) : null; } } };
    const r = await own.fetch(new Request(u, { method, headers: key ? { authorization: 'Bearer ' + key } : {}, body: body || undefined }), env, { testNow: this.now });
    return { status: r.status, body: new Uint8Array(await r.arrayBuffer()) };
  }
}
