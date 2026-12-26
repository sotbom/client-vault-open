// The files the app writes: one for the whole chat of each project, in the
// Obsidian folder and in the AI-safe copy, with every link pointing at a file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Cloud, Device, importChat } from './helpers/device.mjs';

const say = (d, t, who, x) => `${d}/12/2026, ${t} pm - ${who}: ${x}`;
const DAYS = [say(18, '9:41', 'Ali Raza', 'First day'), say(18, '9:42', 'Ali Raza', 'IMG-1.jpg (file attached)'), say(19, '8:05', 'Me', 'Second day'), say(21, '7:30', 'Ali Raza', '# not a heading')].join('\n');
const make = async () => { const d = await new Device(new Cloud()).local(); return d; };
const add = (d, chat, project, text) => { const it = importChat(d, chat, text); it.client = d.S.clients[0]?.id || '__new'; if (it.client === '__new') it.newClient = 'Acme Robotics'; it.project = '__new'; it.newProject = project; d.P.fileItem(it, true); return it; };

// [[path|label]] in the folder for Obsidian, [label](<path>) in the AI-safe copy
const inVault = (files) => { const have = new Set(files.flatMap((f) => [f.path, f.path.replace(/\.md$/, '')])); let n = 0; for (const f of files) for (const [, p] of (f.text || '').matchAll(/\[\[([^\]|]+)/g)) { n++; assert.ok(have.has(p), `${f.path} points at ${p}`); } return n; };
const inCopy = (X) => { const have = new Set(X.files.map((f) => f.path)); let n = 0; for (const f of [...X.files, { path: 'structure.md', text: X.structure }]) for (const [, p] of (f.text || '').matchAll(/\]\(<([^>]+)>\)/g)) { n++; const at = new URL(encodeURI(p), 'http://x/' + encodeURI(f.path)); assert.ok(have.has(decodeURI(at.pathname).slice(1)), `${f.path} points at ${p}`); } return n; };

test('a client with two projects at once: each has its own chat file, with a heading for each day', async () => {
  const d = await make(); add(d, 'Acme motor', 'Motor board', DAYS); add(d, 'Acme sensor', 'Sensor board', say(18, '10:00', 'Ali Raza', 'Other project, same day'));
  assert.deepEqual(d.S.clients.map((c) => c.projects.map((p) => p.name)), [['Motor board', 'Sensor board']]);
  const files = d.P.vaultFiles(), chats = files.filter((f) => / chat\.md$/.test(f.path)); assert.deepEqual(chats.map((f) => f.path.split('/').slice(-2).join('/')), ['Motor board/Motor board chat.md', 'Sensor board/Sensor board chat.md']);
  assert.ok(!files.some((f) => f.path.includes('/Chat/'))); const t = chats[0].text; assert.equal(t.match(/^## /gm).length, 3); assert.equal(t.match(/^\*\*\d\d:\d\d · /gm).length, 4); assert.match(t, /\nfrom: 2026-12-18\nto: 2026-12-21\n/); assert.match(t, /\\# not a heading/); assert.ok(!t.includes('Other project'));
  assert.ok(t.indexOf('First day') < t.indexOf('Second day')); assert.ok(inVault(files) > 10);
  assert.match(files.find((f) => f.path.endsWith('/Motor board/Motor board.md')).text, /\[\[[^\]|]+\/Motor board chat\|Whole chat\]\] · 4 messages/);
});

test('the AI-safe copy has one chat file for each project too, and its links work', async () => {
  const d = await make(); add(d, 'Acme motor', 'Motor board', DAYS); add(d, 'Acme sensor', 'Sensor board', say(18, '10:00', 'Ali Raza', 'Other'));
  const X = d.P.aiExport(), chats = X.files.filter((f) => / chat\.md$/.test(f.path)); assert.equal(chats.length, 2); assert.ok(!X.files.some((f) => f.path.includes('/Chat/')) && !X.structure.includes('Chat/'));
  assert.equal(chats[0].text.match(/^## /gm).length, 3); assert.equal(chats[0].text.match(/^- \d\d:\d\d · /gm).length, 4); assert.ok(inCopy(X) > 10); assert.ok(!X.structure.includes('chat day'));
});

test('a project without messages has no chat file, and an old choice of daily files changes nothing', async () => {
  const d = await make(); d.P.getSET().group = 'day'; const it = add(d, 'Acme motor', 'Motor board', DAYS); assert.ok(it); d.P.ensureProject(d.S.clients[0], 'Empty one');
  const files = d.P.vaultFiles(); assert.equal(files.filter((f) => / chat\.md$/.test(f.path)).length, 1); assert.match(files.find((f) => f.path.endsWith('/Empty one.md')).text, /No chat imported yet/); inVault(files); inCopy(d.P.aiExport());
});
