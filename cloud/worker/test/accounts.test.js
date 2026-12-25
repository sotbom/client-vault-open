// The accounts service on its own: who may sign up, limits, sessions, the owner.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import worker from '../src/index.js';
import { accounts, PART_MAX } from '../src/accounts.js';
import { makeEnv } from './helpers/env.js';

const b64 = (n) => randomBytes(n).toString('base64url');
const KDF = { alg: 'argon2id13', ops: 3, mem: 65536 };
function service() {
  const env = makeEnv(); let now = 1e12;
  const set = (k, v) => env.db.prepare('INSERT INTO config (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(k, v);
  set('invite', 'AAAAA-BBBBB');
  const call = async (method, path, body, { token, ip = '1.1.1.1', raw } = {}) => {
    const r = await accounts(new Request('https://x.test/v1/' + path, { method, headers: { 'cf-connecting-ip': ip, ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: raw ?? (body && JSON.stringify(body)) }), env, now);
    const j = r.headers.get('content-type')?.includes('json') ? await r.json() : {}; return { status: r.status, ...j, headers: r.headers };
  };
  const person = (login, x = {}) => ({ login, code: 'AAAAA-BBBBB', uid: b64(16), salt: b64(16), kdf: KDF, auth: b64(32), wrap: b64(60), recAuth: b64(32), recWrap: b64(60), device: 'Test', ...x });
  return { env, set, call, person, pass: (ms) => { now += ms; }, count: (t) => env.db.prepare('SELECT COUNT(*) AS n FROM ' + t).get().n };
}

test('signing up needs the invite code, and a stranger learns nothing about who has an account', async () => {
  const s = service(), sam = s.person('sam');
  assert.equal((await s.call('POST', 'signup', { ...sam, code: '' })).error, 'bad_invite');
  assert.equal((await s.call('POST', 'signup', { ...sam, code: 'AAAAA-BBBBC' })).error, 'bad_invite');
  assert.equal((await s.call('POST', 'signup', { ...sam, code: 'aaaaabbbbb' })).status, 201);
  assert.equal((await s.call('POST', 'signup', { ...s.person('SAM '), code: 'WRONG-WRONG' })).error, 'bad_invite');
  assert.equal((await s.call('POST', 'signup', s.person('SAM '))).error, 'taken');
  const known = await s.call('POST', 'prelogin', { login: 'sam' }), a = await s.call('POST', 'prelogin', { login: 'ghost' }), b = await s.call('POST', 'prelogin', { login: 'ghost' });
  assert.equal(known.salt, sam.salt); assert.equal(a.salt, b.salt); assert.equal(a.salt.length, known.salt.length); assert.deepEqual(a.kdf, known.kdf);
  const wrong = await s.call('POST', 'login', { login: 'sam', auth: b64(32) }), none = await s.call('POST', 'login', { login: 'ghost', auth: b64(32) });
  assert.deepEqual([wrong.status, wrong.error], [none.status, none.error]);
  s.set('invite', ''); s.env.db.exec("DELETE FROM config WHERE key = 'invite'"); assert.equal((await s.call('POST', 'signup', { ...s.person('kim'), code: '' })).error, 'bad_invite', 'no code set means nobody gets in');
});

test('only the one-time owner code makes an owner', async () => {
  const s = service(); s.env.db.exec("DELETE FROM config WHERE key = 'invite'"); s.set('owner_code', 'WNERW-NERWN'); s.set('signups', 'off');
  const first = await s.call('POST', 'signup', { ...s.person('early'), code: 'AAAAA-BBBBB' }); assert.equal(first.error, 'signups_off');
  const own = await s.call('POST', 'signup', { ...s.person('robin'), code: 'wnerw nerwn' }); assert.equal(own.status, 201); assert.equal(own.owner, true);
  s.set('signups', 'on'); assert.equal((await s.call('POST', 'signup', { ...s.person('second'), code: 'WNERW-NERWN' })).error, 'bad_invite');
  const o = await s.call('GET', 'owner', null, { token: own.token }); assert.match(o.invite, /^[0-9A-Z]{5}-[0-9A-Z]{5}$/);
  const kim = await s.call('POST', 'signup', { ...s.person('kim'), code: o.invite }); assert.equal(kim.owner, false);
  assert.equal((await s.call('GET', 'owner', null, { token: kim.token })).error, 'not_owner'); assert.equal((await s.call('POST', 'owner', { signups: false }, { token: kim.token })).error, 'not_owner');
  const n = await s.call('POST', 'owner', { newInvite: true, capMb: 500, maxUsers: 3 }, { token: own.token }); assert.notEqual(n.invite, o.invite); assert.equal(n.capMb, 500);
  assert.equal((await s.call('POST', 'signup', { ...s.person('lee'), code: o.invite })).error, 'bad_invite'); assert.equal((await s.call('POST', 'signup', { ...s.person('lee'), code: n.invite })).status, 201);
  assert.equal((await s.call('POST', 'signup', { ...s.person('max'), code: n.invite })).error, 'full');
  await s.call('POST', 'owner', { maxUsers: 9, needInvite: false }, { token: own.token }); assert.equal((await s.call('POST', 'signup', { ...s.person('max'), code: '' })).status, 201);
  await s.call('POST', 'owner', { signups: false }, { token: own.token }); assert.equal((await s.call('POST', 'signup', { ...s.person('zoe'), code: n.invite })).error, 'signups_off');
  assert.equal((await s.call('POST', 'owner', { capMb: 1e9 }, { token: own.token })).status, 400);
  assert.ok(!JSON.stringify(n).includes('pepper'));
});

test('only the owner gets the key for test versions', async () => {
  const s = service(); s.set('owner_code', 'WNERW-NERWN'); const own = await s.call('POST', 'signup', { ...s.person('robin'), code: 'WNERW-NERWN' }), kim = await s.call('POST', 'signup', s.person('kim'));
  assert.equal((await s.call('POST', 'owner/test', {}, { token: kim.token })).error, 'not_owner'); assert.equal((await s.call('POST', 'owner/test', {})).status, 401);
  const a = await s.call('POST', 'owner/test', {}, { token: own.token }), b = await s.call('POST', 'owner/test', {}, { token: own.token });
  assert.match(a.key, /^[A-Za-z0-9_-]{43}$/); assert.equal(a.key, b.key, 'the same on every device'); assert.ok(!JSON.stringify(await s.call('GET', 'owner', null, { token: own.token })).includes(a.key));
});

test('guessing passwords is slowed down, for one place and across many', async () => {
  const s = service(), sam = s.person('sam'); await s.call('POST', 'signup', sam);
  for (let i = 0; i < 8; i++) assert.equal((await s.call('POST', 'login', { login: 'sam', auth: b64(32) })).status, 401);
  const stop = await s.call('POST', 'login', { login: 'sam', auth: sam.auth }); assert.equal(stop.status, 429); assert.ok(stop.retry > 0 && stop.retry <= 900);
  assert.equal((await s.call('POST', 'login', { login: 'sam', auth: sam.auth }, { ip: '2.2.2.2' })).status, 200, 'a guesser elsewhere does not lock the person out');
  const rec = await s.call('POST', 'recover', { login: 'sam', recAuth: sam.recAuth }); assert.equal(rec.status, 429, 'the recovery key counts too');
  let n = 0; for (let i = 0; i < 80; i++) if ((await s.call('POST', 'login', { login: 'sam', auth: b64(32) }, { ip: '3.3.3.' + i })).status === 401) n++; assert.ok(n < 60);
  s.pass(16 * 60e3); assert.equal((await s.call('POST', 'login', { login: 'sam', auth: sam.auth })).status, 200);
  const all = await Promise.all(Array.from({ length: 30 }, () => s.call('POST', 'login', { login: 'sam', auth: b64(32) }, { ip: '4.4.4.4' }))); assert.equal(all.filter((r) => r.status === 401).length, 8, 'many at once count too');
  const t = service(); let made = 0; for (let i = 0; i < 14; i++) if ((await t.call('POST', 'signup', t.person('user' + i))).status === 201) made++; assert.equal(made, 10);
  assert.ok(!JSON.stringify(s.env.db.prepare('SELECT * FROM attempts').all()).includes('1.1.1.1'), 'addresses are not kept readable');
});

test('sessions run out, can be removed, and are limited to ten devices', async () => {
  const s = service(), sam = s.person('sam'), a = await s.call('POST', 'signup', sam), seen = [a.token];
  for (let i = 0; i < 11; i++) { s.pass(1000); seen.push((await s.call('POST', 'login', { login: 'sam', auth: sam.auth }, { ip: '5.5.5.' + i })).token); }
  assert.equal((await s.call('GET', 'me', null, { token: seen[0] })).error, 'removed'); assert.equal((await s.call('GET', 'me', null, { token: seen[11] })).devices.length, 10);
  s.pass(50 * 864e5); assert.equal((await s.call('GET', 'me', null, { token: seen[11] })).status, 200); s.pass(50 * 864e5); assert.equal((await s.call('GET', 'me', null, { token: seen[11] })).status, 200, 'using it keeps it');
  assert.equal((await s.call('GET', 'me', null, { token: seen[10] })).error, 'expired');
  await s.call('POST', 'logout', {}, { token: seen[11] }); assert.equal((await s.call('GET', 'me', null, { token: seen[11] })).error, 'signed_out');
  assert.equal((await s.call('GET', 'me', null, { token: b64(32) })).error, 'signed_out'); assert.equal((await s.call('GET', 'me')).status, 401);
});

test('storage limits hold, for one person and for everyone', async () => {
  const s = service(); s.set('cap_mb', '1'); s.set('total_mb', '1.5'); const a = await s.call('POST', 'signup', s.person('sam')), b = await s.call('POST', 'signup', s.person('kim'));
  const put = (t, bid, n, i = 0, of = 1) => s.call('PUT', `blobs/${bid}/${i}?n=${of}`, null, { token: t, raw: new Uint8Array(n) }), x = b64(32), y = b64(32);
  assert.equal((await put(a.token, x, 600000)).status, 201); assert.equal((await put(a.token, x, 600000)).status, 200, 'again costs nothing'); assert.equal((await s.call('GET', 'me', null, { token: a.token })).used, 600000);
  assert.equal((await put(a.token, y, 600000)).error, 'full_account'); assert.equal((await put(b.token, x, 900000)).status, 201); assert.equal((await put(b.token, y, 120000)).error, 'full_total'); assert.equal(s.env.files.size, 2);
  assert.equal((await put(a.token, y, PART_MAX + 1)).status, 413); assert.equal((await put(a.token, 'short', 100)).status, 404); assert.equal((await put(a.token, y, 100, 5, 2)).status, 400);
  assert.equal((await s.call('POST', 'changes', { changes: [{ id: b64(16), body: 'A'.repeat(1_400_001) }] }, { token: a.token })).status, 400);
  assert.equal((await s.call('POST', 'changes', { changes: [{ id: b64(16), body: "x' OR 1=1 --".repeat(3) }] }, { token: a.token })).status, 400);
  s.env.db.prepare('UPDATE users SET notes = ? WHERE uid = ?').run(40 * 1048576, a.uid); assert.equal((await s.call('POST', 'changes', { changes: [{ id: b64(16), body: 'A'.repeat(50) }] }, { token: a.token })).error, 'full_notes');
});

test('changes keep their order, repeat safely and come in pages', async () => {
  const s = service(), a = await s.call('POST', 'signup', s.person('sam')), t = { token: a.token }, one = { id: b64(16), body: 'A'.repeat(1_000_000) };
  for (let i = 0; i < 5; i++) assert.equal((await s.call('POST', 'changes', { changes: [i ? { id: b64(16), body: String(i).repeat(1_000_000) } : one] }, t)).status, 200);
  await s.call('POST', 'changes', { changes: [one] }, t); assert.equal(s.count('changes'), 5); assert.equal(s.env.db.prepare('SELECT notes FROM users').get().notes, 5_000_000);
  const got = []; let since = 0, more = true, pages = 0; while (more) { const r = await s.call('GET', 'changes?since=' + since, null, t); got.push(...r.changes); since = r.next; more = r.more; pages++; }
  assert.equal(got.length, 5); assert.ok(pages > 1); assert.deepEqual(got.map((c) => c.seq), [...got.map((c) => c.seq)].sort((x, y) => x - y));
});

test('bad requests are refused, and app updates still work', async () => {
  const s = service(); assert.equal((await s.call('POST', 'signup', null, { raw: '{' })).status, 400); assert.equal((await s.call('POST', 'signup', null, { raw: 'x'.repeat(30000) })).status, 413);
  for (const x of [{ login: 'a' }, { login: 'a b@c' }, { uid: 'x' }, { auth: '1' }, { kdf: { alg: 'argon2id13', ops: 1, mem: 1024 } }, { wrap: '<script>' }]) assert.equal((await s.call('POST', 'signup', s.person('sam', x), { ip: b64(4) })).status, 400, JSON.stringify(x));
  assert.equal(s.count('users'), 0); assert.equal((await s.call('GET', 'nothing')).status, 401);
  const pre = await worker.fetch(new Request('https://x.test/v1/me', { method: 'OPTIONS' }), s.env); assert.equal(pre.status, 204); assert.match(pre.headers.get('access-control-allow-headers'), /authorization/);
  assert.equal((await worker.fetch(new Request('https://x.test/updates/windows/x86_64/0.1.1'), s.env)).status, 204); assert.equal((await worker.fetch(new Request('https://x.test/updates/x/y/z', { method: 'POST' }), s.env)).status, 405);
});
