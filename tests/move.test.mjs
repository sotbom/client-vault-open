// Moving a vault into the person's own Cloudflare: nothing may be lost, the old
// vault may not change, and it goes on after it was stopped at any point.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Cloud, Device, CVCore as C, CVCloud, CVMove, CVOwn, importChat } from './helpers/device.mjs';
import { Cloudflare, ACCOUNT, KEY, code, schema } from './helpers/cloudflare.mjs';

const says = (c) => (e) => e.code === c || assert.fail(`${e.code}: ${e.stack}`), jpg = (n, x) => new Blob([new Uint8Array(n).fill(x)], { type: 'image/jpeg' });
const setup = async (cf) => { const s = new CVCloud.Setup({ key: KEY, send: cf.send, code, schema, wait: async () => {} }), a = await s.accounts(); return s.run(a[0].id); };
const fill = (d) => { d.P.fileItem(importChat(d), true); importChat(d, 'Nova Medical', undefined, [['big.jpg', jpg(9e6, 5)], ['b.jpg', jpg(700, 6)]]); d.P.addTextItem('remember the heatsink'); d.P.getSET().vault = 'Work'; d.P.knowMe('Lena', 1); };
const oldRows = (cloud) => JSON.stringify(['changes', 'blobs', 'users'].map((t) => cloud.all('SELECT * FROM ' + t))) + cloud.env.files.size;
async function person(cf = new Cloudflare()) { const cloud = new Cloud(), phone = new Device(cloud); await phone.signUp('sam@example.com'); fill(phone); await phone.go(); return { cloud, cf, phone }; }
const start = async (d, cf, got) => { got ??= await setup(cf); let key; await d.moveInto(cf, async (o) => { key = (await o.create(got)).recoveryKey; }); return { got, key }; };
const run = async (d) => { await d.mv.copy(d.desk); await d.go(); await d.go(); };

test('everything arrives, the old vault stays as it was, and only one locked note is added to it', async () => {
  const { cloud, cf, phone } = await person(), was = phone.view(), n = cloud.all('SELECT id, body FROM changes'), files = [...cloud.env.files.keys()].sort();
  await start(phone, cf); await run(phone); assert.equal(phone.view(), was); assert.equal(phone.P.getSET().vault, 'Work');
  assert.equal(phone.mv.st.phase, 'done'); assert.deepEqual([phone.mv.st.clients, phone.mv.st.missing, phone.mv.st.files > 3], [1, 0, true]);
  const now = cloud.all('SELECT id, body FROM changes'); assert.equal(now.length, n.length + 1); assert.deepEqual(now.slice(0, n.length), n); assert.deepEqual([...cloud.env.files.keys()].sort(), files);
  assert.ok(cloud.all('SELECT moved FROM users')[0].moved > 0, 'the owner can see who has moved');
  assert.ok(!cloud.log.some((l) => JSON.stringify(l.body || '').includes(phone.acct.address)), 'the old service never sees the new address');
  const img = [...phone.S.store[phone.S.clients[0].projects[0].id].atts.values()][0].blob; assert.equal((await img.get()).size, 5000);
  // and the old one still opens on its own, unchanged
  await phone.reopen((a) => a.unlock('correct horse battery')); assert.equal(phone.view(), was); await phone.go(); assert.equal(phone.view(), was);
});

test('another device follows the note, and brings what only it had', async () => {
  const { cloud, cf, phone } = await person(), pc = new Device(cloud, { name: 'PC' }); await pc.signIn('sam@example.com'); await pc.go();
  pc.P.addTextItem('written on the PC before it followed'); await pc.desk.save(); await start(phone, cf); await run(phone);
  await pc.go(); const note = CVMove.noteIn(pc.desk.ledger); assert.equal(note.a, phone.acct.address); assert.equal(note.u, phone.acct.rec.uid);
  await pc.moveInto(cf, (o) => o.joinCode({ address: note.a, code: note.c }), { left: true }); await run(pc); await phone.go(); assert.equal(pc.view(), phone.view());
  assert.ok(phone.S.inbox.some((i) => i.text === 'written on the PC before it followed')); assert.equal(pc.mv.st.phase, 'done');
  assert.equal([...cf.dbs.values()][0].db.prepare('SELECT COUNT(*) AS n FROM devices').get().n, 2);
});

test('a device that follows late: both sides are kept, and the later change of a name wins', async () => {
  const { cloud, cf, phone } = await person(), pc = new Device(cloud, { name: 'PC' }); await pc.signIn('sam@example.com'); await pc.go(); await start(phone, cf); await run(phone);
  pc.S.clients[0].name = 'Renamed on the PC'; await pc.go(); await new Promise((r) => setTimeout(r, 5)); phone.S.clients[0].projects[0].name = 'Renamed on the phone'; importChat(phone, 'After the move'); await phone.go();
  const note = CVMove.noteIn(pc.desk.ledger); await pc.moveInto(cf, (o) => o.joinCode({ address: note.a, code: note.c }), { left: true }); await run(pc); await phone.go(); await pc.go(); assert.equal(pc.view(), phone.view());
  assert.equal(phone.S.clients[0].name, 'Renamed on the PC'); assert.equal(pc.S.clients[0].projects[0].name, 'Renamed on the phone'); assert.ok(pc.S.inbox.some((i) => i.name === 'After the move'));
});

test('files this device never held come straight from the old cloud', async () => {
  const { cloud, cf } = await person(), small = new Device(cloud, { name: 'Small phone' }); await small.signIn('sam@example.com'); small.sync.host.wants = (r) => small.desk.isPayload(r) || r.n < 1e6; await small.go();
  const big = [...small.S.inbox.find((i) => i.name === 'Nova Medical').media.values()].find((b) => b.size === 9e6); assert.ok(!(await small.acct.shelf.hasFile(big.ref)));
  await start(small, cf); small.sync.host.wants = (r) => small.desk.isPayload(r) || r.n < 1e6; await run(small); assert.equal(small.mv.st.phase, 'done'); assert.equal(small.mv.st.missing, 0);
  const h = [...small.S.inbox.find((i) => i.name === 'Nova Medical').media.values()].find((b) => b.size === 9e6); assert.ok(!(await small.acct.shelf.hasFile(h.ref)), 'and it takes no room here'); assert.deepEqual(new Uint8Array(await (await h.get()).arrayBuffer()).subarray(0, 3), new Uint8Array([5, 5, 5]));
});

test('it goes on after the app was closed or the connection broke, wherever that was', async () => {
  for (const stop of [1, 2, 4, 7, 12, 20, 33]) {
    const { cf, phone } = await person(), was = phone.view(); await start(phone, cf); await phone.acct.setMethod('pin', '274913'); let n = 0;
    const write = phone.acct.shelf.db.write; phone.acct.shelf.db.write = async (l) => { if (++n > stop) throw new Error('closed'); return write(l); };
    await run(phone).catch(() => {}); const send = cf.send; phone.start(); await phone.own(cf); await phone.acct.unlockPin('274913'); await phone.useOwn(); assert.ok(phone.mv, 'the move is remembered');
    let k = 0; cf.send = async (q) => { if (q.method === 'PUT' && ++k === 2) throw Object.assign(new Error('x'), { code: 'offline' }); return send(q); }; phone.acct.send = cf.send;
    await phone.mv.copy(phone.desk); await phone.go().catch(says('offline')); await phone.go(); await phone.go(); assert.equal(phone.view(), was, 'stopped at ' + stop); assert.equal(phone.mv.st.phase, 'done'); assert.equal(phone.mv.st.missing, 0);
  }
});

test('a file that no cloud has is named, and is there once another device brings it', async () => {
  const { cloud, cf, phone } = await person(), pc = new Device(cloud, { name: 'PC' }); await pc.signIn('sam@example.com'); await pc.go(); phone.sync.host.wants = () => false;
  // the PC added a file and went offline before it was uploaded
  importChat(pc, 'Late file', undefined, [['late.jpg', jpg(800, 9)]]); await pc.desk.save(); const up = pc.sync.upload; pc.sync.upload = async () => {}; await pc.go(); pc.sync.upload = up; await phone.go();
  await start(phone, cf); await run(phone); assert.equal(phone.mv.st.phase, 'done'); assert.ok(phone.mv.st.missing >= 1); assert.equal(phone.sync.state.files, 0);
  await pc.go(); const note = CVMove.noteIn(pc.desk.ledger); await pc.moveInto(cf, (o) => o.joinCode({ address: note.a, code: note.c }), { left: true }); await run(pc); await phone.go(); await phone.go();
  assert.equal(phone.mv.st.missing, 0); assert.equal(pc.view(), phone.view());
});

test('a vault that was only on this device moves too, and its open copy can go afterwards', async () => {
  const cf = new Cloudflare(), d = await new Device(new Cloud()).local(); fill(d); await d.desk.save(); const was = d.view(); await start(d, cf); await assert.rejects(async () => { await d.mv.dropLocal(); assert.equal((await (await d.disk.open('cv-local')).entries('file')).length, 0); });
  await run(d); assert.equal(d.view(), was); assert.equal(d.mv.st.phase, 'done'); await d.mv.dropLocal(); assert.equal((await (await d.disk.open('cv-local')).entries('file')).length, 0); await d.go(); assert.equal(d.view(), was);
});

test('it can join a vault that is there already, and the free limit of a day only slows it down', async () => {
  const { cf, phone } = await person(), got = await setup(cf); let key; const db = () => [...cf.dbs.values()][0].db;
  const other = await new Device(new Cloud(), { name: 'Other' }).own(cf); key = (await other.acct.create(got)).recoveryKey; await other.useOwn(); importChat(other, 'Was here before'); await other.go();
  db().prepare('UPDATE vault SET day = ?, day_n = 949').run(new Date(cf.now).toISOString().slice(0, 10)); await phone.moveInto(cf, (o) => o.join({ address: got.address, recoveryKey: key })); await phone.go(); await phone.mv.copy(phone.desk); await assert.rejects(phone.go(), says('full_day')); assert.notEqual(phone.mv.st.phase, 'done');
  cf.now += 864e5; await phone.go(); await phone.go(); assert.equal(phone.mv.st.phase, 'done'); assert.ok(phone.S.inbox.some((i) => i.name === 'Was here before')); await other.go(); assert.equal(other.view(), phone.view());
});

test('what was deleted stays deleted, and a second look finds nothing left to do', async () => {
  const { cf, phone } = await person(); const id = phone.S.clients[0].id, pid = phone.S.clients[0].projects[0].id; phone.S.clients = []; delete phone.S.store[pid]; await phone.desk.save({ wipe: new Set([id, pid]) }); await phone.go();
  await start(phone, cf); await run(phone); assert.equal(phone.S.clients.length, 0); assert.equal(phone.mv.st.phase, 'done'); const n = cf.log.length; await phone.mv.copy(phone.desk); assert.equal(await phone.mv.copy(phone.desk), 0); assert.equal(cf.log.length, n);
});

test('a code lets in one device, once, for ten minutes', async () => {
  const cf = new Cloudflare(), got = await setup(cf), a = await new Device(new Cloud()).own(cf); await a.acct.create(got); await a.useOwn(); importChat(a); await a.go();
  const join = async (code, address = got.address) => { const d = await new Device(new Cloud(), { name: 'PC' }).own(cf); await d.acct.joinCode({ address, code }); return d.useOwn(); };
  const one = await a.acct.invite(); assert.match(one.code, /^([0-9A-Z]{4}-){4}[0-9A-Z]{4}$/); const b = await join(one.code.toLowerCase()); await b.go(); assert.equal(b.view(), a.view()); await assert.rejects(join(one.code), says('wrong_code'));
  const two = await a.acct.invite(); cf.now += 11 * 60e3; await assert.rejects(join(two.code), says('wrong_code')); const x = await a.acct.invite(), y = await a.acct.invite(); await assert.rejects(join(x.code), says('wrong_code')); await join(y.code);
  await assert.rejects(join('nope'), says('bad_code')); await assert.rejects(join(C.newCode()), says('wrong_code')); await assert.rejects(join(y.code, 'evil.example.com'), says('bad_address'));
  const seen = JSON.stringify(cf.log.filter((l) => !l.url.includes('api.cloudflare.com'))); for (const c of [one.code, two.code, y.code]) assert.ok(!seen.includes(c) && !seen.includes(c.replace(/-/g, '')));
  const stranger = await cf.send({ method: 'POST', url: CVOwn.urlOf(got.address) + '/v1/invites', key: '', body: new TextEncoder().encode('{"kind":"device"}') }); assert.equal(stranger.status, 401);
});

test('a cloud from an older version gets the newest service, and keeps its vault', async () => {
  const cf = new Cloudflare(), got = await setup(cf), a = await new Device(new Cloud()).own(cf); await a.acct.create(got); await a.useOwn(); importChat(a); await a.go(); const was = a.view(), db = [...cf.dbs.values()][0].db; db.exec('DROP TABLE invites'); await assert.rejects(a.acct.invite());
  const s = new CVCloud.Setup({ key: KEY, send: cf.send, code, schema, wait: async () => {} }); await s.accounts(); await assert.rejects(s.update(ACCOUNT, 'vault-other'), says('cf_other_account')); await s.update(ACCOUNT, got.address);
  let v = 0; for (let i = 0; i < 5 && v < CVOwn.VERSION; i++) v = await a.acct.version().catch(() => 0); assert.ok(v >= CVOwn.VERSION); await a.acct.invite(); await a.go(); assert.equal(a.view(), was); await assert.rejects(a.acct.api.call('POST', 'setup', { token: s.pass, json: { uid: C.newId(16), recAuth: C.b64u(C.random(32)), recWrap: C.b64u(C.random(60)) } }), says('taken'));
});
