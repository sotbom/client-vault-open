// Stops a build that installed apps could not take, before anything is
// published. Compares it with what the update service offers now:
//  - its version must be newer;
//  - the Windows update must be signed with the same key, and carry its public half;
//  - the Android app must be signed with the same key;
//  - neither may be missing its key.
// With another key, Windows would refuse the update and Android would ask
// people to uninstall the app, which deletes their vault on that phone.
// Nothing about the keys or their owner is printed, because in a public
// repository everyone can read the log. The first release has nothing to
// compare with and passes.
// Env: VERSION, CV_UPDATE_URL, UPDATER, PUBKEY, ANDROID_SIGNED, FILES_DIR, ANDROID_HOME.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export function newer(a, b) {
  const [x, y] = [a, b].map((v) => String(v).split('.').map((n) => parseInt(n, 10) || 0));
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
}
// A Tauri signature or public key is a minisign file in base64. Bytes 2 to 9 of its second line name the key.
export function keyOf(signature) {
  const line = Buffer.from(String(signature).trim(), 'base64').toString('utf8').split(/\r?\n/)[1] || '';
  const raw = Buffer.from(line, 'base64'); if (raw.length < 42) throw new Error('This is not an update signature or key.');
  return raw.subarray(2, 10).toString('hex');
}
export function certOf(report) {
  const all = [...String(report).matchAll(/certificate SHA-256 digest: ([0-9a-f]{64})/gi)].map((m) => m[1].toLowerCase());
  if (!all.length) throw new Error('The Android app has no signature.');
  return [...new Set(all)].sort().join();
}

async function main() {
  const { VERSION, CV_UPDATE_URL, UPDATER, PUBKEY, ANDROID_SIGNED, FILES_DIR, ANDROID_HOME } = process.env;
  const base = CV_UPDATE_URL.replace(/\/+$/, ''), bad = [];
  const offered = async (target) => { const r = await fetch(`${base}/updates/${target}/0.0.0`); if (r.status === 204) return null; if (!r.ok) throw new Error(`The update service answered ${r.status}.`); return r.json(); };
  const age = (now, what) => { if (!newer(VERSION, now.version)) bad.push(`${what}: ${VERSION} is not newer than ${now.version}, so nobody would get it.`); };
  {
    const now = await offered('windows/x86_64'), mine = UPDATER === 'true' && keyOf(readFileSync(join(FILES_DIR, `Client-Vault-setup-${VERSION}.exe.sig`), 'utf8'));
    if (mine && keyOf(PUBKEY) !== mine) bad.push('Windows: TAURI_UPDATER_PUBKEY and TAURI_SIGNING_PRIVATE_KEY do not belong together.');
    if (!mine) { if (now) bad.push('Windows: the signing key is missing here, so installed apps would get nothing.'); }
    else if (!now) console.log('Windows: this is the first release.');
    else {
      age(now, 'Windows');
      if (mine === keyOf(now.signature)) console.log(`Windows: signed with the same key as ${now.version}.`); else bad.push('Windows: signed with another key than the installed apps know. Check TAURI_SIGNING_PRIVATE_KEY.');
    }
  }
  {
    const now = await offered('android/aarch64');
    if (ANDROID_SIGNED !== 'true') { if (now) bad.push('Android: the signing key is missing here, so installed apps would get nothing.'); }
    else if (!now) console.log('Android: this is the first release.');
    else {
      age(now, 'Android');
      const old = join(mkdtempSync(join(tmpdir(), 'cv-')), 'old.apk'), r = await fetch(now.url); if (!r.ok) throw new Error(`The current Android app answered ${r.status}.`);
      writeFileSync(old, Buffer.from(await r.arrayBuffer()));
      const tools = join(ANDROID_HOME, 'build-tools'), v = readdirSync(tools).sort((a, b) => (newer(a, b) ? 1 : -1)).pop();
      const cert = (apk) => certOf(execFileSync(join(tools, v, 'apksigner'), ['verify', '--print-certs', apk], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }));
      if (cert(join(FILES_DIR, `Client-Vault-${VERSION}.apk`)) === cert(old)) console.log(`Android: signed with the same key as ${now.version}.`); else bad.push('Android: signed with another key than the installed apps. Check ANDROID_KEYSTORE_BASE64.');
    }
  }
  for (const b of bad) console.log(`::error::${b}`);
  if (bad.length) process.exit(1);
}
if (import.meta.url === pathToFileURL(process.argv[1] || '').href) main().catch((e) => { console.log(`::error::${e.message}`); process.exit(1); });
