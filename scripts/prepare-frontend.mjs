// Builds the app's frontend into dist/ from the prototype.
// For now the app is the prototype page itself (prototype/index.html stays the
// single source), with two changes so it works inside the app, offline:
//  - JSZip is served from the app instead of the cdnjs CDN;
//  - the fonts in prototype/fonts come along;
//  - app-shell/tauri-shim.js is loaded first, so "Export" and "Download vault"
//    save files through the app's own save dialog;
//  - prototype/vault (accounts, encryption, sync) comes along with libsodium
//    and the two QR code libraries;
//  - app-shell/updates.js is loaded last: the in-app update check. Its address
//    comes from the CV_UPDATE_URL environment variable at build time (set by
//    the GitHub workflow once Cloudflare is connected; empty means no checks).
import { readFileSync, writeFileSync, mkdirSync, copyFileSync, cpSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist');
const CDN = '<script src="https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js"></script>';

let html = readFileSync(join(root, 'prototype', 'index.html'), 'utf8');
if (!html.includes(CDN)) {
  console.error('prepare-frontend: the JSZip <script> tag was not found in prototype/index.html');
  process.exit(1);
}
html = html.replace(CDN, '<script src="jszip.min.js"></script>\n<script src="tauri-shim.js"></script>');
// The page asks for its service address as it starts, so this goes in first.
html = html.replace('<script src="vault/core.js"></script>', '<script src="update-config.js"></script>\n<script src="vault/core.js"></script>');
const END = '</body>';
if (html.split(END).length !== 2) {
  console.error('prepare-frontend: expected exactly one </body> in prototype/index.html');
  process.exit(1);
}
html = html.replace(END, '<script src="updates.js"></script>\n' + END);
const updateUrl = (process.env.CV_UPDATE_URL || '').trim();
if (updateUrl && !/^(https:\/\/|http:\/\/(127\.0\.0\.1|localhost)[:/])[^\s"'<>]+$/.test(updateUrl)) {
  console.error('prepare-frontend: CV_UPDATE_URL must be an https address (or http://localhost for testing)');
  process.exit(1);
}

rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });
writeFileSync(join(dist, 'index.html'), html);
cpSync(join(root, 'prototype', 'fonts'), join(dist, 'fonts'), { recursive: true });
// Accounts and encryption, with libsodium (for Argon2id) next to them.
cpSync(join(root, 'prototype', 'vault'), join(dist, 'vault'), { recursive: true });
// The service the app installs in a person's own Cloudflare account.
copyFileSync(join(root, 'cloud', 'own', 'worker.js'), join(dist, 'vault', 'own-worker.txt'));
copyFileSync(join(root, 'cloud', 'own', 'schema.sql'), join(dist, 'vault', 'own-schema.txt'));
copyFileSync(join(root, 'node_modules', 'libsodium-sumo', 'dist', 'modules-sumo', 'libsodium-sumo.js'), join(dist, 'vault', 'sodium-core.js'));
copyFileSync(join(root, 'node_modules', 'libsodium-wrappers-sumo', 'dist', 'modules-sumo', 'libsodium-wrappers.js'), join(dist, 'vault', 'sodium.js'));
copyFileSync(join(root, 'node_modules', 'jszip', 'dist', 'jszip.min.js'), join(dist, 'jszip.min.js'));
// Drawing and reading the QR code that adds a phone (prototype/vault/scan.js).
copyFileSync(join(root, 'node_modules', 'qrcode-generator', 'dist', 'qrcode.js'), join(dist, 'vault', 'qr-draw.js'));
copyFileSync(join(root, 'node_modules', 'jsqr', 'dist', 'jsQR.js'), join(dist, 'vault', 'qr-read.js'));
copyFileSync(join(root, 'app-shell', 'tauri-shim.js'), join(dist, 'tauri-shim.js'));
copyFileSync(join(root, 'app-shell', 'updates.js'), join(dist, 'updates.js'));
writeFileSync(join(dist, 'update-config.js'), 'window.CV_UPDATE_URL = ' + JSON.stringify(updateUrl) + ';\n');
console.log('prepare-frontend: dist/ is ready' + (updateUrl ? ', updates from ' + updateUrl : ', no update address'));
