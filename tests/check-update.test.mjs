// The check that keeps a build with a wrong key or an old version from being published.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newer, keyOf, certOf } from '../scripts/check-update.mjs';

const sig = (id) => { const l = (b) => b.toString('base64'); return l(Buffer.from(`untrusted comment: signature\n${l(Buffer.concat([Buffer.from('ED'), Buffer.from(id, 'hex'), Buffer.alloc(64, 7)]))}\ntrusted comment: x\n${l(Buffer.alloc(64, 9))}\n`)); };

test('versions are compared by number', () => {
  assert.ok(newer('0.2.1', '0.1.54')); assert.ok(newer('0.2.10', '0.2.9')); assert.ok(!newer('0.2.1', '0.2.1')); assert.ok(!newer('0.1.60', '0.2.1'));
});
test('a signature names its key', () => {
  assert.equal(keyOf(sig('0011223344556677') + '\n'), '0011223344556677'); assert.notEqual(keyOf(sig('0011223344556677')), keyOf(sig('0011223344556678')));
  assert.throws(() => keyOf('nonsense'));
});
test('an Android certificate is read, without its owner', () => {
  const a = 'ab'.repeat(32); assert.equal(certOf(`Signer #1 certificate DN: CN=Somebody\nSigner #1 certificate SHA-256 digest: ${a}\n`), a);
  assert.throws(() => certOf('DOES NOT VERIFY'));
});
