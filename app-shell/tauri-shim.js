// Lets the prototype save files inside the Tauri app.
// The prototype asks for window.cvHost.use('downloads') and calls
// save({ filename, data: Blob }). Here that opens the system save dialog
// and writes the file with the fs plugin.
(function () {
  var T = window.__TAURI__;
  if (!T) return; // plain browser: the prototype behaves as before
  function fail(code, msg) { var e = new Error(msg || code); e.code = code; return e; }
  // The device's own key store (src-tauri/src/keys.rs), for a PIN or "only once".
  function b64(u) { var s = []; for (var i = 0; i < u.length; i += 24576) s.push(btoa(String.fromCharCode.apply(null, u.subarray(i, i + 24576)))); return s.join(''); }
  function bytes(s) { var b = atob(s), u = new Uint8Array(b.length); for (var i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u; }
  if (T.core) window.CVKeys = {
    available: function () { return T.core.invoke('key_available'); },
    seal: function (u) { return T.core.invoke('key_seal', { data: b64(u) }); },
    open: function (s) { return T.core.invoke('key_open', { data: s }).then(bytes); },
    forget: function () { return T.core.invoke('key_forget'); }
  };
  // The person's own Cloudflare account (src-tauri/src/cloud.rs), and the key
  // they copied there. The clipboard is only read when they tap the button.
  if (T.core) window.CVCloudSend = function (q) {
    return T.core.invoke('cloud_send', { ask: { method: q.method, url: q.url, key: q.key || '', type: q.type || '', body: q.body ? b64(q.body) : null } })
      .then(function (r) { return { status: r.status, body: bytes(r.body) }; }, function (e) { throw fail(String(e) === 'offline' ? 'offline' : 'cf_other'); });
  };
  if (T.clipboardManager) window.CVClip = {
    read: function () { return T.clipboardManager.readText(); },
    clear: function () { return T.clipboardManager.writeText(''); }
  };
  // Links in chats open in the browser. They must never replace the app's own
  // page, which holds the open vault.
  document.addEventListener('click', function (e) {
    var a = e.target && e.target.closest && e.target.closest('a[href]');
    if (!a || e.defaultPrevented) return;
    e.preventDefault();
    if (/^https?:$/.test(a.protocol) && a.host !== location.host && T.opener) T.opener.openUrl(a.href).catch(function () {});
  });
  window.cvHost = window.cvHost || {};
  window.cvHost.use = function (name) {
    if (name !== 'downloads') return Promise.resolve(null);
    if (!T.dialog || !T.fs) return Promise.resolve(null);
    return Promise.resolve({
      save: async function (opts) {
        var filename = opts.filename, data = opts.data;
        var ext = (filename.split('.').pop() || '').toLowerCase();
        var path = await T.dialog.save({
          defaultPath: filename,
          filters: ext ? [{ name: ext.toUpperCase() + ' file', extensions: [ext] }] : undefined
        });
        if (!path) throw fail('declined', 'Save cancelled');
        var bytes = data instanceof Blob ? new Uint8Array(await data.arrayBuffer())
          : typeof data === 'string' ? new TextEncoder().encode(data) : new Uint8Array(data);
        await T.fs.writeFile(path, bytes);
      }
    });
  };
})();
