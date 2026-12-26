// Client Vault accounts and encrypted sync (everything under /v1/).
//
// What this service knows: the login name, when devices connect, and how much
// is stored. What it never gets: the password, the vault key, or any readable
// chat, name or file name. Devices encrypt first (prototype/vault/core.js).
//
// Signing up needs an invite code. The first owner signs up with a one-time
// owner code that the publisher makes on their own computer (docs/RELEASING.md), so
// nobody can become the owner just by being first. The owner then sees and
// changes the invite code and the limits inside the app.

const MIN = 60e3, HOUR = 60 * MIN, DAY = 24 * HOUR;
const SESSION_LIFE = 60 * DAY;
const MAX_DEVICES = 10;
export const PART_MAX = 4 * 1024 * 1024 + 64;     // one encrypted piece of a file
const PARTS_MAX = 400;
const BODY_MAX = 1_400_000;                        // one change (a D1 row holds 2 MB)
const NOTES_USER = 40 * 1024 * 1024, NOTES_ALL = 400 * 1024 * 1024; // the free D1 plan stops at 500 MB
// R2 counts uploads too: a million a month are free, so everyone together stops well before.
const UPLOADS_DAY = 4000, UPLOADS_MONTH = 800_000;
// A group of friends on Cloudflare's free plan: R2 gives 10 GB before it costs
// anything, so all files together stop at 9 GB (app builds need the rest).
export const DEFAULTS = { signups: 'on', need_invite: 'on', cap_mb: '1024', max_users: '15', total_mb: '9216' };

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, PUT, DELETE, OPTIONS',
  'access-control-allow-headers': 'authorization, content-type',
  'access-control-max-age': '86400',
};
class Stop extends Error { constructor(status, code, extra) { super(code); this.status = status; this.code = code; this.extra = extra; } }
const reply = (body, status = 200, more = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...CORS, ...more } });

const enc = new TextEncoder();
const b64u = (u8) => btoa(String.fromCharCode(...u8)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const random = (n) => crypto.getRandomValues(new Uint8Array(n));
const sha = async (s) => b64u(new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(s))));
async function mac(key, s) {
  const k = await crypto.subtle.importKey('raw', enc.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode(s)));
}
// Compares two hashes without leaking where they differ.
function same(a, b) { if (a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; }
const ALPHA = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export const newCode = () => { const r = [...random(10)].map((x) => ALPHA[x & 31]).join(''); return r.slice(0, 5) + '-' + r.slice(5); };
const cleanCode = (s) => { const c = String(s || '').toUpperCase().replace(/[^0-9A-Z]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1'); return c.length === 10 ? c.slice(0, 5) + '-' + c.slice(5) : ''; };

/* ---------- checking what devices send ---------- */
const B64 = /^[A-Za-z0-9_-]+$/;
const text = (v, min, max, re) => { if (typeof v !== 'string' || v.length < min || v.length > max || (re && !re.test(v))) throw new Stop(400, 'bad_request'); return v; };
export function normLogin(v) {
  const s = String(v ?? '').normalize('NFKC').trim().toLowerCase();
  if (s.includes('@') ? s.length <= 254 && /^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/.test(s) : /^[a-z0-9][a-z0-9._-]{2,31}$/.test(s)) return s;
  return '';
}
const login = (v) => { const s = normLogin(v); if (!s) throw new Stop(400, 'bad_login'); return s; };
const key43 = (v) => text(v, 43, 43, B64);            // 32 bytes
const wrap = (v) => text(v, 60, 200, B64);
const kdf = (v) => { if (!v || v.alg !== 'argon2id13' || !Number.isInteger(v.ops) || !Number.isInteger(v.mem) || v.ops < 3 || v.ops > 20 || v.mem < 65536 || v.mem > 1048576) throw new Stop(400, 'bad_request'); return JSON.stringify({ alg: v.alg, ops: v.ops, mem: v.mem }); };
const device = (v) => String(v || 'Device').replace(/[\u0000-\u001f<>]/g, '').slice(0, 40) || 'Device';
async function body(request, max = 20_000) {
  if (+(request.headers.get('content-length') || 0) > max) throw new Stop(413, 'too_big');
  const t = await request.text(); if (t.length > max) throw new Stop(413, 'too_big');
  try { const j = JSON.parse(t); if (j && typeof j === 'object') return j; } catch (e) { /* below */ }
  throw new Stop(400, 'bad_request');
}

/* ---------- settings ---------- */
async function config(env) {
  const { results } = await env.DB.prepare('SELECT key, value FROM config').all();
  const c = { ...DEFAULTS }; for (const r of results) c[r.key] = r.value;
  if (!c.pepper) {
    await env.DB.prepare("INSERT OR IGNORE INTO config (key, value) VALUES ('pepper', ?1)").bind(b64u(random(32))).run();
    c.pepper = (await env.DB.prepare("SELECT value FROM config WHERE key = 'pepper'").first()).value;
  }
  return c;
}
const setConfig = (env, k, v) => env.DB.prepare('INSERT INTO config (key, value) VALUES (?1, ?2) ON CONFLICT (key) DO UPDATE SET value = ?2').bind(k, v);

/* ---------- limits ---------- */
// Counts first and answers after, so many tries at once can't slip through.
async function hit(env, k, max, span, now) {
  const r = await env.DB.prepare(`INSERT INTO attempts (k, n, until) VALUES (?1, 1, ?2)
    ON CONFLICT (k) DO UPDATE SET n = CASE WHEN until <= ?3 THEN 1 ELSE n + 1 END, until = CASE WHEN until <= ?3 THEN ?2 ELSE until END
    RETURNING n, until`).bind(k, now + span, now).first();
  if (r.n > max) throw new Stop(429, 'slow_down', { retry: Math.max(1, Math.ceil((r.until - now) / 1000)) });
}
const who = async (c, request) => b64u(await mac(c.pepper, 'ip|' + (request.headers.get('cf-connecting-ip') || 'none'))).slice(0, 22);
async function guardSignIn(env, c, request, name, now) {
  const ip = await who(c, request), id = b64u(await mac(c.pepper, 'login|' + name)).slice(0, 22), mine = `in:${id}:${ip}`;
  await hit(env, `ip:${ip}`, 40, 15 * MIN, now);
  await hit(env, mine, 8, 15 * MIN, now);
  await hit(env, `in:${id}`, 60, 15 * MIN, now);
  return () => env.DB.prepare('DELETE FROM attempts WHERE k = ?1').bind(mine).run();
}

/* ---------- sessions ---------- */
const proofHash = (uid, proof) => sha(`cv-proof|${uid}|${proof}`);
async function newSession(env, uid, name, now) {
  const token = b64u(random(32)), id = b64u(random(12));
  await env.DB.batch([
    env.DB.prepare('DELETE FROM sessions WHERE uid = ?1 AND (expires < ?2 OR (revoked IS NOT NULL AND seen < ?3))').bind(uid, now, now - 90 * DAY),
    env.DB.prepare('INSERT INTO sessions (id, token_hash, uid, device, created, seen, expires) VALUES (?1, ?2, ?3, ?4, ?5, ?5, ?6)').bind(id, await sha(token), uid, name, now, now + SESSION_LIFE),
    env.DB.prepare(`UPDATE sessions SET revoked = 'removed' WHERE uid = ?1 AND revoked IS NULL AND id NOT IN (SELECT id FROM sessions WHERE uid = ?1 AND revoked IS NULL ORDER BY seen DESC, created DESC LIMIT ${MAX_DEVICES})`).bind(uid),
  ]);
  return { token, session: id };
}
async function signedIn(env, request, now) {
  const m = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(request.headers.get('authorization') || '');
  if (!m) throw new Stop(401, 'signed_out');
  const s = await env.DB.prepare('SELECT s.id, s.uid, s.seen, s.expires, s.revoked, u.login, u.owner, u.used, u.notes, u.auth_hash FROM sessions s LEFT JOIN users u ON u.uid = s.uid WHERE s.token_hash = ?1').bind(await sha(m[1])).first();
  if (!s) throw new Stop(401, 'signed_out');
  if (s.revoked) throw new Stop(401, s.revoked);
  if (!s.login) throw new Stop(401, 'signed_out');
  if (s.expires <= now) throw new Stop(401, 'expired');
  if (now - s.seen > HOUR) await env.DB.prepare('UPDATE sessions SET seen = ?1, expires = ?2 WHERE id = ?3').bind(now, now + SESSION_LIFE, s.id).run();
  return s;
}
async function provePassword(env, s, proof, now) {
  await hit(env, `pw:${s.uid}`, 8, 15 * MIN, now);
  if (!same(await proofHash(s.uid, key43(proof)), s.auth_hash)) throw new Stop(403, 'wrong_password');
  await env.DB.prepare('DELETE FROM attempts WHERE k = ?1').bind(`pw:${s.uid}`).run();
}

/* ---------- signing up and in ---------- */
async function signUp(env, request, now) {
  const b = await body(request), c = await config(env), ip = await who(c, request);
  await hit(env, `up:${ip}`, 10, HOUR, now);
  await hit(env, 'up:all', 100, HOUR, now);
  const code = cleanCode(b.code), isOwner = !!code && !!c.owner_code && same(code, c.owner_code);
  if (!isOwner) {
    if (c.signups !== 'on') throw new Stop(403, 'signups_off');
    // Checked before the name, so a stranger can't use sign-up to find out who has an account.
    if (c.need_invite !== 'off' && !(code && c.invite && same(code, c.invite))) throw new Stop(403, 'bad_invite');
  }
  const name = login(b.login), uid = text(b.uid, 22, 22, B64), salt = text(b.salt, 22, 22, B64), k = kdf(b.kdf);
  const row = [uid, name, salt, k, await proofHash(uid, key43(b.auth)), wrap(b.wrap), await proofHash(uid, key43(b.recAuth)), wrap(b.recWrap), isOwner ? 1 : 0, now];
  const cols = 'INSERT OR IGNORE INTO users (uid, login, salt, kdf, auth_hash, wrap, rec_hash, rec_wrap, owner, created) SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10 WHERE ';
  let made;
  if (isOwner) {
    // One transaction: the owner code works once.
    const r = await env.DB.batch([
      env.DB.prepare(cols + "EXISTS (SELECT 1 FROM config WHERE key = 'owner_code' AND value = ?11)").bind(...row, code),
      env.DB.prepare("DELETE FROM config WHERE key = 'owner_code' AND EXISTS (SELECT 1 FROM users WHERE uid = ?1 AND owner = 1)").bind(uid),
      env.DB.prepare("INSERT OR IGNORE INTO config (key, value) VALUES ('invite', ?1)").bind(newCode()),
    ]);
    made = r[0].meta.changes === 1;
  } else {
    if ((await env.DB.prepare('SELECT COUNT(*) AS n FROM users').first()).n >= +c.max_users) throw new Stop(403, 'full');
    made = (await env.DB.prepare(cols + '(SELECT COUNT(*) FROM users) < ?11').bind(...row, +c.max_users).run()).meta.changes === 1;
  }
  if (!made) throw new Stop(409, 'taken');
  return reply({ uid, owner: isOwner, ...(await newSession(env, uid, device(b.device), now)) }, 201);
}
async function preLogin(env, request, now) {
  const b = await body(request), c = await config(env), name = login(b.login);
  await hit(env, `pre:${await who(c, request)}`, 80, 15 * MIN, now);
  const u = await env.DB.prepare('SELECT salt, kdf FROM users WHERE login = ?1').bind(name).first();
  // An unknown name gets a steady made-up answer, so this doesn't tell who has an account.
  if (!u) return reply({ salt: b64u((await mac(c.pepper, 'salt|' + name)).slice(0, 16)), kdf: { alg: 'argon2id13', ops: 3, mem: 65536 } });
  return reply({ salt: u.salt, kdf: JSON.parse(u.kdf) });
}
async function signIn(env, request, now) {
  const b = await body(request), c = await config(env), name = login(b.login), proof = key43(b.auth);
  const ok = await guardSignIn(env, c, request, name, now);
  const u = await env.DB.prepare('SELECT uid, auth_hash, wrap, salt, kdf, owner FROM users WHERE login = ?1').bind(name).first();
  if (!same(await proofHash(u ? u.uid : 'nobody', proof), u ? u.auth_hash : 'x'.repeat(43)) || !u) throw new Stop(401, 'wrong_login');
  await ok();
  return reply({ uid: u.uid, wrap: u.wrap, salt: u.salt, kdf: JSON.parse(u.kdf), owner: !!u.owner, ...(await newSession(env, u.uid, device(b.device), now)) });
}
// Forgot the password: the recovery key opens the vault key on the device, and
// a new password is set in a second step that proves the recovery key again.
async function recoveryUser(env, request, b, now) {
  const c = await config(env), name = login(b.login), proof = key43(b.recAuth);
  const ok = await guardSignIn(env, c, request, name, now);
  const u = await env.DB.prepare('SELECT uid, rec_hash, rec_wrap, owner FROM users WHERE login = ?1').bind(name).first();
  if (!same(await proofHash(u ? u.uid : 'nobody', proof), u ? u.rec_hash : 'x'.repeat(43)) || !u) throw new Stop(401, 'wrong_recovery');
  await ok(); return u;
}
async function recoverOpen(env, request, now) {
  const u = await recoveryUser(env, request, await body(request), now);
  return reply({ uid: u.uid, recWrap: u.rec_wrap });
}
const REVOKE = (env, uid, why, keep = '') => env.DB.prepare('UPDATE sessions SET revoked = ?2 WHERE uid = ?1 AND revoked IS NULL AND id <> ?3').bind(uid, why, keep);
async function recoverFinish(env, request, now) {
  const b = await body(request), u = await recoveryUser(env, request, b, now), n = b.next || {};
  await env.DB.batch([
    env.DB.prepare('UPDATE users SET salt = ?2, kdf = ?3, auth_hash = ?4, wrap = ?5, rec_hash = ?6, rec_wrap = ?7 WHERE uid = ?1')
      .bind(u.uid, text(n.salt, 22, 22, B64), kdf(n.kdf), await proofHash(u.uid, key43(n.auth)), wrap(n.wrap), await proofHash(u.uid, key43(n.recAuth)), wrap(n.recWrap)),
    REVOKE(env, u.uid, 'password_changed'),
  ]);
  return reply({ uid: u.uid, owner: !!u.owner, ...(await newSession(env, u.uid, device(b.device), now)) });
}

/* ---------- the signed-in account ---------- */
async function me(env, s, now) {
  const c = await config(env);
  const { results } = await env.DB.prepare('SELECT id, device, created, seen FROM sessions WHERE uid = ?1 AND revoked IS NULL AND expires > ?2 ORDER BY seen DESC').bind(s.uid, now).all();
  return reply({ login: s.login, owner: !!s.owner, used: s.used, cap: +c.cap_mb * 1048576, devices: results.map((d) => ({ ...d, current: d.id === s.id })) });
}
async function changePassword(env, request, s, now) {
  const b = await body(request);
  await provePassword(env, s, b.auth, now);
  const n = b.next || {};
  await env.DB.batch([
    env.DB.prepare('UPDATE users SET salt = ?2, kdf = ?3, auth_hash = ?4, wrap = ?5 WHERE uid = ?1').bind(s.uid, text(n.salt, 22, 22, B64), kdf(n.kdf), await proofHash(s.uid, key43(n.auth)), wrap(n.wrap)),
    REVOKE(env, s.uid, 'password_changed', s.id),
  ]);
  return reply({ ok: true });
}
async function changeRecovery(env, request, s, now) {
  const b = await body(request);
  await provePassword(env, s, b.auth, now);
  await env.DB.prepare('UPDATE users SET rec_hash = ?2, rec_wrap = ?3 WHERE uid = ?1').bind(s.uid, await proofHash(s.uid, key43(b.recAuth)), wrap(b.recWrap)).run();
  return reply({ ok: true });
}
async function deleteAccount(env, request, s, now) {
  const b = await body(request);
  await provePassword(env, s, b.auth, now);
  // Other devices stop first, so nothing new arrives while files are removed.
  await REVOKE(env, s.uid, 'deleted', s.id).run();
  for (let round = 0; round < 15; round++) {
    const l = await env.VAULT.list({ prefix: s.uid + '/', limit: 1000 });
    if (l.objects.length) await env.VAULT.delete(l.objects.map((o) => o.key));
    if (!l.truncated) {
      // The other devices' closed sessions stay a while, so those devices learn why.
      await env.DB.batch([...['changes', 'blobs', 'users'].map((t) => env.DB.prepare(`DELETE FROM ${t} WHERE uid = ?1`).bind(s.uid)), env.DB.prepare("DELETE FROM sessions WHERE uid = ?1 AND (revoked IS NULL OR revoked <> 'deleted')").bind(s.uid)]);
      return reply({ ok: true });
    }
  }
  return reply({ ok: false, more: true }, 202);
}

/* ---------- the owner's settings ---------- */
async function ownerView(env) {
  const c = await config(env);
  const { results } = await env.DB.prepare('SELECT login, moved, owner, created, used FROM users ORDER BY created').all();
  return reply({ invite: c.invite || '', signups: c.signups === 'on', needInvite: c.need_invite !== 'off', capMb: +c.cap_mb, maxUsers: +c.max_users, totalMb: +c.total_mb, people: results.map((p) => ({ ...p, owner: !!p.owner, moved: !!p.moved })) });
}
async function ownerSet(env, request) {
  const b = await body(request), set = [];
  const num = (v, lo, hi) => { if (!Number.isInteger(v) || v < lo || v > hi) throw new Stop(400, 'bad_request'); return String(v); };
  if ('signups' in b) set.push(['signups', b.signups === true ? 'on' : 'off']);
  if ('needInvite' in b) set.push(['need_invite', b.needInvite === false ? 'off' : 'on']);
  if ('capMb' in b) set.push(['cap_mb', num(b.capMb, 50, 9000)]);
  if ('maxUsers' in b) set.push(['max_users', num(b.maxUsers, 1, 100)]);
  if (b.newInvite === true) set.push(['invite', newCode()]);
  if (set.length) await env.DB.batch(set.map(([k, v]) => setConfig(env, k, v)));
  return ownerView(env);
}

// "Get test versions" on the owner's devices. The key only lets the update
// check offer test builds. It opens nothing in anyone's account or vault.
async function ownerTest(env) {
  await env.DB.prepare("INSERT OR IGNORE INTO config (key, value) VALUES ('test_key', ?1)").bind(b64u(random(32))).run();
  return reply({ key: (await env.DB.prepare("SELECT value FROM config WHERE key = 'test_key'").first()).value });
}
export async function wantsTests(env, request) {
  const k = request.headers.get('x-cv-test') || '';
  if (!/^[A-Za-z0-9_-]{43}$/.test(k)) return false;
  const row = await env.DB.prepare("SELECT value FROM config WHERE key = 'test_key'").first();
  return !!row && same(k, row.value);
}

/* ---------- changes ---------- */
async function pull(env, url, s) {
  const since = Math.max(0, parseInt(url.searchParams.get('since') || '0', 10) || 0);
  const { results } = await env.DB.prepare('SELECT seq, size FROM changes WHERE uid = ?1 AND seq > ?2 ORDER BY seq LIMIT 200').bind(s.uid, since).all();
  let sum = 0, last = since, n = 0;
  for (const r of results) { if (n && sum + r.size > 1_000_000) break; sum += r.size; last = r.seq; n++; }
  if (!n) return reply({ changes: [], next: since, more: false });
  const got = await env.DB.prepare('SELECT seq, id, body FROM changes WHERE uid = ?1 AND seq > ?2 AND seq <= ?3 ORDER BY seq').bind(s.uid, since, last).all();
  return reply({ changes: got.results, next: last, more: n < results.length || results.length === 200 });
}
async function push(env, request, s) {
  const b = await body(request, 4_500_000);
  if (!Array.isArray(b.changes) || !b.changes.length || b.changes.length > 50) throw new Stop(400, 'bad_request');
  const list = b.changes.map((c) => ({ id: text(c && c.id, 22, 22, B64), body: text(c.body, 20, BODY_MAX, B64) }));
  const size = list.reduce((n, c) => n + c.body.length, 0);
  const all = await env.DB.prepare('SELECT SUM(notes) AS n FROM users').first();
  if (s.notes + size > NOTES_USER || (all.n || 0) + size > NOTES_ALL) throw new Stop(507, 'full_notes');
  const r = await env.DB.batch(list.map((c) => env.DB.prepare('INSERT INTO changes (uid, id, body, size) VALUES (?1, ?2, ?3, ?4) ON CONFLICT (uid, id) DO NOTHING').bind(s.uid, c.id, c.body, c.body.length)));
  const added = r.reduce((n, x, i) => n + (x.meta.changes ? list[i].body.length : 0), 0);
  if (added) await env.DB.prepare('UPDATE users SET notes = notes + ?2 WHERE uid = ?1').bind(s.uid, added).run();
  return reply({ ok: true });
}

/* ---------- files ---------- */
const BID = /^[A-Za-z0-9_-]{43}$/;
async function checkBlobs(env, request, s) {
  const b = await body(request);
  if (!Array.isArray(b.ids) || b.ids.length > 90) throw new Stop(400, 'bad_request');
  const ids = b.ids.map((x) => text(x, 43, 43, BID)); if (!ids.length) return reply({ have: {} });
  const { results } = await env.DB.prepare(`SELECT bid, n, COUNT(*) AS c FROM blobs WHERE uid = ?1 AND bid IN (${ids.map((_, i) => '?' + (i + 2)).join(',')}) GROUP BY bid`).bind(s.uid, ...ids).all();
  return reply({ have: Object.fromEntries(results.filter((r) => r.c === r.n).map((r) => [r.bid, r.n])) });
}
async function putPart(env, request, url, s, bid, i, now) {
  const n = parseInt(url.searchParams.get('n'), 10);
  if (!(n >= 1 && n <= PARTS_MAX && i < n)) throw new Stop(400, 'bad_request');
  if (+(request.headers.get('content-length') || 0) > PART_MAX) throw new Stop(413, 'too_big');
  // Pieces never change once stored: the name comes from the content.
  if (await env.DB.prepare('SELECT 1 AS x FROM blobs WHERE uid = ?1 AND bid = ?2 AND i = ?3').bind(s.uid, bid, i).first()) return reply({ ok: true });
  await hit(env, `day:${s.uid}`, UPLOADS_DAY, DAY, now);
  await hit(env, 'month:all', UPLOADS_MONTH, 30 * DAY, now);
  const data = await request.arrayBuffer(), size = data.byteLength;
  if (size < 28) throw new Stop(400, 'bad_request');
  if (size > PART_MAX) throw new Stop(413, 'too_big');
  const c = await config(env), cap = +c.cap_mb * 1048576, total = +c.total_mb * 1048576;
  const all = await env.DB.prepare('SELECT SUM(used) AS n FROM users').first();
  if (s.used + size > cap) throw new Stop(507, 'full_account');
  if ((all.n || 0) + size > total) throw new Stop(507, 'full_total');
  const key = `${s.uid}/${bid}/${i}`;
  await env.VAULT.put(key, data);
  // The limits are checked again as the piece is booked, for uploads that run side by side.
  const r = await env.DB.prepare('INSERT OR IGNORE INTO blobs (uid, bid, i, n, size) SELECT ?1, ?2, ?3, ?4, ?5 WHERE (SELECT used FROM users WHERE uid = ?1) + ?5 <= ?6 AND (SELECT SUM(used) FROM users) + ?5 <= ?7').bind(s.uid, bid, i, n, size, cap, total).run();
  if (!r.meta.changes) {
    if (await env.DB.prepare('SELECT 1 AS x FROM blobs WHERE uid = ?1 AND bid = ?2 AND i = ?3').bind(s.uid, bid, i).first()) return reply({ ok: true });
    await env.VAULT.delete(key); throw new Stop(507, 'full_account');
  }
  await env.DB.prepare('UPDATE users SET used = used + ?2 WHERE uid = ?1').bind(s.uid, size).run();
  return reply({ ok: true }, 201);
}
// Files that nothing in the vault uses any more (cloud/own/worker.js does the same).
async function dropBlobs(env, request, s) {
  const b = await body(request);
  if (!Array.isArray(b.ids) || !b.ids.length || b.ids.length > 40) throw new Stop(400, 'bad_request');
  const ids = JSON.stringify(b.ids.map((x) => text(x, 43, 43, BID)));
  const { results } = await env.DB.prepare('DELETE FROM blobs WHERE uid = ?1 AND (bid, i) IN (SELECT bid, i FROM blobs WHERE uid = ?1 AND bid IN (SELECT value FROM json_each(?2)) ORDER BY bid, i LIMIT 400) RETURNING bid, i, size').bind(s.uid, ids).all();
  if (!results.length) return reply({ more: false });
  await env.DB.prepare('UPDATE users SET used = MAX(0, used - ?2) WHERE uid = ?1').bind(s.uid, results.reduce((n, r) => n + r.size, 0)).run();
  await env.VAULT.delete(results.map((r) => `${s.uid}/${r.bid}/${r.i}`));
  return reply({ more: results.length === 400 });
}
async function listBlobs(env, url, s) {
  const { results } = await env.DB.prepare('SELECT bid, SUM(size) AS n FROM blobs WHERE uid = ?1 AND bid > ?2 GROUP BY bid ORDER BY bid LIMIT 2000').bind(s.uid, (url.searchParams.get('after') || '').slice(0, 43)).all();
  return reply({ files: results.map((r) => [r.bid, r.n]), next: results.length === 2000 ? results[1999].bid : '' });
}
async function getPart(env, s, bid, i) {
  const o = await env.VAULT.get(`${s.uid}/${bid}/${i}`);
  if (!o) throw new Stop(404, 'not_found');
  return new Response(o.body, { headers: { 'content-type': 'application/octet-stream', 'content-length': String(o.size), 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...CORS } });
}

/* ---------- routes ---------- */
export async function accounts(request, env, now = Date.now()) {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  try {
    const url = new URL(request.url), p = url.pathname.split('/').filter(Boolean).slice(1), at = request.method + ' ' + p[0] + (p[1] && p[0] !== 'blobs' && p[0] !== 'sessions' ? '/' + p[1] : '');
    if (Math.random() < 0.02) await env.DB.batch([env.DB.prepare('DELETE FROM attempts WHERE until < ?1').bind(now), env.DB.prepare('DELETE FROM sessions WHERE revoked IS NOT NULL AND seen < ?1').bind(now - 90 * DAY)]);
    switch (at) {
      case 'POST signup': return await signUp(env, request, now);
      case 'POST prelogin': return await preLogin(env, request, now);
      case 'POST login': return await signIn(env, request, now);
      case 'POST recover': return await recoverOpen(env, request, now);
      case 'POST recover/finish': return await recoverFinish(env, request, now);
    }
    // Everything below needs a session, and every query below uses its user id.
    const s = await signedIn(env, request, now);
    switch (at) {
      case 'GET me': return await me(env, s, now);
      case 'POST logout': await env.DB.prepare('DELETE FROM sessions WHERE id = ?1').bind(s.id).run(); return reply({ ok: true });
      case 'POST moved': await env.DB.prepare('UPDATE users SET moved = ?1 WHERE uid = ?2 AND moved IS NULL').bind(now, s.uid).run(); return reply({ ok: true });
      case 'POST password': return await changePassword(env, request, s, now);
      case 'POST recovery': return await changeRecovery(env, request, s, now);
      case 'POST delete': return await deleteAccount(env, request, s, now);
      case 'GET changes': return await pull(env, url, s);
      case 'POST changes': return await push(env, request, s);
      case 'GET owner': if (!s.owner) throw new Stop(403, 'not_owner'); return await ownerView(env);
      case 'POST owner': if (!s.owner) throw new Stop(403, 'not_owner'); return await ownerSet(env, request);
      case 'POST owner/test': if (!s.owner) throw new Stop(403, 'not_owner'); return await ownerTest(env);
      case 'DELETE sessions': {
        const r = await env.DB.prepare("UPDATE sessions SET revoked = 'removed' WHERE id = ?1 AND uid = ?2 AND revoked IS NULL").bind(text(p[1], 16, 16, B64), s.uid).run();
        if (!r.meta.changes) throw new Stop(404, 'not_found');
        return reply({ ok: true });
      }
    }
    if (p[0] === 'blobs' && p[1] === 'check' && request.method === 'POST') return await checkBlobs(env, request, s);
    if (p[0] === 'blobs' && p[1] === 'drop' && p.length === 2 && request.method === 'POST') return await dropBlobs(env, request, s);
    if (p[0] === 'blobs' && p.length === 1 && request.method === 'GET') return await listBlobs(env, url, s);
    if (p[0] === 'blobs' && p.length === 3 && BID.test(p[1]) && /^\d{1,3}$/.test(p[2])) {
      if (request.method === 'PUT') return await putPart(env, request, url, s, p[1], +p[2], now);
      if (request.method === 'GET') return await getPart(env, s, p[1], +p[2]);
    }
    throw new Stop(404, 'not_found');
  } catch (e) {
    if (e instanceof Stop) return reply({ error: e.code, ...e.extra }, e.status, e.extra?.retry ? { 'retry-after': String(e.extra.retry) } : {});
    console.error('accounts:', e && e.message); // never the request, which could name someone
    return reply({ error: 'server' }, 500);
  }
}
