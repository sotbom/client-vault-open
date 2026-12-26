// The sync service in a person's own Cloudflare account, for one vault. The app
// installs it there itself (prototype/vault/cloud.js), so this file has to stand
// on its own. It speaks the same language as cloud/worker/src/accounts.js, so
// the app's sync code (prototype/vault/sync.js) works with either.
//
// It needs no R2 and no card: changes are in D1, pieces of files in KV. A person
// who turns on R2 gets a second store for files, BIG. New pieces then go there,
// and what is in KV stays there and is still read. All of them hold only what
// the devices locked first. There is no sign-up and no password:
//  - the app that installs it brings a one-time setup pass (SETUP holds its
//    fingerprint), which works only while there is no vault here yet;
//  - every device has its own long random pass, kept here as a fingerprint;
//  - the recovery key lets in a new device, and is never sent, only a proof;
//  - so does a code that a device in the vault made: once within ten minutes,
//    or, for a vault that moved here, on the person's other devices.
// Without one of those, every request gets the same 401.
const PART_MAX = 4 * 1024 * 1024 + 64, BODY_MAX = 1_400_000, MAX_DEVICES = 10, HOUR = 3600e3, VERSION = 5;
// The free plan: 1 GB in KV and 1000 writes a day, 500 MB in one D1 database.
// Stopping a little earlier leaves room for what Cloudflare counts differently.
const FILES_MAX = 950 * 1e6, NOTES_MAX = 400 * 1e6, DAY_MAX = 950;
// With R2, 10 GB and a million writes a month are free for the whole account.
// CAP is what was left for this vault when it was switched on, less the 1 GB
// that stays unused: 9 GB at most. The person can choose another limit, kept in
// settings as bytes from the end of the free part: -1 GB is where it starts, 0
// or above only by their own choice, and 'none' never stops.
const BIG_MAX = 9e9, SPARE = 1e9, LIMIT_MAX = 1e13, NO_LIMIT = 1e15, BIG_DAY = 20_000;
const free = (env) => Math.min(BIG_MAX, Math.max(FILES_MAX, parseInt(env.CAP, 10) || 0)) + SPARE;
const chosen = (d) => (d.lim === 'none' ? 'none' : d.lim == null ? -SPARE : +d.lim);
const room = (env, d) => (!env.BIG ? FILES_MAX : d.lim === 'none' ? NO_LIMIT : free(env) + chosen(d));

class Stop extends Error { constructor(status, code, extra) { super(code); this.status = status; this.code = code; this.extra = extra; } }
const HEAD = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };
const reply = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...HEAD, 'content-type': 'application/json; charset=utf-8' } });
const enc = new TextEncoder(), B64 = /^[A-Za-z0-9_-]+$/;
const b64u = (u8) => btoa(String.fromCharCode(...u8)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const random = (n) => b64u(crypto.getRandomValues(new Uint8Array(n)));
const sha = async (s) => b64u(new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(s))));
const same = (a, b) => { if (!a || !b || a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; };
const text = (v, min, max) => { if (typeof v !== 'string' || v.length < min || v.length > max || !B64.test(v)) throw new Stop(400, 'bad_request'); return v; };
const name = (v) => String(v || 'Device').replace(/[\u0000-\u001f<>]/g, '').slice(0, 40) || 'Device';
const proof = (uid, p) => sha(`cv-proof|${uid}|${p}`);
async function json(request, max = 20_000) {
  const t = await request.text(); if (t.length > max) throw new Stop(413, 'too_big');
  try { const j = JSON.parse(t); if (j && typeof j === 'object') return j; } catch (e) { /* below */ }
  throw new Stop(400, 'bad_request');
}

async function addDevice(env, label, now) {
  const token = random(32), id = random(12);
  await env.DB.batch([
    env.DB.prepare('INSERT INTO devices (id, token_hash, device, created, seen) VALUES (?1, ?2, ?3, ?4, ?4)').bind(id, await sha(token), name(label), now),
    env.DB.prepare(`UPDATE devices SET revoked = 'removed' WHERE revoked IS NULL AND id NOT IN (SELECT id FROM devices WHERE revoked IS NULL ORDER BY seen DESC, created DESC LIMIT ${MAX_DEVICES})`),
  ]);
  return { token, session: id };
}

/* ---------- a new vault, and a new device ---------- */
async function setup(env, request, pass, now) {
  if (!same(await sha(pass), env.SETUP)) throw new Stop(401, 'signed_out');
  const b = await json(request), uid = text(b.uid, 22, 22);
  const r = await env.DB.prepare('INSERT INTO vault (one, uid, rec_hash, rec_wrap, created) VALUES (1, ?1, ?2, ?3, ?4) ON CONFLICT DO NOTHING').bind(uid, await proof(uid, text(b.recAuth, 43, 43)), text(b.recWrap, 60, 200), now).run();
  if (!r.meta.changes) throw new Stop(409, 'taken');
  return reply({ uid, ...(await addDevice(env, b.device, now)) }, 201);
}
async function recover(env, request, now) {
  const b = await json(request), given = text(b.recAuth, 43, 43);
  const v = await env.DB.prepare('SELECT uid, rec_hash, rec_wrap FROM vault').first();
  if (!v || !same(await proof(v.uid, given), v.rec_hash)) throw new Stop(401, 'wrong_recovery');
  return reply({ uid: v.uid, recWrap: v.rec_wrap, ...(await addDevice(env, b.device, now)) });
}
// A code is kept as a fingerprint, beside the vault key locked with that code.
const CODES = { device: { uses: 1, ms: 10 * 60e3 }, move: { uses: 10, ms: 180 * 24 * HOUR } };
async function invite(env, request, now) {
  const b = await json(request), k = CODES[b.kind]; if (!k) throw new Stop(400, 'bad_request');
  await env.DB.batch([
    env.DB.prepare('DELETE FROM invites WHERE expires < ?1 OR kind = ?2').bind(now, b.kind),
    env.DB.prepare('INSERT INTO invites (hash, kind, box, uses, expires) VALUES (?1, ?2, ?3, ?4, ?5)').bind(await sha('cv-code|' + text(b.proof, 43, 43)), b.kind, text(b.box, 60, 200), k.uses, now + k.ms),
  ]);
  return reply({ ok: true, expires: now + k.ms }, 201);
}
async function join(env, request, now) {
  const b = await json(request), hash = await sha('cv-code|' + text(b.proof, 43, 43));
  // Counted and read in one step, so a code can't be used twice at the same moment.
  const i = await env.DB.prepare('UPDATE invites SET uses = uses - 1 WHERE hash = ?1 AND uses > 0 AND expires >= ?2 RETURNING box').bind(hash, now).first();
  if (!i) throw new Stop(401, 'wrong_code');
  const v = await env.DB.prepare('SELECT uid, rec_wrap FROM vault').first(); if (!v) throw new Stop(401, 'wrong_code');
  return reply({ uid: v.uid, box: i.box, recWrap: v.rec_wrap, ...(await addDevice(env, b.device, now)) });
}
async function known(env, pass, now) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(pass)) throw new Stop(401, 'signed_out');
  const d = await env.DB.prepare("SELECT d.id, d.seen, d.revoked, v.uid, v.used, v.notes, v.day, v.day_n, (SELECT value FROM settings WHERE name = 'limit') AS lim FROM devices d JOIN vault v WHERE d.token_hash = ?1").bind(await sha(pass)).first();
  if (!d) throw new Stop(401, 'signed_out');
  if (d.revoked) throw new Stop(401, d.revoked);
  if (now - d.seen > HOUR) await env.DB.prepare('UPDATE devices SET seen = ?1 WHERE id = ?2').bind(now, d.id).run();
  return d;
}
async function me(env, d) {
  const { results } = await env.DB.prepare('SELECT id, device, created, seen FROM devices WHERE revoked IS NULL ORDER BY seen DESC').all();
  return reply({ owner: false, used: d.used, cap: room(env, d), big: !!env.BIG, ...(env.BIG ? { free: free(env), limit: chosen(d) } : {}), devices: results.map((x) => ({ ...x, current: x.id === d.id })) });
}

// Where to stop. It never deletes anything: with more stored than the limit,
// only new files wait.
async function limit(env, request, d) {
  const { limit: l } = await json(request); if (!env.BIG) throw new Stop(409, 'small');
  if (l !== 'none' && !(Number.isInteger(l) && l >= -SPARE && l <= LIMIT_MAX)) throw new Stop(400, 'bad_request');
  await env.DB.prepare("INSERT INTO settings (name, value) VALUES ('limit', ?1) ON CONFLICT (name) DO UPDATE SET value = ?1").bind(String(l)).run();
  return me(env, { ...d, lim: String(l) });
}

/* ---------- changes ---------- */
async function pull(env, url) {
  const since = Math.max(0, parseInt(url.searchParams.get('since') || '0', 10) || 0);
  // As many as fit in about a megabyte, and always at least one.
  const { results } = await env.DB.prepare(`SELECT seq, id, body FROM changes WHERE seq IN (SELECT seq FROM (
    SELECT seq, SUM(size) OVER (ORDER BY seq) - size AS before FROM (SELECT seq, size FROM changes WHERE seq > ?1 ORDER BY seq LIMIT 200)) WHERE before < 1000000) ORDER BY seq`).bind(since).all();
  const next = results.length ? results[results.length - 1].seq : since;
  const more = results.length ? !!(await env.DB.prepare('SELECT 1 AS x FROM changes WHERE seq > ?1 LIMIT 1').bind(next).first()) : false;
  return reply({ changes: results, next, more });
}
async function push(env, request, d) {
  const b = await json(request, 4_500_000);
  if (!Array.isArray(b.changes) || !b.changes.length || b.changes.length > 50) throw new Stop(400, 'bad_request');
  const list = b.changes.map((c) => ({ id: text(c && c.id, 22, 22), body: text(c.body, 20, BODY_MAX) }));
  let part = [], n = 0, added = 0;
  if (d.notes + list.reduce((s, c) => s + c.body.length, 0) > NOTES_MAX) throw new Stop(507, 'full_notes');
  // One statement for many rows: the free plan allows few statements a request.
  const send = async () => { if (!part.length) return; const r = await env.DB.prepare("INSERT INTO changes (id, body, size) SELECT value ->> 'id', value ->> 'body', LENGTH(value ->> 'body') FROM json_each(?1) WHERE true ORDER BY key ON CONFLICT (id) DO NOTHING RETURNING size AS n").bind(JSON.stringify(part)).all(); added += r.results.reduce((s, x) => s + x.n, 0); part = []; n = 0; };
  for (const c of list) { if (n + c.body.length > 1_500_000) await send(); part.push(c); n += c.body.length; }
  await send();
  if (added) await env.DB.prepare('UPDATE vault SET notes = notes + ?1').bind(added).run();
  return reply({ ok: true });
}

/* ---------- files ---------- */
const BID = /^[A-Za-z0-9_-]{43}$/;
async function check(env, request) {
  const b = await json(request); if (!Array.isArray(b.ids) || b.ids.length > 90) throw new Stop(400, 'bad_request');
  const { results } = await env.DB.prepare('SELECT bid, n, COUNT(*) AS c FROM blobs WHERE bid IN (SELECT value FROM json_each(?1)) GROUP BY bid').bind(JSON.stringify(b.ids.map((x) => text(x, 43, 43)))).all();
  return reply({ have: Object.fromEntries(results.filter((r) => r.c === r.n).map((r) => [r.bid, r.n])) });
}
const tomorrow = (now) => Math.ceil((86400e3 - (now % 86400e3)) / 1000);
async function putPart(env, request, url, d, bid, i, now) {
  const n = parseInt(url.searchParams.get('n'), 10); if (!(n >= 1 && n <= 400 && i < n)) throw new Stop(400, 'bad_request');
  if (+(request.headers.get('content-length') || 0) > PART_MAX) throw new Stop(413, 'too_big');
  // Pieces never change once stored: the name comes from the content.
  if (await env.DB.prepare('SELECT 1 AS x FROM blobs WHERE bid = ?1 AND i = ?2').bind(bid, i).first()) return reply({ ok: true });
  const day = new Date(now).toISOString().slice(0, 10); if (d.day === day && d.day_n >= (env.BIG ? BIG_DAY : DAY_MAX)) throw new Stop(429, 'full_day', { retry: tomorrow(now) });
  const data = await request.arrayBuffer(), size = data.byteLength;
  if (size < 28) throw new Stop(400, 'bad_request'); if (size > PART_MAX) throw new Stop(413, 'too_big');
  if (d.used + size > room(env, d)) throw new Stop(507, 'full_account');
  if (env.BIG) { try { await env.BIG.put(`${bid}/${i}`, data); } catch (e) { console.error('client-vault: R2', e && e.message); throw new Stop(503, 'big_off'); } }
  // Cloudflare may stop before our own count does, for example when the account
  // uses KV for something else as well.
  else try { await env.FILES.put(`${bid}/${i}`, data); } catch (e) { throw /limit|429|exceed/i.test(String(e && e.message)) ? new Stop(429, 'full_day', { retry: tomorrow(now) }) : e; }
  const r = await env.DB.prepare('INSERT INTO blobs (bid, i, n, size) VALUES (?1, ?2, ?3, ?4) ON CONFLICT DO NOTHING').bind(bid, i, n, size).run();
  await env.DB.prepare('UPDATE vault SET used = used + ?1, day_n = CASE WHEN day = ?2 THEN day_n + 1 ELSE 1 END, day = ?2').bind(r.meta.changes ? size : 0, day).run();
  return reply({ ok: true }, 201);
}
// Files that nothing in the vault uses any more. Booked out first, so a file
// that is only half gone never counts as stored. A few steps at a time, because
// the free plan allows few in one request.
async function drop(env, request) {
  const b = await json(request); if (!Array.isArray(b.ids) || !b.ids.length || b.ids.length > 40) throw new Stop(400, 'bad_request');
  const ids = JSON.stringify(b.ids.map((x) => { if (!BID.test(String(x))) throw new Stop(400, 'bad_request'); return x; }));
  const { results } = await env.DB.prepare('DELETE FROM blobs WHERE (bid, i) IN (SELECT bid, i FROM blobs WHERE bid IN (SELECT value FROM json_each(?1)) ORDER BY bid, i LIMIT 40) RETURNING bid, i, size').bind(ids).all();
  if (!results.length) return reply({ more: false });
  await env.DB.prepare('UPDATE vault SET used = MAX(0, used - ?1)').bind(results.reduce((s, r) => s + r.size, 0)).run();
  const keys = results.map((r) => `${r.bid}/${r.i}`);
  // What Cloudflare won't let go of today stays there locked, and is replaced
  // if the same file ever comes back.
  try { if (env.BIG) await env.BIG.delete(keys); await Promise.all(keys.map((k) => env.FILES.delete(k))); } catch (e) { console.error('client-vault: delete', e && e.message); }
  return reply({ more: results.length === 40 });
}
async function list(env, url) {
  const { results } = await env.DB.prepare('SELECT bid, SUM(size) AS n FROM blobs WHERE bid > ?1 GROUP BY bid ORDER BY bid LIMIT 2000').bind((url.searchParams.get('after') || '').slice(0, 43)).all();
  return reply({ files: results.map((r) => [r.bid, r.n]), next: results.length === 2000 ? results[1999].bid : '' });
}
async function getPart(env, bid, i) {
  // Asked first, because KV remembers a miss for a minute.
  if (!(await env.DB.prepare('SELECT 1 AS x FROM blobs WHERE bid = ?1 AND i = ?2').bind(bid, i).first())) throw new Stop(404, 'not_found');
  const far = env.BIG ? await env.BIG.get(`${bid}/${i}`) : null;
  const data = far ? far.body : await env.FILES.get(`${bid}/${i}`, 'arrayBuffer'); if (!data) throw new Stop(404, 'not_found');
  return new Response(data, { headers: { ...HEAD, 'content-type': 'application/octet-stream' } });
}

// Only for deleting the whole cloud: Cloudflare keeps a store that isn't empty.
// WIPE is set by the app just before that, together with a new setup pass.
async function empty(env, pass) {
  if (!env.WIPE || !env.BIG || !same(await sha(pass), env.SETUP)) throw new Stop(401, 'signed_out');
  const l = await env.BIG.list({ limit: 1000 }); if (l.objects.length) await env.BIG.delete(l.objects.map((o) => o.key));
  return reply({ more: !!l.truncated });
}

// "Delete my data" everywhere, asked by a device in the vault. The text goes at
// once. Files go in rounds, because the free plan allows few steps a request.
// Every other device gets 'deleted' the next time it connects, and then clears
// itself. The recovery key and all codes stop working.
async function clear(env, request, d) {
  const b = await json(request);
  await env.DB.batch([
    env.DB.prepare("UPDATE devices SET revoked = 'deleted' WHERE revoked IS NULL AND id <> ?1").bind(d.id),
    env.DB.prepare('DELETE FROM invites'), env.DB.prepare('DELETE FROM changes'), env.DB.prepare('DELETE FROM settings'),
    env.DB.prepare("UPDATE vault SET rec_hash = '', rec_wrap = '', notes = 0"),
  ]);
  if (env.BIG) { const l = await env.BIG.list({ limit: 1000 }); if (l.objects.length) await env.BIG.delete(l.objects.map((o) => o.key)); if (l.truncated) return reply({ ok: false, next: '' }); }
  const l = await env.FILES.list({ limit: 40, ...(b.next ? { cursor: String(b.next).slice(0, 2000) } : {}) }); let left = false;
  // Cloudflare lets go of 1000 of these a day for free. What is left is locked, and its key is gone.
  try { await Promise.all(l.keys.map((k) => env.FILES.delete(k.name))); } catch (e) { left = true; }
  if (!left && !l.list_complete) return reply({ ok: false, next: l.cursor });
  await env.DB.batch([env.DB.prepare('DELETE FROM blobs'), env.DB.prepare('UPDATE vault SET used = 0')]);
  return reply({ ok: true, left });
}

async function handle(request, env, now = Date.now()) {
  try {
    const url = new URL(request.url), p = url.pathname.split('/').filter(Boolean), pass = (/^Bearer (\S+)$/.exec(request.headers.get('authorization') || '') || [])[1] || '';
    const at = p[0] === 'v1' ? `${request.method} ${p[1]}` : '';
    if (at === 'POST recover' && p.length === 2) return await recover(env, request, now);
    if (at === 'POST join' && p.length === 2) return await join(env, request, now);
    if (at === 'POST empty' && p.length === 2) return await empty(env, pass);
    if (at === 'POST setup') return await setup(env, request, pass, now);
    if (at === 'GET hello' && same(await sha(pass), env.SETUP)) return reply({ ok: true, app: 'client-vault', version: VERSION });
    const d = await known(env, pass, now);
    if (p[0] === 'v1' && p.length === 2) switch (at) {
      case 'GET hello': return reply({ ok: true, app: 'client-vault', version: VERSION });
      case 'POST invites': return await invite(env, request, now);
      case 'GET me': return await me(env, d);
      case 'POST limit': return await limit(env, request, d);
      case 'GET changes': return await pull(env, url);
      case 'POST changes': return await push(env, request, d);
      case 'POST delete': return await clear(env, request, d);
      case 'POST logout': await env.DB.prepare('DELETE FROM devices WHERE id = ?1').bind(d.id).run(); return reply({ ok: true });
      case 'POST recovery': { const b = await json(request); await env.DB.prepare('UPDATE vault SET rec_hash = ?1, rec_wrap = ?2').bind(await proof(d.uid, text(b.recAuth, 43, 43)), text(b.recWrap, 60, 200)).run(); return reply({ ok: true }); }
    }
    if (at === 'DELETE sessions' && p.length === 3) {
      const r = await env.DB.prepare("UPDATE devices SET revoked = 'removed' WHERE id = ?1 AND revoked IS NULL").bind(text(p[2], 16, 16)).run();
      if (!r.meta.changes) throw new Stop(404, 'not_found'); return reply({ ok: true });
    }
    if (at === 'POST blobs' && p[2] === 'check' && p.length === 3) return await check(env, request);
    if (at === 'POST blobs' && p[2] === 'drop' && p.length === 3) return await drop(env, request);
    if (at === 'GET blobs' && p.length === 2) return await list(env, url);
    if (p[1] === 'blobs' && p.length === 4 && BID.test(p[2]) && /^\d{1,3}$/.test(p[3])) {
      if (request.method === 'PUT') return await putPart(env, request, url, d, p[2], +p[3], now);
      if (request.method === 'GET') return await getPart(env, p[2], +p[3]);
    }
    throw new Stop(404, 'not_found');
  } catch (e) {
    if (e instanceof Stop) return reply({ error: e.code, ...e.extra }, e.status);
    console.error('client-vault:', e && e.message); // never the request
    return reply({ error: 'server' }, 500);
  }
}
// Tests bring their own clock. Nothing else is exported, so the file stays a plain Worker.
export default { fetch: (request, env, ctx) => handle(request, env, (ctx && ctx.testNow) || Date.now()) };
