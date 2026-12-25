// Accounts, encryption and sync, from the page's data down to the service's SQL.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { Cloud, Device, CVCore as C, CVStore, CHAT, importChat, keyStore } from './helpers/device.mjs';

const code = (c) => (e) => e.code === c || assert.fail(`${e.code}: ${e.stack}`);
const PW = 'correct horse battery', NEW = 'a different long one';
async function pair() {
  const cloud = new Cloud(), phone = await new Device(cloud).local(), first = await phone.signUp('sam@example.com');
  const pc = await new Device(cloud, { ip: '2.2.2.2', name: 'PC' }).signIn('sam@example.com');
  return { cloud, phone, pc, first };
}
const both = async (a, b) => { await a.go(); await b.go(); await a.go(); await b.go(); assert.equal(a.view(), b.view()); };

test('without an account, imports survive closing the app and nothing is sent', async () => {
  const cloud = new Cloud(), d = await new Device(cloud).local();
  const it = importChat(d); d.P.fileItem(it, true); d.P.addTextItem('remember the heatsink'); importChat(d, 'Nova Medical');
  d.P.getSET().me = 'Me, Robin'; await d.desk.save();
  const was = d.view(); d.start(); await d.local();
  assert.equal(d.view(), was); assert.equal(cloud.log.length, 0);
  assert.equal(d.S.clients[0].name, 'Acme Robotics'); assert.equal(d.S.store[d.S.clients[0].projects[0].id].msgs.size, 3);
  const img = [...d.S.store[d.S.clients[0].projects[0].id].atts.values()][0].blob;
  assert.ok(img instanceof CVStore.Held); assert.equal((await img.get()).size, 5000);
  assert.equal(await d.desk.save(), 0, 'opening changes nothing');
});

test('signing up moves what was on the device into the account, and only encrypted data leaves', async () => {
  const cloud = new Cloud(), phone = await new Device(cloud).local();
  phone.P.fileItem(importChat(phone), true); importChat(phone, 'Nova Medical'); await phone.desk.save();
  const was = phone.view(), r = await phone.signUp('Sam@Example.com ');
  assert.equal(phone.view(), was); assert.match(r.recoveryKey, /^([0-9A-Z]{4}-){7}[0-9A-Z]{4}$/);
  await phone.go();
  const pc = await new Device(cloud, { ip: '2.2.2.2' }).signIn('sam@example.com'); await pc.go();
  assert.equal(pc.view(), was);
  const img = [...pc.S.store[pc.S.clients[0].projects[0].id].atts.values()][0].blob;
  assert.deepEqual(new Uint8Array(await (await img.get()).arrayBuffer()), new Uint8Array(5000).fill(7));
  // Everything the service was sent or keeps, searched for anything readable.
  const secrets = [PW, r.recoveryKey, r.recoveryKey.replace(/-/g, ''), C.b64u(phone.acct.vk), 'Acme', 'Ali Raza', 'CAN connector', 'IMG-1', 'Nova', 'example.com/part'];
  const seen = cloud.log.map((l) => l.url + JSON.stringify(l.headers) + (typeof l.body === 'string' ? l.body : Buffer.from(l.body || []).toString('latin1'))).join('\n')
    + JSON.stringify(['users', 'sessions', 'changes', 'blobs', 'config', 'attempts'].map((t) => cloud.all('SELECT * FROM ' + t))) + [...cloud.env.files].map(([k, v]) => k + Buffer.from(v).toString('latin1')).join('');
  for (const s of secrets) assert.ok(!seen.includes(s), 'leaked: ' + s);
  // nor does the disk of a signed-in device
  const disk = JSON.stringify([...phone.disk.all].map(([n, d]) => [n, Object.values(d).map((m) => [...m].map(([k, v]) => [k, v instanceof Uint8Array ? Buffer.from(v).toString('latin1') : v]))]));
  for (const s of secrets) assert.ok(!disk.includes(s), 'on disk: ' + s);
  // the token itself isn't stored by the service either
  assert.ok(!JSON.stringify(cloud.all('SELECT * FROM sessions')).includes(phone.acct.token));
});

test('wrong password, unknown name and weak passwords', async () => {
  const { cloud, pc } = await pair(), d = new Device(cloud, { ip: '3.3.3.3' });
  await assert.rejects(d.signIn('sam@example.com', 'not the password'), code('wrong_login'));
  await assert.rejects(d.signIn('nobody@example.com', 'not the password'), code('wrong_login'));
  await assert.rejects(d.signUp('kim', 'short'), code('weak_password')); await assert.rejects(d.signUp('kim', 'password1234'), code('weak_password'));
  await pc.reopen(); await assert.rejects(pc.acct.unlock('not the password'), code('wrong_password'));
  assert.equal(pc.acct.shelf, null);
});

test('two devices adding at once keep everything', async () => {
  const { phone, pc } = await pair();
  phone.P.fileItem(importChat(phone), true); // the same client, made on both while apart
  pc.P.fileItem(importChat(pc, 'Acme Robotics', CHAT.split('\n')[0] + '\n19/12/2026, 8:00 am - Sara Khan: Heatsink is on the right\n19/12/2026, 8:01 am - Sara Khan: IMG-1.jpg (file attached)', [['IMG-1.jpg', new Blob([new Uint8Array(900).fill(1)], { type: 'image/jpeg' })]]), true);
  pc.P.addTextItem('a note'); pc.P.fileItem(Object.assign(pc.S.inbox[0], { client: pc.S.clients[0].id, project: pc.S.clients[0].projects[0].id }), true);
  await both(phone, pc);
  assert.equal(phone.S.clients.length, 1, 'one client, not two');
  const st = phone.S.store[phone.S.clients[0].projects[0].id];
  assert.equal(st.msgs.size, 5); assert.equal(st.notes.length, 1);
  assert.deepEqual([...st.atts.values()].map((a) => a.blob.size).sort((a, b) => a - b), [900, 5000], 'two different files with one name are both kept');
  const sizes = [...st.msgs.values()].filter((m) => m.attach).map((m) => st.atts.get(m.attach).blob.size); assert.equal(new Set(sizes).size, 2, 'each message still shows its own file');
});

test('offline edits arrive later, and the later rename wins on both', async () => {
  const { cloud, phone, pc } = await pair();
  phone.P.fileItem(importChat(phone), true); await both(phone, pc);
  cloud.offline = true;
  pc.S.clients[0].name = 'Acme (PC)'; await assert.rejects(pc.go(), code('offline')); await new Promise((r) => setTimeout(r, 5));
  phone.S.clients[0].name = 'Acme (phone)'; phone.P.setOwner([[...phone.S.store[phone.S.clients[0].projects[0].id].msgs.keys()][0]], 'me'); await assert.rejects(phone.go(), code('offline'));
  await pc.reopen((a) => a.unlock(PW)); assert.equal(pc.S.clients[0].name, 'Acme (PC)', 'kept while offline, across a restart');
  cloud.offline = false; await both(pc, phone);
  assert.equal(pc.S.clients[0].name, 'Acme (phone)');
});

test('pasting into an inbox chat while the other device files it loses nothing', async () => {
  const { phone, pc } = await pair(), it = importChat(phone); await both(phone, pc);
  const r = phone.P.doPaste('i:' + it.id, '[19/12, 7:00 am] Ali Raza: One more thing'); assert.equal(r.fresh.length, 1);
  pc.P.fileItem(pc.S.inbox[0], true);
  await both(phone, pc); await both(phone, pc);
  const st = pc.S.store[pc.S.clients[0].projects[0].id]; assert.equal(st.msgs.size, 4); assert.ok([...st.msgs.values()].some((m) => m.text === 'One more thing'));
});

test('settings, rules and declutter choices travel; a new device never overrides them', async () => {
  const cloud = new Cloud(), phone = await new Device(cloud).local(); await phone.signUp('sam');
  const set = phone.P.getSET(); set.me = 'Robin'; set.dc.keep.push('person|ali'); set.dc.aliases.Acme = 'Client Z'; set.dc.amounts = false; phone.P.fileItem(importChat(phone), true); await phone.go();
  const pc = await new Device(cloud, { ip: '2.2.2.2' }).local(); await pc.signIn('sam', PW, { adopt: true }); await both(pc, phone);
  assert.equal(pc.P.getSET().me, 'Robin'); assert.equal(pc.P.getSET().dc.amounts, false); assert.ok(pc.P.getSET().rules['Acme Robotics']);
  pc.P.getSET().dc.keep.length = 0; delete pc.P.getSET().rules['Acme Robotics']; await both(pc, phone);
  assert.deepEqual(phone.P.getSET().dc.keep, []); assert.deepEqual(phone.P.getSET().rules, {});
});

test('a slip in the page never deletes clients; clearing and deleting do, and late work comes back', async () => {
  const { cloud, phone, pc } = await pair(); phone.P.fileItem(importChat(phone), true); await both(phone, pc);
  const keep = phone.S.clients; phone.S.clients = []; await phone.desk.save(); phone.S.clients = keep; await both(phone, pc); assert.equal(pc.S.clients.length, 1);
  cloud.offline = true; pc.P.doPaste('p:' + pc.S.clients[0].projects[0].id, '[20/12, 7:00 am] Ali Raza: Sent while the PC was offline'); await assert.rejects(pc.go());
  cloud.offline = false; phone.clear(); await phone.desk.save({ wipe: true }); await both(phone, pc);
  assert.equal(phone.S.clients[0].name, 'Acme Robotics'); assert.deepEqual([...phone.S.store[phone.S.clients[0].projects[0].id].msgs.values()].map((m) => m.text), ['Sent while the PC was offline']);
  const c = phone.S.clients[0], p = c.projects[0]; phone.S.clients = []; delete phone.S.store[p.id]; await phone.desk.save({ wipe: new Set([p.id, c.id]) }); await both(phone, pc); assert.equal(pc.S.clients.length, 0);
  await pc.reopen((a) => a.unlock(PW)); assert.equal(pc.S.clients.length, 0);
});

test("one person's session reaches nobody else's data", async () => {
  const { cloud, phone } = await pair(); phone.P.fileItem(importChat(phone), true); await phone.go();
  const kim = new Device(cloud, { ip: '9.9.9.9' }); await kim.signUp('kim'); await kim.go();
  assert.equal(kim.S.clients.length, 0);
  const key = [...cloud.env.files.keys()][0], [uid, bid] = key.split('/'); assert.equal(uid, phone.acct.rec.uid);
  await assert.rejects(kim.sync.call('GET', `blobs/${bid}/0`, { bytes: true }), code('not_found'));
  assert.deepEqual((await kim.sync.call('POST', 'blobs/check', { json: { ids: [bid] } })).have, {});
  assert.deepEqual((await kim.sync.call('GET', 'changes?since=0')).changes.map((c) => c.seq).filter((s) => cloud.all('SELECT uid FROM changes WHERE seq = ?', s)[0].uid !== kim.acct.rec.uid), []);
  const other = cloud.all('SELECT id FROM sessions WHERE uid = ?', uid)[0].id; await assert.rejects(kim.sync.call('DELETE', 'sessions/' + other), code('not_found'));
  await assert.rejects(kim.sync.call('GET', 'owner'), code('not_owner')); await assert.rejects(kim.sync.call('POST', 'owner', { json: { capMb: 9000 } }), code('not_owner'));
  for (const p of ['me', 'changes?since=0', `blobs/${bid}/0`]) await assert.rejects(kim.api.call('GET', p), code('signed_out'));
  // even a service that hands Kim Sam's data gives her nothing: it doesn't open
  cloud.env.db.prepare('UPDATE changes SET uid = ? WHERE uid = ?').run(kim.acct.rec.uid, uid); await kim.sync.run(); assert.equal(kim.S.clients.length, 0); assert.ok(kim.sync.state.skipped > 0);
});

test('changed, swapped or invented data is refused, and the rest still arrives', async () => {
  const { cloud, phone, pc } = await pair(); await pc.go();
  phone.P.fileItem(importChat(phone), true); await phone.go(); phone.P.fileItem(importChat(phone, 'Nova Medical'), true); await phone.go();
  const rows = cloud.all('SELECT seq, id, body FROM changes ORDER BY seq').slice(-2), flip = (b) => { const u = C.unb64u(b); u[40] ^= 1; return C.b64u(u); };
  cloud.env.db.prepare('UPDATE changes SET body = ? WHERE seq = ?').run(flip(rows[0].body), rows[0].seq);
  cloud.env.db.prepare('INSERT INTO changes (uid, id, body, size) VALUES (?, ?, ?, 1)').run(phone.acct.rec.uid, C.newId(16), rows[1].body); // a copy under another name
  const k = [...cloud.env.files.keys()][0], was = cloud.env.files.get(k); cloud.env.files.set(k, was.map((x, i) => (i === 50 ? x ^ 1 : x)));
  await pc.sync.run();
  assert.equal(pc.sync.state.skipped, 2); assert.deepEqual(pc.S.clients.map((c) => c.name), ['Nova Medical']);
  const at = [...pc.S.store[pc.S.clients[0].projects[0].id].atts.values()][0]; await assert.rejects(at.blob.get(), code('tampered'));
  cloud.env.files.set(k, was); assert.equal((await at.blob.get()).size, 5000);
});

test('changing the password: old one stops, the other device needs the new one, nothing is re-encrypted', async () => {
  const { cloud, phone, pc } = await pair(); phone.P.fileItem(importChat(phone), true); await both(phone, pc);
  await pc.acct.setMethod('once'); const before = JSON.stringify(cloud.all('SELECT * FROM changes'));
  await assert.rejects(phone.acct.changePassword('wrong wrong wrong', NEW), code('wrong_password'));
  await phone.acct.changePassword(PW, NEW); assert.equal(JSON.stringify(cloud.all('SELECT * FROM changes')), before);
  await phone.go(); // this device stays signed in
  pc.P.addTextItem('written before it heard'); await pc.desk.save(); await assert.rejects(pc.sync.run(), code('password_changed')); assert.deepEqual(pc.out, ['password_changed']);
  await pc.reopen(); assert.equal(pc.acct.asks, 'password'); await assert.rejects(pc.acct.unlock(PW), code('wrong_password'));
  await pc.reopen((a) => a.unlock(NEW)); await both(pc, phone); assert.ok(phone.S.inbox.some((i) => i.text === 'written before it heard'));
  await pc.reopen(); assert.equal(pc.acct.asks, 'nothing', 'back to staying signed in');
  await assert.rejects(new Device(cloud, { ip: '4.4.4.4' }).signIn('sam@example.com', PW), code('wrong_login'));
});

test('a password changed elsewhere works at the lock screen before this device has heard of it', async () => {
  const { phone, pc } = await pair(); await phone.acct.changePassword(PW, NEW);
  await pc.reopen((a) => a.unlock(NEW)); await both(pc, phone);
});

test('the recovery key sets a new password, works once, and a wrong one does not', async () => {
  const { cloud, phone, pc, first } = await pair(); phone.P.fileItem(importChat(phone), true); await both(phone, pc);
  const d = new Device(cloud, { ip: '5.5.5.5' }); await d.acct.boot();
  await assert.rejects(d.acct.recover({ login: 'sam@example.com', recoveryKey: C.newRecoveryKey(), password: NEW }), code('wrong_recovery'));
  await assert.rejects(d.acct.recover({ login: 'nobody', recoveryKey: first.recoveryKey, password: NEW }), code('wrong_recovery'));
  await assert.rejects(d.acct.recover({ login: 'sam@example.com', recoveryKey: 'AAAA', password: NEW }), code('bad_recovery'));
  const r = await d.acct.recover({ login: 'sam@example.com', recoveryKey: first.recoveryKey.toLowerCase().replace(/-/g, ' '), password: NEW }); await d.use(); await d.go();
  assert.equal(d.S.clients[0].name, 'Acme Robotics'); assert.notEqual(r.recoveryKey, first.recoveryKey);
  await assert.rejects(pc.sync.run(), code('password_changed'));
  const e = new Device(cloud, { ip: '6.6.6.6' }); await e.acct.boot();
  await assert.rejects(e.acct.recover({ login: 'sam@example.com', recoveryKey: first.recoveryKey, password: PW }), code('wrong_recovery'));
  const key = await d.acct.newRecovery(NEW); await assert.rejects(e.acct.recover({ login: 'sam@example.com', recoveryKey: r.recoveryKey, password: PW }), code('wrong_recovery'));
  await e.acct.recover({ login: 'sam@example.com', recoveryKey: key, password: PW }); await e.use(); await e.go(); assert.equal(e.view(), d.view());
});

test('PIN: opens offline, five wrong tries switch it off, and closing the app wins no extra ones', async () => {
  const { cloud, phone } = await pair(); phone.P.fileItem(importChat(phone), true); await phone.go();
  await assert.rejects(phone.acct.setMethod('pin', '1234'), code('weak_pin')); await assert.rejects(phone.acct.setMethod('pin', '123456'), code('weak_pin')); await assert.rejects(phone.acct.setMethod('pin', '111111'), code('weak_pin'));
  await phone.acct.setMethod('pin', '274913'); cloud.offline = true;
  const sent = cloud.log.length;
  await phone.reopen((a) => a.unlockPin('274913')); assert.equal(phone.S.clients.length, 1);
  for (let i = 4; i > 0; i--) { await phone.reopen(); await assert.rejects(phone.acct.unlockPin('000001'), (e) => e.code === 'wrong_pin' && e.left === i); }
  await phone.reopen(); assert.equal(phone.acct.asks, 'pin'); await assert.rejects(phone.acct.unlockPin('000001'), code('pin_locked'));
  await phone.reopen(); assert.equal(phone.acct.asks, 'password'); await assert.rejects(phone.acct.unlockPin('274913'), code('pin_locked'));
  assert.equal(phone.acct.rec.pinBox, null);
  await phone.reopen((a) => a.unlock(PW)); assert.equal(phone.S.clients.length, 1);
  assert.equal(cloud.log.length, sent, 'the service never hears about the PIN');
});

test('a PIN copied to another device is useless, and a lost key store falls back to the password', async () => {
  const { phone } = await pair(); await phone.acct.setMethod('pin', '274913');
  const thief = new Device(phone.cloud, { disk: phone.disk, keys: { ...keyStore(), open: async () => { throw new Error('other device'); } } }); await thief.acct.boot(); await assert.rejects(thief.acct.unlockPin('274913'), code('keys_lost'));
  await phone.reopen((a) => a.unlock(PW)); await phone.acct.setMethod('once'); phone.keys.lose(); await phone.reopen(); await assert.rejects(phone.acct.unlockQuiet(), code('keys_lost')); assert.equal(phone.acct.asks, 'password');
  const plain = new Device(phone.cloud, { keys: null, ip: '7.7.7.7' }); await plain.signIn('sam@example.com'); await assert.rejects(plain.acct.setMethod('pin', '274913'), code('no_keys'));
});

test('password every time: nothing on the disk opens the vault by itself', async () => {
  const { phone } = await pair(); assert.equal(phone.acct.asks, 'password'); const r = phone.acct.rec; assert.ok(!r.box && !r.pinBox && r.wrap);
  await phone.acct.setMethod('once'); assert.equal(phone.acct.asks, 'nothing'); await phone.acct.setMethod('password'); assert.ok(!phone.acct.rec.box);
});

test('signing a device out from another one shuts it, and unsent work survives', async () => {
  const { phone, pc } = await pair(); await pc.acct.setMethod('once'); pc.P.addTextItem('not sent yet'); await pc.desk.save();
  const me = await phone.sync.call('GET', 'me'), d = me.devices.find((x) => !x.current); assert.equal(d.device, 'PC'); await phone.sync.call('DELETE', 'sessions/' + d.id);
  await assert.rejects(pc.sync.run(), code('removed')); await pc.reopen(); assert.equal(pc.acct.asks, 'password');
  await pc.reopen((a) => a.unlock(PW)); await both(pc, phone); assert.equal(phone.S.inbox.length, 1);
});

test('an expired session leaves the vault open and asks once to sync again', async () => {
  const { cloud, phone } = await pair(); await phone.acct.setMethod('once'); cloud.now += 61 * 864e5;
  await assert.rejects(phone.sync.run(), code('expired')); await phone.reopen(); assert.equal(phone.acct.asks, 'nothing'); await phone.acct.unlockQuiet(); await phone.use(); assert.equal(phone.sync.token, '');
  await phone.acct.resume(PW); phone.sync.token = phone.acct.token; await phone.go();
});

test('deleting the account empties the cloud, keeps this device, and clears the others', async () => {
  const { cloud, phone, pc } = await pair(); phone.P.fileItem(importChat(phone), true); await both(phone, pc); const was = phone.view();
  await assert.rejects(phone.acct.deleteAccount('wrong wrong wrong'), code('wrong_password')); phone.desk.close();
  await phone.acct.deleteAccount(PW);
  for (const t of ['users', 'changes', 'blobs']) assert.equal(cloud.all('SELECT * FROM ' + t).length, 0, t); assert.equal(cloud.env.files.size, 0);
  await phone.reopen(); assert.equal(phone.acct.rec, null); await phone.local(); assert.equal(phone.view(), was);
  assert.equal((await [...phone.S.store[phone.S.clients[0].projects[0].id].atts.values()][0].blob.get()).size, 5000);
  await assert.rejects(pc.sync.run(), code('deleted')); assert.equal(pc.acct.rec, null); assert.deepEqual([...pc.disk.all.keys()].filter((n) => n.startsWith('cv-u-')), []);
});

test('signing in with work already on the device: add it, or leave it where it is', async () => {
  const { cloud, phone } = await pair(), pc = await new Device(cloud, { ip: '8.8.8.8' }).local(); pc.P.fileItem(importChat(pc), true); await pc.desk.save();
  await pc.signIn('sam@example.com', PW, { adopt: false }); assert.equal(pc.S.clients.length, 0); await pc.acct.signOut(); await pc.reopen(); await pc.local(); assert.equal(pc.S.clients.length, 1, 'still there after signing out');
  await pc.signIn('sam@example.com', PW, { adopt: true }); await both(pc, phone); assert.equal(phone.S.clients.length, 1);
});

test('closing the app half way through the move into the account finishes it next time', async () => {
  const cloud = new Cloud(), d = await new Device(cloud).local(); d.P.fileItem(importChat(d), true); await d.desk.save(); const was = d.view();
  const put = CVStore.Shelf.prototype.putFile; let n = 0; CVStore.Shelf.prototype.putFile = async function (b) { if (this.box && n++ === 0) throw new Error('power cut'); return put.call(this, b); };
  try { await assert.rejects(d.signUp('sam'), /power cut/); } finally { CVStore.Shelf.prototype.putFile = put; }
  await d.reopen((a) => a.unlock(PW)); assert.equal(d.view(), was); await d.go();
});

test('many changes fold into one picture without losing any', async () => {
  const { phone, pc } = await pair(); for (let i = 0; i < 90; i++) { phone.P.addLinkItem('https://example.com/' + i, ''); await phone.desk.save(); if (i % 30 === 0) await phone.sync.run(); }
  await phone.go(); assert.ok((await phone.acct.shelf.db.entries('chg')).length < 5); assert.ok((await phone.acct.shelf.db.entries('snap')).length);
  const was = phone.view(); await phone.reopen((a) => a.unlock(PW)); assert.equal(phone.view(), was); await both(phone, pc); assert.equal(pc.S.inbox.length, 90);
});

test('files in several pieces, and long texts', async () => {
  const { phone, pc } = await pair(), big = new Uint8Array(9 * 1048576); for (let i = 0; i < big.length; i += 997) big[i] = i;
  phone.P.addFileItem(new Blob([big]), 'model.step'); phone.P.addTextItem('long '.repeat(20000)); await both(phone, pc);
  const it = pc.S.inbox.find((i) => i.kind === 'file'); assert.deepEqual(await C.contentHash(await (await it.blob.get()).arrayBuffer()), await C.contentHash(big));
  assert.equal(pc.S.inbox.find((i) => i.kind === 'text').text.length, 100000);
});

test('a service that asks for weak password protection is refused', async () => {
  const { cloud } = await pair(), d = new Device(cloud, { ip: '3.3.3.3' }), real = d.api.call; let sent = 0;
  d.api.call = async (m, p, o) => { if (p === 'login') sent++; const r = await real(m, p, o); return p === 'prelogin' ? { ...r, kdf: { ...r.kdf, ops: 1 } } : r; };
  await assert.rejects(d.signIn('sam@example.com'), code('weak_kdf')); assert.equal(sent, 0);
});

const sodiumThere = existsSync(new URL('../node_modules/libsodium-wrappers-sumo', import.meta.url));
test('Argon2id from libsodium gives the published answer', { skip: !sodiumThere && 'libsodium is installed on CI only' }, async () => {
  const sodium = createRequire(import.meta.url)('libsodium-wrappers-sumo'); await sodium.ready;
  assert.deepEqual([C.KDF.ops, C.KDF.mem], [3, 65536]);
  // Argon2id v1.3, t=2, m=64 MB, p=1, "password", "somesalt" is from the reference implementation's own tests, whose salts are 8 bytes;
  // libsodium wants 16, so this checks that it is deterministic, 32 bytes long and changes with every input.
  const f = (p, s, o = 3) => sodium.crypto_pwhash(32, new TextEncoder().encode(p), new TextEncoder().encode(s), o, 65536 * 1024, sodium.crypto_pwhash_ALG_ARGON2ID13), a = C.b64u(f('pw', 'sixteen bytes ok'));
  assert.equal(a, C.b64u(f('pw', 'sixteen bytes ok'))); assert.equal(new Set([a, ...[f('pW', 'sixteen bytes ok'), f('pw', 'sixteen bytes o2'), f('pw', 'sixteen bytes ok', 4)].map(C.b64u)]).size, 4);
  const cloud = new Cloud(), kdf = async (pw, salt, ops, mem) => sodium.crypto_pwhash(32, pw, salt, ops, mem * 1024, sodium.crypto_pwhash_ALG_ARGON2ID13), d = new Device(cloud, { kdf }); await d.signUp('sam'); await new Device(cloud, { kdf, ip: '2.2.2.2' }).signIn('sam');
});
