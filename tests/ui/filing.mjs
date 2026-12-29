// Filing a chat: the names it starts from, Declutter on a chat in Chats, coming
// back to a clean-up that was left halfway, and what shows while a file is saved.
// Made-up chats, on a phone and a desktop.
//   npm run frontend && node tests/ui/filing.mjs
import { chromium } from 'playwright-core';
import JSZip from 'jszip';
import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(fileURLToPath(new URL('../../dist/', import.meta.url))), out = process.env.SHOTS_DIR || 'shots/filing';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.woff2': 'font/woff2' };
const server = createServer(async (q, s) => { const p = normalize(decodeURIComponent(new URL(q.url, 'http://x').pathname)).replace(/^\/$/, '/index.html'); try { s.setHeader('content-type', TYPES[extname(p)] || 'application/octet-stream'); s.end(await readFile(join(root, p))); } catch { s.statusCode = 404; s.end(); } }).listen(0);
await new Promise((r) => server.on('listening', r)); const base = `http://127.0.0.1:${server.address().port}/`;
await mkdir(out, { recursive: true });
const problems = [], browser = await chromium.launch({ channel: 'chrome' });

const line = (t, x) => `16/12/2026, 10:${t} am - ${x}`;
const chat = (name, hi) => [line('00', `Omar Siddiqui created group "${name}"`), line('00', 'Omar Siddiqui added Tamsin Vale'), line('02', `Omar Siddiqui: The drawing for ${name} is here`), line('03', 'Omar Siddiqui: Pump drawing.pdf (file attached)'), line('05', 'Tamsin Vale: Please keep the connector on the left'), line('09', `Lena Moss: ${hi}, that is fine`)].join('\n');
const zip = async (name, hi = 'Yes') => { const z = new JSZip(); z.file(`WhatsApp Chat with ${name}.txt`, chat(name, hi)); z.file('Pump drawing.pdf', '%PDF-1.4 made up'); return { name: `WhatsApp Chat with ${name}.zip`, mimeType: 'application/zip', buffer: await z.generateAsync({ type: 'nodebuffer' }) }; };
const now = new Date(), p2 = (n) => String(n).padStart(2, '0'), day = `${p2(now.getDate())}-${p2(now.getMonth() + 1)}-${p2(now.getFullYear() % 100)}`;

async function walk(size, opts, theme) {
  const at = `${size}-${theme}`, ph = size === 'phone', fail = (m) => problems.push(`${at}: ${m}`);
  const ctx = await browser.newContext({ ...opts, colorScheme: theme });
  await ctx.addInitScript(() => { localStorage.setItem('cv.tour', '1'); window.saved = []; window.slow = 0; window.breaks = ''; window.cvHost = { use: async () => ({ save: async ({ filename, step }) => { step('ready', .5); await new Promise((r) => setTimeout(r, window.slow)); step('write', 0); await new Promise((r) => setTimeout(r, window.slow)); if (window.breaks) throw Object.assign(new Error('x'), { code: window.breaks }); window.saved.push(filename); } }) }; });
  const page = await ctx.newPage(); let n = 0; page.on('pageerror', (e) => fail(e.message)); page.setDefaultTimeout(15000);
  const shot = async (name, wait = 900) => {
    await page.waitForTimeout(wait);
    const wide = await page.evaluate(() => [document.documentElement, ...document.querySelectorAll('#gate,.g-box,.card,.own-hint,.wf-chat,.wf-side')].filter((e) => e && e.offsetWidth && e.scrollWidth > e.clientWidth + 1).map((e) => `${e.id || e.className} ${e.scrollWidth}>${e.clientWidth}`)); if (wide.length) fail(`${name}: too wide: ${wide.join(', ')}`);
    await page.screenshot({ path: join(out, `${at}-${String(++n).padStart(2, '0')}-${name}.png`) });
  };
  const has = async (sel, ...words) => { await page.waitForSelector(sel); const t = await page.locator(sel).first().innerText(); for (const w of words) if (!t.includes(w)) fail(`${sel} does not say "${w}"`); return t; };
  const go = async (v) => { if (!ph) return page.click(`#nav [data-v="${v}"]`); if (await page.locator(`#tabs [data-v="${v}"]`).count()) return page.click(`#tabs [data-v="${v}"]`); await page.click('#tabs [data-v="more"]'); await page.waitForTimeout(450); return page.click(`#more .sh2 [data-v="${v}"]`); };
  const names = async (box) => page.evaluate((b) => { const v = (s) => document.querySelector(`${b} ${s}`); const pick = (s) => { const e = v(s); return e?.selectedOptions[0].text; }; return [v('[data-in=newClient]')?.value ?? pick('[data-ch=client]'), v('[data-in=newProject]')?.value ?? pick('[data-ch=project]')].join(' / '); }, box);
  const same = (got, want, what) => { if (got !== want) fail(`${what}: ${got}, not ${want}`); };
  const files = () => page.evaluate(() => window.saved.join());

  // from Start: a group where nobody is named
  await page.goto(base); await page.waitForSelector('.wf-drop'); await page.setInputFiles('#fileIn', await zip('Zorbal motor driver')); await page.click('[data-act=wfExtract]'); await page.waitForSelector('#wfBody .cv-b'); await page.click('.wf-me [data-n="Lena Moss"]');
  await page.click('[data-act=wfDec]'); await page.click('[data-act=wfNext]'); await page.click('[data-act=wfFileNow]'); same(await names('#wfAsk'), 'Client A / Zorbal motor driver', 'a group'); await shot('group');
  // left halfway: the app starts again, and it is all still there, the form too
  await page.waitForTimeout(1600); await page.reload(); await page.waitForSelector('#wfAsk [data-in=newProject]'); if (await page.locator('.wf-chat.dec').count() !== 1) fail('the clean-up is gone after a restart'); await shot('after-restart');
  await page.click('#wfAsk [data-act=file]'); await has('#wfRes', 'motor-driver', day); if ((await page.locator('#wfRes').innerText()).includes('Filed to Client A / Zorbal motor driver') !== true) fail('it is not filed under these names');
  // while it is being saved that shows, and "saved" comes only after it
  await page.evaluate(() => { window.slow = 1500; }); await page.click('[data-act=wfExport]'); await has('.toast.run', 'Getting the file ready'); await page.waitForFunction(() => /Saving/.test(document.querySelector('.toast.run')?.textContent || '')); if (await files()) fail('saved too early'); await shot('saving', 200); await page.waitForFunction(() => window.saved.length === 1); same(await files(), `CV_motor-driver_[${day}].zip`, 'the file'); await page.waitForFunction(() => /AI-safe file saved/.test(document.querySelector('#toasts').textContent));
  await page.evaluate(() => { window.slow = 0; window.breaks = 'unfinished'; }); await page.click('[data-act=wfExport]'); await page.waitForFunction(() => /not saved whole/.test(document.querySelector('#toasts').textContent)); await page.evaluate(() => { window.breaks = ''; });
  if (ph) await page.click('#wfRes [data-act=wfShut]');

  // from Chats: Declutter on a chat that is not filed, and the way back to it
  await go('chats'); if (ph && await page.locator('.cv-back[data-act=cvBack]').isVisible()) await page.click('.cv-back[data-act=cvBack]');
  await page.setInputFiles('#fileIn', await zip('Fan board Rev 2', 'Hi Tamsin')); await page.waitForSelector('.cv-pane .cv-b'); await has('.cv-pane [data-act=cvDec]', 'Declutter'); await shot('chat-not-filed');
  await page.click('.cv-pane [data-act=cvDec]'); await page.waitForSelector('.wf-chat.dec'); await shot('declutter-not-filed', 1800); await page.click('[data-act=wfNext]'); await page.waitForSelector('#wfRes'); if (await page.locator('#wfAsk').count()) fail('it asks to file again'); await page.click('[data-act=wfExport]'); await page.waitForFunction(() => window.saved.length === 2); if (ph) await page.goBack();
  if (ph) { await page.waitForSelector('#wfRes.shut', { state: 'attached' }); await page.waitForTimeout(400); await page.goBack(); } else await page.click('#top [data-act=wfReset]'); await page.waitForSelector('.cv-pane [data-act=cvFile]');
  // filing it there: the client is who she writes to by name; another client can be picked, and the project stays
  await page.click('[data-act=cvFile]'); await page.waitForSelector('.cv-assign .assign'); same(await names('.cv-assign'), 'Tamsin Vale / Fan board Rev 2', 'a group with a name in it'); await shot('form-in-chats', 500);
  await page.selectOption('.cv-assign [data-ch=client]', { label: 'Client A' }); same(await names('.cv-assign'), 'Client A / Fan board Rev 2', 'a second project'); await page.click('.cv-assign [data-act=file]'); await page.waitForSelector('.cv-pane [data-act=openProj]'); await shot('chat-filed');
  // Declutter on the filed chat: only this chat is in it
  await page.click('.cv-pane [data-act=cvDec]'); await page.waitForSelector('.wf-chat.dec'); await page.click('[data-act=wfNext]'); await page.waitForSelector('#wfRes'); const t = await page.evaluate(() => document.querySelector('#wfRes pre').textContent); if (!t.includes('Fan board Rev 2') || /motor driver|Zorbal|Omar|Tamsin|Lena/.test(t)) fail('the copy of one chat: ' + t.slice(0, 300)); await shot('file-of-filed', 1200); await page.click('[data-act=wfExport]'); await page.waitForFunction(() => window.saved.length === 3); same((await files()).split(',')[2], `CV_Fan-board-Rev-2_[${day}].zip`, 'the file of a filed chat');
  if (ph) await page.click('#wfRes [data-act=wfShut]'); await page.locator('[data-act=wfReset]:visible').first().click(); await page.waitForSelector('.cv-pane [data-act=openProj]');
  // half done and closed: back on it, and the way back still leads to the chat
  await page.click('.cv-pane [data-act=cvDec]'); await page.waitForSelector('.wf-chat.dec'); await page.waitForTimeout(1600); await page.reload(); await page.waitForSelector('.wf-chat.dec'); await page.locator('[data-act=wfReset]:visible').first().click(); await page.waitForSelector('.cv-pane [data-act=openProj]'); await page.waitForTimeout(500); await page.reload(); await page.waitForSelector('.wf-drop');
  // the next group: Client A is taken
  await page.setInputFiles('#fileIn', await zip('Lamp board')); await page.click('[data-act=wfExtract]'); await page.waitForSelector('#wfBody .cv-b'); await page.click('[data-act=wfDec]'); await page.click('[data-act=wfNext]'); await page.click('[data-act=wfFileNow]'); same(await names('#wfAsk'), 'Client B / Lamp board', 'the next group'); await shot('next-group');
  await page.click('#wfAsk [data-act=file]'); await page.waitForSelector('#wfRes'); if (ph) await page.click('#wfRes [data-act=wfShut]'); await go('ai'); await page.waitForSelector('.dcsum'); if (ph) await page.click('.dctabs [data-t=details]'); await has('.dcgrp', 'Names of groups', 'Zorbal motor driver'); await shot('declutter-tab');
  if (/Fan board|Lamp board/.test(await page.locator('.dcgrp').first().innerText())) fail('ordinary words count as a group name');
  await ctx.close();
}
const SIZES = { phone: { viewport: { width: 360, height: 730 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true }, desktop: { viewport: { width: 1280, height: 780 } } };
await Promise.all(Object.entries(SIZES).flatMap(([s, o]) => ['dark', 'light'].map((t) => walk(s, o, t).catch((e) => problems.push(`${s}-${t}: ${e.message}`)))));
await browser.close(); server.close();
if (problems.length) { console.error(problems.join('\n')); process.exit(1); }
console.log('Filing starts from good names, and every chat has its own clean copy.');
