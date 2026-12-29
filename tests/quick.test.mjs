// Messages copied in WhatsApp and pasted become a short, clean text for an AI.
// The page's own code, with made-up chats.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Cloud, Device, importChat } from './helpers/device.mjs';

const local = () => new Device(new Cloud()).local();
const now = new Date(), two = (n) => String(n).padStart(2, '0'), day = (back) => new Date(now.getFullYear(), now.getMonth(), now.getDate() - back);
const dm = (d) => `${two(d.getDate())}/${two(d.getMonth() + 1)}`, dmy = (d) => `${dm(d)}/${d.getFullYear()}`, t = (d) => +d;
const draft = async (...pastes) => { const d = await local(), q = d.P.quickNew(); for (const p of pastes) d.P.quickAdd(q, p); return { d, q, D: d.P.quickDraft(q) }; };
const lines = (D) => D.text.split('\n\n').slice(2).join('\n').split('\n');

test('reads every way WhatsApp copies messages', async () => {
  const { P } = await local(), a = day(1), at = (h, m, s = 0) => t(new Date(a.getFullYear(), a.getMonth(), a.getDate(), h, m, s));
  const us = `${a.getMonth() + 1}/${a.getDate()}`;
  for (const [what, line, order] of [
    ['Android phone', `[${dm(a)}, 9:38 pm] Omar Siddiqui: Hello`], ['Android phone, 24 hours', `[${dm(a)}, 21:38] Omar Siddiqui: Hello`], ['Android phone, narrow space', `[${dm(a)}, 9:38\u202fpm] Omar Siddiqui: Hello`],
    ['iPhone', `[${dmy(a)}, 9:38:00 PM] Omar Siddiqui: Hello`], ['PC', `[9:38 pm, ${dmy(a)}] Omar Siddiqui: Hello`], ['PC, 24 hours', `[21:38, ${dmy(a)}] Omar Siddiqui: Hello`],
    ['PC, dots', `[21:38, ${dmy(a).replace(/\//g, '.')}] Omar Siddiqui: Hello`], ['PC, American', `[9:38 PM, ${us}/${a.getFullYear()}] Omar Siddiqui: Hello`, 'mdy'], ['PC, year first', `[21:38, ${a.getFullYear()}-${two(a.getMonth() + 1)}-${two(a.getDate())}] Omar Siddiqui: Hello`],
    ['a line of an export', `${dmy(a)}, 9:38\u202fpm - Omar Siddiqui: Hello`],
  ]) {
    P.getSET().order = order || 'auto'; if (!order && a.getDate() < 13) P.getSET().order = /year first/.test(what) ? 'ymd' : 'dmy';
    const r = P.quickRead(line); assert.equal(r.lead, '', what); assert.deepEqual(r.msgs.map((m) => [t(m.ts), m.sender, m.text]), [[at(21, 38), 'Omar Siddiqui', 'Hello']], what);
  }
});

test('a copied time in brackets inside a message is not a new message', async () => {
  const { P } = await local(), r = P.quickRead(`[9:38 pm, 26/08/2026] Omar: The meeting is\n[tomorrow, 9:30 am] in the office\n10:30, 12/01 works too`);
  assert.equal(r.msgs.length, 1); assert.equal(r.msgs[0].text.split('\n').length, 3);
});

test('the draft: a question, what it is, then the messages without private details', async () => {
  const a = day(2), b = day(1), { D } = await draft(`[${dm(a)}, 9:38 pm] Omar Siddiqui: Hi Lena, can you send the quote for Omar's pump board?\nCall me on +92 300 1234567\n[${dm(a)}, 9:41 pm] Me: Sure, it is $450\n[${dm(b)}, 8:02 am] Omar Siddiqui: Ok, https://drive.google.com/file/d/abc123/view and omar@example.com`);
  assert.equal(D.n, 3); assert.match(D.text, /^Sum up these messages/); assert.match(D.about, /^These are 3 messages from a work chat, .* to .*\. "Me" is me, and "Client" is on the client's side\. Private details were replaced, like /);
  assert.doesNotMatch(D.text, /Omar|Siddiqui|300 1234567|\$450|omar@/);
  const l = lines(D); assert.equal(l[1], "Client: Hi [name], can you send the quote for Client's pump board?"); assert.equal(l[2], 'Call me on [phone]'); assert.equal(l[3], 'Me: Sure, it is [amount]');
  assert.equal(l.at(-1), 'Client: Ok, https://drive.google.com/file/d/abc123/view and [email]');
});

test('one message copied alone has no name or time, and is kept as it is', async () => {
  const { d, q, D } = await draft('Can we move the USB port\nto the left side?'); assert.equal(D.text.split('\n\n').at(-1), 'Can we move the USB port\nto the left side?'); assert.match(D.about, /^This is one message from a work chat\.$/); assert.ok(D.loose);
  q.from = 'client'; assert.match(d.P.quickDraft(q).text, /\n\nClient: Can we move/); assert.match(d.P.quickDraft(q).about, /"Client" is on the client's side/);
  q.from = 'me'; assert.match(d.P.quickDraft(q).text, /\n\nMe: Can we move/);
});

test('a selection that starts in the middle of a message loses nothing', async () => {
  const { D } = await draft(`the end of a message\n[21:38, ${dmy(day(1))}] Omar Siddiqui: Next one`); assert.match(D.text, /the end of a message\nClient: Next one$/);
});

test('adding more: in the right order, nothing twice, and the picks stay', async () => {
  const a = day(1), one = `[${dm(a)}, 9:38 pm] Omar Siddiqui: Second`, { d, q } = await draft(one); q.me = ['Omar Siddiqui'];
  const r = d.P.quickAdd(q, `[${dm(a)}, 9:30 pm] Lena Moss: First\n${one}`); assert.deepEqual(r, { n: 1, dup: 1 }); assert.deepEqual(q.me, ['Omar Siddiqui']);
  // the same message, copied once on the phone and once on the PC
  assert.deepEqual(d.P.quickAdd(q, `[9:38 pm, ${dmy(a)}] Omar Siddiqui: Second`), { n: 0, dup: 1 }); assert.deepEqual(d.P.quickAdd(q, 'Loose'), { n: 1, dup: 0 }); assert.deepEqual(d.P.quickAdd(q, 'Loose'), { n: 0, dup: 1 });
  assert.deepEqual(lines(d.P.quickDraft(q)).slice(1), ['Client: First', 'Me: Second', 'Loose']);
});

test('names of other clients and people that the app knows come out too', async () => {
  const d = await local(), P = d.P, it = importChat(d, 'Acme Robotics', '18/12/2026, 9:10 pm - Olivia Price: hello\n18/12/2026, 9:11 pm - Ali Raza: hello', []); it.newClient = 'Acme Robotics'; P.fileItem(it, true);
  const q = P.quickNew(); P.quickAdd(q, `[${dm(day(1))}, 9:38 pm] Omar Siddiqui: Acme wants the same price as Acme Robotics. Ask olivia or Price, says ali. See https://acmerobotics.example.com/spec`);
  const l = lines(P.quickDraft(q)); assert.equal(l[1], 'Client: [company] wants the same price as [company]. Ask [name] or [name], says [name]. See [link: acmerobotics.example.com]'.replace('acmerobotics.example.com', l[1].match(/\[link: ([^\]]+)\]/)[1]));
  assert.doesNotMatch(l[1], /\/spec/);
  P.getSET().dc.keep.push('person|ali raza'); assert.match(P.quickDraft(q).text, /says ali\./);
});

test('left out messages, the question, and an empty question', async () => {
  const a = day(1), { d, q, D } = await draft(`[${dm(a)}, 9:38 pm] Omar Siddiqui: One\n[${dm(a)}, 9:39 pm] Omar Siddiqui: Two omar@example.com`), P = d.P;
  q.out.add(D.days[0].rows[1].k); let x = P.quickDraft(q); assert.equal(x.n, 1); assert.doesNotMatch(x.text, /Two|\[email\]/);
  q.ask = 'own'; q.own = 'Is Omar happy with it?'; x = P.quickDraft(q); assert.match(x.text, /^Is Client happy with it\?\n\nThis is one message/);
  q.own = ''; assert.match(P.quickDraft(q).text, /^This is one message/); for (const k of Object.keys(P.QD_ASK)) { q.ask = k; assert.doesNotMatch(P.quickDraft(q).text, /undefined|null/); }
});

test('nothing is saved until the messages are kept, and keeping twice is one item', async () => {
  const a = day(1), { d, q } = await draft(`[${dm(a)}, 9:38 pm] Omar Siddiqui: One`), { S } = d; assert.equal(S.inbox.length, 0);
  const it = d.P.quickKeep(q); assert.equal(S.inbox.length, 1); assert.deepEqual(it.p.msgs.map((m) => m.text), ['One']);
  d.P.quickAdd(q, `[${dm(a)}, 9:40 pm] Omar Siddiqui: Two`); d.P.quickAdd(q, 'A loose one'); d.P.quickKeep(q); d.P.quickKeep(q);
  assert.deepEqual(S.inbox.map((i) => i.kind).sort(), ['copied', 'text']); it.newClient = 'Pump'; assert.ok(d.P.fileItem(it, true)); assert.equal([...Object.values(S.store)][0].msgs.size, 2);
});

test('a message copied on the PC goes into an open chat too', async () => {
  const d = await local(), it = importChat(d, 'Bright Pump', `${dmy(day(3))}, 9:10 pm - Omar Siddiqui: hello`, []);
  const r = d.P.doPaste('i:' + it.id, `[9:38 pm, ${dmy(day(1))}] Omar Siddiqui: From the PC`); assert.equal(r.fresh.length, 1); assert.equal(it.p.msgs.at(-1).text, 'From the PC');
});

test('messages marked by hand: mine or the client\'s, whoever sent them', async () => {
  const a = day(1), { d, q } = await draft(`[${dm(a)}, 9:38 pm] Bilal Ahmed: Client reply\nPlease add a fan\n[${dm(a)}, 9:39 pm] Bilal Ahmed: My reply\nSure, by Friday`, 'Loose words'), P = d.P;
  const k = () => P.quickDraft(q).msgs.map((m) => m._k), whose = () => lines(P.quickDraft(q)).filter((l) => /^(Client|Me|Loose)/.test(l) && !/reply$/.test(l.replace(/^(Client|Me): /, 'x'))), ks = k();
  assert.match(P.quickDraft(q).text, /Client: My reply/); q.marks[ks[1]] = 'me'; q.marks[ks[2]] = 'them';
  const x = P.quickDraft(q); assert.match(x.text, /Client: Client reply\nPlease add a fan\nMe: My reply\nSure, by Friday\nClient: Loose words$/); assert.match(x.about, /"Me" is me, and "Client" is on/); assert.equal(whose().length, 1);
  // adding more doesn't move a mark, and marks are saved only with the messages
  P.quickAdd(q, `[${dm(a)}, 9:30 pm] Bilal Ahmed: Earlier`); assert.match(P.quickDraft(q).text, /Client: Earlier\n[\s\S]*\nMe: My reply/); assert.deepEqual(P.getOWN(), {});
  const it = P.quickKeep(q); assert.deepEqual(Object.values(P.getOWN()), ['me']); it.newClient = 'Fan'; P.fileItem(it, true); assert.deepEqual([...Object.values(d.S.store)][0].msgs.size, 3); assert.deepEqual([...[...Object.values(d.S.store)][0].msgs.values()].filter((m) => m.me).map((m) => m.text.split('\n')[0]), ['My reply']);
});

test('how much to quote: who is asking, and amounts only when they are shown', async () => {
  const { d, q } = await draft(`[${dm(day(1))}, 9:38 pm] Omar Siddiqui: Last time it was $450`), P = d.P; q.ask = 'quote'; let x = P.quickDraft(q);
  assert.match(x.text, /^How much should I quote for this project\?/); assert.match(x.text, /it was \[amount\]/); assert.equal(x.hid, 1);
  P.getSET().work = 'PCB design engineer'; q.amounts = true; x = P.quickDraft(q); assert.match(x.text, /^I am a PCB design engineer\. How much/); assert.match(x.text, /it was \$450/); assert.doesNotMatch(x.about, /amount/); assert.deepEqual(P.getSET().dc.keep, []);
});
