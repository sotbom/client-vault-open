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
    if (!ph) return page.click(`#nav [data-v="${v}"]`);
    if (await page.locator(`#tabs [data-v="${v}"]`).count()) return page.click(`#tabs [data-v="${v}"]`);
    await page.click('#tabs [data-v="more"]'); await page.waitForTimeout(500); return page.click(`#more .sh2 [data-v="${v}"]`);
  };
  await page.goto(base);
  await shot('start', 1600);
  if (size !== 'wide') { await go('inbox'); await shot('inbox-empty'); await go('clients'); await shot('clients-empty'); await go('start'); }
  await page.click('[data-act=wfSample]'); await page.waitForSelector('[data-act=wfExtract]'); await shot('start-uploaded');
  await page.click('[data-act=wfExtract]'); await page.waitForSelector('#wfBody .cv-b'); await shot('start-chat');
  await page.click('[data-act=wfDec]'); await shot('start-sweep', 150); await shot('start-decluttered', 1200);
  await page.click('[data-act=wfCreate]'); await page.waitForSelector('#wfRes'); await shot('start-file', 1600);
  if (ph) { await page.click('#wfRes [data-act=wfShut]'); await shot('start-file-closed', 400); }
  await go('inbox'); await shot('inbox');
  await page.click('.drop [data-act=sample]'); await page.waitForFunction(() => document.querySelectorAll('.cv-it').length > 2); await shot('chat', 1500);
  if (ph) { await page.click('.cv-back[data-act=cvBack]'); await shot('chats'); }
  await go('inbox'); await page.click('[data-act=fileAll]'); await shot('inbox-filed');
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
  await go('settings'); await shot('settings');
  if (ph) { await page.click('#tabs [data-v="more"]'); await shot('more'); await page.keyboard.press('Escape'); }
  await page.evaluate(() => window.cvShowUpdate({ version: '0.1.99', url: '#', notes: 'New look\n- A new padlock logo\n- Every tab redesigned for phone and desktop\n- Smooth transitions throughout' })); await shot('update', 1900);
  await ctx.close();
}
const jobs = Object.entries(SIZES).flatMap(([size, opts]) => ['dark', 'light'].map((theme) => walk(size, opts, theme).catch((e) => problems.push(`${size}-${theme}: ${e.message}`))));
await Promise.all(jobs);
await browser.close(); server.close();
if (problems.length) { console.error(problems.join('\n')); process.exit(1); }
console.log('All screens drawn, no errors.');
