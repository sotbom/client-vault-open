// The names that filing starts from, and what becomes of a group's name in a
// clean copy. The page's own code, with made-up chats.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Cloud, Device, openChat } from './helpers/device.mjs';

const local = () => new Device(new Cloud()).local();
const head = (i) => `18/12/2026, 9:${String(10 + i)} pm - `;
// a line that is one text is WhatsApp's own
const chat = (...l) => l.map((x, i) => head(i) + (Array.isArray(x) ? x.join(': ') : x)).join('\n');
const group = (n) => `Omar Siddiqui created group "${n}"`;
const names = (d, it) => { d.P.assignHtml(it); const c = d.S.clients.find((x) => x.id === it.client); return [c ? c.name : it.newClient, c?.projects.find((p) => p.id === it.project)?.name || it.newProject]; };
const open = (d, name, ...l) => openChat(d, name, chat(...l), []);
const starts = async (name, ...l) => { const d = await local(); return names(d, open(d, name, ...l)); };
const both = async (a, b) => { for (let i = 0; i < 3; i++) { await a.go(); await b.go(); } };

test('a group: its name is the project, and the client is who the chat shows', async () => {
  // nobody is named, and several people write
  assert.deepEqual(await starts('Pump board Rev 2', group('Pump board Rev 2'), ['Omar Siddiqui', 'Files are here'], ['Tamsin Vale', 'ok'], ['Me', 'Got them']), ['Client A', 'Pump board Rev 2']);
  // the user writes to one of them by name: the name they saved
  assert.deepEqual(await starts('Pump board', group('Pump board'), ['Omar Siddiqui', 'Files are here'], ['Tamsin Vale', 'ok'], ['Me', 'Hi tamsin, got them'], ['Me', 'Thanks Everyone']), ['Tamsin Vale', 'Pump board']);
  // the only other person
  assert.deepEqual(await starts('Pump board', group('Pump board'), ['Omar Siddiqui', 'Files are here'], ['Me', 'ok']), ['Omar Siddiqui', 'Pump board']);
  // people who are not in the contacts: the name the user writes
  assert.deepEqual(await starts('Pump board', ['+92 300 1234567', 'Files are here'], ['+92 300 7654321', 'yes'], ['Me', 'Dear Corwin, thanks']), ['Corwin', 'Pump board']);
  assert.deepEqual(await starts('Pump board', ['+92 300 1234567', 'Files are here'], ['Me', 'ok']), ['Client A', 'Pump board']);
});

test('someone named as the client is the client, in any chat', async () => {
  assert.deepEqual(await starts('Pump board', ['Omar Siddiqui', "The client's name is Daniel Okonkwo, he is in Oslo"], ['Tamsin Vale', 'ok'], ['Me', 'Hi Omar']), ['Daniel Okonkwo', 'Pump board']);
  assert.deepEqual(await starts('Pump board', ['Omar Siddiqui', 'Tamsin is our client'], ['Tamsin Vale', 'hello'], ['Me', 'ok']), ['Tamsin Vale', 'Pump board']);
  assert.deepEqual(await starts('Pump board', ['Client Tamsin', 'hello'], ['Omar Siddiqui', 'hi'], ['Me', 'Hi Omar']), ['Tamsin', 'Pump board']);
  assert.deepEqual(await starts('Omar (client)', ['Omar (client)', 'hello'], ['Me', 'hi']), ['Omar', 'General']);
});

test('where someone passes on what the client says, nobody in the chat is taken for the client', async () => {
  assert.deepEqual(await starts('Pump board', group('Pump board'), ['Omar Siddiqui', 'Client reply\nMake it smaller'], ['Me', 'Ok Omar'], ['Me', 'Hi Omar, done']), ['Client A', 'Pump board']);
  assert.deepEqual(await starts('Pump board', group('Pump board'), ['Omar Siddiqui', 'the client wants it smaller'], ['Me', 'Hi Omar, done']), ['Client A', 'Pump board']);
  assert.deepEqual(await starts('Omar Siddiqui', ['Omar Siddiqui', 'Client reply\nMake it smaller'], ['Me', 'ok']), ['Client A', 'General']);
  assert.deepEqual(await starts('Pump board', group('Pump board'), ['Omar Siddiqui', 'Client Approved it. Client Wants 5 pieces'], ['Me', 'ok']), ['Client A', 'Pump board']);
});

test('a tool is never the client', async () => {
  assert.deepEqual(await starts('Claude setup', group('Claude setup'), ['Omar Siddiqui', 'client Claude is ready'], ['Tamsin Vale', 'ok'], ['Me', 'Thanks Claude']), ['Client A', 'Claude setup']);
  assert.deepEqual(await starts('ChatGPT', ['ChatGPT', 'hello'], ['Me', 'hi']), ['Client A', 'General']);
});

test('a chat with one person: that person, and a general project', async () => {
  const d = await local(), it = open(d, 'Omar Siddiqui', ['Omar Siddiqui', 'hello'], ['Me', 'hi']); assert.deepEqual(names(d, it), ['Omar Siddiqui', 'General']); d.P.fileItem(it, true);
  // a group with him as the client goes beside it, under its own name
  const g = open(d, 'Fan controller', group('Fan controller'), ['Omar Siddiqui', 'hello'], ['Me', 'Hi Omar']); assert.deepEqual(names(d, g), ['Omar Siddiqui', 'Fan controller']); d.P.fileItem(g, true);
  assert.deepEqual(d.S.clients.map((c) => [c.name, c.projects.map((p) => p.name)]), [['Omar Siddiqui', ['General', 'Fan controller']]]);
  assert.deepEqual(await starts('+92 300 1234567', ['+92 300 1234567', 'hello'], ['Me', 'hi']), ['Client A', 'General']);
});

const two = [['Omar Siddiqui', 'hello'], ['Tamsin Vale', 'hi'], ['Me', 'ok']];
test('Client A, then B, also for chats that waited, and never one that is taken', async () => {
  const d = await local(), a = open(d, 'Pump board', ...two), b = open(d, 'Fan board', ...two), c = open(d, 'Lamp board', ...two);
  assert.deepEqual([a, b, c].map((x) => names(d, x)[0]), ['Client A', 'Client A', 'Client A']);
  c.newProject = 'Lamp board v2'; // only the project is typed over
  d.P.fileItem(a, true); assert.equal(names(d, b)[0], 'Client B'); d.P.fileItem(b, true); assert.deepEqual(names(d, c), ['Client C', 'Lamp board v2']); d.P.fileItem(c, true);
  assert.deepEqual(d.S.clients.map((x) => x.name + '/' + x.projects.map((p) => p.name)), ['Client A/Pump board', 'Client B/Fan board', 'Client C/Lamp board v2']);
  assert.equal(new Set(d.S.clients.map((x) => x.id)).size, 3);
});

test('what the user types or picks stays', async () => {
  const d = await local(), a = open(d, 'Pump board', ...two); a.newClient = 'Bright Pump'; assert.deepEqual(names(d, a), ['Bright Pump', 'Pump board']); d.P.fileItem(a, true);
  const b = open(d, 'Fan board', ...two); names(d, b); d.P.pickClient(b, d.S.clients[0].id); assert.deepEqual(names(d, b), ['Bright Pump', 'Fan board'], 'a second project of the same client');
  d.P.pickClient(b, '__new'); assert.deepEqual(names(d, b), ['Client A', 'Fan board']); b.newProject = 'Fan 2'; d.P.pickClient(b, d.S.clients[0].id); assert.deepEqual(names(d, b), ['Bright Pump', 'Fan 2']); d.P.fileItem(b, true);
  assert.deepEqual(d.S.clients.map((x) => x.projects.map((p) => p.name)), [['Pump board', 'Fan 2']]);
  const c = open(d, 'Lamp board', ...two); names(d, c); c.newClient = ''; assert.equal(names(d, c)[0], ''); assert.equal(d.P.fileItem(c, true), false, 'an empty name is asked for');
});

test('who the user is can become clear later, and the names follow', async () => {
  const d = await local(), it = open(d, 'Pump board', ['Lena Moss', 'Hi Tamsin'], ['Tamsin Vale', 'hello'], ['Omar Siddiqui', 'hi']); assert.deepEqual(names(d, it), ['Client A', 'Pump board']);
  it.me = ['Lena Moss']; assert.deepEqual(names(d, it), ['Tamsin Vale', 'Pump board']);
});

test('the same chat again goes where it went, also after a new name', async () => {
  const d = await local(), a = open(d, 'Pump board', ...two); d.P.fileItem(a, true); const c = d.S.clients[0]; d.P.renameClient(c, 'Bright Pump'); d.P.renameProject(c, c.projects[0], 'Pump 7');
  const b = open(d, 'Pump board', ...two, ['Me', 'one more']); assert.deepEqual(names(d, b), ['Bright Pump', 'Pump 7']); d.P.fileItem(b, true); assert.equal(d.S.clients.length, 1); assert.equal(d.S.store[c.projects[0].id].msgs.size, 4);
  assert.equal(names(d, open(d, 'Fan board', ...two))[0], 'Client A');
});

test('a chat from before this, still waiting with the old names, gets the new ones', async () => {
  const d = await local(), it = open(d, 'Pump board', ...two); Object.assign(it, { newClient: 'Pump board', newProject: 'General', sug: undefined, au: undefined }); assert.deepEqual(names(d, it), ['Client A', 'Pump board']);
});

test('names sync, and two devices that each made a Client A end up with A and B', async () => {
  const cloud = new Cloud(), phone = new Device(cloud), pc = new Device(cloud, { ip: '2.2.2.2', name: 'PC' }); await phone.signUp('lena@example.com'); await pc.signIn('lena@example.com');
  open(phone, 'Pump board', ...two); const typed = open(phone, 'Fan board', ...two); names(phone, typed); typed.newProject = 'Fan 2'; await both(phone, pc);
  const at = (d, n) => d.S.inbox.find((i) => i.name === n); assert.deepEqual([names(pc, at(pc, 'Pump board')), names(pc, at(pc, 'Fan board'))], [['Client A', 'Pump board'], ['Client A', 'Fan 2']]);
  phone.P.fileItem(at(phone, 'Pump board'), true); pc.P.fileItem(at(pc, 'Fan board'), true); assert.deepEqual([phone, pc].map((d) => d.S.clients[0].name), ['Client A', 'Client A']); await both(phone, pc); await both(phone, pc);
  for (const d of [phone, pc]) { assert.deepEqual(d.S.clients.map((c) => c.name).sort(), ['Client A', 'Client B']); const r = d.P.getSET().rules; assert.notEqual(r['Pump board'].client, r['Fan board'].client); for (const [n, x] of Object.entries(r)) assert.ok(d.S.clients.find((c) => c.name === x.client).projects.some((p) => p.name === x.project), n); }
  const see = (d) => JSON.parse(d.view()); assert.deepEqual(see(phone), see(pc));
  // the same chat filed on both is one client
  open(phone, 'Lamp board', ...two); await both(phone, pc); for (const d of [phone, pc]) d.P.fileItem(at(d, 'Lamp board'), true); await both(phone, pc); assert.equal(phone.S.clients.length, 3); assert.equal(pc.S.clients.length, 3);
});

/* the clean copy */
const filed = async (name, l, client) => { const d = await local(), it = open(d, name, ...l); if (client) { names(d, it); it.newClient = client; } d.P.fileItem(it, true); return d; };
const zipName = (d) => { const src = d.P.vaultSrc(); return d.P.aiNameOf(src, d.P.aiExport(src)); };
const p2 = (n) => String(n).padStart(2, '0'), now = new Date(), day = `${p2(now.getDate())}-${p2(now.getMonth() + 1)}-${p2(now.getFullYear() % 100)}`;

test("a company in the group's name stays out of the text, the folders and the file's name", async () => {
  const d = await filed('Zorbal motor driver', [['Omar Siddiqui', 'Zorbal motor driver is urgent, Zorbal pays'], ['Tamsin Vale', 'the motor driver, yes'], ['Me', 'ok']]), X = d.P.aiExport();
  const all = X.structure + X.files.map((f) => f.path + (f.text || '')).join('\n'); assert.ok(!/zorbal/i.test(all)); assert.match(all, /said: "motor driver is urgent, Client A pays"/); assert.match(all, /the motor driver, yes/);
  assert.ok(X.files.some((f) => f.path === 'Clients/Client A/motor driver/motor driver.md')); assert.equal(zipName(d), `CV_motor-driver_[${day}]`);
  // it is in the list of what came out, and a tap puts it back
  assert.deepEqual([X.found.get('group|zorbal motor driver').kept, X.found.get('group|zorbal motor driver').kind], [false, 'group']); d.P.getSET().dc.keep.push('group|zorbal motor driver');
  assert.equal(zipName(d), `CV_Zorbal-motor-driver_[${day}]`); assert.match(d.P.aiExport().structure, /Zorbal motor driver is urgent, Zorbal pays/);
});

test('ordinary words in a group\'s name stay, and are left alone in the text', async () => {
  for (const n of ['Sensor board Revision two PCB', 'HV relay Timer switch PCB', 'BLDC motor controller V1.2', '48V battery charger', 'UAV gimbal PCB', 'Lamp board', 'Claude setup']) assert.deepEqual(new Device(new Cloud()).P.cutTitle(n), { title: n, cut: [] }, n);
  const d = await filed('HV relay Timer switch PCB', [['Omar Siddiqui', 'the Timer and the relay of HV relay Timer switch PCB'], ['Tamsin Vale', 'ok'], ['Me', 'ok']]); assert.match(d.P.aiExport().structure, /the Timer and the relay of HV relay Timer switch PCB/); assert.equal(zipName(d), `CV_HV-relay-Timer-switch-PCB_[${day}]`);
  const cut = (n) => new Device(new Cloud()).P.cutTitle(n).title; assert.equal(cut('PCB for Zorbal Robotics'), 'PCB for Robotics'); assert.equal(cut('Ahmed pcb'), 'pcb'); assert.equal(cut('Motor driver for Zorbal'), 'Motor driver'); assert.equal(cut('Zorbal'), '');
});

test('an unknown word of a longer group name is offered as a chip where it is used', async () => {
  const d = await filed('Zorbal pump and fan board', [['Omar Siddiqui', 'Zorbal wants two'], ['Tamsin Vale', 'ok'], ['Me', 'ok']]); assert.deepEqual(d.P.aiExport().may, ['Zorbal']);
});

test('an ordinary first word of a group with another client does not stand for the client', async () => {
  const d = await filed('Pump cover team', [['Omar Siddiqui', 'the pump and the Pump cover'], ['Tamsin Vale', 'ok'], ['Me', 'ok']], 'Bright'); assert.match(d.P.aiExport().structure, /the pump and the Pump cover/);
});

test('two projects with the same clean name keep their own folders', async () => {
  const d = await filed('Zorbal pump', [...two], 'Bright'); const b = open(d, 'Brisket pump', ...two); names(d, b); d.P.pickClient(b, d.S.clients[0].id); d.P.fileItem(b, true);
  const X = d.P.aiExport(), paths = X.files.map((f) => f.path); assert.equal(new Set(paths).size, paths.length); assert.deepEqual([...X.names.values()], ['pump', 'pump 2']);
});

test('Client B in the app is Client B in the copy, and nobody else is', async () => {
  const d = await filed('Pump board', [...two], 'Acorn Works'); for (const n of ['Fan board', 'Lamp board']) d.P.fileItem(open(d, n, ...two), true);
  assert.deepEqual(d.P.aiExport().P.clients.map((x) => [x.c.name, x.alias]), [['Acorn Works', 'Client C'], ['Client A', 'Client A'], ['Client B', 'Client B']]); assert.ok(!d.P.aiExport().structure.includes('Acorn'));
});

test("other chats don't give a group's name away either, and lose no ordinary words", async () => {
  const d = await filed('Zorbal pump', [...two], 'Bright'); d.P.fileItem(open(d, 'Motor driver', ...two), true); const it = open(d, 'Fan board', ['Omar Siddiqui', 'same as Zorbal pump, with the Motor driver'], ['Me', 'ok']); d.P.fileItem(it, true);
  d.S.wf = { items: ['p:' + it.done.pid] }; const t = d.P.aiExport(d.P.wfSrc()).structure; assert.match(t, /same as \[company\], with the Motor driver/);
});

test('one chat alone, filed or not, makes the same clean copy', async () => {
  const l = [['Omar Siddiqui', 'Zorbal pump is late'], ['Tamsin Vale', 'ok'], ['Me', 'ok']], d = await local(), it = open(d, 'Zorbal pump', ...l); open(d, 'Fan board', ...two); d.P.fileItem(d.S.inbox[0], true);
  d.S.wf = { items: [it.id] }; let X = d.P.aiExport(d.P.wfSrc()); assert.ok(!/zorbal|fan board/i.test(X.structure)); assert.equal(X.stats.nMsg, 3);
  d.P.fileItem(it, true); d.S.wf = { items: ['p:' + it.done.pid] }; X = d.P.aiExport(d.P.wfSrc()); assert.ok(!/zorbal|fan board/i.test(X.structure)); assert.equal(X.stats.nMsg, 3); assert.equal(d.P.aiNameOf(d.P.wfSrc(), X), `CV_pump_[${day}]`);
  // after a restart a filed chat is only in its project
  d.S.inbox = [{ id: it.id, kind: 'chat', name: it.name, done: it.done }]; d.S.wf = { items: [it.id] }; assert.equal(d.P.wfItem(it.id).pid, it.done.pid); assert.equal(d.P.aiExport(d.P.wfSrc()).stats.nMsg, 3);
});
