// Tool names are not clients, and the AI-safe file's name and format. The page's
// own code, with made-up chats.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Cloud, Device, importChat } from './helpers/device.mjs';

const chat = (...l) => l.map(([w, x], i) => `18/12/2026, 9:${10 + i} pm - ${w}: ${x}`).join('\n');
const local = () => new Device(new Cloud()).local();
const made = async (name, ...l) => { const d = await local(), it = importChat(d, name, chat(...l), []); it.newClient = name; d.P.fileItem(it, true); return d; };
const said = (d) => { const X = d.P.aiExport(); return X.structure.split('\n').filter((x) => /said: /.test(x)).map((x) => x.replace(/^.*said: "|"$/g, '')); };

test('"Claude" in a message is not the client, even when the chat is called after it', async () => {
  const d = await made('Claude Setup', ['Ali Raza', 'I asked Claude and chatgpt about the board'], ['Me', 'The Claude Setup group is new']);
  assert.deepEqual(said(d), ['I asked Claude and chatgpt about the board', 'The Client A group is new']);
  const f = d.P.aiExport().found.get('tool|claude'); assert.equal(f.kept, true);
  // one choice takes it out, and it is remembered
  d.P.getSET().dc.tools.claude = 'out'; assert.equal(said(d)[0], 'I asked Client A and chatgpt about the board');
  d.P.getSET().dc.tools.claude = 'in'; assert.equal(said(d)[0], 'I asked Claude and chatgpt about the board');
});

test('a chat or a sender with only a tool in the name, and other companies as before', async () => {
  assert.deepEqual(said(await made('Claude', ['Ali Raza', 'Claude wrote it'], ['Me', 'ok'])), ['Claude wrote it', 'ok']);
  assert.deepEqual(said(await made('Altium Help', ['Altium Ali', 'Open Altium, says Ali'], ['Me', 'Altium Ali knows'])), ['Open Altium, says Client', 'Client knows']);
  assert.deepEqual(said(await made('Acme Robotics', ['Ali Raza', 'Acme uses KiCad'], ['Me', 'ok']))[0], 'Client A uses KiCad');
  const d = await made('Claude Setup', ['Ali Raza', 'See https://claude.ai/share/1 and https://docs.example.com/x'], ['Me', 'ok']); assert.match(said(d)[0], /https:\/\/claude\.ai\/share\/1/);
});

test('a person who is really called Claude comes out, and can be put back', async () => {
  const d = await made('Board group', ['Claude Dupont', 'Hello'], ['Me', 'Claude, is the board ok? Dupont said so']);
  assert.deepEqual(said(d), ['Hello', 'Client, is the board ok? Client said so']); d.P.getSET().dc.tools = { claude: 'in' }; assert.equal(said(d)[1], 'Claude, is the board ok? Client said so');
  assert.deepEqual(said(await made('Claude', ['Claude', 'Hello'], ['Me', 'Thanks Claude'])), ['Hello', 'Thanks Client']);
  // a bot is not a person
  assert.deepEqual(said(await made('Board group', ['Claude AI', 'Hello'], ['Me', 'Claude is slow'])), ['Hello', 'Claude is slow']);
});

test('the choice syncs, and an app from before it leaves it alone', async () => {
  const cloud = new Cloud(), a = await new Device(cloud).local(); await a.signUp('sam'); a.P.getSET().dc.tools.claude = 'out'; Object.assign(a.P.getSET(), { aiFmt: 'txt', aiName: '{date}_{project}', work: 'PCB design engineer', sendTo: 'claude' }); await a.go();
  const b = new Device(cloud, { ip: '2.2.2.2' }); await b.signIn('sam'); await b.go(); const s = b.P.getSET(); assert.deepEqual([s.dc.tools.claude, s.aiFmt, s.aiName, s.work, s.sendTo], ['out', 'txt', '{date}_{project}', 'PCB design engineer', 'claude']);
});

test('the file name follows the pattern, and never gives a name away', async () => {
  const d = await made('Acme Robotics', ['Ali Raza', 'Hello'], ['Me', 'ok']), { P } = d, p2 = (n) => String(n).padStart(2, '0'), now = new Date(), day = `${p2(now.getDate())}-${p2(now.getMonth() + 1)}-${p2(now.getFullYear() % 100)}`;
  d.S.clients[0].projects[0].name = 'Acme motor: driver / Ali'; let f = await P.buildAi(P.vaultSrc(), 'x', null, 'txt');
  assert.equal(f.name, `CV_Client-A-motor-driver-Client_[${day}].txt`);
  P.getSET().aiName = '{client} {project} {date}'; f = await P.buildAi(P.vaultSrc(), 'x', null, 'md'); assert.equal(f.name, `Client-A Client-A-motor-driver-Client [${day}].md`);
  for (const bad of ['', '   ', '...', '///']) assert.equal(P.aiNameWith({ project: 'P', client: 'C', date: 'D' }, bad), 'CV_P_[D]'); assert.equal(P.aiNameWith({ project: 'P', client: 'C', date: 'D' }, 'a/b:{project}'), 'a b P');
});

test('the text file holds every word and points at nothing that is not there', async () => {
  const d = await local(), it = importChat(d); d.P.fileItem(it, true); const f = await d.P.buildAi(d.P.vaultSrc(), 'x', null, 'txt'), t = await f.blob.text();
  assert.match(t, /Can we move the CAN connector/); assert.match(t, /file not included in this copy/); assert.ok(!/\]\(<|Folder tree|This zip|The folders hold/.test(t)); assert.match(t, /No files are included/);
});

test('the file says nothing about the user\'s work unless they said it', async () => {
  const d = await made('Acme Robotics', ['Ali Raza', 'Hello'], ['Me', 'ok']), line = () => d.P.aiExport().structure.split('\n').find((x) => /owner of the vault/.test(x));
  assert.match(line(), /is the owner of the vault, working for these clients\.$/); d.P.getSET().work = 'interior designer.'; assert.match(line(), /owner of the vault, an interior designer, working/);
});
