// Uploads a CI build to Cloudflare so installed apps see "update available".
// Run from cloud/worker (wrangler.toml with the real database_id) by the
// GitHub workflow. Files go to R2, one row per platform goes to D1, and only
// the newest KEEP builds per platform and channel are kept, so test builds never
// push out a release. CHANNEL says who gets it: release (everyone) or test (only
// devices whose owner switched on test versions).
// Env: VERSION, BUILD, CHANNEL, COMMIT, UPDATER, ANDROID_SIGNED, FILES_DIR, KEEP,
//      D1_NAME, R2_BUCKET, CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const env = process.env;
const D1 = env.D1_NAME || 'client-vault';
const BUCKET = env.R2_BUCKET || 'client-vault-releases';
const KEEP = Math.max(1, parseInt(env.KEEP || '5', 10));
const CHANNEL = env.CHANNEL;
if (CHANNEL !== 'release' && CHANNEL !== 'test') throw new Error('CHANNEL must be release or test');
const build = parseInt(env.BUILD, 10);
if (!/^\d+\.\d+\.\d+$/.test(env.VERSION || '') || !build) throw new Error('VERSION and BUILD are required');

function wrangler(args, opts = {}) {
  console.log('> wrangler ' + args.join(' '));
  return execFileSync('npx', ['wrangler', ...args], { encoding: 'utf8', stdio: opts.capture ? ['ignore', 'pipe', 'inherit'] : 'inherit' });
}
const sql = (s) => "'" + String(s).replace(/'/g, "''") + "'";

let notes = '';
// What's new: the merge commit's title and its "- " lines (shown in the app's update screen).
try { notes = execFileSync('git', ['log', '-1', '--format=%B'], { encoding: 'utf8' }).trim().replace(/\n*Co-Authored-By:.*$/gims, '').slice(0, 1500); } catch { /* no git */ }
const pubDate = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');

const items = [];
const exe = join(env.FILES_DIR, `Client-Vault-setup-${env.VERSION}.exe`);
if (env.UPDATER === 'true') {
  if (!existsSync(exe) || !existsSync(exe + '.sig')) throw new Error('Windows installer or its .sig is missing');
  items.push({ platform: 'windows-x86_64', path: exe, type: 'application/octet-stream', signature: readFileSync(exe + '.sig', 'utf8').trim() });
} else console.log('Windows: no updater signing key, not published to Cloudflare.');
const apk = join(env.FILES_DIR, `Client-Vault-${env.VERSION}.apk`);
if (env.ANDROID_SIGNED === 'true') {
  if (!existsSync(apk)) throw new Error('Signed APK is missing');
  items.push({ platform: 'android-aarch64', path: apk, type: 'application/vnd.android.package-archive', signature: '' });
} else console.log('Android: no signing key, not published to Cloudflare (debug APKs cannot update each other).');

if (!items.length) { console.log('Nothing to publish to Cloudflare yet.'); process.exit(0); }

const inserts = [];
for (const it of items) {
  const key = 'releases/' + it.path.split('/').pop();
  wrangler(['r2', 'object', 'put', `${BUCKET}/${key}`, '--file', it.path, '--content-type', it.type, '--remote']);
  inserts.push(
    'INSERT OR REPLACE INTO releases (platform, version, build, notes, pub_date, file_key, signature, commit_sha, channel) VALUES (' +
    [it.platform, env.VERSION, String(build), notes, pubDate, key, it.signature, env.COMMIT || '', CHANNEL].map((v, i) => (i === 2 ? v : sql(v))).join(', ') + ');'
  );
}
const dir = mkdtempSync(join(tmpdir(), 'cv-'));
writeFileSync(join(dir, 'insert.sql'), inserts.join('\n') + '\n');
wrangler(['d1', 'execute', D1, '--remote', '--file', join(dir, 'insert.sql')]);
console.log(`Published ${env.VERSION} (${CHANNEL}) for: ${items.map((i) => i.platform).join(', ')}`);

// Keep only the newest KEEP builds per platform.
const out = wrangler(['d1', 'execute', D1, '--remote', '--json', '--command',
  `SELECT id, file_key FROM releases r WHERE (SELECT COUNT(*) FROM releases n WHERE n.platform = r.platform AND n.channel = r.channel AND n.build > r.build) >= ${KEEP}`], { capture: true });
let old = [];
try { old = JSON.parse(out.slice(out.indexOf('['))).flatMap((x) => x.results || []); } catch (e) { console.log('Could not read old releases, skipping clean-up: ' + e.message); }
for (const row of old) {
  try { wrangler(['r2', 'object', 'delete', `${BUCKET}/${row.file_key}`, '--remote']); } catch { console.log('Could not delete ' + row.file_key); }
}
if (old.length) wrangler(['d1', 'execute', D1, '--remote', '--command', `DELETE FROM releases WHERE id IN (${old.map((r) => Number(r.id)).join(',')})`]);
console.log(`Clean-up: removed ${old.length} old file(s).`);
