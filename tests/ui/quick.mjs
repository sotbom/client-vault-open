// Pasting copied messages, on screen: a made-up paste becomes a draft, names are
// picked and changed, and what lands on the clipboard or in the other app is read.
//   npm run frontend && node tests/ui/quick.mjs
import { chromium } from 'playwright-core';
import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(fileURLToPath(new URL('../../dist/', import.meta.url))), out = process.env.SHOTS_DIR || 'shots/quick';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.woff2': 'font/woff2' };
const server = createServer(async (q, s) => { const p = normalize(decodeURIComponent(new URL(q.url, 'http://x').pathname)).replace(/^\/$/, '/index.html'); try { s.setHeader('content-type', TYPES[extname(p)] || 'application/octet-stream'); s.end(await readFile(join(root, p))); } catch { s.statusCode = 404; s.end(); } }).listen(0);
await new Promise((r) => server.on('listening', r)); const base = `http://127.0.0.1:${server.address().port}/`;
await mkdir(out, { recursive: true });
const problems = [], browser = await chromium.launch({ channel: 'chrome' });

const two = (n) => String(n).padStart(2, '0'), y = new Date(Date.now() - 864e5), dm = `${two(y.getDate())}/${two(y.getMonth() + 1)}`;
const at = (ph, h, m) => (ph ? `[${dm}, ${h}:${two(m)} pm]` : `[${h}:${two(m)} pm, ${dm}/${y.getFullYear()}]`);
const paste = (ph) => `${at(ph, 6, 2)} Omar Siddiqui: Hi, the motor driver board works. Two changes please:
1. Move the USB port to the left side
2. Add a second fan connector
${at(ph, 6, 4)} Omar Siddiqui: Same fan as before: https://www.example.com/parts/fan-40mm
${at(ph, 6, 9)} Lena Moss: Good to hear! Do you need it before the new year?
${at(ph, 6, 15)} Omar Siddiqui: Yes, by 5 January. Budget is $450, like last time. Call me on +92 300 1234567 if Omar's drawing is not clear`;

async function walk(size, opts, theme) {
  const name = `${size}-${theme}`, ph = size === 'phone', fail = (m) => problems.push(`${name}: ${m}`);
  const ctx = await browser.newContext({ ...opts, colorScheme: theme });
  await ctx.addInitScript(({ ph, text }) => {
    localStorage.setItem('cv.tour', '1'); window.clip = ''; window.sent = []; window.CVClip = { read: async () => window.clip, write: async (t) => { window.clip = t; }, clear: async () => {} }; window.first = text;
    if (ph) window.CVShare = { apps: async () => ({ claude: { zip: false, text: true }, chatgpt: { zip: true, text: true } }), send: async (o) => { window.sent.push(['file', o.name, o.to]); }, text: async (t, to) => { window.sent.push(['text', t, to]); } }; else window.CVOpen = async (path, url) => { window.sent.push(['open', path, url]); };
  }, { ph, text: paste(ph) });
  const page = await ctx.newPage(); let n = 0; page.on('pageerror', (e) => fail(e.message)); page.setDefaultTimeout(8000);
  page.on('request', (r) => { if (/^https?:/.test(r.url()) && !r.url().startsWith(base)) fail(`asked the web for ${r.url()}`); });
  const shot = async (what, wait = 800) => {
    await page.waitForTimeout(wait);
    const wide = await page.evaluate(() => [document.documentElement, document.querySelector('#view'), ...document.querySelectorAll('.card,.cv-h,.qd-b,.wf-side,#top')].filter((e) => e && e.offsetWidth && e.scrollWidth > e.clientWidth + 1).map((e) => `${e.id || e.className} ${e.scrollWidth}>${e.clientWidth}`)); if (wide.length) fail(`${what}: too wide: ${wide.join(', ')}`);
    await page.screenshot({ path: join(out, `${name}-${++n}-${what}.png`) });
  };
  const is = (ok, what) => { if (!ok) fail(what); }, text = () => page.locator('.qd-d').innerText(), clip = (t) => page.evaluate((x) => { window.clip = x; }, t);
  await page.goto(base); await page.waitForSelector('.wf-drop'); await shot('start');
  // nothing copied yet: a place to paste, which says what it sees
  await page.click('[data-act=qdPaste]'); await page.waitForSelector('#qdT'); await page.fill('#qdT', 'Just a line'); is(/no names or times/.test(await page.locator('#qdPv').innerText()), 'plain text is not explained');
  await page.fill('#qdT', paste(ph)); is(/4 messages from Omar Siddiqui and Lena Moss/.test(await page.locator('#qdPv').innerText()), `it sees "${await page.locator('#qdPv').innerText()}"`); await shot('field');
  if (ph) await page.goBack(); else await page.click('#top [data-act=qdClose]'); await page.waitForSelector('.wf-drop');
  // copied: one tap makes the draft
  await clip(paste(ph)); await page.click('[data-act=qdPaste]'); await page.waitForSelector('.qd-r'); await shot('draft');
  await page.click('.wf-me [data-n="Lena Moss"]'); await page.waitForSelector('.qd-r b.me'); is(await page.locator('.qd-r').count() === 4, 'not four messages'); is(!/Omar|Siddiqui|Lena|450|1234567/.test(await text()), 'a private detail shows'); await page.waitForTimeout(3600); await shot('named');
  await page.click('.wf-bar [data-act=qdCopy]'); await page.waitForTimeout(200); let c = await page.evaluate(() => window.clip);
  is(/^Sum up/.test(c) && /\nClient: Hi, the motor driver/.test(c) && /\nMe: Good to hear!/.test(c) && /\[amount\]/.test(c) && /\[phone\]/.test(c) && /https:\/\/www\.example\.com\/parts\/fan-40mm/.test(c) && !/Omar|Siddiqui|Lena|450|1234567/.test(c), 'the copied draft is wrong: ' + c);
  // a price: amounts are shown only when asked, in this draft alone
  await page.click('[data-act=qdAsk][data-k=quote]'); is(/^How much should I quote for this project/.test(await text()), 'no question about a quote'); await page.waitForSelector('.qd-am'); await page.waitForTimeout(2600); await shot('quote'); await page.click('[data-act=qdAmounts]'); is(/\$450/.test(await text()), 'the amount does not show'); await page.click('[data-act=qdAmounts]'); is(!/\$450/.test(await text()), 'the amount does not hide again');
  // mark mine: tap messages, then say whose they are; back leaves the marking first
  await page.click('.qd-mk'); await page.locator('.qd-r').nth(1).click(); await page.waitForSelector('.qd-r.selm.on'); await page.waitForTimeout(2600); await shot('marking'); await page.click('.selbar [data-w=me]'); await page.waitForTimeout(150); is(await page.locator('.qd-r b.me').count() === 2, 'a message can not be marked as mine');
  await page.click('.qd-mk'); if (ph) await page.goBack(); else await page.click('#top [data-act=qdClose]'); await page.waitForTimeout(200); is(await page.locator('.qd-r').count() === 4 && !await page.locator('.selbar').count(), 'back does not only leave the marking');
  await page.click('.qd-mk'); await page.locator('.qd-r').nth(1).click(); await page.click('.selbar [data-w=them]'); await page.waitForTimeout(150); is(await page.locator('.qd-r b.me').count() === 1, 'a message can not be marked back');
  // the question, a rename, a message left out, a word taken out, a detail put back
  await page.click('[data-act=qdAsk][data-k=reply]'); is(/^Write a short, polite reply/.test(await text()), 'the question does not change');
  await page.locator('.qd-r b:not(.me)').first().click(); await page.keyboard.press('Control+A'); await page.keyboard.type('Buyer'); await page.keyboard.press('Enter'); await page.waitForTimeout(150); is(/Buyer: Hi/.test((await text()).replace(/\n(?=Hi)/, ' ')) || (await page.locator('.qd-r b').first().innerText()) === 'Buyer', 'a name can not be changed');
  await page.locator('.qd-r').nth(2).click({ position: { x: 200, y: 12 } }); is(await page.locator('.qd-r.out').count() === 1, 'a message can not be left out'); await page.locator('.qd-r .tag', { hasText: '[amount]' }).click(); is(/\$450/.test(await text()), 'a detail can not be put back');
  await page.click('.qd-w summary'); await page.fill('#dcWord', 'motor'); await page.click('#dcWordF button'); await page.waitForTimeout(150); is(/\[removed\] driver/.test(await text()), 'a word is not taken out'); await shot('changed');
  // more messages, twice the same, and a loose one
  await clip(`${at(ph, 7, 30)} Omar Siddiqui: One more thing, a blue solder mask`); await page.click('[data-act=qdMore]'); await page.waitForTimeout(200); is(await page.locator('.qd-r').count() === 5, 'one more message is not added');
  await page.click('[data-act=qdMore]'); await page.waitForSelector('#qdT'); await page.fill('#qdT', 'And the logo in white'); await page.click('#qdF .btn.pri'); await page.waitForTimeout(200); is(await page.locator('.qd-r').count() === 6, 'a loose message is not added'); await page.click('[data-act=qdFrom][data-k=client]'); is(/And the logo in white/.test(await text()), 'the loose message is gone'); await shot('more');
  await page.click('[data-act=qdAsk][data-k=own]'); await page.fill('#qdOwn', 'Is this possible for Omar in one week?');
  if (await page.locator('.qd-go').count()) { await page.click('.qd-go [data-act=qdSend][data-k=claude]'); await page.waitForTimeout(200); const s = await page.evaluate(() => window.sent.at(-1)), t = ph ? s[1] : await page.evaluate(() => window.clip); is(ph ? s[0] === 'text' && s[2] === 'claude' : s[0] === 'open' && !s[1] && s[2] === 'https://claude.ai/new', 'it goes to the wrong place: ' + JSON.stringify(s)); is(/^Is this possible for Buyer in one week\?\n\n/.test(t) && !/Good to hear/.test(t) && /blue solder mask/.test(t), 'the sent draft is wrong: ' + t); } else fail('no way to send it');
  // back and forth keeps it; keeping the messages puts them in Chats, as copied
  if (ph) await page.goBack(); else await page.click('#top [data-act=qdClose]'); await page.waitForSelector('[data-act=qdOpen]'); is(!(await page.evaluate(() => document.querySelector('#nav .n.or, #tabs .n.or'))), 'something was saved by itself'); await page.click('[data-act=qdOpen]'); await page.waitForSelector('.qd-r');
  await page.click('[data-act=qdKeep]'); await page.waitForSelector('.cv-pane .cv-assign'); await shot('kept'); is(/Omar Siddiqui/.test(await page.locator('.cv-pane').innerText()), 'the kept messages lost their names');
  // Ctrl+V on Start does the same as the button
  if (!ph) { await page.click('#nav [data-v=start]'); await page.click('#top [data-act=qdClose]'); await page.evaluate((t) => { const d = new DataTransfer(); d.setData('text', t); dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, bubbles: true, cancelable: true })); }, paste(false)); await page.waitForSelector('.qd-r'); is(await page.locator('.qd-r').count() === 4, 'Ctrl+V on Start does not make a new draft'); }
  await ctx.close();
}
const SIZES = { phone: { viewport: { width: 360, height: 730 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true }, desktop: { viewport: { width: 1280, height: 780 } } };
await Promise.all(Object.entries(SIZES).flatMap(([size, opts]) => ['dark', 'light'].map((theme) => walk(size, opts, theme).catch((e) => problems.push(`${size}-${theme}: ${e.message}`)))));
await browser.close(); server.close();
if (problems.length) { console.error(problems.join('\n')); process.exit(1); }
console.log('Copied messages become a clean draft.');
