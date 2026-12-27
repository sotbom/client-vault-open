// Prints the notes of a GitHub release: what is new, from the lines of the merge
// commit that start with "- ", then how to install it.
// Env: VERSION, CLOUD, UPDATER, ANDROID_SIGNED.
import { execFileSync } from 'node:child_process';
const { VERSION, CLOUD, UPDATER, ANDROID_SIGNED, CV_UPDATE_URL } = process.env;
let news = []; try { news = execFileSync('git', ['log', '-1', '--format=%b'], { encoding: 'utf8' }).split('\n').filter((l) => /^- /.test(l)); } catch { /* no git */ }
const lines = [`Client Vault ${VERSION}`, '', ...(news.length ? ["**What's new**", '', ...news, ''] : []), '**Install it**', ''];
lines.push('- **Windows**: `Client-Vault-setup-' + VERSION + '.exe`. Windows may warn because the installer isn\'t code-signed: choose More info, then Run anyway.');
if (ANDROID_SIGNED === 'true') {
  lines.push('- **Android**: `Client-Vault-' + VERSION + '.apk` (ARM phones, 64-bit and 32-bit). Installs over the previous signed build.');
} else {
  lines.push('- **Android**: `Client-Vault-' + VERSION + '-debug.apk` (ARM phones, 64-bit and 32-bit). Debug test build: uninstall the previous one before installing.');
}
lines.push('');
if (CLOUD === 'true' && CV_UPDATE_URL) {
  const base = CV_UPDATE_URL.replace(/\/+$/, '');
  lines.push('Direct downloads:');
  if (ANDROID_SIGNED === 'true') lines.push('- Android: ' + base + '/download/android');
  if (UPDATER === 'true') lines.push('- Windows: ' + base + '/download/windows');
  lines.push('');
}
if (CLOUD === 'true') {
  lines.push('In-app updates: ' + [
    UPDATER === 'true' ? 'Windows on' : 'Windows off (no updater signing key yet)',
    ANDROID_SIGNED === 'true' ? 'Android on' : 'Android off (no Android signing key yet)',
  ].join(', ') + '.');
} else {
  lines.push('In-app updates are off until Cloudflare is connected (see docs/RELEASING.md).');
}
console.log(lines.join('\n'));
