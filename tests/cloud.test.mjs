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
  assert.match(r, /FAIL Creating the file storage .*cf_other, 400, cf 42/); assert.ok(!/a{32}|example\.com|x\.test/.test(r), r);
  s.key = ''; assert.equal(s.report(), r, 'the same once the key is forgotten');
});

test('the copied key and the address are recognised', () => {
  assert.equal(cleanKey(`  ${KEY}\n`), KEY); for (const x of ['', 'hello', 'two words ' + KEY, 'https://x.test/' + KEY, null]) assert.equal(cleanKey(x), '');
  const u = new URL(keyPage()); assert.equal(u.origin + u.pathname, 'https://dash.cloudflare.com/profile/api-tokens');
  assert.deepEqual(JSON.parse(u.searchParams.get('permissionGroupKeys')).map((p) => p.key + ':' + p.type), ['workers_scripts:edit', 'd1:edit', 'workers_kv_storage:edit', 'account_settings:read']);
  for (const x of ['vault-abc', ' Vault-ABC ', 'vault-abc.workers.dev', 'https://client-vault-sync.vault-abc.workers.dev/v1/']) assert.equal(CVOwn.cleanAddress(x), 'vault-abc');
  for (const x of ['', 'a b', 'evil.example.com', '-x', 'a@b', null]) assert.equal(CVOwn.cleanAddress(x), '');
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
