// Gives your own version of the app its own ID and name, so that it can sit
// beside the original on the same device:
//   node scripts/rename-app.mjs com.example.myvault "My Vault"
import { readFileSync, writeFileSync } from 'node:fs';

const [id, name] = process.argv.slice(2), at = (f) => new URL('../' + f, import.meta.url);
if (!/^[a-z][a-z0-9]*(\.[a-z][a-z0-9]*){2,}$/.test(id || '') || !/^[\p{L}\p{N}][\p{L}\p{N} -]{0,39}$/u.test(name || '')) {
  console.error('Use it like this: node scripts/rename-app.mjs com.example.myvault "My Vault"\nThe ID is three or more words in small letters with dots. The name has letters, numbers, spaces and hyphens.'); process.exit(1);
}
const conf = readFileSync(at('src-tauri/tauri.conf.json'), 'utf8'), was = JSON.parse(conf);
const swap = (file, pairs) => { let s = readFileSync(at(file), 'utf8'); for (const [a, b] of pairs) { if (!s.includes(a)) throw new Error(`${file}: "${a}" was not found`); s = s.split(a).join(b); } writeFileSync(at(file), s); };
swap('src-tauri/tauri.conf.json', [[`"identifier": "${was.identifier}"`, `"identifier": "${id}"`], [`"productName": "${was.productName}"`, `"productName": "${name}"`], [`"title": "${was.productName}"`, `"title": "${name}"`]]);
for (const f of ['src-tauri/src/keys.rs', 'src-tauri/src/share.rs', 'app-shell/android/MainActivity.kt', 'app-shell/android/DeviceKeysPlugin.kt', 'app-shell/android/SharePlugin.kt', 'tests/device/android.sh']) swap(f, [[was.identifier, id]]);
console.log(`Your app is now "${name}" (${id}). The words inside the app are in prototype/index.html.`);
