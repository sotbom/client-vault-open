// Client Vault: the locks.
//
// password --Argon2id (slow, salted)--> master --HKDF--> sign-in proof   (goes to the service, which keeps only a hash)
//                                              \-HKDF--> wrapping key    (stays here, locks the vault key)
// recovery key ------------------------HKDF--> the same two, from 160 random bits
// vault key (32 random bytes) ---------HKDF--> one key each for changes, files and file ids
//
// Everything that leaves the device is AES-256-GCM with a fresh random nonce,
// and is tied to its owner, its kind and its place, so the service can't swap
// one piece for another without it failing to open. Changing the password only
// locks the vault key again; nothing else is re-encrypted.
//
// AES, HKDF, HMAC and SHA come from the platform (Web Crypto). Argon2id comes
// from libsodium (kdf.js). Nothing here is home-made cryptography.
(function (g) {
  'use strict';
  const subtle = g.crypto.subtle, te = new TextEncoder(), td = new TextDecoder();
  const KDF = { alg: 'argon2id13', ops: 3, mem: 65536 };      // memory in KB: 64 MB, three passes
  const PIN_KDF = { alg: 'argon2id13', ops: 2, mem: 65536 };
  const PART = 4 * 1024 * 1024;
  const fail = (code, msg) => Object.assign(new Error(msg || code), { code });

  const random = (n) => g.crypto.getRandomValues(new Uint8Array(n));
  function b64u(u8) { let s = ''; for (let i = 0; i < u8.length; i += 32768) s += String.fromCharCode.apply(null, u8.subarray(i, i + 32768)); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
  function unb64u(s) { const b = atob(String(s).replace(/-/g, '+').replace(/_/g, '/')), u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u; }
  const join = (...a) => { const u = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let p = 0; for (const x of a) { u.set(x, p); p += x.length; } return u; };

  function normLogin(v) {
    const s = String(v ?? '').normalize('NFKC').trim().toLowerCase();
    if (s.includes('@') ? s.length <= 254 && /^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/.test(s) : /^[a-z0-9][a-z0-9._-]{2,31}$/.test(s)) return s;
    return '';
  }
  // Long beats complicated: ten characters or more, and not one of the obvious ones.
  function passwordProblem(p, login) {
    const s = String(p || '').normalize('NFKC'), low = s.toLowerCase(), name = String(login || '').toLowerCase().split('@')[0];
    if ([...s].length < 10) return 'Use at least 10 characters. A few words in a row work well.';
    if (new Set(low).size < 5) return 'That repeats the same few characters. Try a few words in a row.';
    if (name.length > 2 && low.replace(name, '').length < 6) return 'That is mostly your username. Pick something else.';
    if (/^(?:0?1234567890?|1234567890\d*|qwertyuiop.*|password\d*.?|passwort\d*|iloveyou\d*|clientvault\d*.?|client vault\d*)$/.test(low)) return 'That one is easy to guess. Try a few words in a row.';
    return '';
  }

  /* ---------- keys ---------- */
  async function hkdf(secret, info, usage) {
    const k = await subtle.importKey('raw', secret, 'HKDF', false, ['deriveKey', 'deriveBits']);
    const p = { name: 'HKDF', hash: 'SHA-256', salt: te.encode('client-vault/v1'), info: te.encode(info) };
    if (usage === 'bits') return new Uint8Array(await subtle.deriveBits(p, k, 256));
    if (usage === 'mac') return subtle.deriveKey(p, k, { name: 'HMAC', hash: 'SHA-256', length: 256 }, false, ['sign']);
    return subtle.deriveKey(p, k, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }
  async function seal(key, aad, bytes) {
    const iv = random(12);
    return join(iv, new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: te.encode(aad) }, key, bytes)));
  }
  async function open(key, aad, box) {
    const u = box instanceof Uint8Array ? box : new Uint8Array(box);
    if (u.length < 28) throw fail('tampered', 'Too short to be genuine');
    try { return new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv: u.subarray(0, 12), additionalData: te.encode(aad) }, key, u.subarray(12))); }
    catch (e) { throw fail('tampered', 'Could not be opened: wrong key, or it was changed'); }
  }
  // The service sends the settings for stretching the password. Refuse weak
  // ones, or a hostile service could ask for a proof that is cheap to guess.
  function checkKdf(k) {
    const whole = (n, lo, hi) => Number.isInteger(n) && n >= lo && n <= hi;
    if (!k || k.alg !== KDF.alg || !whole(k.ops, KDF.ops, 20) || !whole(k.mem, KDF.mem, 1048576)) throw fail('weak_kdf', 'The service asked for weak password protection');
    return { alg: k.alg, ops: k.ops, mem: k.mem };
  }

  async function fromPassword(argon2id, password, salt, kdf) {
    const master = await argon2id(te.encode(String(password).normalize('NFKC')), unb64u(salt), kdf.ops, kdf.mem);
    const r = { proof: b64u(await hkdf(master, 'password/proof', 'bits')), wrapKey: await hkdf(master, 'password/wrap') };
    master.fill(0); return r;
  }
  const ALPHA = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  function newRecoveryKey() { const r = random(32); let s = ''; for (const x of r) s += ALPHA[x & 31]; return s.match(/.{4}/g).join('-'); }
  function cleanRecovery(s) { const c = String(s || '').toUpperCase().replace(/[^0-9A-Z]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1'); return c.length === 32 && [...c].every((x) => ALPHA.includes(x)) ? c : ''; }
  async function fromRecovery(key) {
    const c = cleanRecovery(key); if (!c) throw fail('bad_recovery', 'A recovery key has 32 letters and numbers');
    const raw = te.encode(c);
    return { proof: b64u(await hkdf(raw, 'recovery/proof', 'bits')), wrapKey: await hkdf(raw, 'recovery/wrap') };
  }
  // A one-time code for another device: 100 random bits, short enough to type.
  function newCode() { let s = ''; for (const x of random(20)) s += ALPHA[x & 31]; return s.match(/.{4}/g).join('-'); }
  function cleanCode(s) { const c = String(s || '').toUpperCase().replace(/[^0-9A-Z]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1'); return c.length === 20 && [...c].every((x) => ALPHA.includes(x)) ? c : ''; }
  async function fromCode(code) {
    const c = cleanCode(code); if (!c) throw fail('bad_code', 'A code has 20 letters and numbers');
    const raw = te.encode(c); return { proof: b64u(await hkdf(raw, 'code/proof', 'bits')), wrapKey: await hkdf(raw, 'code/wrap') };
  }
  const wrapVault = async (wrapKey, uid, how, vk) => b64u(await seal(wrapKey, `vault-key|${how}|${uid}`, vk));
  const unwrapVault = (wrapKey, uid, how, box) => open(wrapKey, `vault-key|${how}|${uid}`, unb64u(box));

  /* ---------- PIN: only ever used on this device ---------- */
  const pinKey = async (argon2id, pin, salt) => hkdf(await argon2id(te.encode('pin:' + pin), unb64u(salt), PIN_KDF.ops, PIN_KDF.mem), 'pin/wrap');
  const pinProblem = (p) => !/^\d{6,12}$/.test(p) ? 'Use 6 to 12 digits.' : new Set(p).size < 3 || '01234567890123456789'.includes(p) || '98765432109876543210'.includes(p) ? 'That PIN is easy to guess. Mix the digits up a little.' : '';

  /* ---------- squeezing text ---------- */
  async function pipe(bytes, stream) { return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer()); }
  const pack = async (obj) => pipe(te.encode(JSON.stringify(obj)), new CompressionStream('deflate-raw'));
  const unpack = async (u8) => JSON.parse(td.decode(await pipe(u8, new DecompressionStream('deflate-raw'))));

  /* ---------- the open vault: locks and unlocks its own data ---------- */
  async function openVault(uid, vk) {
    const [chg, file, ids, local] = await Promise.all([hkdf(vk, 'vault/changes'), hkdf(vk, 'vault/files'), hkdf(vk, 'vault/file-ids', 'mac'), hkdf(vk, 'vault/device')]);
    return {
      uid,
      async sealChange(id, obj) { return b64u(await seal(chg, `change|${uid}|${id}`, await pack(obj))); },
      async openChange(id, body) { return unpack(await open(chg, `change|${uid}|${id}`, unb64u(body))); },
      async sealLocal(name, obj) { return seal(local, `local|${uid}|${name}`, await pack(obj)); },
      async openLocal(name, box) { return unpack(await open(local, `local|${uid}|${name}`, box)); },
      async fileId(hash) { return b64u(new Uint8Array(await subtle.sign('HMAC', ids, te.encode(hash)))); },
      async sealPart(bid, i, n, bytes) { return seal(file, `file|${uid}|${bid}|${i}|${n}`, bytes); },
      async openPart(bid, i, n, box) { return open(file, `file|${uid}|${bid}|${i}|${n}`, box); },
    };
  }
  const contentHash = async (buf) => b64u(new Uint8Array(await subtle.digest('SHA-256', buf)));

  g.CVCore = { KDF, PIN_KDF, PART, fail, random, b64u, unb64u, normLogin, passwordProblem, checkKdf, fromPassword, newRecoveryKey, cleanRecovery, fromRecovery, newCode, cleanCode, fromCode, wrapVault, unwrapVault, pinKey, pinProblem, seal, open, openVault, contentHash, newId: (n = 16) => b64u(random(n)) };
})(globalThis);
