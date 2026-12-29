// Talks to the real app, running on Windows or in an Android emulator, through
// its web view's debugging port. Checks what a browser test can't: that the app
// starts, that its content rules let it work, that the device's own key store
// locks and opens a key, and that both survive closing the app.
//   node tests/device/smoke.mjs <port> first|again
import { createRequire } from 'node:module';
import { writeFileSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const [, , port, phase] = process.argv, wait = (ms) => new Promise((r) => setTimeout(r, ms));
const bad = []; const check = (ok, what) => { console.log((ok ? 'ok   ' : 'FAIL ') + what); if (!ok) bad.push(what); };
let doing = 'finding the page'; setTimeout(() => { console.error('FAIL stuck while ' + doing); process.exit(1); }, 300000);
let target; for (let i = 0; i < 45 && !target; i++) { try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page' && /tauri/.test(t.url)); } catch (e) { /* not up yet */ } if (!target) await wait(1000); }
if (!target) {
  let seen; try { seen = await (await fetch(`http://127.0.0.1:${port}/json`)).text(); } catch (e) { seen = String(e.cause || e); }
  console.error('The app never opened its page. The port says:', seen.slice(0, 1500)); process.exit(1);
}
console.log('page:', target.url);
const ws = new WebSocket(target.webSocketDebuggerUrl.replace(/localhost(:\d+)?/, `127.0.0.1:${port}`)); await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; });
let id = 0; const open = new Map(), log = [];
ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id) { open.get(d.id)?.(d); open.delete(d.id); } else if (d.method === 'Log.entryAdded') log.push(d.params.entry.text); else if (d.method === 'Runtime.exceptionThrown') log.push(d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text); };
const call = (method, params = {}) => new Promise((r) => { open.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
const run = async (f, ...a) => { doing = String(f).slice(0, 160); const r = await call('Runtime.evaluate', { expression: `(${f})(${a.map((x) => JSON.stringify(x)).join(',')})`, awaitPromise: true, returnByValue: true }); if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || 'failed'); return r.result.result.value; };
doing = 'opening the debugger'; await call('Runtime.enable'); await call('Log.enable');

for (let i = 0; i < 30 && !(await run(() => !!document.querySelector('#nav button'))); i++) await wait(500);
check(await run(() => !!document.querySelector('#nav button') && !!document.querySelector('.wf-drop')), 'the Start screen is drawn');
check(await run(() => isSecureContext && !!crypto.subtle && typeof CompressionStream === 'function'), 'the web view has what the encryption needs');
check(await run(() => window.CVKeys.available()), 'the device key store works');
if (phase === 'first') {
  const r = await run(async () => {
    const k = CVCore.random(32), a = await CVKeys.seal(k), b = await CVKeys.seal(k), back = await CVKeys.open(a);
    const cut = a.slice(0, 40) + (a[40] === 'A' ? 'B' : 'A') + a.slice(41); let refused = false; try { await CVKeys.open(cut); } catch (e) { refused = true; }
    const db = await CVStore.openIdb('smoke'); await db.write([['put', 'meta', 'k', CVCore.b64u(k)], ['put', 'meta', 'a', a]]);
    return { same: CVCore.b64u(back) === CVCore.b64u(k), hidden: !atob(a).includes(String.fromCharCode(...k)), differs: a !== b, refused };
  });
  check(r.same, 'a key locked by the device opens again'); check(r.hidden && r.differs, 'and is not readable while locked'); check(r.refused, 'and a changed one is refused');
  const sodium = createRequire(import.meta.url)('libsodium-wrappers-sumo'); await sodium.ready;
  const want = Buffer.from(sodium.crypto_pwhash(32, new TextEncoder().encode('smoke test'), new Uint8Array(16).fill(9), 3, 67108864, sodium.crypto_pwhash_ALG_ARGON2ID13)).toString('base64url');
  const got = await run(async () => { const t = performance.now(), k = await CVKdf(new TextEncoder().encode('smoke test'), new Uint8Array(16).fill(9), 3, 65536); return { k: CVCore.b64u(k), ms: Math.round(performance.now() - t) }; });
  check(got.k === want, `the password step gives the right answer (${got.ms} ms)`);
  if (await run(() => !!window.CV_UPDATE_URL)) check(await run(async () => (await fetch(window.CV_UPDATE_URL + '/latest')).ok), 'the app reaches its own service');
  // the way to a person's own Cloudflare account: really there, and to nowhere else
  const cf = await run(async () => { try { const r = await window.CVCloudSend({ method: 'GET', url: 'https://api.cloudflare.com/client/v4/user/tokens/verify', key: 'x'.repeat(40) }); return { status: r.status, body: new TextDecoder().decode(r.body).slice(0, 300) }; } catch (e) { return { status: 0, body: String(e.code || e) }; } });
  check(cf.status >= 400 && cf.status < 500 && /"success":\s*false/.test(cf.body), `Cloudflare answers the app, and refuses a made-up key (${cf.status} ${cf.body.replace(/\s+/g, ' ').slice(0, 160)})`);
  check(await run(() => window.CVCloudSend({ method: 'GET', url: 'https://example.com/' }).then(() => false, () => true)), 'and the app asks nobody else that way');
  check(await run(async () => { await window.CVClip.clear(); const t = await window.CVClip.read().catch(() => ''); return !t; }), 'the clipboard can be read and emptied');
  check(await run(async () => { await window.CVClip.write('Client: a made-up draft'); const t = await window.CVClip.read(); await window.CVClip.clear(); return t === 'Client: a made-up draft'; }), 'and a draft can be copied to it');
  // adding a phone by scanning: the picture is drawn, and on a phone the camera's pictures reach the page
  check(await run(async () => /<svg class="qr"/.test(await CVScan.draw(CVScan.text('vault-k3m9x2p4qr', CVCore.newCode())))), 'the QR code to add a phone is drawn');
  if (await run(() => /Android/.test(navigator.userAgent))) {
    const cam = await run(async () => { const v = document.createElement('video'); v.muted = true; v.playsInline = true; document.body.append(v); try { const c = await CVScan.watch(v, () => {}), t = v.srcObject.getVideoTracks()[0]; await new Promise((r) => setTimeout(r, 1500)); const o = { w: v.videoWidth, h: v.videoHeight, at: v.currentTime, face: t.getSettings().facingMode }; c.stop(); o.off = t.readyState === 'ended'; return o; } catch (e) { return { err: e.name + ': ' + e.message }; } finally { v.remove(); } });
    check(cam.w > 0 && cam.at > 0 && cam.off, `the camera films for the scanner, and stops after it (${JSON.stringify(cam)})`);
  }
  check(await run(() => fetch('https://example.com/', { mode: 'no-cors' }).then(() => false, () => true)), 'and nothing else on the web');
} else {
  check(await run(async () => { const db = await CVStore.openIdb('smoke'), k = await db.get('meta', 'k'), a = await db.get('meta', 'a'); return !!k && CVCore.b64u(await CVKeys.open(a)) === k; }), 'after closing the app, the saved key still opens');
  await run(() => CVKeys.forget()); 
}
const shot = await call('Page.captureScreenshot', { format: 'png' }).catch(() => null);
if (shot?.result?.data) { mkdirSync('shots', { recursive: true }); writeFileSync(`shots/app-${phase}.png`, Buffer.from(shot.result.data, 'base64')); }
// Saving on a phone, with the phone's own save window: the file must be there
// whole, a small one and one the size of a chat with photos.
if (phase === 'first' && await run(() => /Android/.test(navigator.userAgent))) {
  const adb = (...a) => { try { return execFileSync('adb', ['shell', ...a], { encoding: 'utf8' }); } catch (e) { return String(e.stdout || ''); } };
  for (const [name, size] of [['CV_Made-up-small_[29-12-26].zip', 200000], ['CV_Made-up-chat_[29-12-26].zip', 1740000], ['CV_Made-up-large_[29-12-26].zip', 30000000]]) {
    await run((n, z) => { window.saving = 'waiting'; const u = new Uint8Array(z); for (let i = 0; i < z; i++) u[i] = i * 31 >> 3; const t = performance.now(); window.cvHost.use('downloads').then((d) => d.save({ filename: n, data: new Blob([u], { type: 'application/zip' }) })).then((p) => { window.saving = `saved in ${Math.round(performance.now() - t)} ms to ${p}`; }, (e) => { window.saving = 'failed: ' + (e.code || '') + ' ' + (e.message || e); }); }, name, size);
    doing = 'saving ' + name; let tapped = false; for (let i = 0; i < 25 && !tapped; i++) { await wait(1200); const xml = adb('uiautomator dump /sdcard/ui.xml >/dev/null; cat /sdcard/ui.xml'), b = /<node [^>]*text="save"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/i.exec(xml); if (b) { adb('input', 'tap', String((+b[1] + +b[3]) / 2), String((+b[2] + +b[4]) / 2)); tapped = true; } }
    let said = ''; for (let i = 0; i < 60; i++) { await wait(1000); said = await Promise.race([run(() => window.saving), wait(4000).then(() => 'the page does not answer')]); if (/^(?:saved|failed)/.test(said)) break; }
    const there = adb(`find /sdcard/Download /sdcard/Documents -name '${name.slice(0, 13)}*' -exec stat -c '%s %n' {} ';'`).trim();
    check(tapped && said.startsWith('saved') && there === `${size} ${there.split(' ')[1]?.replace(/[^/]*$/, '')}${name}`, `${name} is saved whole (${size} bytes; there: ${there || 'nothing'}; the app: ${said}; save window ${tapped ? 'used' : 'not seen'})`);
  }
  adb('am', 'start', '-n', 'com.sotbom.clientvault/.MainActivity'); await wait(1500);
}
// last, because the share sheet covers the app
if (phase === 'first') {
  if (await run(() => /Android/.test(navigator.userAgent))) {
    const s = await run(async () => { const o = { apps: null, err: '' }; try { o.apps = await window.CVShare.apps(); await window.CVShare.send({ name: 'CV_Motor-driver_[26-12-26].zip', data: new Blob([new Uint8Array(3200000).fill(7)], { type: 'application/zip' }) }); } catch (e) { o.err = String(e.message || e); } return o; });
    const icons = Object.entries(s.apps || {}).map(([k, a]) => [k, a.icon || '']);
    check(icons.every(([, b]) => Buffer.from(b, 'base64').subarray(1, 4).toString() === 'PNG'), `and each app comes with its own icon (${icons.map(([k, b]) => `${k}: ${b.length}`).join(', ') || 'no such app here'})`);
    mkdirSync('shots', { recursive: true }); for (const [k, b] of icons) writeFileSync(`shots/icon-${k}.png`, Buffer.from(b, 'base64'));
    check(s.apps && !s.err, `the phone's share sheet opens with the file (apps seen: ${JSON.stringify(Object.fromEntries(Object.entries(s.apps || {}).map(([k, a]) => [k, { ...a, icon: undefined }])))}${s.err ? ', ' + s.err : ''})`);
  } else {
    check(await run(() => typeof window.CVOpen === 'function' && !window.CVShare), 'a computer saves the file and opens its folder instead');
    const names = ['Microsoft Edge', 'Google Chrome', 'Google Drive', 'No Such App 7'], got = await run((n) => window.CVIcons(n), names), found = Object.keys(got);
    check(found.length && !got['No Such App 7'] && found.every((n) => /^data:image\/png;base64,/.test(got[n].src) && got[n].src.length > 900), `the icons of installed apps are read (${found.map((n) => `${n}: ${got[n].src.length} ${got[n].tile}`).join(', ') || 'none found'})`);
    mkdirSync('shots', { recursive: true }); for (const n of found) writeFileSync(`shots/icon-${n.replace(/ /g, '-')}.png`, Buffer.from(got[n].src.split(',')[1], 'base64'));
  }
}
if (phase === 'again' && await run(() => !!window.CVShare)) { const err = await run(() => window.CVShare.text('Client: a made-up draft').then(() => '', (e) => String(e.message || e))); check(!err, `the phone's share sheet opens with words alone${err ? ': ' + err : ''}`); }
const rules = log.filter((t) => /Content Security Policy|Refused to|Uncaught/i.test(t) && !/example\.com/.test(t)); check(!rules.length, 'no script errors and nothing blocked by the content rules' + (rules.length ? ': ' + rules.join(' | ').slice(0, 800) : ''));
ws.close(); process.exit(bad.length ? 1 : 0);
