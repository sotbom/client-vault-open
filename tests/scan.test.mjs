// Adding a phone by scanning: what the QR code holds, that the reader gets it
// back from a picture that isn't perfect, and that other codes are left alone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';

for (const f of ['core', 'own', 'scan']) { if (f === 'own') { globalThis.CVAccount ||= { Accounts: class {} }; } (0, eval)(readFileSync(new URL(`../prototype/vault/${f}.js`, import.meta.url), 'utf8')); }
const { CVCore, CVScan } = globalThis, need = createRequire(import.meta.url), jsQR = need('jsqr'); globalThis.qrcode = need('qrcode-generator');
const ADDR = 'vault-k3m9x2p4qr';

// The drawn picture as pixels, turned by `deg` and lit unevenly, as a camera sees it.
function photo(svg, { side = 600, size = 380, deg = 0, light = 1 } = {}) {
  const n = +/viewBox="0 0 (\d+)/.exec(svg)[1], dark = new Set(); for (const [, x, y, w] of svg.matchAll(/M(\d+) (\d+)h(\d+)v1h-/g)) for (let i = 0; i < +w; i++) dark.add(`${+x + i},${y}`);
  const a = deg * Math.PI / 180, out = new Uint8ClampedArray(side * side * 4);
  for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) {
    const dx = x - side / 2, dy = y - side / 2, u = (dx * Math.cos(a) + dy * Math.sin(a)) / size + .5, v = (dy * Math.cos(a) - dx * Math.sin(a)) / size + .5;
    const inside = u >= 0 && v >= 0 && u < 1 && v < 1, black = inside && dark.has(`${Math.floor(u * n)},${Math.floor(v * n)}`), k = (inside ? black ? 38 : 225 : 96) * light * (.75 + .25 * x / side);
    out.set([k, k, k, 255], (y * side + x) * 4);
  }
  return jsQR(out, side, side, { inversionAttempts: 'dontInvert' })?.data;
}

test('the picture holds the address and the code, and nothing else', async () => {
  const code = CVCore.newCode(), t = CVScan.text(ADDR, code);
  assert.equal(t, `CLIENTVAULT:1:VAULT-K3M9X2P4QR:${code.replace(/-/g, '')}`); assert.deepEqual(CVScan.read(t), { address: ADDR, code: code.replace(/-/g, '') });
});

test('a camera picture of it reads back: small, large, turned and dim', async () => {
  for (const address of [ADDR, 'a', 'x'.repeat(63)]) {
    const t = CVScan.text(address, CVCore.newCode()), svg = await CVScan.draw(t);
    for (const o of [{}, { size: 210 }, { size: 560 }, { deg: 17 }, { deg: 90 }, { deg: 184, size: 300 }, { light: .45 }]) assert.equal(photo(svg, o), t, JSON.stringify([address.length, o]));
  }
});

test('other QR codes, broken ones and those of a later version are told apart', () => {
  const c = CVCore.newCode();
  for (const x of ['', null, 'https://example.com/', 'WIFI:S:home;T:WPA;P:x;;', `CLIENTVAULT:1:${ADDR}`, `CLIENTVAULT:1:${ADDR}:123`, `CLIENTVAULT:1:evil.example.com:${c}`, `CLIENTVAULT:1:${ADDR}:${c}:more`]) assert.equal(CVScan.read(x), null, String(x));
  assert.equal(CVScan.read('CLIENTVAULT:2:whatever:comes:later'), 'newer');
});
