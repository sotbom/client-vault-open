// Writes the per-platform Tauri config that CI builds with.
// Tauri merges src-tauri/tauri.<platform>.conf.json over tauri.conf.json, so
// the version (0.2.<run number>) and the updater settings never need editing.
// Usage: node scripts/ci-config.mjs windows|android
// Env: VERSION, CV_UPDATE_URL, and for Windows UPDATER=true, PUBKEY.
import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const platform = process.argv[2];
if (!['windows', 'android'].includes(platform)) { console.error('usage: ci-config.mjs windows|android'); process.exit(1); }
const version = process.env.VERSION;
if (!/^\d+\.\d+\.\d+$/.test(version || '')) { console.error('ci-config: VERSION must look like 0.1.12'); process.exit(1); }

const cfg = { version };
// The app may talk to its own service and to nothing else on the web.
const service = (process.env.CV_UPDATE_URL || '').trim();
if (service) {
  const { csp } = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'src-tauri', 'tauri.conf.json'), 'utf8')).app.security;
  cfg.app = { security: { csp: { 'connect-src': csp['connect-src'] + ' ' + new URL(service).origin } } };
}
if (platform === 'windows' && process.env.UPDATER === 'true') {
  const url = (process.env.CV_UPDATE_URL || '').replace(/\/+$/, '');
  const pubkey = (process.env.PUBKEY || '').trim();
  if (!url || !pubkey) { console.error('ci-config: updater needs CV_UPDATE_URL and PUBKEY'); process.exit(1); }
  cfg.bundle = { createUpdaterArtifacts: true };
  cfg.plugins = { updater: { pubkey, endpoints: [url + '/updates/{{target}}/{{arch}}/{{current_version}}'] } };
}
const file = join(dirname(fileURLToPath(import.meta.url)), '..', 'src-tauri', `tauri.${platform}.conf.json`);
writeFileSync(file, JSON.stringify(cfg, null, 2) + '\n');
console.log(`ci-config: ${platform} version ${version}` + (cfg.plugins ? ', in-app updater on' : ''));
