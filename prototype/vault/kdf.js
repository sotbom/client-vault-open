// Client Vault: Argon2id from libsodium, the slow step that makes guessing a
// password expensive. It runs in a worker so the screen keeps moving; where a
// worker can't start, it runs here.
(function (g) {
  'use strict';
  const here = document.currentScript.src, SRC = ['sodium-core.js', 'sodium.js'];
  const viaPage = async (a) => {
    for (const f of SRC) if (!g[f === 'sodium.js' ? 'sodium' : 'libsodium']) await new Promise((ok, no) => { const s = document.createElement('script'); s.src = new URL(f, here); s.onload = ok; s.onerror = () => no(new Error('The encryption library did not load')); document.head.append(s); });
    await g.sodium.ready; await new Promise((r) => setTimeout(r, 60));
    return g.sodium.crypto_pwhash(32, a.pw, a.salt, a.ops, a.mem, g.sodium.crypto_pwhash_ALG_ARGON2ID13);
  };
  let broken = false;
  const viaWorker = (a) => new Promise((ok, no) => {
    const w = new Worker(new URL('kdf-worker.js', here)); let up = false;
    const end = (f, x) => { clearTimeout(t); w.terminate(); f(x); }, t = setTimeout(() => up || end(no, new Error('no worker')), 8000);
    w.onmessage = (e) => { if (e.data.up) { up = true; w.postMessage(a); } else if (e.data.key) end(ok, e.data.key); else end(no, new Error(e.data.error)); };
    w.onerror = (e) => { e.preventDefault(); end(no, new Error('no worker')); };
  });
  // mem is in KB
  g.CVKdf = async (pw, salt, ops, mem) => {
    const a = { pw, salt, ops, mem: mem * 1024 };
    if (!broken) try { return await viaWorker(a); } catch (e) { broken = true; }
    return viaPage(a);
  };
})(globalThis);
