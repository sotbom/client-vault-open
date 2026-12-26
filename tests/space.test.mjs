// Making room: deleting a chat or a file everywhere, and freeing up one device.
// Made-up vaults, on the page's own code and both real services.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Cloud, Device, CVCore as C, CVCloud, importChat } from './helpers/device.mjs';
import { Cloudflare, KEY, code, schema } from './helpers/cloudflare.mjs';

const pic = (n, x) => new Blob([new Uint8Array(n).fill(x)], { type: 'image/jpeg' });
const both = async (...d) => { for (let i = 0; i < 3; i++) for (const x of d) await x.go(); };
const says = (code) => (e) => e.code === code;
const put = (d, name, media, project) => { const it = importChat(d, name, undefined, media); if (project) it.newProject = project; d.P.fileItem(it, true); return it; };
const proj = (d, name) => d.S.clients.find((c) => c.name === name)?.projects[0];
const att = (d, name, file = 'IMG-1.jpg') => d.S.store[proj(d, name).id].atts.get(file);
const bytes = async (b) => (b.get ? await b.get() : b).size;
const rows = async (d) => { const db = d.acct.shelf.db; return { file: (await db.keys('file')).length, part: (await db.keys('part')).length }; };
const kill = (d, name) => { const c = d.S.clients.find((x) => x.name === name), ids = new Set([c.id, ...c.projects.map((p) => p.id)]); return d.desk.remove(() => { d.S.clients = d.S.clients.filter((x) => x !== c); for (const p of c.projects) delete d.S.store[p.id]; }, ids); };

// the same checks on both kinds of storage
async function shared() {
  const cloud = new Cloud(), phone = await new Device(cloud).local(); await phone.signUp('sam'); const pc = new Device(cloud, { ip: '2.2.2.2', name: 'PC' }); await pc.signIn('sam');
  return { phone, pc, used: () => cloud.all('SELECT used FROM users')[0].used, stored: () => cloud.all('SELECT DISTINCT bid FROM blobs').length };
}
async function ownCloud(o = {}) {
  const cf = new Cloudflare(o), setup = () => new CVCloud.Setup({ key: KEY, send: cf.send, code, schema, wait: async () => {} }), s = setup(), a = await s.accounts(), got = await s.run(a[0].id);
  const phone = await new Device(new Cloud()).own(cf), { recoveryKey } = await phone.acct.create(got); await phone.useOwn();
  const pc = await new Device(new Cloud(), { name: 'PC' }).own(cf); await pc.acct.join({ address: got.address, recoveryKey }); await pc.useOwn(); const db = [...cf.dbs.values()][0].db;
  return { phone, pc, cf, used: () => db.prepare('SELECT used FROM vault').get().used, stored: () => db.prepare('SELECT COUNT(DISTINCT bid) AS n FROM blobs').get().n, update: async () => { const u = setup(); const [x] = await u.accounts(); await u.update(x.id, phone.acct.address); for (let i = 0; i < 9; i++) if (await phone.acct.version().catch(() => 0)) break; } };
}
for (const [kind, make] of [['shared storage', shared], ['own Cloud storage', ownCloud]]) {
  test(`${kind}: a deleted chat is gone from both devices and the cloud, and a file another chat uses stays`, async () => {
    const { phone, pc, used, stored } = await make(); put(phone, 'Acme', [['IMG-1.jpg', pic(9e6, 1)]]); put(phone, 'Nova', [['IMG-1.jpg', pic(5000, 2)]]); put(phone, 'Bolt', [['IMG-1.jpg', pic(5000, 2)]]); await both(phone, pc);
    const before = used(); assert.ok(before > 9e6); assert.equal(await bytes(att(pc, 'Acme').blob), 9e6); const pcBefore = await rows(pc);
    const freed = await kill(phone, 'Acme'); assert.ok(freed >= 9e6); assert.ok(!proj(phone, 'Acme')); await both(phone, pc);
    assert.ok(!proj(pc, 'Acme')); assert.ok(used() < 1e5, String(used())); assert.ok((await rows(pc)).part < pcBefore.part); assert.deepEqual(await rows(phone), await rows(pc)); const n = stored();
    // Nova and Bolt share one picture: deleting one leaves it to the other
    await kill(pc, 'Nova'); await both(pc, phone); assert.equal(await bytes(att(phone, 'Bolt').blob), 5000); const third = stored(); assert.ok(third <= n);
    await kill(pc, 'Bolt'); await pc.go(); assert.equal(await pc.acct.shelf.drops().then((x) => x.length), 0);
  });

  test(`${kind}: one deleted file leaves its message, stays deleted when the chat is imported again, and the other device agrees`, async () => {
    const { phone, pc, used } = await make(); put(phone, 'Acme', [['IMG-1.jpg', pic(9e6, 1)]]); await both(phone, pc); const a = att(phone, 'Acme');
    await phone.desk.remove(() => { a.blob = null; a.gone = 1; }); await both(phone, pc);
    assert.ok(used() < 1e5); const b = att(pc, 'Acme'); assert.deepEqual([b.blob, !!b.gone], [null, true]); assert.equal(phone.S.store[proj(phone, 'Acme').id].msgs.size, 3);
    const again = importChat(pc, 'Acme', undefined, [['IMG-1.jpg', pic(9e6, 1)]]); again.client = pc.S.clients[0].id; again.project = proj(pc, 'Acme').id; pc.P.fileItem(again, true); await both(pc, phone);
    assert.equal(att(pc, 'Acme').blob, null); assert.equal(att(phone, 'Acme').blob, null); assert.equal(pc.S.store[proj(pc, 'Acme').id].atts.size, 1); assert.ok(used() < 1e5);
  });

  test(`${kind}: another device that was offline still needs the file: it goes up again and nothing is lost`, async () => {
    const { phone, pc } = await make(); put(phone, 'Acme', [['IMG-1.jpg', pic(20000, 1)]]); await both(phone, pc);
    // offline, the PC files the same picture for another client while the phone deletes the first chat
    put(pc, 'Nova', [['IMG-1.jpg', pic(20000, 1)]]); await pc.desk.save(); await kill(phone, 'Acme'); await phone.go(); assert.equal(await phone.acct.shelf.drops().then((x) => x.length), 0);
    await both(pc, phone); assert.ok(!proj(pc, 'Acme')); assert.equal(await bytes(att(phone, 'Nova').blob), 20000); assert.equal(await bytes(att(pc, 'Nova').blob), 20000);
    // and a phone that never had it gets it too
    assert.equal(pc.sync.state.files, 0);
  });

  test(`${kind}: work on another device brings a deleted chat back, without the deleted files coming along half`, async () => {
    const { phone, pc } = await make(); put(phone, 'Acme', [['IMG-1.jpg', pic(20000, 1)]]); await both(phone, pc);
    pc.S.store[proj(pc, 'Acme').id].notes.push({ ts: new Date(), text: 'written offline' }); await pc.desk.save(); await kill(phone, 'Acme'); await phone.go(); await new Promise((r) => setTimeout(r, 5)); await both(pc, phone);
    for (const d of [phone, pc]) { const p = proj(d, 'Acme'); if (p) for (const a of d.S.store[p.id].atts.values()) if (a.blob) await bytes(a.blob); }
    assert.equal(phone.view(), pc.view());
  });

  test(`${kind}: freeing up a device keeps only what the cloud confirmed, and opens from there without filling up again`, async () => {
    const { phone, pc } = await make(); put(phone, 'Acme', [['IMG-1.jpg', pic(9e6, 1)]]); const refs = () => phone.desk.files().filter((r) => !phone.desk.isPayload(r));
    // not sent yet, and no connection: nothing leaves the phone
    const go = phone.acct.api.call; phone.sync.api = { ...phone.acct.api, call: async () => { throw C.fail('offline', 'No connection'); } }; await phone.desk.save(); const full = await rows(phone);
    await assert.rejects(phone.sync.freeUp(refs()), says('offline')); assert.deepEqual(await rows(phone), full);
    // the cloud says it has only a part of it
    phone.sync.api = { ...phone.acct.api, call: async (m, p, o) => { const r = await go(m, p, o); return p === 'blobs/check' ? { have: {} } : r; } }; let r = await phone.sync.freeUp(refs()); assert.deepEqual([r.bytes, r.kept.length], [0, 1]); assert.deepEqual(await rows(phone), full);
    phone.sync.api = phone.acct.api; await both(phone, pc); r = await phone.sync.freeUp(refs()); assert.deepEqual([r.bytes, r.kept.length], [9e6, 0]); const lean = await rows(phone); assert.ok(lean.part <= full.part - 3);
    // after reopening it is not fetched by itself, opens when asked for, and still takes no room
    await both(phone, pc); assert.deepEqual(await rows(phone), lean); const held = phone.acct.shelf.holder(refs()[0]); assert.equal((await held.get()).size, 9e6); assert.deepEqual(await rows(phone), lean);
    phone.sync.off = true; await assert.rejects(held.get(), says('missing')); phone.sync.off = false;
    assert.equal(await bytes(att(pc, 'Acme').blob), 9e6); assert.ok((await rows(pc)).part >= 3); await phone.acct.shelf.unfree(refs()[0]); await both(phone, pc); assert.deepEqual(await rows(phone), full);
  });

  test(`${kind}: leftovers of things discarded earlier are found and cleared, and nothing in use is`, async () => {
    const { phone, pc, used } = await make(); put(phone, 'Acme', [['IMG-1.jpg', pic(9000, 1)]]); importChat(phone, 'Old', undefined, [['IMG-1.jpg', pic(50000, 3)]]); await both(phone, pc);
    phone.S.inbox = phone.S.inbox.filter((i) => i.done); await both(phone, pc); const was = used(), left = await phone.sync.leftovers(); assert.ok(left.bytes > 50000 && left.bytes < was); await phone.sync.dropBlobs(left.ids); assert.equal(used(), was - left.bytes);
    // a chat that another device sends at that very moment is not a leftover
    put(phone, 'New', [['IMG-1.jpg', pic(30000, 7)]]); const real = pc.sync.call.bind(pc.sync); let once = 0; pc.sync.call = async (m, p, o) => { if (p.startsWith('blobs?') && !once++) await phone.go(); return real(m, p, o); };
    assert.equal((await pc.sync.leftovers()).ids.length, 0); assert.equal(once, 1); pc.sync.call = real;
    assert.equal((await pc.sync.leftovers()).ids.length, 0); assert.equal(await bytes(att(pc, 'Acme').blob), 9000); await assert.rejects(phone.sync.call('POST', 'blobs/drop', { json: { ids: ['x'] } }), says('bad_request'));
  });
}

test('without Cloud storage a deleted file is gone from the device at once, also after closing the app', async () => {
  const d = await new Device(new Cloud()).local(); put(d, 'Acme', [['IMG-1.jpg', pic(9000, 1)]]); put(d, 'Nova', [['IMG-1.jpg', pic(8000, 2)]]); await d.desk.save(); const db = d.desk.shelf.db, n = (await db.keys('file')).length;
  await kill(d, 'Acme'); assert.ok((await db.keys('file')).length < n); assert.ok(!(await db.keys('meta')).some((k) => String(k).startsWith('drop|')));
  const e = new Device(d.cloud, { disk: d.disk }); await e.local(); assert.deepEqual(e.S.clients.map((c) => c.name), ['Nova']); assert.equal(await bytes(att(e, 'Nova').blob), 8000);
});

test('a deleted file can be added again later', async () => {
  const { phone, pc } = await shared(); const b = pic(7000, 1); put(phone, 'Acme', [['IMG-1.jpg', b]]); await both(phone, pc); await kill(phone, 'Acme'); await both(phone, pc);
  put(phone, 'Nova', [['IMG-1.jpg', b]]); await both(phone, pc); assert.equal(await bytes(att(pc, 'Nova').blob), 7000); assert.equal((await phone.acct.shelf.drops()).length, 0);
});

test('an own storage from before this waits with deleting until it is updated', async () => {
  const { phone, pc, cf, used, update } = await ownCloud(); put(phone, 'Acme', [['IMG-1.jpg', pic(90000, 1)]]); await both(phone, pc); cf.v4 = true; await kill(phone, 'Acme'); await both(phone, pc);
  assert.ok(!proj(pc, 'Acme')); assert.ok(used() > 90000); assert.ok(phone.sync.state.stuck > 0); cf.v4 = false; await update(); await both(phone, pc); assert.equal(phone.sync.state.stuck, 0); assert.ok(used() < 90000);
});

test('Cloudflare refusing to delete for the day never leaves a file that only seems to be stored', async () => {
  const { phone, pc, cf } = await ownCloud(); put(phone, 'Acme', [['IMG-1.jpg', pic(9e6, 1)]]); await both(phone, pc); await kill(phone, 'Acme'); cf.kvFull = true; await phone.go(); cf.kvFull = false;
  put(phone, 'Nova', [['IMG-1.jpg', pic(9e6, 1)]]); await both(phone, pc); assert.equal(await bytes(att(pc, 'Nova').blob), 9e6);
});

test('full Cloud storage: deleting still works, makes room, and what waited goes up', async () => {
  const { phone, pc, cf, used } = await ownCloud(); put(phone, 'Acme', [['IMG-1.jpg', pic(9e6, 1)]]); await both(phone, pc);
  const db = [...cf.dbs.values()][0].db, most = 950e6 - 5e6; db.prepare('UPDATE vault SET used = ?').run(most); put(phone, 'Nova', [['IMG-1.jpg', pic(8e6, 2)]]); await assert.rejects(phone.go(), says('full_account')); assert.ok((await phone.sync.leftovers()).ids);
  const nova = phone.desk.files().filter((r) => r.n === 8e6), r = await phone.sync.freeUp([...nova, ...phone.desk.files().filter((x) => x.n === 9e6)]); assert.deepEqual([r.bytes, r.kept.length], [9e6, 1]);
  await kill(phone, 'Acme'); await phone.go().catch(() => {}); await both(phone, pc); assert.equal(await bytes(att(pc, 'Nova').blob), 8e6); assert.ok(used() < 950e6);
});
