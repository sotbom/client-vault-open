// A person's own Cloudflare: setting it up, and a vault that syncs through it,
// against a pretend Cloudflare that runs the real service code.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Cloud, Device, CVCore as C, CVCloud, CVOwn, CVStore, importChat, keyStore } from './helpers/device.mjs';
import { Cloudflare, ACCOUNT, KEY, code, schema } from './helpers/cloudflare.mjs';

const { Setup, STEPS, keyPage, cleanKey, NAME } = CVCloud, says = (c) => (e) => e.code === c || assert.fail(`${e.code}: ${e.stack}`);
const setup = (cf, key = KEY) => new Setup({ key, send: cf.send, code, schema, wait: async () => {} });
const all = async (cf, key) => { const s = setup(cf, key), a = await s.accounts(); s.got = await s.run(a[0].id); return s; };
// a phone with a new vault in its own cloud, and a PC that joined with the recovery key
async function pair(o = {}) {
  const cf = new Cloudflare(o), s = await all(cf), phone = await new Device(new Cloud()).own(cf), { recoveryKey } = await phone.acct.create(s.got); await phone.useOwn();
  const pc = await new Device(new Cloud(), { name: 'PC' }).own(cf); await pc.acct.join({ address: s.got.address, recoveryKey }); await pc.useOwn();
  return { cf, s, phone, pc, recoveryKey, db: [...cf.dbs.values()][0].db, kv: [...cf.kvs.values()][0].map };
}
const both = async (a, b) => { await a.go(); await b.go(); await a.go(); await b.go(); assert.equal(a.view(), b.view()); };

test('a brand-new account is set up from start to finish, then cleaned up', async () => {
  const cf = new Cloudflare(), s = await all(cf);
  assert.deepEqual(s.log.map((l) => l.id), STEPS.map((x) => x[0]).slice(0, -1)); assert.ok(s.log.every((l) => l.ok));
  assert.match(s.got.address, /^vault-[a-z0-9]{10}$/); assert.equal(s.made.fresh, true); assert.deepEqual([cf.dbs.size, cf.kvs.size, [...cf.scripts.keys()]], [1, 1, [NAME]]);
  await s.remove(); assert.deepEqual([cf.dbs.size, cf.kvs.size, cf.scripts.size], [0, 0, 0]);
});

test('the key goes to Cloudflare only, and the service never sees it', async () => {
  const cf = new Cloudflare(), s = await all(cf);
  for (const l of cf.log) { const own = !l.url.startsWith('https://api.cloudflare.com/'); if (own) assert.notEqual(l.key, KEY); assert.ok(!l.url.includes(KEY) && !l.body.includes(KEY)); if (!own) assert.ok(!l.body.includes(s.pass), 'only a fingerprint of the pass is stored'); }
  for (const x of [KEY, ACCOUNT, s.got.address, s.pass]) assert.ok(!s.report().includes(x));
});

test('an account in use keeps its address and everything else in it', async () => {
  const cf = new Cloudflare({ sub: 'someone' }); cf.dbs.set('other', { name: 'client-vault', db: null }); cf.kvs.set('other', { title: 'theirs', map: new Map() }); cf.scripts.set('client-vault-updates', {});
  const s = await all(cf); assert.equal(s.got.address, 'someone'); assert.equal(s.made.fresh, false);
  await all(cf); assert.equal([...cf.dbs.values()].filter((d) => d.name === NAME).length, 1, 'trying again uses what is there'); assert.equal(cf.kvs.size, 2);
  const t = setup(cf); await t.remove(ACCOUNT); assert.deepEqual([[...cf.dbs.keys()], [...cf.kvs.keys()], [...cf.scripts.keys()]], [['other'], ['other'], ['client-vault-updates']]);
});

test('setting up again never replaces a vault that is there', async () => {
  const { cf, phone, pc, recoveryKey } = await pair(); importChat(phone); await both(phone, pc); const was = phone.view();
  const s = setup(cf), a = await s.accounts(); await assert.rejects(s.run(a[0].id), says('cf_exists')); assert.equal(s.made.vault, true);
  importChat(pc, 'Nova Medical'); await both(phone, pc); assert.notEqual(phone.view(), was);
  const third = await new Device(new Cloud(), { name: 'Tablet' }).own(cf); await third.acct.join({ address: s.address, recoveryKey }); await third.useOwn(); await third.go(); assert.equal(third.view(), phone.view());
});

test('what goes wrong is named, and says where', async () => {
  const at = async (o, key) => { const s = setup(new Cloudflare(o), key); try { const a = await s.accounts(); await s.run(a[0].id); } catch (e) { return [e.step, e.code, s]; } return ['none']; };
  assert.deepEqual((await at({}, 'x'.repeat(40))).slice(0, 2), ['key', 'cf_key']);
  assert.deepEqual((await at({ accounts: [] })).slice(0, 2), ['key', 'cf_refused']);
  assert.deepEqual((await at({ fail: (p) => p === 'POST /accounts/A/d1/database' && [403, 10000, 'Authentication error'] })).slice(0, 2), ['db', 'cf_refused']);
  assert.deepEqual((await at({ fail: (p) => p.startsWith('PUT /accounts/A/workers/scripts') && [403, 10034, 'You need to verify your email address to use Workers.'] })).slice(0, 2), ['service', 'cf_email']);
  assert.deepEqual((await at({ fail: (p) => p.includes('/kv/') && [500, 1, 'oops'] })).slice(0, 2), ['files', 'cf_down']);
  assert.deepEqual((await at({ notReady: 1e9 })).slice(0, 2), ['wait', 'cf_slow']);
  const [, , s] = await at({ fail: (p) => p.includes('/kv/') && [400, 42, `Broken for ${ACCOUNT} and me@example.com at https://x.test/a`] }), r = s.report();
  assert.match(r, /FAIL Making a place for your files .*cf_other, 400, cf 42/); assert.ok(!/a{32}|example\.com|x\.test/.test(r), r);
  s.key = ''; assert.equal(s.report(), r, 'the same once the key is forgotten');
});

test('the copied key and the address are recognised', () => {
  assert.equal(cleanKey(`  ${KEY}\n`), KEY); for (const x of ['', 'hello', 'two words ' + KEY, 'https://x.test/' + KEY, null]) assert.equal(cleanKey(x), '');
  const u = new URL(keyPage()); assert.equal(u.origin + u.pathname, 'https://dash.cloudflare.com/profile/api-tokens');
  assert.deepEqual(JSON.parse(u.searchParams.get('permissionGroupKeys')).map((p) => p.key + ':' + p.type), ['workers_scripts:edit', 'd1:edit', 'workers_kv_storage:edit', 'account_settings:read']);
  for (const x of ['vault-abc', ' Vault-ABC ', 'vault-abc.workers.dev', 'https://client-vault-sync.vault-abc.workers.dev/v1/']) assert.equal(CVOwn.cleanAddress(x), 'vault-abc');
  for (const x of ['', 'a b', 'evil.example.com', '-x', 'a@b', null]) assert.equal(CVOwn.cleanAddress(x), '');
});

test('it says whose Cloudflare account it is, and never guesses', async () => {
  const ask = async (o) => { const s = setup(new Cloudflare(o)), a = await s.accounts(); await s.use(a[0].id); return s.who(); }, person = (email, status = 'accepted') => ({ status, user: { email } });
  assert.deepEqual(await ask({}), { email: 'sam.cloud@example.com', name: 'Someone', people: 1 });
  assert.equal((await ask({ members: [person('sam@example.com'), person('later@example.com', 'pending')] })).email, 'sam@example.com', 'someone who was only invited is not in it');
  // the account's name often holds an email, but anyone can change that name
  assert.deepEqual(await ask({ accounts: [{ id: ACCOUNT, name: "old@example.com's Account" }], members: [person('a@example.com'), person('b@example.com')] }), { email: '', name: "old@example.com's Account", people: 2 });
  assert.equal((await ask({ members: [person('not an address')] })).email, ''); assert.equal((await ask({ members: [] })).email, '');
  await assert.rejects(ask({ fail: (p) => p === 'GET /accounts/A/members' && [403, 10000, 'Authentication error'] }), says('cf_refused'));
  // a setup log that is sent back for help never holds it
  const s = await all(new Cloudflare()); await s.who(); assert.ok(!/sam\.cloud/.test(s.report()));
});

test('looking up the email takes a key that can only read', () => {
  const asks = (k) => JSON.parse(new URL(keyPage(k)).searchParams.get('permissionGroupKeys')).map((p) => p.key + ':' + p.type);
  assert.deepEqual(asks('look'), ['account_settings:read', 'workers_scripts:read']); assert.ok(asks('big').includes('workers_r2:edit')); assert.ok(!asks('').includes('workers_r2:edit'));
});

test('both emails reach the other device locked, and stay out of what the app writes', async () => {
  const { cf, phone, pc, db } = await pair(); phone.P.fileItem(importChat(phone), true); await both(phone, pc);
  const SET = phone.P.getSET(); SET.cloud = { a: phone.acct.address, e: 'sam.cloud@example.com', n: 'Someone', m: 1, t: 1 }; SET.login = 'sam.login@example.com'; await both(phone, pc);
  assert.deepEqual([pc.P.getSET().cloud, pc.P.getSET().login], [SET.cloud, SET.login]);
  const seen = cf.log.filter((l) => !l.url.includes('api.cloudflare.com')).map((l) => l.url + l.body).join('\n') + JSON.stringify(['vault', 'devices', 'changes'].map((t) => db.prepare('SELECT * FROM ' + t).all()));
  const disk = JSON.stringify([...pc.disk.all].map(([n, d]) => [n, Object.values(d).map((m) => [...m].map(([k, v]) => [k, v instanceof Uint8Array ? Buffer.from(v).toString('latin1') : v]))]));
  const made = await (await phone.P.buildAi(phone.P.vaultSrc(), 'x', null, 'txt')).blob.text(), files = JSON.stringify(phone.P.vaultFiles()), ai = JSON.stringify(phone.P.aiExport(phone.P.vaultSrc()));
  for (const x of ['sam.cloud', 'sam.login']) for (const [where, t] of Object.entries({ seen, disk, files, ai, made })) assert.ok(!t.includes(x), `${x} in ${where}`);
});

test('two devices stay the same through the own cloud, and only locked data leaves', async () => {
  const { cf, phone, pc, recoveryKey, db, kv } = await pair();
  phone.P.fileItem(importChat(phone), true); await both(phone, pc); assert.equal(pc.S.clients[0].name, 'Acme Robotics');
  const img = [...pc.S.store[pc.S.clients[0].projects[0].id].atts.values()][0].blob; assert.deepEqual(new Uint8Array(await (await img.get()).arrayBuffer()), new Uint8Array(5000).fill(7));
  importChat(phone, 'Nova Medical'); pc.P.addTextItem('remember the heatsink'); await both(phone, pc); assert.equal(phone.S.inbox.filter((i) => !i.done).length, 2);
  const secrets = [recoveryKey, recoveryKey.replace(/-/g, ''), C.b64u(phone.acct.vk), phone.acct.token, 'Acme', 'Ali Raza', 'CAN connector', 'IMG-1', 'Nova', 'heatsink', 'example.com/part'];
  const seen = cf.log.filter((l) => !l.url.includes('api.cloudflare.com')).map((l) => l.url + l.body).join('\n') + JSON.stringify(['vault', 'devices', 'changes', 'blobs'].map((t) => db.prepare('SELECT * FROM ' + t).all())) + [...kv].map(([k, v]) => k + Buffer.from(v).toString('latin1')).join('');
  for (const s of secrets) assert.ok(!seen.includes(s), 'leaked: ' + s);
  const disk = JSON.stringify([...phone.disk.all].map(([n, d]) => [n, Object.values(d).map((m) => [...m].map(([k, v]) => [k, v instanceof Uint8Array ? Buffer.from(v).toString('latin1') : v]))]));
  for (const s of secrets) assert.ok(!disk.includes(s), 'on disk: ' + s);
});

test('it sits beside the account on the same device, and neither touches the other', async () => {
  const cloud = new Cloud(), d = await new Device(cloud).local(); d.P.fileItem(importChat(d), true); await d.desk.save(); await d.signUp('sam@example.com'); await d.acct.setMethod('pin', '274913'); await d.go();
  const was = d.view(), rec = JSON.stringify(d.acct.rec), sent = cloud.log.length, cf = new Cloudflare(), s = await all(cf);
  await d.own(cf); await d.acct.create(s.got); await d.useOwn(); assert.equal(d.S.clients.length, 0, 'the new vault starts empty'); importChat(d, 'Only here'); await d.go();
  assert.equal(cloud.log.length, sent, 'nothing went to the old service'); await d.acct.forget();
  await d.reopen((a) => a.unlockPin('274913')); assert.equal(d.view(), was); assert.equal(JSON.stringify({ ...d.acct.rec }), rec); await d.go(); assert.equal(d.view(), was);
});

test('password, PIN or nothing, and the recovery key when none of them works', async () => {
  const { cf, phone, recoveryKey } = await pair(); importChat(phone); await phone.go(); const was = phone.view();
  const again = async (how) => { phone.start(); await phone.own(cf); await how(phone.acct); await phone.useOwn(); assert.equal(phone.view(), was); };
  assert.equal(phone.acct.asks, 'nothing', 'until they choose'); await again((a) => a.unlockQuiet());
  await phone.acct.setMethod('pin', '274913'); assert.equal(phone.acct.asks, 'pin'); await again((a) => a.unlockPin('274913'));
  await assert.rejects(phone.acct.setMethod('password', 'short'), says('weak_password')); assert.equal(phone.acct.asks, 'pin');
  await phone.acct.setMethod('password', 'correct horse battery'); assert.deepEqual([phone.acct.asks, phone.acct.rec.box, phone.acct.rec.pinBox], ['password', null, null]);
  await assert.rejects(again((a) => a.unlock('not that one at all')), says('wrong_password')); await again((a) => a.unlock('correct horse battery'));
  // five wrong PINs: the recovery key is asked for, and works offline too
  await phone.acct.setMethod('pin', '274913'); assert.equal(phone.acct.rec.wrap, null); phone.start(); await phone.own(cf);
  for (let i = 0; i < 4; i++) await assert.rejects(phone.acct.unlockPin('000001'), says('wrong_pin')); await assert.rejects(phone.acct.unlockPin('000001'), says('pin_locked')); assert.equal(phone.acct.asks, 'recovery');
  await assert.rejects(phone.acct.unlockRecovery(C.newRecoveryKey()), says('wrong_recovery'));
  cf.offline = true; await assert.rejects(phone.acct.unlockRecovery(C.newRecoveryKey()), says('wrong_recovery')); await phone.acct.unlockRecovery(recoveryKey); cf.offline = false; await phone.useOwn(); assert.equal(phone.view(), was);
  await phone.go(); assert.equal(phone.sync.state.error, '');
});

test('a device without a key store can only use a password', async () => {
  const cf = new Cloudflare(), s = await all(cf), d = await new Device(new Cloud(), { keys: null }).own(cf); await d.acct.create(s.got); assert.equal(d.acct.asks, 'recovery');
  await assert.rejects(d.acct.setMethod('pin', '274913'), says('no_keys')); await d.acct.setMethod('password', 'correct horse battery'); assert.equal(d.acct.asks, 'password');
});

test('a removed device is shut out, and a new recovery key replaces the old one', async () => {
  const { cf, phone, pc, recoveryKey } = await pair(); importChat(phone); await both(phone, pc);
  const me = await phone.sync.call('GET', 'me'); assert.deepEqual(me.devices.map((d) => d.device).sort(), ['PC', 'Phone']); assert.equal(me.devices.filter((d) => d.current).length, 1);
  const key = await phone.acct.newRecovery(); await phone.sync.call('DELETE', 'sessions/' + me.devices.find((d) => !d.current).id);
  await assert.rejects(pc.sync.run(), says('removed')); assert.deepEqual(pc.out, ['removed']); assert.equal(pc.acct.asks, 'recovery'); assert.equal(pc.acct.token, '');
  await assert.rejects(pc.acct.unlockRecovery(recoveryKey), says('wrong_recovery')); cf.offline = true; await assert.rejects(pc.acct.unlockRecovery(recoveryKey), says('offline')); cf.offline = false;
  await pc.acct.unlockRecovery(key); await pc.useOwn(); await both(phone, pc);
});

test('strangers get nowhere: no pass, a made-up one, or the setup pass after setup', async () => {
  const { cf, s, phone } = await pair(), ask = async (method, path, key, body) => { const r = await cf.send({ method, url: CVOwn.urlOf(s.got.address) + path, key, body: body && new TextEncoder().encode(JSON.stringify(body)) }); return [r.status, JSON.parse(new TextDecoder().decode(r.body)).error]; };
  const fresh = { uid: C.newId(16), recAuth: C.b64u(C.random(32)), recWrap: C.b64u(C.random(60)) };
  for (const k of ['', 'x', 'A'.repeat(43), s.pass, phone.acct.token + 'A']) for (const [m, p] of [['GET', '/'], ['GET', '/v1/me'], ['GET', '/v1/changes'], ['POST', '/v1/changes'], ['POST', '/v1/recovery'], ['GET', '/v1/blobs/' + 'a'.repeat(43) + '/0'], ['DELETE', '/v1/sessions/' + 'a'.repeat(16)]]) assert.deepEqual(await ask(m, p, k, m === 'POST' ? fresh : undefined), [401, 'signed_out'], m + p);
  assert.deepEqual(await ask('POST', '/v1/setup', s.pass, fresh), [409, 'taken']); assert.deepEqual(await ask('POST', '/v1/setup', 'A'.repeat(43), fresh), [401, 'signed_out']);
  assert.deepEqual(await ask('POST', '/v1/recover', '', { recAuth: C.b64u(C.random(32)) }), [401, 'wrong_recovery']);
  assert.deepEqual(await ask('GET', '/v1/blobs/' + 'a'.repeat(43) + '/0', phone.acct.token), [404, 'not_found']); assert.deepEqual(await ask('PUT', '/v1/blobs/short/0?n=1', phone.acct.token, {}), [404, 'not_found']);
});

test("the free plan's limits stop only new files, and the rest goes up the next day", async () => {
  const { cf, phone, pc, db } = await pair(); db.prepare('UPDATE vault SET day = ?, day_n = 950').run(new Date(cf.now).toISOString().slice(0, 10));
  phone.P.fileItem(importChat(phone), true); await assert.rejects(phone.go(), says('full_day')); assert.equal(phone.sync.state.error, 'full_day'); assert.ok(phone.sync.state.files > 0); await pc.go(); assert.equal(pc.S.store[pc.S.clients[0].projects[0].id].msgs.size, 3, 'messages still arrive');
  cf.now += 864e5; await both(phone, pc); assert.equal(phone.sync.state.files, 0); assert.ok(db.prepare('SELECT day_n FROM vault').get().day_n < 10);
  cf.kvFull = true; importChat(phone, 'Nova Medical', undefined, [['a.jpg', new Blob([new Uint8Array(900).fill(3)], { type: 'image/jpeg' })]]); await assert.rejects(phone.go(), says('full_day')); cf.kvFull = false; await both(phone, pc);
  db.exec('UPDATE vault SET used = 950000000'); importChat(phone, 'Third', undefined, [['b.jpg', new Blob([new Uint8Array(900).fill(4)], { type: 'image/jpeg' })]]); await assert.rejects(phone.go(), says('full_account'));
  db.exec('UPDATE vault SET notes = 400000000'); phone.P.addTextItem('one more'); await assert.rejects(phone.go(), says('full_notes'));
});

test('many and large changes come in pages, once each and in order', async () => {
  const { phone, db } = await pair(), t = { token: phone.acct.token }, api = phone.acct.api, id = () => C.newId(16), one = { id: id(), body: 'A'.repeat(1_300_000) };
  await api.call('POST', 'changes', { ...t, json: { changes: [one, { id: id(), body: 'B'.repeat(900_000) }, { id: id(), body: 'C'.repeat(30) }] } }); await api.call('POST', 'changes', { ...t, json: { changes: [one] } });
  await api.call('POST', 'changes', { ...t, json: { changes: Array.from({ length: 50 }, (_, i) => ({ id: id(), body: String(i).padStart(30, 'x') })) } });
  const got = []; let since = 0, more = true, pages = 0; while (more) { const r = await api.call('GET', 'changes?since=' + since, t); got.push(...r.changes); since = r.next; more = r.more; pages++; }
  const mine = got.slice(-53); assert.deepEqual(mine.map((c) => c.body[0]).slice(0, 3), ['A', 'B', 'C']); assert.deepEqual(mine.slice(3).map((c) => +c.body.replace(/x/g, '')), Array.from({ length: 50 }, (_, i) => i)); assert.ok(pages > 1);
  assert.equal(new Set(got.map((c) => c.id)).size, got.length); assert.equal(db.prepare('SELECT notes FROM vault').get().notes, db.prepare('SELECT SUM(LENGTH(body)) AS n FROM changes').get().n);
  await assert.rejects(api.call('POST', 'changes', { ...t, json: { changes: [{ id: id(), body: "x' OR 1=1 --".repeat(3) }] } }), says('bad_request'));
});

/* ---------- the bigger storage ---------- */
const pic = (n, x) => new Blob([new Uint8Array(n).fill(x)], { type: 'image/jpeg' });
const grow = async (cf, address, key) => { const s = setup(cf, key); await s.accounts(); s.cap = await s.grow(ACCOUNT, address); return s; };
const live = async (d) => { for (let i = 0; i < 5; i++) try { return await d.sync.call('GET', 'me'); } catch (e) { /* a new version takes a moment */ } throw new Error('not there'); };
const files = (d) => Promise.all(d.S.clients.flatMap((c) => c.projects.flatMap((p) => [...d.S.store[p.id].atts.values()])).map(async (a) => [a.name, (a.blob.get ? await a.blob.get() : a.blob).size])).then((l) => JSON.stringify(l.sort()));

test('ten times the room: new files go to R2, the old ones stay where they are, and both open', async () => {
  const { cf, phone, pc, kv, recoveryKey } = await pair(); phone.P.fileItem(importChat(phone), true); await both(phone, pc); const before = [...kv.keys()], was = await live(phone); assert.deepEqual([was.cap, was.big], [950e6, false]);
  cf.r2 = new Map(); const s = await grow(cf, phone.acct.address), me = await live(phone); assert.deepEqual([s.cap, me.cap, me.big, me.used], [9e9, 9e9, true, was.used]);
  assert.deepEqual(s.log.map((l) => [l.id, l.ok]), [['key', true], ['r2', true], ['bucket', true], ['swap', true]]); const box = cf.r2.get(NAME); assert.equal(box.size, 0); assert.deepEqual([...kv.keys()], before);
  phone.P.fileItem(importChat(phone, 'Nova Medical', undefined, [['IMG-1.jpg', pic(9e6, 5)]]), true); await both(phone, pc); assert.equal(box.size, 3); assert.deepEqual([...kv.keys()], before, 'nothing new in the small one');
  const third = await new Device(new Cloud(), { name: 'Tablet' }).own(cf); await third.acct.join({ address: phone.acct.address, recoveryKey }); await third.useOwn(); await third.go(); assert.equal(await files(third), await files(phone)); assert.match(await files(third), /IMG-1\.jpg",9000000/);
  // past what the small one can hold, and past its uploads of a day
  const db = [...cf.dbs.values()][0].db; db.prepare('UPDATE vault SET used = 2000000000, day = ?, day_n = 950').run(new Date(cf.now).toISOString().slice(0, 10)); importChat(phone, 'Third', undefined, [['c.jpg', pic(900, 4)]]); await both(phone, pc);
  db.exec('UPDATE vault SET used = 9000000000'); importChat(phone, 'Fourth', undefined, [['d.jpg', pic(901, 4)]]); await assert.rejects(phone.go(), says('full_account')); assert.equal(phone.sync.state.files, 1);
});

test('a full vault goes on by itself once there is more room', async () => {
  const { cf, phone, pc, db } = await pair(); db.exec('UPDATE vault SET used = 950000000'); phone.P.fileItem(importChat(phone), true); await assert.rejects(phone.go(), says('full_account')); await pc.go(); const n = phone.sync.state.files; assert.ok(n > 0);
  cf.r2 = new Map(); await grow(cf, phone.acct.address); await live(phone); await both(phone, pc); assert.equal(phone.sync.state.files, 0); assert.equal(await files(pc), await files(phone));
});

test('nothing changes while R2 is off, is used by something else, or the key is not right', async () => {
  const { cf, phone, pc } = await pair(), at = phone.acct.address, same = async (code) => { const n = cf.log.filter((l) => /^(PUT|POST|DELETE)$/.test(l.method) && l.url.includes('api.cloudflare.com')).length; await assert.rejects(grow(cf, at), says(code)); assert.equal(cf.log.filter((l) => /^(PUT|POST|DELETE)$/.test(l.method) && l.url.includes('api.cloudflare.com')).length, n); };
  await same('cf_r2_off'); cf.r2 = new Map([['theirs', new Map()]]); cf.other = 7.5e9; await same('cf_r2_used'); cf.r2key = false; await same('cf_refused'); cf.r2key = true;
  await assert.rejects(grow(cf, 'vault-other'), says('cf_other_account')); assert.deepEqual([...cf.r2.keys()], ['theirs']);
  cf.other = 4e9; const s = await grow(cf, at); assert.equal(s.cap, 5e9, 'what others use is left out'); assert.equal((await live(phone)).cap, 5e9);
  cf.other = 6e9; const t = await grow(cf, at); assert.equal(t.cap, 5e9, 'a second time counts itself for nothing'); await live(phone); importChat(phone); await both(phone, pc);
  // stopped after the bucket was made: trying again goes on from there
  const b = await pair(); b.cf.r2 = new Map(); b.cf.fail = (p) => p.startsWith('PUT /accounts/A/workers/scripts') && [500, 1, 'oops']; await assert.rejects(grow(b.cf, b.phone.acct.address), says('cf_down')); assert.equal((await b.phone.sync.call('GET', 'me')).big, false); b.cf.fail = null; await grow(b.cf, b.phone.acct.address); assert.equal((await live(b.phone)).big, true);
});

test('a later update keeps the bigger storage, and R2 going away is said plainly', async () => {
  const { cf, phone, pc } = await pair(); cf.r2 = new Map(); await grow(cf, phone.acct.address); await live(phone); phone.P.fileItem(importChat(phone), true); await both(phone, pc); const n = cf.r2.get(NAME).size; assert.ok(n > 0);
  const s = setup(cf); await s.accounts(); await s.update(ACCOUNT, phone.acct.address); const me = await live(phone); assert.deepEqual([me.big, me.cap], [true, 9e9]); assert.equal(cf.r2.get(NAME).size, n); await both(phone, pc);
  const box = cf.r2.get(NAME); cf.r2.delete(NAME); importChat(phone, 'Nova Medical', undefined, [['x.jpg', pic(700, 6)]]); await assert.rejects(phone.go(), says('big_off')); cf.r2.set(NAME, box); await both(phone, pc);
});

test('deleting the cloud empties the bigger storage too, and a key without R2 deletes nothing', async () => {
  const { cf, phone } = await pair(); cf.r2 = new Map([['theirs', new Map([['a', 1]])]]); await grow(cf, phone.acct.address); await live(phone); phone.P.fileItem(importChat(phone), true); await phone.go(); const box = cf.r2.get(NAME); for (let i = 0; i < 2300; i++) box.set('x' + i, new Uint8Array(1));
  // no device can empty it, only the app with a new key
  await assert.rejects(phone.sync.call('POST', 'empty', { json: {} }), says('signed_out')); const old = box.size;
  cf.r2key = false; const s = setup(cf); await s.accounts(); await assert.rejects(s.remove(ACCOUNT), says('cf_need_r2')); assert.deepEqual([cf.dbs.size, cf.kvs.size, cf.scripts.size, box.size], [1, 1, 1, old]); cf.r2key = true; await phone.go();
  await s.remove(ACCOUNT); assert.deepEqual([cf.dbs.size, cf.kvs.size, cf.scripts.size, [...cf.r2.keys()]], [0, 0, 0, ['theirs']]);
});

test('the person chooses where it stops: before the free part ends, past it, or never', async () => {
  const { cf, phone, pc, db } = await pair(), set = (d, limit) => d.sync.call('POST', 'limit', { json: { limit } }), used = (n) => db.prepare('UPDATE vault SET used = ?').run(n);
  await assert.rejects(set(phone, 0), says('small')); assert.equal((await live(phone)).limit, undefined); cf.r2 = new Map(); await grow(cf, phone.acct.address);
  // nobody is moved past the free part, or closer to it, without choosing
  let me = await live(phone); assert.deepEqual([me.cap, me.free, me.limit], [9e9, 1e10, -1e9]);
  for (const [l, cap] of [[-5e8, 9.5e9], [-1e8, 9.9e9], [0, 1e10], [4e10, 5e10], [-1e9, 9e9]]) { me = await set(phone, l); assert.deepEqual([me.cap, me.limit], [cap, l]); assert.equal((await live(pc)).cap, cap, 'the same on every device'); }
  for (const bad of [-2e9, -1e9 - 1, 1.5, 1e14, null, 'all', '5', undefined, {}]) await assert.rejects(set(phone, bad), says('bad_request')); assert.equal((await live(phone)).cap, 9e9);
  // full, then more room: what waited goes up by itself, and a lower limit deletes nothing
  phone.P.fileItem(importChat(phone), true); await both(phone, pc); used(9e9); importChat(phone, 'Nova Medical', undefined, [['a.jpg', pic(900, 4)]]); await assert.rejects(phone.go(), says('full_account')); assert.ok(phone.sync.state.files > 0);
  await set(pc, 1e9); await both(phone, pc); assert.equal(phone.sync.state.files, 0); const n = cf.r2.get(NAME).size;
  used(5e13); assert.equal((await set(phone, 'none')).limit, 'none'); importChat(phone, 'Third', undefined, [['b.jpg', pic(901, 4)]]); await both(phone, pc); assert.ok(cf.r2.get(NAME).size > n);
  const all = cf.r2.get(NAME).size; me = await set(phone, -1e9); assert.ok(me.used > me.cap); assert.equal(cf.r2.get(NAME).size, all); importChat(phone, 'Fourth', undefined, [['c.jpg', pic(902, 4)]]); await assert.rejects(phone.go(), says('full_account')); assert.equal(await files(pc), await files(phone));
  // what others use in that account counts, and an update keeps the choice
  await set(phone, 2e9); const s = setup(cf); await s.accounts(); await s.update(ACCOUNT, phone.acct.address); me = await live(phone); assert.deepEqual([me.limit, me.cap], [2e9, 1.2e10]);
  const b = await pair(); b.cf.r2 = new Map(); b.cf.other = 4e9; await grow(b.cf, b.phone.acct.address); me = await live(b.phone); assert.deepEqual([me.cap, me.free], [5e9, 6e9]); assert.equal((await set(b.phone, 0)).cap, 6e9);
  // a stranger can't change it
  await assert.rejects(b.phone.acct.api.call('POST', 'limit', { token: 'x'.repeat(43), json: { limit: 'none' } }), says('signed_out'));
});

test('the key asks for R2 only where it is used', () => {
  const need = (u) => JSON.parse(new URL(u).searchParams.get('permissionGroupKeys')).map((p) => p.key + ':' + p.type); assert.ok(!need(keyPage()).some((x) => x.includes('r2'))); assert.deepEqual(need(keyPage('big')).slice(-1), ['workers_r2:edit']);
});

/* ---------- Delete my data ---------- */
test('delete everywhere: the cloud is empty, other devices clear themselves, and no key opens anything', async () => {
  for (const big of [false, true]) {
    const { cf, phone, pc, recoveryKey, db, kv } = await pair(); phone.P.fileItem(importChat(phone), true); await both(phone, pc); for (let i = 0; i < 130; i++) kv.set('x' + i, new Uint8Array(1));
    if (big) { cf.r2 = new Map(); await grow(cf, phone.acct.address); await live(phone); importChat(phone, 'Nova Medical', undefined, [['IMG-1.jpg', pic(800, 9)]]); await both(phone, pc); for (let i = 0; i < 1500; i++) cf.r2.get(NAME).set('y' + i, new Uint8Array(1)); }
    const { code } = await phone.acct.invite(), at = phone.acct.address, uid = phone.acct.rec.uid; assert.deepEqual(await phone.acct.deleteAccount(), { left: false });
    assert.equal(phone.acct.rec, null); assert.ok(!phone.disk.all.has('cv-o-' + uid), 'nothing left on this device'); assert.deepEqual([kv.size, big ? cf.r2.get(NAME).size : 0], [0, 0]); for (const t of ['changes', 'blobs', 'invites']) assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ' + t).get().n, 0);
    // the PC was off, and hears it the next time it connects
    assert.ok(pc.S.clients.length); await assert.rejects(pc.sync.run(), says('deleted')); assert.deepEqual(pc.out, ['deleted']); assert.equal(pc.acct.rec, null); assert.ok(!pc.disk.all.has('cv-o-' + uid));
    const x = await new Device(new Cloud()).own(cf); await assert.rejects(x.acct.join({ address: at, recoveryKey }), says('wrong_recovery')); await assert.rejects(x.acct.joinCode({ address: at, code }), says('wrong_code'));
  }
});

test('after deleting, the same Cloudflare account can start again, and a device that comes late still hears it', async () => {
  const { cf, phone, pc } = await pair(); importChat(phone); await both(phone, pc); await phone.acct.deleteAccount();
  const s = await all(cf), again = await new Device(new Cloud()).own(cf); await again.acct.create(s.got); await again.useOwn(); importChat(again, 'New start'); await again.go();
  await assert.rejects(pc.sync.run(), says('deleted')); await again.go(); assert.equal(again.S.inbox.length, 1); assert.equal((await again.sync.call('GET', 'me')).devices.length, 1);
});

test('when Cloudflare stops deleting for the day, it says that locked files are left', async () => {
  const { cf, phone, pc, kv } = await pair(); phone.P.fileItem(importChat(phone), true); await both(phone, pc); cf.kvFull = true; assert.deepEqual(await phone.acct.deleteAccount(), { left: true }); assert.ok(kv.size > 0); await assert.rejects(pc.sync.run(), says('deleted'));
});
