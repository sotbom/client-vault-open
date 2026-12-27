// Opens the built app (dist/) in Chrome, walks through every screen with the
// built-in sample chats, at a phone and a desktop size, in light and dark, and
// saves a picture of each. Fails on a script error, a request to the web, or a
// screen that scrolls sideways.
//   npm run frontend && npm i --no-save playwright-core@1.56.1 && node tests/ui/shots.mjs
import { chromium } from 'playwright-core';
import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(fileURLToPath(new URL('../../dist/', import.meta.url)));
const out = process.env.SHOTS_DIR || 'shots';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.woff2': 'font/woff2' };
const server = createServer(async (q, s) => {
  const p = normalize(decodeURIComponent(new URL(q.url, 'http://x').pathname)).replace(/^\/$/, '/index.html');
  try { s.setHeader('content-type', TYPES[extname(p)] || 'application/octet-stream'); s.end(await readFile(join(root, p))); } catch { s.statusCode = 404; s.end(); }
}).listen(0);
await new Promise((r) => server.on('listening', r));
const base = `http://127.0.0.1:${server.address().port}/`;

const SIZES = {
  phone: { viewport: { width: 360, height: 730 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true },
  desktop: { viewport: { width: 1280, height: 780 } },
  wide: { viewport: { width: 1920, height: 1000 } },
};
const problems = [];
await mkdir(out, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome' });

async function walk(size, opts, theme) {
  const at = `${size}-${theme}`;
  const ctx = await browser.newContext({ ...opts, colorScheme: theme });
  await ctx.addInitScript(() => localStorage.setItem('cv.tour', '1'));
  const page = await ctx.newPage();
  page.on('pageerror', (e) => problems.push(`${at}: ${e.message}`));
  page.on('request', (r) => { if (/^https?:/.test(r.url()) && !r.url().startsWith(base)) problems.push(`${at}: asked the web for ${r.url()}`); });
  let n = 0;
  const shot = async (name, wait = 900) => {
    await page.waitForTimeout(wait);
    // A screen still sliding in measures too wide, so wait for that to end on a slow machine.
    if (wait >= 400) await page.evaluate(() => Promise.race([Promise.all(document.getAnimations().filter((a) => a.effect && a.effect.getComputedTiming().iterations !== Infinity).map((a) => a.finished.catch(() => {}))), new Promise((r) => setTimeout(r, 4000))]).then(() => {}));
    const wide = await page.evaluate(() => [document.documentElement, document.querySelector('#view'), ...document.querySelectorAll('.card,.item,.cv-h,.cv-body,.wf-side,.tree,.pbody,#top')].filter((e) => e && e.offsetWidth && e.scrollWidth > e.clientWidth + 1).map((e) => (e.id || e.className) + ' ' + e.scrollWidth + '>' + e.clientWidth + ' by ' + [...e.querySelectorAll('*')].filter((x) => x.getBoundingClientRect().right > e.getBoundingClientRect().right - parseFloat(getComputedStyle(e).paddingRight) + 1).slice(0, 4).map((x) => x.nodeName + '.' + (x.className.baseVal ?? x.className)).join(' ')));
    if (wide.length) problems.push(`${at} ${name}: too wide: ${wide.join(', ')}`);
    const file = `${at}-${String(++n).padStart(2, '0')}-${name}`;
    await page.screenshot({ path: join(out, file + '.png') });
    if (process.env.SHOTS_LOG) { const b = (await page.screenshot({ type: 'jpeg', quality: 62 })).toString('base64'); for (let i = 0, k = 0; i < b.length; i += 9000, k++) console.log(`SHOT ${file} ${k} ${b.slice(i, i + 9000)}`); }
  };
  const ph = size === 'phone';
  const go = async (v) => {
    const bk = page.locator('.cv-more-p .cv-back[data-act=cvBack]'); if (v !== 'add' && await bk.isVisible().catch(() => false)) await bk.click(); 
    if (v === 'add') { await go('chats'); await page.waitForTimeout(200); return page.locator('#top [data-act=cvAdd]').click(); }
    if (!ph) return page.click(`#nav [data-v="${v}"]`);
    if (await page.locator(`#tabs [data-v="${v}"]`).count()) return page.click(`#tabs [data-v="${v}"]`);
    await page.click('#tabs [data-v="more"]'); await page.waitForTimeout(500); return page.click(`#more .sh2 [data-v="${v}"]`);
  };
  await page.goto(base);
  await shot('start', 1600);
  if (size !== 'wide') { await go('add'); await shot('add'); await go('clients'); await shot('clients-empty'); await go('start'); }
  await page.click('[data-act=wfSample]'); await page.waitForSelector('[data-act=wfExtract]'); await shot('start-uploaded');
  await page.click('[data-act=wfExtract]'); await page.waitForSelector('#wfBody .cv-b'); await shot('start-chat');
  await page.click('[data-act=wfDec]'); await shot('start-sweep', 150); await shot('start-decluttered', 1200);
  await page.click('[data-act=wfNext]'); await page.waitForSelector('#wfAsk'); await shot('start-ask', 700); await page.click('[data-act=wfLater]'); await page.waitForSelector('#wfRes'); await shot('start-file', 1600);
  if (ph) { await page.click('#wfRes [data-act=wfShut]'); await shot('start-file-closed', 400); }
  await go('add'); await shot('not-filed');
  await page.click('.drop [data-act=sample]'); await page.waitForFunction(() => document.querySelectorAll('.cv-it').length > 1); await shot('chat', 1500);
  if (ph) { await page.click('.cv-back[data-act=cvBack]'); await shot('chats'); }
  await go('chats'); await page.click('[data-act=fileAll]'); await shot('all-filed');
  await go('clients'); await shot('clients');
  if (ph) { await page.click('.cgroup button.p'); await shot('client'); await page.evaluate(() => { document.querySelector('#view').scrollTop = 520; }); await shot('client-lower');
    await page.goBack(); await page.waitForTimeout(300); if (await page.locator('.cl.open').count()) problems.push(`${at}: Android back did not return to the client list`); }
  await go('vault'); await shot('vault');
  await page.locator('.tree button[data-act=vopen]').nth(1).click(); await shot('vault-note');
  await go('ai'); await shot('declutter');
  if (ph) for (const t of ['details', 'files', 'chat']) { await page.click(`.dctabs [data-t=${t}]`); await shot('declutter-' + t, 700); }
  else { await page.evaluate(() => { document.querySelector('#view').scrollTop = 620; }); await shot('declutter-lower'); }
  await go('phone'); await shot('phone-share');
  await go('sync'); await shot('sync');
  for (const [v, keys] of [['settings', ['name', 'ai', 'save', 'look', 'more']], ['account', ['cfacc', 'login', 'cloud', 'devices', 'lock', 'delete', 'more']]]) {
    await go(v); await shot(v);
    for (const k of keys) { const row = page.locator(`.hub-l [data-act=hub][data-k=${k}]`); if (!await row.count()) continue; await row.click(); await shot(`${v}-${k}`); const back = page.locator('.hub-t [data-act=hubBack]'); if (await back.isVisible()) await back.click(); }
  }
  if (ph) { await page.click('#tabs [data-v="more"]'); await shot('more'); await page.keyboard.press('Escape'); }
  await page.evaluate(() => window.cvShowUpdate({ version: '0.1.99', url: '#', notes: 'New look\n- A new padlock logo\n- Every tab redesigned for phone and desktop\n- Smooth transitions throughout' })); await shot('update', 1900);
  await ctx.close();
}
// A new app shows itself around, once. It can be skipped, and seen again.
async function tour(size, opts, theme) {
  const at = `tour-${size}-${theme}`, ctx = await browser.newContext({ ...opts, colorScheme: theme }), page = await ctx.newPage(), ph = size === 'phone', bad = (m) => problems.push(`${at}: ${m}`); let n = 0;
  page.on('pageerror', (e) => bad(e.message)); await page.goto(base); await page.waitForSelector('#tour:not([hidden]) .t-card');
  const shot = async () => {
    await page.waitForTimeout(900); const r = await page.evaluate(() => { const b = (e) => e.getBoundingClientRect(), c = b(document.querySelector('.t-card')), h = b(document.querySelector('.t-hole')); return { in: c.left >= 0 && c.top >= 0 && c.right <= innerWidth && c.bottom <= innerHeight, over: c.left < h.right && h.left < c.right && c.top < h.bottom && h.top < c.bottom, hole: h.width > 20 && h.left >= -6 && h.right <= innerWidth + 6 }; });
    if (!r.in || r.over || !r.hole) bad(`step ${n + 1} is placed wrong: ${JSON.stringify(r)}`); await page.screenshot({ path: join(out, `${at}-${++n}.png`) });
  };
  for (let i = 0; i < 6; i++) { await shot(); if (i === 2) { await page.click('[data-act=tourBack]'); await page.click('[data-act=tourNext]'); } if (i < 5) await page.click('[data-act=tourNext]'); }
  await page.click('[data-act=tourNext]'); await page.waitForSelector('#tour', { state: 'hidden' }); if (!await page.locator('.wf-drop').isVisible()) bad('it does not end on Start');
  await page.reload(); await page.waitForSelector('.wf-drop'); await page.waitForTimeout(400); if (await page.locator('#tour').isVisible()) bad('it shows itself twice');
  if (ph) { await page.click('#tabs [data-v="more"]'); await page.waitForTimeout(400); await page.click('#more .sh2 [data-v=settings]'); } else await page.click('#nav [data-v=settings]');
  await page.click('.hub-l [data-act=tour]'); await page.waitForSelector('#tour .t-card'); if (ph) { await page.click('[data-act=tourNext]'); await page.goBack(); await page.waitForTimeout(300); if (!(await page.locator('#tourH').innerText()).startsWith('Bring in')) bad('the back button does not go one step back'); } await page.click('[data-act=tourNo]'); await page.waitForSelector('#tour', { state: 'hidden' });
  // someone who has the app already is only offered it
  await page.evaluate(() => localStorage.removeItem('cv.tour')); await page.click('[data-act=wfSample]'); await page.waitForSelector('[data-act=wfExtract]'); await page.waitForTimeout(1200); await page.reload(); await page.waitForSelector('.tour-c'); if (await page.locator('#tour').isVisible()) bad('it interrupts someone with chats'); await page.waitForTimeout(900); await page.screenshot({ path: join(out, `${at}-offer.png`) });
  await page.click('[data-act=tourSkip]'); await page.waitForSelector('.tour-c', { state: 'detached' }); await page.reload(); await page.waitForSelector('.wf-drop'); if (await page.locator('.tour-c').count()) bad('the offer came back'); await ctx.close();
}
const jobs = Object.entries(SIZES).flatMap(([size, opts]) => ['dark', 'light'].map((theme) => walk(size, opts, theme).catch((e) => problems.push(`${size}-${theme}: ${e.message}`))));
await Promise.all(jobs);
await Promise.all(Object.entries(SIZES).map(([size, opts]) => tour(size, opts, size === 'phone' ? 'light' : 'dark').catch((e) => problems.push(`tour ${size}: ${e.message}`))));
await browser.close(); server.close();
if (problems.length) { console.error(problems.join('\n')); process.exit(1); }
console.log('All screens drawn, no errors.');
