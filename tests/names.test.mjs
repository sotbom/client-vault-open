// Names of people who are only mentioned, and prices without a currency: what
// Declutter takes out by itself, what it only asks about, and the engineering
// words it must leave alone. Also what the app says before something leaves it
// without Declutter. The page's own code, with made-up chats.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Cloud, Device, importChat } from './helpers/device.mjs';

const local = () => new Device(new Cloud()).local();
const head = (i) => `18/12/2026, 9:${10 + i} pm - `;
const chat = (...l) => l.map((x, i) => head(i) + (Array.isArray(x) ? x.join(': ') : x)).join('\n');
const made = async (name, ...l) => { const d = await local(), it = importChat(d, name, chat(...l), []); it.newClient = name; d.P.fileItem(it, true); return d; };
const said = (d, src) => d.P.aiExport(src).structure.split('\n').filter((x) => /said: /.test(x)).map((x) => x.replace(/^.*said: "|"$/g, ''));
const clean = async (...texts) => said(await made('Board group', ...texts.map((t) => ['Omar Siddiqui', t]), ['Me', 'ok'])).slice(0, -1);

test('an @mention comes out whole, also a name in small letters, and then everywhere', async () => {
  const d = await made('Board group', ['Omar Siddiqui', 'ask @\u2068zubi drawing guy\u2069 first'], ['Me', 'Zubi has the file'], ['Omar Siddiqui', '@\u2068+92 300 1234567\u2069 too'], ['Omar Siddiqui', '@Tahmina Barlas can check']);
  assert.deepEqual(said(d), ['ask @[name] first', '[name] has the file', '@[phone] too', '@[name] can check']);
  // the marks are gone from the text, and the name is kept with the message
  const m = [...Object.values(d.S.store)[0].msgs.values()]; assert.equal(m[0].text, 'ask @zubi drawing guy first'); assert.deepEqual(m[0].names, ['zubi drawing guy']);
  assert.match(d.P.aiExport().structure, /Replaced details look like \[my name\], \[name\]/);
});

test('an @ in front of a value or a package is not a person', async () => assert.deepEqual(await clean('500mA @ 5V, @3.3V, 1A @max load', 'npm i @acme/driver', '@everyone check it'), ['500mA @ 5V, @3.3V, 1A @max load', 'npm i @acme/driver', '@everyone check it']));

test('greetings, titles, signatures and "bhai"', async () => {
  assert.deepEqual(await clean('Hi Tamsin, files attached', 'Dear Mr. Okonkwo please see', 'Thanks Wajeeha', 'Good morning Brisa!', 'Junaidi bhai kal aana', 'Ok bhai', 'Zubaida g kab tak?', 'See below\nRegards,\nPriyanka Desh', 'My name is Corwin'),
    ['Hi [name], files attached', 'Dear Mr. [name] please see', 'Thanks [name]', 'Good morning [name]!', '[name] bhai kal aana', 'Ok bhai', '[name] g kab tak?', 'See below / Regards, / [name]', 'My name is [name]']);
  const same = ['Hi Can you send it', 'Hello Team', 'Dear Sir, please check', 'HI, I have a board', 'Hi, Yes, sure', 'Thanks God', 'Thanks Claude', 'Good Morning', 'Yes g', '5 g acceleration']; assert.deepEqual(await clean(...same), same);
});

test('common first names come out anywhere, with the surname', async () => {
  assert.deepEqual(await clean('I gave it to Bilal Qureshi yesterday', "Usman's board works", 'Contact Hamza Please call'), ['I gave it to [name] yesterday', "[name]'s board works", 'Contact [name] Please call']);
});

test('engineering words, parts and places stay', async () => {
  const same = ['The Raspberry Pi drives a Waveshare panel', 'Use the Allen key and a Henry of inductance', 'Mark the jack and send the Rev B', 'Route the RS485 and RS-232, the RS7 module goes on J12', 'Will the Molex fit? May be', 'Altium and KiCad files, Bosch IMU'];
  assert.deepEqual(await clean(...same), same);
});

test('who made the group and who was added come out, though WhatsApp said it and not they', async () => {
  const d = await made('Board group', 'Tamsin Vale created group "Board group"', 'Omar Siddiqui added Corwin Ash and you', 'You joined using a link', 'Messages and calls are end-to-end encrypted. Only people in this chat can read them.', ['Omar Siddiqui', 'Corwin will test it, tamsin knows'], ['Me', 'ok']);
  assert.deepEqual(said(d), ['[name] will test it, [name] knows', 'ok']);
});

test('people and companies of the other chats come out here too', async () => {
  const d = await made('Acme Robotics', ['Zubaida Khel', 'hello'], ['Me', 'hi']); const it = importChat(d, 'Pump group', chat(['Omar Siddiqui', 'Zubaida from Acme Robotics asked the same'], ['Me', 'ok']), []); it.newClient = 'Pump group'; d.P.fileItem(it, true);
  assert.equal(said(d, d.P.vaultSrc().filter((c) => c.name === 'Pump group'))[0], '[name] from [company] asked the same');
});

test('20K is a price or a resistor, by what stands around it', async () => {
  assert.deepEqual(await clean('20K', '30K 4 days', 'my budget is 15k', '15-20K final', '2.5 lakh', '15,000/- only', 'advance 5000', 'cost is 12,500 for two', 'EUR 300 or 40 bucks', 'Rs 500 or PKR 20,000', '8 hazar'),
    ['[amount]', '[amount] 4 days', 'my budget is [amount]', '[amount] final', '[amount]', '[amount] only', 'advance [amount]', 'cost is [amount] for two', '[amount] or [amount]', '[amount] or [amount]', '[amount]']);
  const same = ['use a 20K resistor', 'R5 is 10k', '4.7K pull-up on SDA', '100 kHz and 10k samples', 'cost of 500 pcs', 'price for 2027', 'payment 50%', 'CAD 2024 file', '12 bit SAR ADC']; assert.deepEqual(await clean(...same), same);
  const d = await made('Board group', ['Omar Siddiqui', '20K'], ['Me', 'ok']); d.P.getSET().dc.amounts = false; assert.equal(said(d)[0], '20K');
});

test('what only may be a name is offered, taken out on a tap, and remembered', async () => {
  const cloud = new Cloud(), d = await new Device(cloud).local(), { P } = d, it = importChat(d, 'Board group', chat(['Omar Siddiqui', 'hello corwin, how are you'], ['Me', 'bilal ne kaha. hello team, hi again'], ['Omar Siddiqui', 'Brisa said ok. Tell Zorblax about it']), []); it.newClient = 'Board group'; P.fileItem(it, true); await d.signUp('sam');
  assert.deepEqual(P.aiExport().may.sort(), ['Brisa', 'Zorblax', 'bilal', 'corwin']);
  P.getSET().dc.names.push('corwin', 'Zorblax'); P.getSET().dc.keep.push('name|brisa'); assert.deepEqual(P.aiExport().may, ['bilal']); assert.equal(said(d)[0], 'hello [name], how are you'); assert.match(said(d)[2], /^Brisa said ok\. Tell \[name\] about it$/);
  await d.go(); const b = new Device(cloud, { ip: '2.2.2.2' }); await b.signIn('sam'); await b.go(); assert.deepEqual([...b.P.getSET().dc.names].sort(), ['Zorblax', 'corwin']); assert.equal(said(b)[0], 'hello [name], how are you');
});

test('mentioned names reach the other device with their message', async () => {
  const cloud = new Cloud(), a = await new Device(cloud).local(), it = importChat(a, 'Board group', chat(['Omar Siddiqui', '@\u2068zubi drawing guy\u2069 see this'], ['Me', 'ok']), []); await a.signUp('sam'); await a.go();
  const b = new Device(cloud, { ip: '2.2.2.2' }); await b.signIn('sam'); await b.go(); assert.deepEqual(b.S.inbox[0].p.msgs[0].names, ['zubi drawing guy']);
  it.newClient = 'Board group'; a.P.fileItem(it, true); await a.go(); await b.go(); assert.equal(said(b)[0], '@[name] see this');
});

test('a kept name stays, and the note says so', async () => {
  const d = await made('Board group', ['Omar Siddiqui', 'Hi Tamsin, hello'], ['Me', 'ok']); assert.equal(d.P.aiExport().stats.kept, 0); d.P.getSET().dc.keep.push('name|tamsin'); assert.equal(said(d)[0], 'Hi Tamsin, hello'); assert.equal(d.P.aiExport().stats.kept, 1);
});

test('a sender called "You" is the user, without being asked', async () => {
  const d = await local(), it = importChat(d, 'Board group', chat(['Omar Siddiqui', 'Hello'], ['You', 'Hi']), []); assert.deepEqual(it.me, ['You']); it.newClient = 'Board group'; d.P.fileItem(it, true);
  assert.match(d.P.aiExport().structure, /I said: "Hi"/); assert.deepEqual(d.P.setNames(), []);
  // where someone else is really called that, one tap puts it right for this chat
  const jt = importChat(d, 'You Li', chat(['You', 'Hello'], ['Me', 'Hi']), []), h = { id: jt.id, label: jt.name, chats: [jt.name], people: jt.p.people, me: jt.me, set: (v) => { jt.me = v; } }; if (jt.me.includes('You')) d.P.tapMe(h, 'You'); assert.deepEqual(jt.me, ['Me']);
});

test('before the vault or a note leaves as it is, the app knows what is in it', async () => {
  const d = await made('Acme Robotics', ['Omar Siddiqui', 'Call 0300 1234567 or omar@example.com, budget 20K'], ['Me', 'ok']), { P } = d;
  assert.deepEqual(P.leaveHas(), ['2 names of people and companies', '1 phone number', '1 email address', '1 money amount']);
  const f = P.vaultFiles(); assert.deepEqual(P.leaveHas(f.find((x) => /chat\.md$/.test(x.path)).text)[0], '2 names of people and companies'); assert.deepEqual(P.leaveHas('# Notes\n\nOrder the parts'), []);
});
