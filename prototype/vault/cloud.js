// Client Vault: setting up a person's own Cloudflare account from the app.
//
// The person makes one key on Cloudflare's page (which opens with everything
// filled in) and copies it. With that key this file creates a database, a file
// store and the sync service (cloud/own), and waits until its web address opens.
// Then the vault itself is made with the one-time setup pass (vault/own.js).
//
// The key is only handed to `send`, which the app limits to Cloudflare's
// address and the new service (src-tauri/src/cloud.rs). It is never saved,
// logged or put in an error.
(function (g) {
  'use strict';
  const C = g.CVCore, API = 'https://api.cloudflare.com/client/v4', NAME = g.CVOwn.WORKER;
  const te = new TextEncoder(), td = new TextDecoder();

  // Cloudflare's own page for making a key, with the permissions filled in.
  const NEED = [['workers_scripts', 'edit'], ['d1', 'edit'], ['workers_kv_storage', 'edit'], ['account_settings', 'read']];
  // The bigger storage (R2) is asked for only where it is used.
  const NEED_BIG = [...NEED, ['workers_r2', 'edit']], BIG_PAGE = 'https://dash.cloudflare.com/?to=/:account/r2/overview';
  // Only to look up whose account it is: this key can't change anything.
  const NEED_LOOK = [['account_settings', 'read'], ['workers_scripts', 'read']];
  // kind: 'big' with R2, 'look' to read only, or nothing
  const keyPage = (kind) => 'https://dash.cloudflare.com/profile/api-tokens?permissionGroupKeys=' + encodeURIComponent(JSON.stringify((kind === 'look' ? NEED_LOOK : kind === 'big' ? NEED_BIG : NEED).map(([key, type]) => ({ key, type })))) + '&accountId=*&zoneId=all&name=' + encodeURIComponent('Client Vault');

  // What the clipboard holds may have spaces or a line break around the key.
  function cleanKey(s) { const t = String(s || '').trim(); return /^[A-Za-z0-9_-]{35,250}$/.test(t) ? t : ''; }

  const STEPS = [['key', 'Checking the key'], ['db', 'Making a place for your chats'], ['files', 'Making a place for your files'], ['address', 'Getting a storage address'], ['service', 'Setting up your Cloud storage'], ['wait', 'Waiting for it to open'], ['vault', 'Locking it for you']];
  const BIG_STEPS = [['key', 'Checking the key'], ['r2', 'Looking for the bigger storage'], ['bucket', 'Making room for your files'], ['swap', 'Connecting it'], ['on', 'Switching over']];
  // Cloudflare gives 10 GB for free to a whole account. One stays unused, so that nothing is charged by accident.
  const BIG_MAX = 9e9, BIG_MIN = 2e9;
  // Dollars for one GB above that, each month, from 2027 (developers.cloudflare.com/r2/pricing, read 2026-12-26).
  const GB_PRICE = 0.0185;

  // One request body with two parts: the settings, then the code.
  function form(meta, code) {
    const b = 'cv' + C.b64u(C.random(18)), part = (name, extra, type, text) => `--${b}\r\nContent-Disposition: form-data; name="${name}"${extra}\r\nContent-Type: ${type}\r\n\r\n${text}\r\n`;
    return { type: 'multipart/form-data; boundary=' + b, body: te.encode(part('metadata', '', 'application/json', JSON.stringify(meta)) + part('worker.js', '; filename="worker.js"', 'application/javascript+module', code) + `--${b}--\r\n`) };
  }

  class Setup {
    // send({ method, url, key, type, body }) answers { status, body: Uint8Array }
    // code and schema are cloud/own/worker.js and cloud/own/schema.sql
    constructor({ key, send, code, schema, onStep, wait, now }) {
      Object.assign(this, { key, send, code, schema, onStep: onStep || (() => {}), wait: wait || ((ms) => new Promise((r) => setTimeout(r, ms))), now: now || (() => Date.now()) });
      this.account = null; this.names = {}; this.made = {}; this.log = [];
    }
    async cf(method, path, json, raw) {
      const r = await this.send({ method, url: API + path, key: this.key, type: raw ? raw.type : json === undefined ? '' : 'application/json', body: raw ? raw.body : json === undefined ? null : te.encode(JSON.stringify(json)) });
      let j = {}; try { j = JSON.parse(td.decode(r.body)); } catch (e) { /* below */ }
      if (r.status >= 200 && r.status < 300 && j.success !== false) return j.result;
      const first = (j.errors || [])[0] || {}, says = String(first.message || '').slice(0, 200), n = +first.code || 0;
      const code = /verif/i.test(says) && /e-?mail/i.test(says) || n === 10034 ? 'cf_email' : n === 10042 || /enable R2|not entitled/i.test(says) ? 'cf_r2_off' : r.status === 429 ? 'cf_busy' : r.status >= 500 ? 'cf_down' : r.status === 401 || r.status === 403 || n === 10000 || n === 9109 ? 'cf_refused' : 'cf_other';
      throw Object.assign(C.fail(code, code), { status: r.status, cf: n, says });
    }
    // Cloudflare can take a few seconds to know a new key or a new name.
    async retry(f, tries, pause, on) { for (let i = 1; ; i++) try { return await f(); } catch (e) { if (i >= tries || !on(e)) throw e; await this.wait(pause); } }
    async step(id, f) {
      const t = this.now(); this.onStep(id, 'run');
      try { const r = await f(); this.log.push({ id, ok: true, ms: this.now() - t }); this.onStep(id, 'ok'); return r; }
      catch (e) { this.log.push({ id, ok: false, ms: this.now() - t, code: e.code || 'error', status: e.status, cf: e.cf, says: e.says }); this.onStep(id, 'bad'); throw Object.assign(e, { step: id }); }
    }
    // The accounts the key can reach. Most people have one.
    accounts() {
      return this.step('key', async () => {
        const v = await this.retry(() => this.cf('GET', '/user/tokens/verify'), 3, 2000, (e) => e.code === 'cf_refused' || e.code === 'cf_other').catch((e) => { throw e.code === 'cf_refused' || e.code === 'cf_other' ? Object.assign(e, { code: 'cf_key' }) : e; });
        if (v.status !== 'active') throw C.fail('cf_key');
        const list = await this.cf('GET', '/accounts?per_page=50');
        if (!list.length) throw C.fail('cf_refused');
        for (const a of list) this.names[a.id] = String(a.name || '');
        return list.map((a) => ({ id: a.id, name: a.name }));
      });
    }
    async use(account) { if (!/^[0-9a-f]{32}$/.test(account)) throw C.fail('cf_other'); this.account = account; }
    get at() { return '/accounts/' + this.account; }
    // Whose Cloudflare account it is: { email, name, people }. The email only when
    // one person is in the account, because the key doesn't say which of several made it.
    async who() {
      const list = ((await this.cf('GET', this.at + '/members?status=accepted&per_page=50')) || []).filter((m) => !m.status || m.status === 'accepted');
      const mail = list.length === 1 ? String((list[0].user && list[0].user.email) || list[0].email || '').trim() : '';
      return { email: /^[^\s@]+@[^\s@]+$/.test(mail) && mail.length <= 254 ? mail : '', name: (this.names[this.account] || '').slice(0, 100), people: list.length };
    }
    async one(path, field) { return ((await this.cf('GET', this.at + path)) || []).find((x) => x[field] === NAME); }
    findDb() { return this.one(`/d1/database?name=${NAME}&per_page=100`, 'name'); }
    findFiles() { return this.one('/storage/kv/namespaces?per_page=100', 'title'); }
    async subdomain() { const r = await this.cf('GET', this.at + '/workers/subdomain').catch((e) => { if (e.code === 'cf_other') return null; throw e; }); return (r && r.subdomain) || ''; }

    // Everything up to an open web address. Safe to run again after it stopped.
    async run(account) {
      await this.use(account); const A = this.at, M = this.made;
      await this.step('db', async () => {
        const old = await this.findDb(); M.db = (old || await this.cf('POST', A + '/d1/database', { name: NAME })).uuid;
        const sql = (q) => this.cf('POST', `${A}/d1/database/${M.db}/query`, { sql: q }); await sql(this.schema);
        // Never set up over a vault that is already there.
        const there = old ? (await sql('SELECT one, rec_hash FROM vault'))[0].results || [] : [];
        // One that was emptied with Delete my data is only a shell. Its other devices still hear that.
        if (there.length && !there[0].rec_hash) await sql('DELETE FROM vault');
        else if (there.length) { M.vault = true; this.address = await this.subdomain(); throw C.fail('cf_exists'); }
      });
      await this.step('files', async () => { M.files = (await this.findFiles() || await this.cf('POST', A + '/storage/kv/namespaces', { title: NAME })).id; });
      await this.step('address', async () => {
        const has = await this.subdomain(); M.fresh = M.fresh || !has;
        // A brand-new account has no name for its web addresses yet. Pick one that says nothing about the person.
        this.address = has || (await this.cf('PUT', A + '/workers/subdomain', { subdomain: 'vault-' + [...C.random(10)].map((x) => 'abcdefghjkmnpqrstuvwxyz23456789'[x % 31]).join('') })).subdomain;
        if (g.CVOwn.cleanAddress(this.address) !== this.address || !this.address) throw C.fail('cf_other');
      });
      await this.step('service', async () => { await this.install(M.db, M.files); M.service = true; });
      // A new address took over three minutes in the first real test, so wait up to twelve.
      await this.step('wait', async () => {
        if (M.fresh) await this.wait(8000);
        const hello = async () => { const r = await this.send({ method: 'GET', url: g.CVOwn.urlOf(this.address) + '/v1/hello', key: this.pass, type: '', body: null }); let j = {}; try { j = JSON.parse(td.decode(r.body)); } catch (e) { /* not ours yet */ } if (r.status !== 200 || j.app !== 'client-vault') throw C.fail('own_other'); };
        // Twice in a row: a new address can answer from one place before another.
        await this.retry(async () => { await hello(); await hello(); }, 180, 4000, () => true).catch((e) => { throw Object.assign(e, { code: 'cf_slow' }); });
      });
      return { address: this.address, pass: this.pass };
    }
    // Puts the newest service into a cloud that is already in use. The vault, its
    // files, its address and its devices stay as they are.
    async update(account, address) {
      await this.use(account); const A = this.at;
      this.address = await this.subdomain(); if (this.address !== address) throw C.fail('cf_other_account');
      const db = await this.findDb(), files = await this.findFiles(); if (!db || !files) throw C.fail('cf_other_account');
      await this.cf('POST', `${A}/d1/database/${db.uuid}/query`, { sql: this.schema });
      const now = await this.bound(); await this.install(db.uuid, files.id, now.BIG ? { big: NAME, cap: now.CAP } : {});
    }
    // What the installed service is connected to, by name: { BIG: bucket, CAP: '9000000000' }
    async bound() {
      const r = await this.cf('GET', `${this.at}/workers/scripts/${NAME}/settings`).catch((e) => { if (e.status === 404) return null; throw e; });
      return Object.fromEntries(((r && r.bindings) || []).map((b) => [b.name, b.bucket_name || b.text || true]));
    }
    bucket() { return this.cf('GET', `${this.at}/r2/buckets/${NAME}`).catch((e) => { if (e.status === 404) return null; throw e; }); }
    // Connects a vault to the bigger storage. Files that are up already stay
    // where they are, and the service finds them in both places.
    async grow(account, address) {
      await this.use(account); const A = this.at; let db, files, cap, now;
      await this.step('r2', async () => {
        this.address = await this.subdomain(); if (this.address !== address) throw C.fail('cf_other_account');
        db = await this.findDb(); files = await this.findFiles(); if (!db || !files) throw C.fail('cf_other_account');
        now = await this.bound(); const has = await this.bucket();
        if (has && now.BIG) { cap = +now.CAP; return; }
        // The free part is for the whole account, so what else is in it counts.
        const m = await this.cf('GET', A + '/r2/metrics'), sum = (x) => (x ? (+x.payloadSize || 0) + (+x.metadataSize || 0) : 0);
        const other = [m && m.standard, m && m.infrequentAccess].reduce((n, x) => n + (x ? sum(x.published) + sum(x.uploaded) : 0), 0);
        cap = Math.floor(BIG_MAX - other); if (cap < BIG_MIN) throw C.fail('cf_r2_used');
      });
      await this.step('bucket', async () => { if (!(await this.bucket())) await this.cf('POST', A + '/r2/buckets', { name: NAME }); });
      await this.step('swap', async () => { await this.cf('POST', `${A}/d1/database/${db.uuid}/query`, { sql: this.schema }); await this.install(db.uuid, files.id, { big: NAME, cap }); });
      return cap;
    }
    // The one-time pass opens nothing once there is a vault, so each install may have a new one.
    // more: { big: bucket, cap: bytes, wipe }
    async install(db, files, more = {}) {
      this.pass = C.b64u(C.random(32)); const A = this.at, mark = C.b64u(new Uint8Array(await g.crypto.subtle.digest('SHA-256', te.encode(this.pass))));
      const meta = { main_module: 'worker.js', compatibility_date: '2025-06-01', bindings: [{ type: 'd1', name: 'DB', id: db }, { type: 'kv_namespace', name: 'FILES', namespace_id: files }, { type: 'plain_text', name: 'SETUP', text: mark }, ...(more.big ? [{ type: 'r2_bucket', name: 'BIG', bucket_name: more.big }, { type: 'plain_text', name: 'CAP', text: String(more.cap) }] : []), ...(more.wipe ? [{ type: 'plain_text', name: 'WIPE', text: '1' }] : [])] };
      await this.cf('PUT', `${A}/workers/scripts/${NAME}`, undefined, form(meta, this.code));
      await this.cf('POST', `${A}/workers/scripts/${NAME}/subdomain`, { enabled: true, previews_enabled: false });
    }
    // Takes away what the app made in this account, and nothing else.
    async remove(account) {
      if (account) await this.use(account); if (!this.account) return;
      const A = this.at, M = this.made, gone = (e) => { if (e.status !== 404) throw e; };
      const now = await this.bound(); let big = null;
      if (now.BIG) {
        // Asked before anything is deleted, so a key without this permission changes nothing.
        big = await this.bucket().catch((e) => { throw e.code === 'cf_refused' ? Object.assign(e, { code: 'cf_need_r2' }) : e; });
        if (big) await this.wipe();
      } else big = await this.bucket().catch(() => null); // left over from a removal that stopped halfway
      await this.cf('DELETE', `${A}/workers/scripts/${NAME}?force=true`).catch(gone); M.service = false;
      if (big) await this.cf('DELETE', `${A}/r2/buckets/${NAME}`).catch(gone);
      const files = await this.findFiles(); if (files) await this.cf('DELETE', `${A}/storage/kv/namespaces/${files.id}`).catch(gone); M.files = '';
      const db = await this.findDb(); if (db) await this.cf('DELETE', `${A}/d1/database/${db.uuid}`).catch(gone); M.db = ''; M.vault = false;
    }
    // Cloudflare deletes only an empty bucket, and the service can empty it fastest.
    async wipe() {
      const db = await this.findDb(), files = await this.findFiles(); if (!db || !files) return;
      this.address = await this.subdomain(); await this.install(db.uuid, files.id, { big: NAME, cap: BIG_MAX, wipe: true });
      const ask = async () => { const r = await this.send({ method: 'POST', url: g.CVOwn.urlOf(this.address) + '/v1/empty', key: this.pass, type: 'application/json', body: te.encode('{}') }); let j = {}; try { j = JSON.parse(td.decode(r.body)); } catch (e) { /* the old one answered */ } if (r.status !== 200 || typeof j.more !== 'boolean') throw C.fail('cf_slow'); return j.more; };
      while (await this.retry(ask, 60, 3000, () => true));
    }
    // For the person to send back: what happened, without anything that points to them.
    report(extra) {
      const names = Object.fromEntries([...STEPS, ...BIG_STEPS]), tidy = (s) => String(s || '').replace(/[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}/gi, '…').replace(/\S+@\S+/g, '…').replace(/https?:\/\/\S+/g, '…').split(this.key || '\0').join('…').split(this.address || '\0').join('…');
      return ['Client Vault: Cloudflare setup', ...(extra || []), ...this.log.map((l) => `${l.ok ? 'ok  ' : 'FAIL'} ${names[l.id]} (${(l.ms / 1000).toFixed(1)} s)` + (l.ok ? '' : ` ${[l.code, l.status, l.cf && 'cf ' + l.cf, tidy(l.says)].filter(Boolean).join(', ')}`)), ...(this.made.fresh ? ['This Cloudflare account had no web address before'] : [])].join('\n');
    }
  }
  g.CVCloud = { Setup, STEPS, BIG_STEPS, BIG_MAX, GB_PRICE, BIG_PAGE, keyPage, cleanKey, NAME };
})(typeof window !== 'undefined' ? window : globalThis);
