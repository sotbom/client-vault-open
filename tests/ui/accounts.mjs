// Accounts on screen: the built app in Chrome, with the real service code
// (Node's SQLite in place of D1). A phone signs up with work already on it, a
// PC signs in and gets the vault, then PIN, lock, password change and owner
// settings. Pictures use made-up data only.
//   CV_UPDATE_URL=http://127.0.0.1:8788 npm run frontend && node tests/ui/accounts.mjs
import { chromium } from 'playwright-core';
import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeEnv } from '../../cloud/worker/test/helpers/env.js';
import worker from '../../cloud/worker/src/index.js';
import { Cloudflare, KEY } from '../helpers/cloudflare.mjs';

const root = join(fileURLToPath(new URL('../../dist/', import.meta.url))), out = process.env.SHOTS_DIR || 'shots/accounts';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.woff2': 'font/woff2' };
await mkdir(out, { recursive: true });
// The same content rules the app ships with, so a page that breaks them fails here.
const { createHash } = await import('node:crypto'), html = readFileSync(join(root, 'index.html'), 'utf8');
const inline = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => `'sha256-${createHash('sha256').update(m[1]).digest('base64')}'`).join(' ');
const csp = Object.entries(JSON.parse(readFileSync(new URL('../../src-tauri/tauri.conf.json', import.meta.url), 'utf8')).app.security.csp).filter(([k]) => k !== 'frame-ancestors')
  .map(([k, v]) => `${k} ${v}${k === 'script-src' ? ' ' + inline : k === 'connect-src' ? ' http://127.0.0.1:8788' : ''}`).join('; ');
const web = createServer(async (q, s) => {
  const p = normalize(decodeURIComponent(new URL(q.url, 'http://x').pathname)).replace(/^\/$/, '/index.html');
  try { const b = await readFile(join(root, p)); s.setHeader('content-type', TYPES[extname(p)] || 'application/octet-stream'); if (p.endsWith('.html')) s.setHeader('content-security-policy', csp); s.end(b); } catch { s.statusCode = 404; s.end(); }
}).listen(0);
await new Promise((r) => web.on('listening', r)); const base = `http://127.0.0.1:${web.address().port}/`;

const env = makeEnv(); env.db.prepare("INSERT INTO config (key, value) VALUES ('owner_code', 'WNERW-NERWN')").run();
for (const [v, b, ch] of [['0.1.2', 2, 'release'], ['0.1.3', 3, 'test']]) env.db.prepare("INSERT INTO releases (platform, version, build, pub_date, file_key, channel) VALUES ('android-aarch64', ?, ?, '', 'releases/x.apk', ?)").run(v, b, ch);
const cloud = createServer(async (q, s) => {
  const parts = []; for await (const c of q) parts.push(c);
  const r = await worker.fetch(new Request('http://127.0.0.1:8788' + q.url, { method: q.method, headers: { ...q.headers, 'cf-connecting-ip': '1.1.1.1' }, body: parts.length ? Buffer.concat(parts) : undefined }), env);
  s.writeHead(r.status, Object.fromEntries(r.headers)); s.end(r.body ? (r.body instanceof ReadableStream ? Buffer.from(await r.arrayBuffer()) : r.body) : undefined);
}).listen(8788);
await new Promise((r) => cloud.on('listening', r));

const problems = [], fail = (m) => { problems.push(m); console.error('PROBLEM', m); };
const browser = await chromium.launch({ channel: 'chrome' });
// A pretend Cloudflare account, shared by both devices in one walk.
let cf; const newCf = () => { const c = cf = new Cloudflare({ fail: (at) => c.mail && at.startsWith('PUT /accounts/A/workers/scripts') && [403, 10034, 'You need to verify your email address to use Workers.'] }); c.mail = true; };
const LOGIN = 'sam@example.com', PW = 'green heron on a wire', PW2 = 'seven quiet lanterns';
async function open(name, opts, theme, ua) {
  const ctx = await browser.newContext({ ...opts, colorScheme: theme, ...(ua ? { userAgent: ua } : {}) });
  await ctx.exposeFunction('cfSend', async (q) => { try { const r = await cf.send({ ...q, body: q.body ? new Uint8Array(q.body) : null }); return { status: r.status, body: [...r.body] }; } catch (e) { return { bad: e.code || 'cf_other' }; } });
  // A key store with one key for everything, as on a phone: forgetting it makes every box useless.
  await ctx.addInitScript(() => {
    const key = (make) => { let k = localStorage.getItem('test.key'); if (!k && make) localStorage.setItem('test.key', k = Math.random().toString(36).slice(2) + '.'); return k; };
    window.CVKeys = { available: async () => true, seal: async (u) => key(true) + btoa(String.fromCharCode(...u)), open: async (s) => { const k = key(); if (!k || !s.startsWith(k)) throw new Error('no key'); return Uint8Array.from(atob(s.slice(k.length)), (c) => c.charCodeAt(0)); }, forget: async () => localStorage.removeItem('test.key') };
    window.CVCloudSend = async (q) => { const r = await window.cfSend({ ...q, body: q.body ? [...q.body] : null }); if (r.bad) throw Object.assign(new Error(r.bad), { code: r.bad }); return { status: r.status, body: new Uint8Array(r.body) }; };
    window.cvCheckForUpdates = () => {};
    window.clip = 'hello'; window.CVClip = { read: async () => window.clip, clear: async () => { window.clip = ''; } }; window.asked = ''; window.open = (u) => { window.asked = u; };
  });
  const page = await ctx.newPage(); let n = 0;
  page.on('pageerror', (e) => fail(`${name}: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && !/status of 4\d\d/.test(m.text())) fail(`${name} console: ${m.text()}`); });
  page.on('request', (r) => { if (/^https?:/.test(r.url()) && !r.url().startsWith(base) && !r.url().startsWith('http://127.0.0.1:8788/')) fail(`${name}: asked the web for ${r.url()}`); });
  const d = { ctx, page, name, theme };
  d.shot = async (what, wait = 1100) => {
    await page.waitForTimeout(wait);
    const wide = await page.evaluate(() => [document.documentElement, document.querySelector('#view'), document.querySelector('#gate'), ...document.querySelectorAll('.card,.g-box,.way')].filter((e) => e && e.offsetWidth && e.scrollWidth > e.clientWidth + 1).map((e) => `${e.id || e.className} ${e.scrollWidth}>${e.clientWidth}`));
    if (wide.length) fail(`${name} ${what}: too wide: ${wide.join(', ')}`);
    const file = `${name}-${theme}-${String(++n).padStart(2, '0')}-${what}`; await page.screenshot({ path: join(out, file + '.png') });
    if (process.env.SHOTS_LOG) { const b = (await page.screenshot({ type: 'jpeg', quality: 62 })).toString('base64'); for (let i = 0, k = 0; i < b.length; i += 9000, k++) console.log(`SHOT ${file} ${k} ${b.slice(i, i + 9000)}`); }
  };
  d.gate = (s) => page.waitForSelector(`#gate.g-${s}`, { timeout: 30000 });
  d.shut = () => page.waitForFunction(() => document.querySelector('#gate').hidden, null, { timeout: 30000 });
  d.go = async (v) => { if (opts.isMobile) { if (await page.locator(`#tabs [data-v="${v}"]`).count()) return page.click(`#tabs [data-v="${v}"]`); await page.click('#tabs [data-v="more"]'); await page.waitForTimeout(450); return page.click(`#more .sh2 [data-v="${v}"]`); } return page.click(`#nav [data-v="${v}"]`); };
  d.submit = () => page.locator('#gateF').evaluate((f) => f.requestSubmit());
  d.pin = async (p) => { for (const c of p) await page.click(`.pad [data-n="${c}"]`); await page.click('.pad .ok'); };
  d.text = (s) => page.waitForFunction((x) => document.body.innerText.includes(x), s, { timeout: 20000 }).catch(() => fail(`${name}: "${s}" never showed`));
  await page.goto(base); return d;
}
const PHONE = { viewport: { width: 360, height: 730 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true }, PC = { viewport: { width: 1280, height: 780 } };
const ANDROID = 'Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/140.0.0.0 Mobile Safari/537.36', WIN = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

async function walk(theme) {
  newCf();
  const ph = await open('phone', PHONE, theme, ANDROID), p = ph.page;
  await ph.gate('hello'); await ph.shot('welcome', 1700); await p.click('[data-act=gClose]'); await ph.shut();
  // work done before there was an account
  await ph.go('inbox'); await p.click('.drop [data-act=sample]'); await p.waitForFunction(() => document.querySelectorAll('.cv-it').length > 1); await p.click('.cv-back[data-act=cvBack]').catch(() => {}); await ph.go('inbox'); await p.click('[data-act=fileAll]'); await p.waitForTimeout(1500);
  await p.reload(); await p.waitForSelector('#tabs button'); await ph.go('clients'); await ph.text('Acme Robotics'); await ph.text('Nova Medical'); // saved on the device
  await ph.go('account'); await ph.shot('account-none');
  await p.click('[data-act=gOpen][data-s=up]'); await ph.gate('up'); await ph.shot('sign-up');
  await p.fill('#gLogin', LOGIN); await p.fill('#gPw', PW); await p.fill('#gPw2', PW + 'x'); await p.fill('#gCode', 'wnerw nerwn'); await ph.submit(); await ph.text('not the same'); await ph.shot('sign-up-error', 500);
  await p.fill('#gPw2', PW); const t0 = Date.now(); await ph.submit(); await ph.gate('key'); console.log(`sign-up took ${Date.now() - t0} ms here`); await ph.shot('recovery-key');
  const key = (await p.locator('.rkey span').allInnerTexts()).join('-'); if (!/^([0-9A-Z]{4}-){7}[0-9A-Z]{4}$/.test(key)) fail('recovery key looks wrong');
  await p.check('#gSaved'); await ph.submit(); await ph.gate('how'); await p.click('#gate [data-m=pin]'); await ph.shot('how-to-open'); await ph.submit();
  await ph.gate('pin'); await ph.pin('123456'); await ph.text('easy to guess'); await p.click('.pad [data-n="2"]'); await p.click('.pad [data-n="7"]'); await p.click('.pad [data-n="4"]'); await ph.shot('set-pin', 500); for (const c of '913') await p.click(`.pad [data-n="${c}"]`); await p.click('.pad .ok');
  await ph.text('Enter it again'); await ph.pin('274913'); await ph.shut();
  await ph.go('account'); await ph.text('Up to date'); await ph.text('Cloud space'); await ph.shot('account'); await p.evaluate(() => { document.querySelector('#view').scrollTop = 1400; }); await ph.text('Invite code'); await ph.shot('account-friends');
  // test versions: off at first, the key comes from the service, and only that key brings up a test build
  await p.evaluate(() => { window.asked = 0; window.cvCheckForUpdates = () => { window.asked++; }; }); await ph.go('sync'); await ph.go('account'); await ph.text('Test versions');
  const kept = () => p.evaluate(() => localStorage.getItem('cv.test')), offered = () => p.evaluate(async () => { const k = localStorage.getItem('cv.test'), r = await fetch(window.CV_UPDATE_URL + '/updates/android/aarch64/0.1.1', { headers: k ? { 'x-cv-test': k } : {} }); return r.status === 200 ? (await r.json()).version : ''; });
  if (await p.isChecked('#testOn') || await kept() || await offered() !== '0.1.2') fail('test versions are on before anyone asked');
  await p.click('#testOn'); await ph.text('Test versions are on'); await p.locator('#testOn').scrollIntoViewIfNeeded(); await ph.shot('test-versions');
  if (!await p.isChecked('#testOn') || !/^[\w-]{43}$/.test(await kept()) || await offered() !== '0.1.3' || await p.evaluate(() => window.asked) !== 1) fail('switching on test versions did not work');
  await p.click('#testOn'); await ph.text('Test versions are off'); if (await p.isChecked('#testOn') || await kept() || await offered() !== '0.1.2') fail('switching off test versions did not work');
  // a vault in your own Cloudflare, beside the first one, with test versions off as everyone has it
  const paste = async (d, key) => { await d.page.evaluate((k) => { window.clip = k; }, key); await d.page.click('[data-act=cfPaste]'); };
  await ph.go('sync'); await ph.go('account'); await p.locator('[data-act=cfTest]').scrollIntoViewIfNeeded(); await ph.shot('own-start'); await p.click('[data-act=cfTest]'); await ph.gate('cf'); await ph.shot('own-connect');
  await p.click('[data-act=cfPaste]'); await ph.text('no key to use yet'); await p.click('[data-act=cfOpen]'); if (!(await p.evaluate(() => window.asked)).startsWith('https://dash.cloudflare.com/profile/api-tokens?')) fail('Cloudflare did not open'); await ph.shot('own-no-key', 500);
  await paste(ph, 'x'.repeat(40)); await ph.text('does not know this key');
  await paste(ph, ' ' + KEY + '\n'); await ph.gate('cfDone'); await ph.text('email address confirmed'); await ph.shot('own-stopped'); if (await p.evaluate(() => window.clip)) fail('the key stayed on the clipboard');
  cf.mail = false; cf.notReady = 1; await p.click('[data-act=cfAgain]'); await ph.gate('cfRun'); await ph.text('takes a few minutes to open'); await ph.shot('own-waiting', 1500);
  await ph.gate('key'); await ph.shot('own-recovery-key'); const ownKey = (await p.locator('.rkey span').allInnerTexts()).join('-'), addr = await p.locator('#gate .mono.code').innerText(); if (!/^vault-[a-z0-9]{10}$/.test(addr)) fail('the address looks wrong: ' + addr);
  await p.check('#gSaved'); await ph.submit(); await ph.gate('how'); await ph.shot('own-how'); await p.click('#gate [data-m=pin]'); await ph.submit(); await ph.gate('pin'); await ph.pin('381604'); await ph.text('Enter it again'); await ph.pin('381604'); await ph.shut();
  await ph.go('clients'); if (/Acme Robotics|Nova Medical/.test(await p.evaluate(() => document.body.innerText))) fail('the first vault shows in the new one');
  await ph.go('inbox'); await p.click('.drop [data-act=sample]'); await p.waitForFunction(() => document.querySelectorAll('.cv-it').length > 1); await p.click('.cv-back[data-act=cvBack]').catch(() => {}); await ph.go('inbox'); await p.click('[data-act=fileAll]'); await ph.shot('own-inbox');
  await ph.go('sync'); await p.click('[data-act=syncNow]').catch(() => {}); await ph.text('Up to date'); await ph.shot('own-sync'); await ph.go('account'); await ph.text('Cloud space'); await ph.shot('own-account'); await p.evaluate(() => { document.querySelector('#view').scrollTop = 1400; }); await ph.shot('own-account-end');
  if ((await p.content()).includes(KEY) || await p.evaluate((k) => JSON.stringify(localStorage).includes(k) || JSON.stringify(sessionStorage).includes(k), KEY)) fail('the Cloudflare key was kept');
  await p.reload(); await ph.gate('pinlock'); await ph.text('This is the vault in your own Cloudflare'); await ph.shot('own-unlock'); await ph.pin('381604'); await ph.shut(); await ph.go('clients'); await ph.text('Acme Robotics');
  // a second device joins with the address and the recovery key, and picks nothing, then a password
  const two = await open('second', PC, theme, WIN), w = two.page; await two.gate('hello'); await w.click('#gate [data-s=in]'); await two.gate('in'); await w.fill('#gLogin', LOGIN); await w.fill('#gPw', PW); await two.submit(); await two.gate('how'); await w.click('#gate [data-m=once]'); await two.submit(); await two.shut(); await two.go('account'); await two.shot('own-start'); await w.click('[data-act=ownJoin]'); await two.gate('ownjoin'); await two.shot('own-join');
  await w.fill('#gAddr', addr); await w.fill('#gKey', key); await two.submit(); await two.text('does not open this vault'); await w.fill('#gKey', ownKey.toLowerCase()); await two.submit(); await two.gate('how'); await w.click('#gate [data-m=once]'); await two.submit(); await two.shut();
  await two.go('clients'); await two.text('Acme Robotics'); await two.shot('own-synced'); await two.go('account'); await two.text('Android phone'); await two.shot('own-account'); await w.reload(); await w.waitForSelector('#nav button'); await two.shut(); await two.go('clients'); await two.text('Acme Robotics');
  await two.go('account'); await w.click('[data-act=setMode][data-m=password]'); await two.gate('ownpw'); await two.shot('own-password'); await w.fill('#gPw', PW2); await w.fill('#gPw2', PW2); await two.submit(); await two.shut(); await w.reload(); await two.gate('lock'); await two.shot('own-unlock'); await w.fill('#gPw', 'something else'); await two.submit(); await two.text('is not right'); await w.fill('#gPw', PW2); await two.submit(); await two.shut();
  // setting up again finds the vault and leaves it alone
  // the phone removes the PC, whose copy then needs the recovery key
  await ph.go('sync'); await ph.go('account'); await ph.text('Windows PC'); await p.click('[data-act=dropDevice]'); await p.click('[data-act=dropDevice]'); await ph.text('That device is signed out'); await two.go('sync'); await w.click('[data-act=syncNow]').catch(() => {}); await two.gate('ownrec'); await two.text('This device was removed'); await two.shot('own-removed');
  await w.fill('#gKey', ownKey); await two.submit(); await two.gate('how'); await w.click('#gate [data-m=once]'); await two.submit(); await two.shut(); await two.go('account'); await two.text('Your devices'); await w.click('[data-act=ownForget]'); await two.text('Tap again to take it off'); await w.click('[data-act=ownForget]'); await w.waitForSelector('[data-act=ownBack]', { state: 'detached' }); await w.waitForSelector('#nav button'); await two.shut(); await two.go('clients'); await two.text('Motor driver Rev B'); await two.go('account'); /* the real vault still opens by itself */
  await w.click('[data-act=cfTest]'); await two.gate('cf'); await paste(two, KEY); await two.gate('cfDone'); await two.text('There is a vault here already'); await two.shot('own-exists'); await w.click('[data-act=cfJoin]'); await two.gate('ownjoin'); if (await w.inputValue('#gAddr') !== addr) fail('the address was not filled in'); await two.ctx.close();
  // back to the real vault, untouched, with its own PIN; then to the test vault again, and gone
  await ph.go('account'); await p.click('[data-act=ownBack]'); await ph.gate('pinlock'); if (await p.evaluate(() => /own Cloudflare/i.test(document.querySelector('#gate').innerText))) fail('still at the other vault'); await ph.pin('274913'); await ph.shut(); if (await p.locator('.pill').count()) fail('the real vault is marked as the other one'); await ph.go('clients'); await ph.text('Motor driver Rev B'); await ph.go('account'); await ph.text('Up to date');
  await p.click('[data-act=ownOpen]'); await ph.gate('pinlock'); await ph.pin('381604'); await ph.shut(); await ph.go('account'); await p.click('[data-act=ownRemove]'); await ph.gate('cf'); await ph.shot('own-remove'); await paste(ph, KEY); await ph.gate('pinlock'); if (cf.dbs.size + cf.kvs.size + cf.scripts.size) fail('something was left at Cloudflare');
  await ph.pin('274913'); await ph.shut(); await ph.go('account'); await ph.text('Up to date'); await ph.text('Connect my own Cloudflare');
  await p.evaluate(() => window.cvShowUpdate({ version: '0.1.3', notes: 'Test\n- A first point', url: '#', test: true })); await ph.text('A test version is ready'); await ph.shot('test-update'); await p.click('[data-cv=later]');
  await ph.go('sync'); await ph.shot('sync');
  await p.reload(); await ph.gate('pinlock'); await ph.shot('unlock-pin'); await ph.pin('000001'); await ph.text('4 tries left'); await ph.shot('unlock-pin-wrong', 500); await ph.pin('274913'); await ph.shut(); await ph.go('clients'); await ph.text('Acme Robotics');

  // someone without an account: what they have stays on the device, untouched, while the new vault is open
  { const shared = cf; newCf(); cf.mail = false; const al = await open('alone', PHONE, theme, ANDROID), x = al.page; await al.gate('hello'); await al.shot('hello'); await x.click('[data-act=gClose]'); await al.shut();
    await al.go('inbox'); await x.click('.drop [data-act=sample]'); await x.waitForFunction(() => document.querySelectorAll('.cv-it').length > 1); await x.click('.cv-back[data-act=cvBack]').catch(() => {}); await al.go('inbox'); await x.click('[data-act=fileAll]'); await x.waitForTimeout(1500);
    await al.go('account'); await al.shot('account'); await x.click('[data-act=cfTest]'); await al.gate('cf'); await paste(al, KEY); await al.gate('key'); await x.check('#gSaved'); await al.submit(); await al.gate('how'); await x.click('#gate [data-m=once]'); await al.submit(); await al.shut();
    await al.go('clients'); if (/Acme Robotics/.test(await x.evaluate(() => document.body.innerText))) fail('work on the device went into the new vault'); await x.reload(); await x.waitForSelector('#tabs button'); await al.go('account'); await al.text('Cloud space'); await x.click('[data-act=ownBack]'); await x.waitForSelector('[data-act=ownBack]', { state: 'detached' }); await x.waitForSelector('#tabs button'); await al.go('clients'); await al.text('Acme Robotics'); await al.go('account'); await al.text('Open my Cloudflare vault'); await al.shot('account-both'); await al.ctx.close(); cf = shared; }

  const pc = await open('desktop', PC, theme, WIN), q = pc.page;
  await pc.gate('hello'); await pc.shot('welcome', 1700); await q.click('#gate [data-s=in]'); await pc.gate('in'); await q.fill('#gLogin', LOGIN); await q.fill('#gPw', 'not the password'); await pc.submit(); await pc.text('is not right'); await pc.shot('sign-in', 500);
  await q.fill('#gPw', PW); await pc.submit(); await pc.gate('how'); await pc.shot('how-to-open'); await pc.submit(); await pc.shut();
  await pc.go('clients'); await pc.text('Nova Medical'); await pc.text('Motor driver Rev B'); await q.waitForFunction(() => [...document.querySelectorAll('.tile img')].some((i) => i.src.startsWith('blob:') && i.naturalWidth > 100), null, { timeout: 30000 }).catch(() => fail('photos did not arrive on the PC')); await pc.shot('synced-client');
  // a change on the PC reaches the phone
  await q.click('[data-act=rename]'); await q.fill('#renI', 'Motor driver Rev C'); await q.click('#renF .pri'); await q.waitForTimeout(3500);
  await ph.go('sync'); await p.click('[data-act=syncNow]'); await ph.go('clients'); await ph.text('Motor driver Rev C');
  await pc.go('sync'); await pc.shot('sync'); await pc.go('account'); await pc.text('Invite code'); await pc.shot('account');
  await q.click('[data-act=changePw]'); await pc.gate('ask'); await q.fill('#gPw', PW); await q.fill('#gPwn', PW2); await q.fill('#gPw2', PW2); await pc.shot('change-password', 500); await pc.submit(); await pc.shut();
  // the phone hears about it, shuts, and opens with the new password
  await ph.go('sync'); await p.click('[data-act=syncNow]').catch(() => {}); await ph.gate('lock'); await ph.text('Your password was changed'); await ph.shot('password-changed'); await p.fill('#gPw', PW2); await ph.submit(); await ph.gate('pin'); await p.click('[data-act=gPinNo]'); await ph.shut();
  await q.reload(); await pc.gate('lock'); await pc.shot('unlock-password'); await q.click('#gate [data-s=rec]'); await pc.gate('rec'); await pc.shot('recovery'); await q.fill('#gKey', key.toLowerCase()); await q.fill('#gPw', PW); await q.fill('#gPw2', PW); await pc.submit(); await pc.gate('key'); await q.check('#gSaved'); await pc.submit(); await pc.gate('how'); await pc.submit(); await pc.shut(); await pc.go('clients'); await pc.text('Motor driver Rev C');
  // leaving: the cloud copy goes, this PC keeps its own
  await pc.go('account'); await q.click('[data-act=delAcct]'); await pc.gate('ask'); await pc.shot('delete-account', 500); await q.fill('#gPw', PW); await pc.submit(); await q.waitForSelector('#nav button'); await pc.shut(); await pc.go('clients'); await pc.text('Motor driver Rev C');
  const leftOver = ['users', 'changes', 'blobs'].map((t) => env.db.prepare('SELECT COUNT(*) AS n FROM ' + t).get().n); if (leftOver.some(Boolean) || env.files.size) fail('deleting the account left something behind: ' + leftOver + ' ' + env.files.size);
  await ph.ctx.close(); await pc.ctx.close();
}
for (const theme of ['dark', 'light']) { await walk(theme).catch((e) => fail(`${theme}: ${e.message}`)); env.db.exec("DELETE FROM users; DELETE FROM sessions; DELETE FROM changes; DELETE FROM blobs; DELETE FROM attempts; INSERT INTO config (key, value) VALUES ('owner_code', 'WNERW-NERWN') ON CONFLICT DO NOTHING"); env.files.clear(); }
await browser.close(); web.close(); cloud.close();
if (problems.length) { console.error(problems.join('\n')); process.exit(1); }
console.log('Accounts work on screen.');
