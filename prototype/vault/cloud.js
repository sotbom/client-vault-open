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
  const keyPage = () => 'https://dash.cloudflare.com/profile/api-tokens?permissionGroupKeys=' + encodeURIComponent(JSON.stringify(NEED.map(([key, type]) => ({ key, type })))) + '&accountId=*&zoneId=all&name=' + encodeURIComponent('Client Vault');

  // What the clipboard holds may have spaces or a line break around the key.
  function cleanKey(s) { const t = String(s || '').trim(); return /^[A-Za-z0-9_-]{35,250}$/.test(t) ? t : ''; }

  const STEPS = [['key', 'Checking the key'], ['db', 'Creating the database'], ['files', 'Creating the file storage'], ['address', 'Getting a web address'], ['service', 'Installing the sync service'], ['wait', 'Opening the web address'], ['vault', 'Creating your vault']];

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
      this.account = null; this.made = {}; this.log = [];
    }
    async cf(method, path, json, raw) {
      const r = await this.send({ method, url: API + path, key: this.key, type: raw ? raw.type : json === undefined ? '' : 'application/json', body: raw ? raw.body : json === undefined ? null : te.encode(JSON.stringify(json)) });
      let j = {}; try { j = JSON.parse(td.decode(r.body)); } catch (e) { /* below */ }
      if (r.status >= 200 && r.status < 300 && j.success !== false) return j.result;
      const first = (j.errors || [])[0] || {}, says = String(first.message || '').slice(0, 200), n = +first.code || 0;
      const code = /verif/i.test(says) && /e-?mail/i.test(says) || n === 10034 ? 'cf_email' : r.status === 429 ? 'cf_busy' : r.status >= 500 ? 'cf_down' : r.status === 401 || r.status === 403 || n === 10000 || n === 9109 ? 'cf_refused' : 'cf_other';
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
        return list.map((a) => ({ id: a.id, name: a.name }));
      });
    }
    async use(account) { if (!/^[0-9a-f]{32}$/.test(account)) throw C.fail('cf_other'); this.account = account; }
    get at() { return '/accounts/' + this.account; }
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
        if (old && ((await sql('SELECT one FROM vault'))[0].results || []).length) { M.vault = true; this.address = await this.subdomain(); throw C.fail('cf_exists'); }
      });
      await this.step('files', async () => { M.files = (await this.findFiles() || await this.cf('POST', A + '/storage/kv/namespaces', { title: NAME })).id; });
      await this.step('address', async () => {
        const has = await this.subdomain(); M.fresh = M.fresh || !has;
        // A brand-new account has no name for its web addresses yet. Pick one that says nothing about the person.
        this.address = has || (await this.cf('PUT', A + '/workers/subdomain', { subdomain: 'vault-' + [...C.random(10)].map((x) => 'abcdefghjkmnpqrstuvwxyz23456789'[x % 31]).join('') })).subdomain;
        if (g.CVOwn.cleanAddress(this.address) !== this.address || !this.address) throw C.fail('cf_other');
      });
      this.pass = C.b64u(C.random(32));
      await this.step('service', async () => {
        const mark = C.b64u(new Uint8Array(await g.crypto.subtle.digest('SHA-256', te.encode(this.pass))));
        const meta = { main_module: 'worker.js', compatibility_date: '2025-06-01', bindings: [{ type: 'd1', name: 'DB', id: M.db }, { type: 'kv_namespace', name: 'FILES', namespace_id: M.files }, { type: 'plain_text', name: 'SETUP', text: mark }] };
        await this.cf('PUT', `${A}/workers/scripts/${NAME}`, undefined, form(meta, this.code)); M.service = true;
        await this.cf('POST', `${A}/workers/scripts/${NAME}/subdomain`, { enabled: true, previews_enabled: false });
      });
      // A new address took over three minutes in the first real test, so wait up to twelve.
      await this.step('wait', async () => {
        if (M.fresh) await this.wait(8000);
        const hello = async () => { const r = await this.send({ method: 'GET', url: g.CVOwn.urlOf(this.address) + '/v1/hello', key: this.pass, type: '', body: null }); let j = {}; try { j = JSON.parse(td.decode(r.body)); } catch (e) { /* not ours yet */ } if (r.status !== 200 || j.app !== 'client-vault') throw C.fail('own_other'); };
        // Twice in a row: a new address can answer from one place before another.
        await this.retry(async () => { await hello(); await hello(); }, 180, 4000, () => true).catch((e) => { throw Object.assign(e, { code: 'cf_slow' }); });
      });
      return { address: this.address, pass: this.pass };
    }
    // Takes away what the app made in this account, and nothing else.
    async remove(account) {
      if (account) await this.use(account); if (!this.account) return;
      const A = this.at, M = this.made, gone = (e) => { if (e.status !== 404) throw e; };
      await this.cf('DELETE', `${A}/workers/scripts/${NAME}?force=true`).catch(gone); M.service = false;
      const files = await this.findFiles(); if (files) await this.cf('DELETE', `${A}/storage/kv/namespaces/${files.id}`).catch(gone); M.files = '';
      const db = await this.findDb(); if (db) await this.cf('DELETE', `${A}/d1/database/${db.uuid}`).catch(gone); M.db = ''; M.vault = false;
    }
    // For the person to send back: what happened, without anything that points to them.
    report(extra) {
      const names = Object.fromEntries(STEPS), tidy = (s) => String(s || '').replace(/[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}/gi, '…').replace(/\S+@\S+/g, '…').replace(/https?:\/\/\S+/g, '…').split(this.key || '\0').join('…').split(this.address || '\0').join('…');
      return ['Client Vault: Cloudflare setup', ...(extra || []), ...this.log.map((l) => `${l.ok ? 'ok  ' : 'FAIL'} ${names[l.id]} (${(l.ms / 1000).toFixed(1)} s)` + (l.ok ? '' : ` ${[l.code, l.status, l.cf && 'cf ' + l.cf, tidy(l.says)].filter(Boolean).join(', ')}`)), ...(this.made.fresh ? ['This Cloudflare account had no web address before'] : [])].join('\n');
    }
  }
  g.CVCloud = { Setup, STEPS, keyPage, cleanKey, NAME };
})(typeof window !== 'undefined' ? window : globalThis);
