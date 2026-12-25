import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker, { compareVersions } from '../src/index.js';
import { makeEnv } from './helpers/env.js';

// The real SQL on the real tables, with the given releases in them.
function env(rows, files = {}) {
  const e = makeEnv();
  const add = e.db.prepare('INSERT INTO releases (platform, version, build, notes, pub_date, file_key, signature, channel) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  for (const r of rows) add.run(r.platform, r.version, r.build, r.notes, r.pub_date, r.file_key, r.signature, r.channel || 'release');
  e.FILES = {
    get: async (k) => (files[k] ? { body: files[k], size: files[k].length, httpEtag: '"e"' } : null),
    head: async (k) => (files[k] ? { size: files[k].length, httpEtag: '"e"' } : null),
  };
  return e;
}

const rows = [
  { platform: 'windows-x86_64', version: '0.1.5', build: 5, notes: 'n5', pub_date: '2026-12-24T00:00:00Z', file_key: 'releases/a.exe', signature: 'sig' },
  { platform: 'windows-x86_64', version: '0.1.7', build: 7, notes: 'n7', pub_date: '2026-12-24T01:00:00Z', file_key: 'releases/b.exe', signature: 'sig7' },
  { platform: 'android-aarch64', version: '0.1.7', build: 7, notes: 'n7', pub_date: '2026-12-24T01:00:00Z', file_key: 'releases/b.apk', signature: '' },
];
const get = (path, e = env(rows, { 'releases/b.apk': 'APK' })) => worker.fetch(new Request('https://u.example.workers.dev' + path), e);

test('compares versions', () => {
  assert.equal(compareVersions('0.1.10', '0.1.9'), 1);
  assert.equal(compareVersions('0.1.9', '0.1.9'), 0);
  assert.equal(compareVersions('0.2.0', '1.0.0'), -1);
});

test('newer version gives the Tauri updater answer', async () => {
  const r = await get('/updates/windows/x86_64/0.1.5');
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.deepEqual(j, { version: '0.1.7', notes: 'n7', pub_date: '2026-12-24T01:00:00Z', url: 'https://u.example.workers.dev/files/releases/b.exe', signature: 'sig7' });
  assert.equal(r.headers.get('access-control-allow-origin'), '*');
});

test('up to date gives 204', async () => {
  assert.equal((await get('/updates/windows/x86_64/0.1.7')).status, 204);
  assert.equal((await get('/updates/android/aarch64/0.1.8')).status, 204);
  assert.equal((await get('/updates/linux/x86_64/0.0.1')).status, 204);
});

test('android update and file download', async () => {
  const j = await (await get('/updates/android/aarch64/0.1.0')).json();
  assert.equal(j.url, 'https://u.example.workers.dev/files/releases/b.apk');
  const f = await get('/files/releases/b.apk');
  assert.equal(f.status, 200);
  assert.equal(f.headers.get('content-type'), 'application/vnd.android.package-archive');
  assert.equal(await f.text(), 'APK');
  assert.equal((await get('/files/releases/missing.apk')).status, 404);
  assert.equal((await get('/files/../secret')).status, 404);
});

test('latest lists both platforms', async () => {
  const j = await (await get('/latest')).json();
  assert.deepEqual(Object.keys(j).sort(), ['android-aarch64', 'windows-x86_64']);
});

test('download links redirect to the newest file', async () => {
  const r = await get('/download/android');
  assert.equal(r.status, 302);
  assert.equal(r.headers.get('location'), 'https://u.example.workers.dev/files/releases/b.apk');
  assert.equal((await get('/download/windows')).headers.get('location'), 'https://u.example.workers.dev/files/releases/b.exe');
  assert.equal((await get('/download/linux')).status, 404);
});

test('a test version reaches only devices with the test key', async () => {
  const key = 'k'.repeat(43), t = (platform, end) => ({ platform, version: '0.1.9', build: 9, notes: 'try', pub_date: '2026-12-25T00:00:00Z', file_key: 'releases/t.' + end, signature: 's', channel: 'test' });
  const e = env([...rows, t('windows-x86_64', 'exe'), t('android-aarch64', 'apk')]);
  const ask = (path, k) => worker.fetch(new Request('https://u.example.workers.dev' + path, { headers: k ? { 'x-cv-test': k } : {} }), e);
  const ver = async (p, k, from = '0.1.5') => { const r = await ask(`/updates/${p}/${from}`, k); return r.status === 200 ? (await r.json()).version : r.status; };
  for (const p of ['windows/x86_64', 'android/aarch64']) {
    assert.equal(await ver(p, key), '0.1.7', 'no key exists yet, so nothing matches');
  }
  e.db.prepare("INSERT INTO config (key, value) VALUES ('test_key', ?)").run(key);
  for (const p of ['windows/x86_64', 'android/aarch64']) {
    assert.equal(await ver(p), '0.1.7'); assert.equal(await ver(p, 'x'.repeat(43)), '0.1.7'); assert.equal(await ver(p, ''), '0.1.7'); assert.equal(await ver(p, "' OR 1=1 --"), '0.1.7');
    assert.equal(await ver(p, undefined, '0.1.7'), 204, 'nobody else is told about it'); assert.equal(await ver(p, key), '0.1.9'); assert.equal(await ver(p, key, '0.1.9'), 204);
  }
  assert.equal((await (await ask('/updates/android/aarch64/0.1.7', key)).json()).test, true);
  assert.equal((await (await ask('/latest', key)).json())['android-aarch64'].version, '0.1.7', 'links stay on released versions');
  assert.match((await ask('/download/android', key)).headers.get('location'), /b\.apk$/);
  // The release that follows reaches everyone, and test devices move on to it.
  e.db.prepare("INSERT INTO releases (platform, version, build, pub_date, file_key) VALUES ('android-aarch64', '0.1.10', 10, '', 'releases/c.apk')").run();
  assert.equal(await ver('android/aarch64'), '0.1.10'); assert.equal(await ver('android/aarch64', key, '0.1.9'), '0.1.10');
});
