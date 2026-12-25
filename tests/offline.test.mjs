// The app has to work with no internet: nothing on the page may load from the
// web. JSZip's CDN tag is the one exception, because the build swaps it for a
// local copy (scripts/prepare-frontend.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';

const root = new URL('../prototype/', import.meta.url);
const html = readFileSync(new URL('index.html', root), 'utf8');

test('loads nothing from the web', () => {
  const page = html.slice(0, html.indexOf('<script>\n'));
  const remote = [...page.matchAll(/(?:src|href)="(https?:[^"]+)"|url\(["']?(https?:[^)"']+)/g)].map((m) => m[1] || m[2]);
  assert.deepEqual(remote, ['https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js']);
});

test('the fonts it names are in the repo', () => {
  const fonts = [...html.matchAll(/url\((fonts\/[^)]+)\)/g)].map((m) => m[1]);
  assert.ok(fonts.length >= 2);
  for (const f of fonts) assert.ok(existsSync(new URL(f, root)), f);
});
