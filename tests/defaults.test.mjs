// The defaults for the AI-safe file, and "Who are you": the page's own code,
// with made-up chats.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Cloud, Device, importChat } from './helpers/device.mjs';

const line = (t, who, x) => `18/12/2026, ${t} pm - ${who}: ${x}`;
const chat = (...l) => l.map(([w, x], i) => line(`9:${String(10 + i)}`, w, x)).join('\n');
const file = (n, t) => [n, new Blob([new TextEncoder().encode(n.padEnd(50))], { type: t })];
const MEDIA = [file('IMG-1.jpg', 'image/jpeg'), file('VID-1.mp4', 'video/mp4'), file('PTT-1.opus', 'audio/ogg'), file('Lena Moss BOM.pdf', 'application/pdf'), file('Ali R.vcf', 'text/vcard')];
const FULL = chat(['Ali Raza', 'IMG-1.jpg (file attached)'], ['Ali Raza', 'VID-1.mp4 (file attached)'], ['Lena Moss', 'PTT-1.opus (file attached)'], ['Lena Moss', 'Lena Moss BOM.pdf (file attached)'], ['Ali Raza', 'Ali R.vcf (file attached)'],
  ['Ali Raza', 'Part https://www.example.com/parts/drv8323?tab=specs and https://files.example.com/d/1?access_token=abc123'], ['Ali Raza', 'Ours: https://example.org/acmerobotics/board and https://wa.me/923001234567']);
const local = () => new Device(new Cloud()).local();
const safe = (d, src) => { const X = d.P.aiExport(src); return { X, text: X.structure + X.files.map((f) => f.path + (f.text || '')).join('\n'), blobs: X.files.filter((f) => f.blob).map((f) => f.path.split('/').at(-1)).sort() }; };

test('by default photos, documents and full links go in, and videos and voice messages stay out but are listed', async () => {
  const d = await local(); d.P.fileItem(importChat(d, 'Acme Robotics', FULL, MEDIA), true);
  const { X, text, blobs } = safe(d);
  assert.deepEqual(blobs, ['IMG-1.jpg', 'Client contact 2 BOM.pdf'].sort());
  assert.match(text, /VID-1\.mp4 \(file not included in this copy\)/); assert.match(text, /PTT-1\.opus \(file not included in this copy\)/); assert.match(text, /\.vcf \(file not included in this copy\)/);
  assert.ok(text.includes('https://www.example.com/parts/drv8323?tab=specs'));
  // whole links that would undo the clean-up are cut, and counted
  for (const x of ['abc123', 'acmerobotics/board', '923001234567', 'Lena Moss', 'Acme']) assert.ok(!text.includes(x), x);
  assert.equal(X.stats.nFull, 1); assert.equal(X.stats.nHid, 3);
  // the vault keeps every file
  const st = d.S.store[d.S.clients[0].projects[0].id]; assert.equal([...st.atts.values()].filter((a) => a.blob).length, 5);
});

test('a default can be changed, one chat can differ, and one file or link can differ again', async () => {
  const d = await local(), { P } = d; P.fileItem(importChat(d, 'Acme Robotics', FULL, MEDIA), true);
  const pid = d.S.clients[0].projects[0].id, D = P.getSET().dc;
  P.setKind(pid, 'video', true); assert.ok(safe(d).blobs.includes('VID-1.mp4'));
  P.setIn(pid, 'VID-1.mp4', 'video', false); assert.ok(!safe(d).blobs.includes('VID-1.mp4'));
  D.inImage = false; assert.ok(!safe(d).blobs.includes('IMG-1.jpg'));
  P.setIn(pid, 'IMG-1.jpg', 'image', true); assert.ok(safe(d).blobs.includes('IMG-1.jpg'));
  const k = 'link|https://files.example.com/d/1?access_token=abc123'; P.setLink(k, 'full'); assert.ok(safe(d).text.includes('access_token=abc123'));
  P.setLink(k, 'remove'); assert.ok(!safe(d).text.includes('files.example.com'));
  D.web = 'domain'; assert.ok(!safe(d).text.includes('drv8323?tab')); assert.ok(safe(d).text.includes('[link: example.com]'));
});

test('someone who had links removed before this keeps that; an old "site only" was only the old default', async () => {
  const d = await local(), D = d.P.getSET().dc; d.P.fileItem(importChat(d, 'Acme Robotics', FULL, MEDIA), true);
  D.links = 'remove'; assert.ok(!safe(d).text.includes('example.com')); D.links = 'domain'; assert.ok(safe(d).text.includes('drv8323?tab=specs'));
});

test('a file left out in Start stays out after the chat is filed', async () => {
  const d = await local(), it = importChat(d, 'Acme Robotics', FULL, MEDIA);
  d.P.setIn('wf:' + it.id, 'IMG-1.jpg', 'image', false); d.P.setKind('wf:' + it.id, 'doc', false); d.P.fileItem(it, true);
  assert.deepEqual(safe(d).blobs, []);
});

const A = chat(['Ali Raza', 'Hello'], ['Lena Moss', 'Hi']), tap = (d, it, n) => d.P.tapMe({ id: it.id, label: it.name, chats: it.kind === 'chat' ? [it.name] : [], people: it.p.people, me: it.me, set: (v) => { it.me = v; } }, n);
test('the first name picked is learned, for chats to come and chats already here', async () => {
  const d = await local(), old = importChat(d, 'Nova', chat(['Hina', 'Hey'], ['LENA  moss 🌸', 'Yes'])); d.P.fileItem(old, true);
  const wait = importChat(d, 'Bolt', chat(['Omar', 'One'], ['Lena Moss', 'Two'])), it = importChat(d, 'Acme', A);
  assert.deepEqual(it.me, []); assert.match(tap(d, it, 'Lena Moss'), /Lena Moss is you from now on, in every chat\. 2 other chats updated too\./);
  assert.deepEqual(it.me, ['Lena Moss']); assert.deepEqual(wait.me, ['Lena Moss']);
  assert.deepEqual([...d.S.store[d.S.clients[0].projects[0].id].msgs.values()].map((m) => m.me), [false, true]);
  assert.deepEqual(importChat(d, 'Later', chat(['~ lena moss', 'x'], ['Zed', 'y'])).me, ['lena moss']);
  d.P.addTextItem('[18/12, 9:41 pm] Lena Moss: ok'); assert.deepEqual(d.S.inbox[0].me, ['Lena Moss']);
});

test('a slip on the first pick is undone, and the right name learned instead', async () => {
  const d = await local(), it = importChat(d, 'Acme', A), b = importChat(d, 'Bolt', chat(['Ali Raza', 'One'], ['Lena Moss', 'Two']));
  tap(d, it, 'Ali Raza'); assert.deepEqual(b.me, ['Ali Raza']);
  tap(d, it, 'Lena Moss'); tap(d, it, 'Ali Raza');
  assert.deepEqual(d.P.setNames().map((x) => x.n), ['Lena Moss']); assert.deepEqual(it.me, ['Lena Moss']); assert.deepEqual(b.me, ['Lena Moss']);
});

test('a second name counts in that chat only until the user says always', async () => {
  const d = await local(); d.P.knowMe('Lena', 1); const it = importChat(d, 'Relay', chat(['Bilal', 'My reply: ok'], ['Zed', 'y']));
  assert.equal(tap(d, it, 'Bilal'), ''); assert.deepEqual(d.S.whoAsk, { id: it.id, n: 'Bilal' }); assert.deepEqual(it.me, ['Bilal']);
  assert.deepEqual(importChat(d, 'Other', chat(['Bilal', 'x'], ['Zed', 'y'])).me, []);
  assert.deepEqual(importChat(d, 'Relay', chat(['Bilal', 'newer'], ['Zed', 'y'])).me, ['Bilal']); // the same chat, exported again
  d.P.knowMe('Bilal', 1); assert.deepEqual(d.S.inbox.find((x) => x.name === 'Other').me, ['Bilal']);
});

test('someone else with the same name can be told apart', async () => {
  const d = await local(); d.P.knowMe('Lena', 1);
  assert.deepEqual(importChat(d, 'Lena', chat(['Lena', 'x'], ['Me here', 'y'])).me, [], 'a chat named after them is with them');
  const it = importChat(d, 'Group', chat(['Lena', 'x'], ['Zed', 'y'])); assert.deepEqual(it.me, ['Lena']);
  tap(d, it, 'Lena'); assert.deepEqual(it.me, []); d.P.fileItem(it, true);
  assert.deepEqual(importChat(d, 'Group', chat(['Lena', 'x2'], ['Zed', 'y'])).me, []); assert.deepEqual(importChat(d, 'Group 2', chat(['Lena', 'x'], ['Zed', 'y'])).me, ['Lena']);
  d.P.knowMe('Lena', 0); d.P.knowMe('Lena', 1); assert.ok([...d.S.store[d.S.clients[0].projects[0].id].msgs.values()].every((m) => !m.me), 'the exception holds');
  assert.deepEqual(d.P.meIn(['Lena', 'LENA', 'Zed'], ''), ['Lena']); assert.deepEqual(d.P.meIn(['LENA', 'lena'], ''), []);
});

test('names match across spelling, numbers and scripts, and nothing else', async () => {
  const d = await local(), { nameKey: k } = d.P;
  for (const [a, b] of [['José', 'jose'], ['~\u202fLena', 'Lena'], ['Lena ❤️', 'lena'], ['Ｌｅｎａ', 'Lena']]) assert.equal(k(a), k(b), a);
  for (const [a, b] of [['Lena', 'Lena K'], ['कि', 'का'], ['🌸', '🌻']]) assert.notEqual(k(a), k(b), a);
  d.P.knowMe('0300 1234567', 1); assert.deepEqual(d.P.meIn(['+92 300 1234567', '+92 300 7654321', 'Zed'], ''), ['+92 300 1234567']);
  d.P.knowMe('Khan, Lena', 1); assert.deepEqual(d.P.meIn(['Khan, Lena', 'Khan'], ''), ['Khan, Lena']);
});

test('messages marked by hand stay as marked when a name is added or removed', async () => {
  const d = await local(); d.P.fileItem(importChat(d, 'Acme', A), true);
  const st = d.S.store[d.S.clients[0].projects[0].id], key = [...st.msgs.keys()][1]; d.P.setOwner([key], 'them');
  d.P.knowMe('Lena Moss', 1); assert.ok(!st.msgs.get(key).me); assert.equal(st.msgs.size, 2);
});

test('after the update, one earlier pick is learned; two are only offered', async () => {
  const d = await local(), it = importChat(d, 'Acme', A); it.me = ['Lena Moss']; d.P.fileItem(it, true); assert.equal(d.P.learnPast(), 'Lena Moss');
  d.P.knowMe('Lena Moss', 0); assert.equal(d.P.learnPast(), '', 'taking it off is final');
  const e = await local(); for (const [c, n] of [['Acme', 'Lena'], ['Bolt', 'Lena M']]) { const x = importChat(e, c, chat([n, 'x'], ['Zed', 'y'])); x.me = [n]; e.P.fileItem(x, true); }
  assert.equal(e.P.learnPast(), ''); assert.deepEqual(e.P.pastMe().sort(), ['Lena', 'Lena M']);
  const f = await local(); f.P.getSET().me = 'Me, Robin'; assert.deepEqual(f.P.setNames().map((x) => x.n), ['Robin']); f.P.knowMe('Robin', 0); assert.deepEqual(f.P.setNames(), []);
});

test('names, exceptions and defaults reach the other device, and only encrypted', async () => {
  const cloud = new Cloud(), phone = await new Device(cloud).local(); await phone.signUp('sam@example.com');
  const pc = await new Device(cloud, { ip: '2.2.2.2', name: 'PC' }).signIn('sam@example.com');
  const go = async () => { for (const x of [phone, pc, phone, pc]) await x.go(); assert.equal(phone.view(), pc.view()); };
  phone.P.fileItem(importChat(phone, 'Acme Robotics', FULL, MEDIA), true); const it = importChat(phone, 'Group', A); tap(phone, it, 'Lena Moss'); await go();
  assert.deepEqual(importChat(pc, 'Fresh', A).me, ['Lena Moss']);
  // two devices add a name, change a rule and make an exception at the same time
  pc.P.knowMe('Lena M', 1); phone.P.knowMe('Lena Official', 1); pc.P.getSET().dc.inVideo = true; phone.P.getSET().dc.inAudio = true; phone.P.getSET().whoIn['x\nlena'] = 0; pc.P.setKind(pc.S.clients[0].projects[0].id, 'doc', false); await go();
  assert.deepEqual(phone.P.setNames().map((x) => x.n).sort(), ['Lena M', 'Lena Moss', 'Lena Official']);
  assert.ok(phone.P.getSET().dc.inVideo && pc.P.getSET().dc.inAudio); assert.equal(pc.P.getSET().whoIn['x\nlena'], 0); assert.ok(!safe(phone).blobs.some((b) => b.endsWith('.pdf')));
  pc.P.knowMe('Lena M', 0); await go(); assert.ok(!phone.P.setNames().some((x) => x.n === 'Lena M'));
  const sent = cloud.log.map((l) => l.url + JSON.stringify(l.headers) + (typeof l.body === 'string' ? l.body : l.body ? Buffer.from(l.body).toString('latin1') : '')).join('\n');
  for (const w of ['Lena', 'lena', 'Official', 'inVideo']) assert.ok(!sent.includes(w), w);
});
