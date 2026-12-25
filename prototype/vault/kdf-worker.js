importScripts('sodium-core.js', 'sodium.js');
sodium.ready.then(() => {
  onmessage = (e) => { const a = e.data; try { postMessage({ key: sodium.crypto_pwhash(32, a.pw, a.salt, a.ops, a.mem, sodium.crypto_pwhash_ALG_ARGON2ID13) }); } catch (x) { postMessage({ error: String(x && x.message || x) }); } };
  postMessage({ up: 1 });
}, (x) => postMessage({ error: String(x) }));
