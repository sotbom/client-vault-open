// "Who are you" and the defaults for the AI-safe file, on screen: a made-up
// chat with real-looking names goes in, the first pick is learned, the file is
// made and its zip is opened to see what is really inside.
//   npm run frontend && node tests/ui/defaults.mjs
import { chromium } from 'playwright-core';
import JSZip from 'jszip';
import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(fileURLToPath(new URL('../../dist/', import.meta.url))), out = process.env.SHOTS_DIR || 'shots/defaults';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.woff2': 'font/woff2' };
const server = createServer(async (q, s) => { const p = normalize(decodeURIComponent(new URL(q.url, 'http://x').pathname)).replace(/^\/$/, '/index.html'); try { s.setHeader('content-type', TYPES[extname(p)] || 'application/octet-stream'); s.end(await readFile(join(root, p))); } catch { s.statusCode = 404; s.end(); } }).listen(0);
await new Promise((r) => server.on('listening', r)); const base = `http://127.0.0.1:${server.address().port}/`;
await mkdir(out, { recursive: true });
const problems = [], browser = await chromium.launch({ channel: 'chrome' });

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const chat = (me) => `16/12/2026, 10:02 am - Omar Siddiqui: Hi ${me.split(' ')[0]}, photo and drawing of the new enclosure
16/12/2026, 10:03 am - Omar Siddiqui: IMG-20261216-WA0001.png (file attached)
16/12/2026, 10:03 am - Omar Siddiqui: Enclosure drawing.pdf (file attached)
16/12/2026, 10:05 am - Omar Siddiqui: VID-20261216-WA0002.mp4 (file attached)
16/12/2026, 10:20 am - ${me}: PTT-20261216-WA0003.opus (file attached)
16/12/2026, 10:24 am - Omar Siddiqui: Driver we want: https://www.example.com/parts/drv8323?tab=specs
16/12/2026, 10:26 am - Omar Siddiqui: Our page: https://example.org/brightpump/board
16/12/2026, 10:31 am - ${me}: Got it, I will send the layout on Friday`;
const zip = async (name, me) => { const z = new JSZip(); z.file(`WhatsApp Chat with ${name}.txt`, chat(me)); z.file('IMG-20261216-WA0001.png', PNG); z.file('Enclosure drawing.pdf', '%PDF-1.4 made up'); z.file('VID-20261216-WA0002.mp4', 'video'); z.file('PTT-20261216-WA0003.opus', 'voice'); return { name: `WhatsApp Chat with ${name}.zip`, mimeType: 'application/zip', buffer: await z.generateAsync({ type: 'nodebuffer' }) }; };

async function walk(size, opts, theme) {
  const at = `${size}-${theme}`, ph = size === 'phone', fail = (m) => problems.push(`${at}: ${m}`);
  const ctx = await browser.newContext({ ...opts, colorScheme: theme });
  await ctx.addInitScript(() => { window.cvHost = { use: async () => ({ save: async ({ filename, data }) => { const u = new Uint8Array(await data.arrayBuffer()); let s = ''; for (const b of u) s += String.fromCharCode(b); window.saved = { filename, b64: btoa(s) }; } }) }; });
  const page = await ctx.newPage(); let n = 0; page.on('pageerror', (e) => fail(e.message)); page.setDefaultTimeout(15000);
  const shot = async (name, wait = 900) => {
    await page.waitForTimeout(wait);
    // A screen still sliding in measures too wide, so wait for that to end on a slow machine.
    if (wait >= 400) await page.evaluate(() => Promise.race([Promise.all(document.getAnimations().filter((a) => a.effect && a.effect.getComputedTiming().iterations !== Infinity).map((a) => a.finished.catch(() => {}))), new Promise((r) => setTimeout(r, 4000))]).then(() => {}));
    const wide = await page.evaluate(() => [document.documentElement, document.querySelector('#view'), ...document.querySelectorAll('.card,.item,.cv-h,.cv-assign,.wf-side,#top')].filter((e) => e && e.offsetWidth && e.scrollWidth > e.clientWidth + 1).map((e) => `${e.id || e.className} ${e.scrollWidth}>${e.clientWidth}`));
    if (wide.length) fail(`${name}: too wide: ${wide.join(', ')}`);
    const file = `${at}-${String(++n).padStart(2, '0')}-${name}`; await page.screenshot({ path: join(out, file + '.png') });
    if (process.env.SHOTS_LOG) { const b = (await page.screenshot({ type: 'jpeg', quality: 62 })).toString('base64'); for (let i = 0, k = 0; i < b.length; i += 9000, k++) console.log(`SHOT ${file} ${k} ${b.slice(i, i + 9000)}`); }
  };
  const text = (s, sel = 'body') => page.waitForFunction(([x, q]) => [...document.querySelectorAll(q)].some((e) => e.innerText.includes(x)), [s, sel], { timeout: 8000 }).catch(() => fail(`"${s}" never showed in ${sel}`));
  const go = async (v) => { if (!ph) return page.click(`#nav [data-v="${v}"]`); if (await page.locator(`#tabs [data-v="${v}"]`).count()) return page.click(`#tabs [data-v="${v}"]`); await page.click('#tabs [data-v="more"]'); await page.waitForTimeout(450); return page.click(`#more .sh2 [data-v="${v}"]`); };
  const on = (sel) => page.locator(sel).evaluateAll((l) => l.map((e) => e.classList.contains('on')));
  const unzip = async () => { const s = await page.evaluate(() => window.saved), z = await JSZip.loadAsync(Buffer.from(s.b64, 'base64')); let t = ''; for (const f of Object.values(z.files)) if (f.name.endsWith('.md')) t += await f.async('string'); return { files: Object.values(z.files).filter((f) => !f.dir && !f.name.endsWith('.md')).map((f) => f.name.split('/').at(-1)).sort().join(), t }; };

  await page.goto(base); await page.waitForSelector('.wf-drop');
  await page.setInputFiles('#fileIn', await zip('Bright Pump', 'Lena Moss')); await page.waitForSelector('[data-act=wfExtract]'); await page.click('[data-act=wfExtract]'); await page.waitForSelector('#wfBody .cv-b');
  await text('Tap your name once'); await shot('first-pick');
  await page.click('.wf-me [data-n="Lena Moss"]'); await text('Lena Moss is you from now on', '.toast'); await shot('learned', 400);
  if (await page.locator('#wfBody .cv-b.me').count() !== 2) fail('her two messages do not show as hers');
  await page.click('[data-act=wfDec]'); await page.waitForSelector('.wf-me [data-k=image]');
  for (const [k, want] of [['image', true], ['doc', true], ['link', true], ['video', false], ['audio', false]]) if ((await on(`.wf-me [data-k=${k}]`))[0] !== want) fail(`${k} should start ${want ? 'in' : 'out'}`);
  await shot('decluttered', 1400);
  await page.click('[data-act=wfCreate]'); await page.waitForSelector('#wfRes'); await text('not hidden', '#wfRes'); await shot('file', 1500);
  await page.click('[data-act=wfExport]'); await page.waitForFunction(() => window.saved); let z = await unzip();
  if (z.files !== 'Enclosure drawing.pdf,IMG-20261216-WA0001.jpg') fail('the zip holds ' + z.files);
  if (!z.t.includes('https://www.example.com/parts/drv8323?tab=specs')) fail('the full link is not in the zip');
  if (!/VID-20261216-WA0002\.mp4 \(file not included/.test(z.t) || !/PTT-20261216-WA0003\.opus \(file not included/.test(z.t)) fail('what was left out is not listed');
  for (const x of ['Lena', 'Moss', 'Omar', 'Siddiqui', 'Bright Pump', 'brightpump']) if (z.t.includes(x)) fail(`"${x}" is still in the text of the zip`);
  // the other way round, for this chat only
  if (ph) await page.click('#wfRes [data-act=wfShut]');
  await page.click('.wf-me [data-k=video]'); await page.click('.wf-me [data-k=image]'); await page.click('.wf-me [data-k=link]'); await shot('changed-for-one-chat', 500);
  await page.evaluate(() => { window.saved = null; }); await page.click('[data-act=wfCreate]'); await page.waitForSelector('#wfRes'); await page.waitForTimeout(700); await page.click('[data-act=wfExport]'); await page.waitForFunction(() => window.saved); z = await unzip();
  if (z.files !== 'Enclosure drawing.pdf,VID-20261216-WA0002.mp4' || z.t.includes('drv8323?tab')) fail('after changing it the zip holds ' + z.files);

  // the next chat already knows her, spelled another way; a second name asks first
  if (ph) await page.click('#wfRes [data-act=wfShut]'); await go('inbox');
  await page.setInputFiles('#fileIn', await zip('Northwind', 'lena moss')); await page.waitForSelector('.cv-pane .cv-b'); if (await page.locator('#cvBody .cv-b.me').count() !== 2) fail('the next chat did not know her'); await shot('next-chat');
  if (ph) await page.click('[data-act=cvBack]'); await go('inbox');
  await page.setInputFiles('#fileIn', await zip('Tall Oak', 'S. Moss Design')); await page.waitForSelector('.cv-assign .chip'); await text('Your saved name is not in this chat'); await shot('another-name');
  await page.click('.cv-assign [data-n="S. Moss Design"]'); await text('always you, in every chat?', '.who-ask'); await shot('ask-always', 500); await page.click('[data-act=whoAlways]'); await text('S. Moss Design is you in every chat', '.toast');
  // a filed chat can be put right too
  if (ph) await page.click('[data-act=cvBack]'); await go('inbox'); await page.click('[data-act=fileAll]'); await go('chats'); if (ph) await page.click('.cv-it');
  await page.click('.cv-h [data-act=selStart]'); await page.waitForSelector('.cv-assign .chip.on'); await shot('filed-chat-who', 500);
  if (ph) await page.click('[data-act=cvBack]').catch(() => {}); await go('settings'); await text('Learned from Bright Pump'); await shot('settings');
  await page.evaluate(() => { document.querySelector('.set .grp:nth-of-type(2)').scrollIntoView(); }); await shot('settings-defaults', 500);
  await page.uncheck('[data-in-rule=image]'); await page.check('[data-in-rule=video]'); await page.fill('#whoN', 'Lena M'); await page.click('#whoF .btn'); await text('Lena M is you in every chat', '.toast'); await page.waitForTimeout(1500);
  // and it is all there after the app was closed
  await page.reload(); await page.waitForSelector('.wf-drop'); await go('settings'); await page.waitForSelector('.who .row');
  if (await page.locator('.who .row').count() !== 3 || await page.isChecked('[data-in-rule=image]') || !await page.isChecked('[data-in-rule=video]') || !await page.isChecked('[data-in-rule=web]')) fail('the settings did not survive a restart');
  await go('ai'); await page.waitForSelector('.dcsum'); await shot('declutter-tab'); if (ph) await page.click('.dctabs [data-t=files]'); await page.waitForSelector('.dckinds .chip');
  const before = await page.locator('.dcfiles input:checked').count(); await page.click('.dckinds [data-k=audio]'); await page.waitForTimeout(300); if (await page.locator('.dcfiles input:checked').count() !== before + 3) fail('switching a kind on did not tick its files');
  if (ph) await shot('declutter-files', 500);
  await ctx.close();
}
const SIZES = { phone: { viewport: { width: 360, height: 730 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true }, desktop: { viewport: { width: 1280, height: 780 } } };
await Promise.all(Object.entries(SIZES).flatMap(([s, o]) => ['dark', 'light'].map((t) => walk(s, o, t).catch((e) => problems.push(`${s}-${t}: ${e.message}`)))));
await browser.close(); server.close();
if (problems.length) { console.error(problems.join('\n')); process.exit(1); }
console.log('Names and defaults work on screen.');
