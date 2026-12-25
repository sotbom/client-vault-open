// Checks the prototype's WhatsApp parser against a made-up Android export
// laid out like a real one (narrow no-break space before am/pm, @mentions
// wrapped in direction marks, multi-line messages, media left out).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const root = new URL('../', import.meta.url);
const html = readFileSync(new URL('prototype/index.html', root), 'utf8');
const parseChat = new Function(html.slice(html.indexOf('/* ---------- WhatsApp parser'), html.indexOf('const chatNameOf')) + '\nreturn parseChat;')();
const chatNameOf = new Function(html.slice(html.indexOf('const chatNameOf'), html.indexOf('/* ---------- import')) + '\nreturn chatNameOf;')();
const txtName = 'WhatsApp Chat with Sample board.txt';
const txt = readFileSync(new URL('tests/fixtures/' + txtName, root), 'utf8');

test('reads an Android export with narrow spaces and lower-case pm', () => {
  const p = parseChat(txt, 'auto');
  assert.ok(p);
  assert.equal(p.format, 'android');
  assert.equal(p.order, 'dmy');
  assert.equal(p.msgs.length, 11);
  assert.deepEqual(p.people.sort(), ['Sam Designer', 'Sara Client']);
  assert.equal(p.msgs.filter((m) => m.system).length, 3);
  assert.equal(p.msgs.filter((m) => m.omitted).length, 2);
  const multi = p.msgs.find((m) => m.text.startsWith('Desired board:'));
  assert.match(multi.text, /Second paragraph/);
  assert.equal(multi.ts.getHours(), 21);
  assert.equal(p.msgs.find((m) => m.text.startsWith('Quote attached')).ts.getHours(), 10);
  assert.ok(p.msgs.some((m) => m.deleted));
  assert.ok(p.msgs.some((m) => m.edited && m.text === 'Looks good'));
});

test('names the chat from the export file name', () => {
  assert.equal(chatNameOf(txtName), 'Sample board');
  assert.equal(chatNameOf('WhatsApp Chat with Sample board.zip'), 'Sample board');
  assert.equal(chatNameOf('WhatsApp Chat with Sample board (1).zip'), 'Sample board');
});

test('finds the chat inside the export zip', async () => {
  const require = createRequire(new URL('package.json', root));
  const JSZip = require('jszip');
  const z = new JSZip();
  z.file(txtName, txt);
  const loaded = await JSZip.loadAsync(await z.generateAsync({ type: 'nodebuffer' }));
  const names = Object.keys(loaded.files);
  assert.deepEqual(names, [txtName]);
  assert.equal(parseChat(await loaded.file(txtName).async('string'), 'auto').msgs.length, 11);
});
