// What was sent in a chat stays with its message: a client's zip, an exported
// chat sent as a file, Word files. And importing the same export again fills in
// what was missing, without doubling anything.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { Cloud, Device } from './helpers/device.mjs';

const JSZip = createRequire(import.meta.url)('jszip');
globalThis.JSZip = JSZip; globalThis.window = { JSZip };
globalThis.FileReader = class { readAsArrayBuffer(b) { b.arrayBuffer().then((r) => { this.result = r; this.onload({ target: this }); }); } };
const zip = async (files) => { const z = new JSZip(); for (const [n, x] of Object.entries(files)) z.file(n, x); return z.generateAsync({ type: 'uint8array' }); };
const say = (t, x, who = 'Ali Raza') => `18/12/2026, ${t} pm - ${who}: ${x}`, chat = (...l) => l.join('\n'), sent = (n) => `${n} (file attached)`;
const make = () => new Device(new Cloud()).local();
const take = async (d, ...files) => d.P.importFiles(files.map(([n, b]) => new File([b], n)), { stay: true });
const inbox = (d) => d.S.inbox.filter((i) => !i.done).map((i) => `${i.kind} ${i.name}`).sort();
const open = async (b) => Object.keys((await JSZip.loadAsync(await b.arrayBuffer())).files).sort();
const bytes = async (b) => Buffer.from(await b.arrayBuffer()).toString('hex');

const GERBER = { 'top.gbr': 'top copper', 'board/drill.drl': 'holes', 'readme.txt': 'Please quote' };
const BOARD = [say('9:41', 'Files for the board'), say('9:42', sent('Gerbers rev B.zip')), say('9:43', sent('IMG-1.jpg'))];
const board = async (extra = {}) => zip({ 'WhatsApp Chat with Board group.txt': chat(...BOARD), 'IMG-1.jpg': 'picture', ...extra });

test('a zip that a client sent stays whole, on its message, and nothing of it lands in the Inbox', async () => {
  const d = await make(), g = await zip(GERBER), r = await take(d, ['WhatsApp Chat with Board group.zip', await board({ 'Gerbers rev B.zip': g })]);
  assert.deepEqual([r.nChats, r.nFiles, r.ids.length], [1, 0, 1]); assert.deepEqual(inbox(d), ['chat Board group']);
  const it = d.S.inbox[0]; assert.deepEqual([...it.media.keys()], ['Gerbers rev B.zip', 'IMG-1.jpg']); assert.equal(await bytes(it.media.get('Gerbers rev B.zip')), Buffer.from(g).toString('hex'));
  d.P.fileItem(it, true); const a = d.S.store[d.S.clients[0].projects[0].id].atts.get('Gerbers rev B.zip'); assert.deepEqual([a.kind, !!a.blob], ['doc', true]);
  assert.ok(d.P.vaultFiles().some((f) => f.path.endsWith('/Attachments/Documents/Gerbers rev B.zip') && f.blob)); assert.ok(!d.P.vaultFiles().some((f) => /not in this export/.test(f.text || '')));
});

test('an export inside a zip is still found, with its own files, and the client\'s zip in it stays whole', async () => {
  const d = await make(); await take(d, ['Downloads.zip', await zip({ 'WhatsApp Chat with Board group.zip': await board({ 'Gerbers rev B.zip': await zip(GERBER) }), 'other.pdf': 'x' })]);
  assert.deepEqual(inbox(d), ['chat Board group', 'file other.pdf']); assert.deepEqual([...d.S.inbox.find((i) => i.p).media.keys()], ['Gerbers rev B.zip', 'IMG-1.jpg']);
});

test('a sent zip or text file that is itself an exported chat stays a file', async () => {
  const old = chat(say('7:00', 'An older chat'), say('7:01', 'with two messages')), d = await make();
  await take(d, ['WhatsApp Chat with Board group.zip', await zip({ 'WhatsApp Chat with Old group.txt': old, 'WhatsApp Chat with Board group.txt': chat(say('9:41', 'The old talk'), say('9:42', sent('WhatsApp Chat with Old group.zip')), say('9:43', sent('WhatsApp Chat with Old group.txt'))), 'WhatsApp Chat with Old group.zip': await zip({ 'WhatsApp Chat with Old group.txt': old }) })]);
  assert.deepEqual(inbox(d), ['chat Board group']); assert.deepEqual([...d.S.inbox[0].media.keys()].sort(), ['WhatsApp Chat with Old group.txt', 'WhatsApp Chat with Old group.zip']);
});

test('a zip inside an export that no message points at stays whole and with the chat, unless a chat needs what is in it', async () => {
  const d = await make(), text = { 'WhatsApp Chat with Board group.txt': chat(say('9:41', 'Hello'), say('9:43', sent('IMG-1.jpg'))) };
  await take(d, ['a.zip', await zip({ ...text, 'IMG-1.jpg': 'p', 'Extra.zip': await zip(GERBER) })]); assert.deepEqual(inbox(d), ['chat Board group']); assert.deepEqual(await open(d.S.inbox[0].media.get('Extra.zip')), ['board/', 'board/drill.drl', 'readme.txt', 'top.gbr']);
  const e = await make(); await take(e, ['a.zip', await zip({ ...text, 'media.zip': await zip({ 'IMG-1.jpg': 'p' }) })]); assert.deepEqual(inbox(e), ['chat Board group']); assert.ok(e.S.inbox[0].media.get('IMG-1.jpg'));
});

test('a chat text and its files dropped together: a sent zip goes with its message', async () => {
  const d = await make(); await take(d, ['WhatsApp Chat with Board group.txt', chat(...BOARD)], ['Gerbers rev B.zip', await zip(GERBER)], ['IMG-1.jpg', 'picture']);
  assert.deepEqual(inbox(d), ['chat Board group']); assert.deepEqual([...d.S.inbox[0].media.keys()], ['Gerbers rev B.zip', 'IMG-1.jpg']);
});

test('Word, Excel and CAD files are zips inside, and stay whole', async () => {
  const word = await zip({ '[Content_Types].xml': '<x/>', 'word/document.xml': '<x/>' }), d = await make();
  await take(d, ['Quote.docx', word], ['BOM.xlsx', word], ['Case.3mf', word]); assert.deepEqual(inbox(d), ['file BOM.xlsx', 'file Case.3mf', 'file Quote.docx']); assert.equal(await bytes(d.S.inbox.find((i) => i.name === 'Quote.docx').blob), Buffer.from(word).toString('hex'));
  // a phone can hand over an export under another name
  const e = await make(); await take(e, ['export.bin', await board()]); assert.deepEqual(inbox(e), ['chat Board group']);
});

test('names with accents match, however they are spelled', async () => {
  const d = await make(); await take(d, ['a.zip', await zip({ 'WhatsApp Chat with Board group.txt': chat(say('9:41', 'Hi'), say('9:42', sent('R\u00e9sum\u00e9.zip'))), 'Re\u0301sume\u0301.zip': await zip(GERBER) })]);
  assert.deepEqual(inbox(d), ['chat Board group']); assert.equal(d.S.inbox[0].media.size, 1);
});

// As the app read it before: the zip is gone, and what was in it is loose.
const before = async (d) => { await take(d, ['WhatsApp Chat with Board group.zip', await board()]); for (const n of ['top.gbr', 'drill.drl']) d.P.addFileItem(new Blob(['x']), n); };

test('importing again fills in the missing zip of a chat in the Inbox, and doubles nothing', async () => {
  const d = await make(); await before(d); const it = d.S.inbox.find((i) => i.p); it.client = '__new'; it.newClient = 'Acme'; const n = it.p.msgs.length;
  const r = await take(d, ['WhatsApp Chat with Board group.zip', await board({ 'Gerbers rev B.zip': await zip(GERBER) })]);
  assert.deepEqual(r.ids, [it.id]); assert.deepEqual(inbox(d), ['chat Board group', 'file drill.drl', 'file top.gbr'], 'the loose files are left alone'); assert.deepEqual([it.p.msgs.length, it.newClient, it.media.size], [n, 'Acme', 2]);
  // a longer export of the same chat adds its new messages
  await take(d, ['WhatsApp Chat with Board group.zip', await zip({ 'WhatsApp Chat with Board group.txt': chat(...BOARD, say('9:50', 'One more')) })]); assert.equal(d.S.inbox.filter((i) => i.p).length, 1); assert.equal(it.p.msgs.length, n + 1); assert.equal(it.media.size, 2);
  // a chat with the same name but other messages is another chat
  await take(d, ['WhatsApp Chat with Board group.zip', await zip({ 'WhatsApp Chat with Board group.txt': chat(say('1:00', 'Else'), say('1:01', 'where')) })]); assert.equal(d.S.inbox.filter((i) => i.p).length, 2);
});

test('importing again fills in the missing zip of a filed chat, on every device', async () => {
  const cloud = new Cloud(), phone = new Device(cloud), pc = new Device(cloud, { ip: '2.2.2.2', name: 'PC' }); await phone.signUp('sam@example.com'); await pc.signIn('sam@example.com');
  const both = async () => { for (const d of [phone, pc, phone, pc]) await d.go(); }, st = (d) => d.S.store[d.S.clients[0].projects[0].id], blob = async (d) => { const b = st(d).atts.get('Gerbers rev B.zip').blob; return b && open(b.get ? await b.get() : b); };
  await before(phone); await both(); assert.equal(pc.S.inbox.length, 3); const again = async (extra) => take(phone, ['WhatsApp Chat with Board group.zip', await board(extra)]);
  await again({ 'Gerbers rev B.zip': await zip(GERBER) }); await both(); assert.equal(pc.S.inbox.find((i) => i.p).media.size, 2, 'the other device gets it for a chat in the Inbox');
  // and one that was filed without it
  const d = phone.S.inbox.find((i) => i.p); d.media.delete('Gerbers rev B.zip'); phone.P.fileItem(d, true); await both(); assert.equal(await blob(pc), null); const n = st(phone).msgs.size;
  await again({ 'Gerbers rev B.zip': await zip(GERBER) }); const it = phone.S.inbox.find((i) => i.p && !i.done); phone.P.fileItem(it, true); assert.match(it.done.sum, /^0 new messages, 3 already in the vault, 0 files, 1 missing file added/);
  await both(); for (const x of [phone, pc]) { assert.deepEqual([st(x).msgs.size, st(x).atts.size], [n, 2]); assert.deepEqual(await blob(x), ['board/', 'board/drill.drl', 'readme.txt', 'top.gbr']); }
});

/* ---------- one export is one item ---------- */
test('files in an export that no message mentions stay with the chat, and get filed with it', async () => {
  const d = await make(), more = Object.fromEntries(Array.from({ length: 23 }, (_, i) => [`part-${i}.gbr`, 'layer ' + i]));
  const r = await take(d, ['WhatsApp Chat with Board group.zip', await board({ 'Gerbers rev B.zip': await zip(GERBER), ...more })]);
  assert.deepEqual([r.nChats, r.nFiles], [1, 0]); assert.deepEqual(inbox(d), ['chat Board group']);
  const it = d.S.inbox[0]; assert.equal(d.P.restOf(it).length, 23); d.P.fileItem(it, true);
  const st = d.S.store[d.S.clients[0].projects[0].id]; assert.equal(st.atts.size, 25); assert.equal(st.atts.get('part-7.gbr').src, 'WhatsApp'); assert.match(it.done.sum, /25 files/);
  // the same export again doubles nothing
  await take(d, ['WhatsApp Chat with Board group.zip', await board({ 'Gerbers rev B.zip': await zip(GERBER), ...more })]); const again = d.S.inbox.find((i) => !i.done); again.client = d.S.clients[0].id; again.project = d.S.clients[0].projects[0].id; d.P.fileItem(again, true); assert.equal(st.atts.size, 25);
  const text = d.P.aiExport().files.filter((f) => f.text).map((f) => f.text).join('\n'); assert.match(text, /part-7\.gbr.*\n/); assert.ok(!/part-7\.gbr.*shared by/.test(text));
});

test('they survive closing the app, and reach another device', async () => {
  const cloud = new Cloud(), a = await new Device(cloud).local(); await a.signUp('sam'); await take(a, ['WhatsApp Chat with Board group.zip', await board({ 'Gerbers rev B.zip': await zip(GERBER), 'loose.pdf': 'pdf' })]); await a.go();
  const b = new Device(cloud, { ip: '2.2.2.2', name: 'PC' }); await b.signIn('sam'); await b.go(); assert.deepEqual(b.P.restOf(b.S.inbox[0]).map(([n]) => n), ['loose.pdf']);
});

test('a zip without a chat is one file, and leftovers of two chats are one file', async () => {
  const d = await make(); await take(d, ['Gerbers.zip', await zip(GERBER)]); assert.deepEqual(inbox(d), ['file Gerbers.zip']);
  const e = await make(), one = (n) => chat(say('9:41', 'Hello ' + n), say('9:42', 'Bye ' + n));
  await take(e, ['Chats.zip', await zip({ 'WhatsApp Chat with A1.txt': one('a'), 'WhatsApp Chat with B1.txt': one('b'), 'x.pdf': 'x', 'y.pdf': 'y' })]);
  assert.deepEqual(inbox(e), ['chat A1', 'chat B1', 'file Other files in Chats.zip']); assert.deepEqual(await open(e.S.inbox.find((i) => i.kind === 'file').blob), ['x.pdf', 'y.pdf']);
});

test('loose copies from the time zips were unpacked are found once the zip is back, and nothing else is', async () => {
  const d = await make(), { P, S } = d, add = (n, x) => P.addFileItem(new Blob([x]), n); add('top.gbr', 'top copper'); add('drill.drl', 'holes'); add('readme.txt', 'Another readme'); add('photo.jpg', 'mine');
  await take(d, ['WhatsApp Chat with Board group.zip', await board({ 'Gerbers rev B.zip': await zip(GERBER) })]);
  assert.equal(S.strays.zip, 'Gerbers rev B.zip'); assert.deepEqual(S.strays.ids.map((id) => S.inbox.find((i) => i.id === id).name).sort(), ['drill.drl', 'top.gbr']); assert.equal(inbox(d).length, 5);
});
