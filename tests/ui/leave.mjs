// What the app says before something leaves it without Declutter, and the chips
// for words that may be names. A made-up chat, on a phone and a desktop.
//   npm run frontend && node tests/ui/leave.mjs
import { chromium } from 'playwright-core';
import JSZip from 'jszip';
import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(fileURLToPath(new URL('../../dist/', import.meta.url))), out = process.env.SHOTS_DIR || 'shots/leave';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.woff2': 'font/woff2' };
const server = createServer(async (q, s) => { const p = normalize(decodeURIComponent(new URL(q.url, 'http://x').pathname)).replace(/^\/$/, '/index.html'); try { s.setHeader('content-type', TYPES[extname(p)] || 'application/octet-stream'); s.end(await readFile(join(root, p))); } catch { s.statusCode = 404; s.end(); } }).listen(0);
await new Promise((r) => server.on('listening', r)); const base = `http://127.0.0.1:${server.address().port}/`;
await mkdir(out, { recursive: true });
const problems = [], browser = await chromium.launch({ channel: 'chrome' });

const chat = `16/12/2026, 10:00 am - Omar Siddiqui created group "Pump board"
16/12/2026, 10:00 am - Omar Siddiqui added Tamsin Vale
16/12/2026, 10:02 am - Omar Siddiqui: Hi Lena, the drawing of the new pump board is here
16/12/2026, 10:03 am - Omar Siddiqui: Pump drawing.pdf (file attached)
16/12/2026, 10:05 am - Omar Siddiqui: @\u2068Tamsin Vale\u2069 can answer questions, or call 0300 1234567
16/12/2026, 10:09 am - Lena Moss: Thanks. Is 45K fine for 5 days of work?
16/12/2026, 10:12 am - Omar Siddiqui: Yes. hello corwin, please check the 10K resistor on the reset pin
16/12/2026, 10:15 am - Omar Siddiqui: Brisa said the connector moves to the left`;
const zip = async () => { const z = new JSZip(); z.file('WhatsApp Chat with Pump board.txt', chat); z.file('Pump drawing.pdf', '%PDF-1.4 made up'); return { name: 'WhatsApp Chat with Pump board.zip', mimeType: 'application/zip', buffer: await z.generateAsync({ type: 'nodebuffer' }) }; };

async function walk(size, opts, theme) {
  const at = `${size}-${theme}`, ph = size === 'phone', fail = (m) => problems.push(`${at}: ${m}`);
  const ctx = await browser.newContext({ ...opts, colorScheme: theme });
  await ctx.addInitScript(() => { localStorage.setItem('cv.tour', '1'); window.saved = []; window.cvHost = { use: async () => ({ save: async ({ filename, data }) => { window.saved.push(filename); window.last = new Uint8Array(await data.arrayBuffer()); } }) }; window.copied = null; window.CVClip = { read: async () => '', write: async (t) => { window.copied = t; } }; navigator.clipboard.writeText = async (t) => { window.copied = t; }; });
  const page = await ctx.newPage(); let n = 0; page.on('pageerror', (e) => fail(e.message)); page.setDefaultTimeout(15000);
  const shot = async (name, wait = 900) => {
    await page.waitForTimeout(wait);
    const wide = await page.evaluate(() => [document.documentElement, ...document.querySelectorAll('#gate,.g-box,.card,.own-hint,.wf-chat,.wf-side')].filter((e) => e && e.offsetWidth && e.scrollWidth > e.clientWidth + 1).map((e) => `${e.id || e.className} ${e.scrollWidth}>${e.clientWidth}`)); if (wide.length) fail(`${name}: too wide: ${wide.join(', ')}`);
    await page.screenshot({ path: join(out, `${at}-${String(++n).padStart(2, '0')}-${name}.png`) });
  };
  const has = async (sel, ...words) => { await page.waitForSelector(sel); const t = await page.locator(sel).first().innerText(); for (const w of words) if (!t.includes(w)) fail(`${sel} does not say "${w}"`); return t; };
  const go = async (v) => { if (!ph) return page.click(`#nav [data-v="${v}"]`); if (await page.locator(`#tabs [data-v="${v}"]`).count()) return page.click(`#tabs [data-v="${v}"]`); await page.click('#tabs [data-v="more"]'); await page.waitForTimeout(450); return page.click(`#more .sh2 [data-v="${v}"]`); };
  const saves = () => page.evaluate(() => window.saved.length);

  await page.goto(base); await page.waitForSelector('.wf-drop');
  await page.setInputFiles('#fileIn', await zip()); await page.click('[data-act=wfExtract]'); await page.waitForSelector('#wfBody .cv-b'); await page.click('.wf-me [data-n="Lena Moss"]');
  await page.click('[data-act=wfDec]'); await has('.may', 'Is this a name?', 'corwin', 'Brisa'); await shot('may-be-names', 2200);
  await page.click('.may [data-n="corwin"]'); await page.waitForFunction(() => !document.querySelector('.may [data-n="corwin"]')); await page.click('.may [data-act=mayOk]'); await page.waitForFunction(() => !document.querySelector('.may'));
  await page.click('[data-act=wfNext]'); await page.click('[data-act=wfFileNow]'); await page.fill('#wfAsk [data-in=newClient]', 'Bright Pump'); await page.fill('#wfAsk [data-in=newProject]', 'Pump board'); await page.click('#wfAsk [data-act=file]'); await has('#wfRes', 'The app can miss a name'); await shot('safe-file', 1500);
  // the clean file leaves without a stop, and without the names
  await page.click('[data-act=wfExport]'); await page.waitForFunction(() => window.saved.length === 1); await page.click('[data-act=wfCopy]'); await page.waitForFunction(() => window.copied);
  const t = await page.evaluate(() => window.copied); for (const w of ['Omar', 'Siddiqui', 'Lena', 'Tamsin', 'Vale', 'corwin', '45K', '1234567']) if (t.includes(w)) fail(`"${w}" is still in the clean text`); for (const w of ['10K resistor', 'Brisa said']) if (!t.includes(w)) fail(`"${w}" is gone from the clean text`);
  if (ph) await page.click('#wfRes [data-act=wfShut]');

  // the whole vault: a stop, back out of it, then as it is
  await go('vault'); await page.waitForSelector('.tree'); await page.click('[data-act=download]');
  const said = await has('#gate.g-leave', 'This may hold names and private details', 'It has not been through Declutter', 'names of people and companies', '1 phone number', '1 money amount', '1 photo or file', 'Make a clean copy instead'); if (/Omar|Lena/.test(said)) fail('the stop shows a name'); await shot('stop-vault', 1300);
  if (await saves() !== 1) fail('the vault was saved before the answer');
  if (ph) await page.goBack(); else await page.click('#gate [data-act=gBack]'); await page.waitForSelector('#gate', { state: 'hidden' }); if (await saves() !== 1) fail('going back saved the vault');
  await page.click('[data-act=download]'); await page.click('[data-act=leaveGo]'); await page.waitForFunction(() => window.saved.length === 2); await page.waitForSelector('#gate', { state: 'hidden' });
  // one note
  await page.evaluate(() => { window.copied = null; }); if (ph) await page.locator('.tree button', { hasText: 'Pump board chat.md' }).click(); else await page.locator('.tree button', { hasText: 'Pump board chat.md' }).click(); await page.waitForTimeout(500);
  await page.click('[data-act=copy]'); await has('#gate.g-leave', 'copy this note', 'Copy it as it is'); if (await page.evaluate(() => window.copied)) fail('the note was copied before the answer'); await shot('stop-note', 1100);
  await page.click('[data-act=leaveGo]'); await page.waitForFunction(() => /Omar Siddiqui/.test(window.copied || '')); await page.waitForSelector('#gate', { state: 'hidden' });
  // the other way leads to the clean copy
  await page.click('[data-act=copy]'); await page.click('[data-act=leaveClean]'); await page.waitForSelector('.dcsum'); await page.waitForSelector('#gate', { state: 'hidden' }); await shot('declutter-tab', 900);
  // one original file: saved at once, and the message says what it is
  await go('chats'); if (ph) await page.click('.cv-it'); await page.click('[data-act=getFile]'); await page.waitForFunction(() => window.saved.length === 3); await page.waitForFunction(() => /It can hold names and private details/.test(document.querySelector('#toasts').textContent)).catch(() => fail('one file is saved without a word')); await shot('one-file', 300);
  // pasted messages get the same question
  if (ph) await page.click('[data-act=cvBack]'); await go('start'); if (await page.locator('[data-act=wfReset]:visible').count()) await page.locator('[data-act=wfReset]:visible').first().click(); await page.evaluate(() => { window.CVClip.read = async () => '[16/12, 9:38 pm] Omar Siddiqui: hello zorbal, the price is 20K'; }); await page.click('[data-act=qdPaste]'); await has('#qd .may', 'zorbal'); await shot('draft', 900);
  await ctx.close();
}
const SIZES = { phone: { viewport: { width: 360, height: 730 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true }, desktop: { viewport: { width: 1280, height: 780 } } };
await Promise.all(Object.entries(SIZES).flatMap(([s, o]) => ['dark', 'light'].map((t) => walk(s, o, t).catch((e) => problems.push(`${s}-${t}: ${e.message}`)))));
await browser.close(); server.close();
if (problems.length) { console.error(problems.join('\n')); process.exit(1); }
console.log('The app warns before anything leaves it without Declutter.');
