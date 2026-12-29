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
  // Handing a finished file on. A phone has its own way to share (SharePlugin.kt);
  // a computer shows the file in its folder and opens the site to drop it on.
  var phone = /Android/i.test(navigator.userAgent), PIECE = 1500000;
  // The file goes to the phone's side in pieces, and stays there until the next one.
  async function hand(name, data, step) {
    for (var i = 0; i === 0 || i < data.size; i += PIECE) {
      await T.core.invoke('share_put', { piece: { name: name, first: i === 0, data: b64(new Uint8Array(await data.slice(i, i + PIECE).arrayBuffer())) } });
      if (step) step('ready', Math.min(1, (i + PIECE) / (data.size || 1)));
    }
  }
  if (T.core && phone) window.CVShare = {
    apps: function () { return T.core.invoke('share_apps').then(function (r) { return (r && r.apps) || {}; }); },
    send: async function (o) {
      var type = (o.data.type || 'application/zip').split(';')[0]; if (type === 'text/markdown') type = 'text/plain';
      await hand(o.name, o.data);
      await T.core.invoke('share_send', { piece: { name: o.name, type: type, to: o.to || '' } });
    },
    // words instead of a file: they land in the other app's own text box
    text: function (t, to) { return T.core.invoke('share_send', { piece: { text: t, type: 'text/plain', to: to || '' } }); }
  };
  // On Windows: the icons of the apps that are installed here, by the names in
  // the Start menu. { WhatsApp: { src: 'data:…', tile: '#fff' } }. tile: what
  // to put behind an icon that is see-through and would vanish on some colours.
  if (T.core && !phone) window.CVIcons = async function (names) {
    var got = await T.core.invoke('app_icons', { names: names }), out = {};
    for (var n in got) {
      var u = Uint8ClampedArray.from(atob(got[n]), function (c) { return c.charCodeAt(0); }), side = Math.sqrt(u.length / 4), c = document.createElement('canvas'), full = 0, light = 0;
      for (var i = 0; i < u.length; i += 4) if (u[i + 3] > 200) { full++; light += .2126 * u[i] + .7152 * u[i + 1] + .0722 * u[i + 2]; }
      c.width = c.height = side; c.getContext('2d').putImageData(new ImageData(u, side, side), 0, 0); light /= full || 1;
      out[n] = { src: c.toDataURL('image/png'), tile: full > side * side * .72 ? '' : light < 90 ? '#fff' : light > 215 ? '#17211d' : '' };
    }
    return out;
  };
  if (T.opener && !phone) window.CVOpen = async function (path, url) {
    if (path) await T.opener.revealItemInDir(path).catch(function () {});
    await T.opener.openUrl(url);
  };
  if (T.clipboardManager) window.CVClip = {
    read: function () { return T.clipboardManager.readText(); },
    write: function (t) { return T.clipboardManager.writeText(t); },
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
        var filename = opts.filename, data = opts.data instanceof Blob ? opts.data : new Blob([opts.data]), step = opts.step || function () {};
        // Android makes an empty file as soon as a place is picked. So on a phone
        // everything is ready before that, the phone's side writes it in one go,
        // and it counts as saved only when all of it is there.
        var held = 'save.tmp'; if (phone) await hand(held, data, step);
        step('pick', 0);
        var ext = (filename.split('.').pop() || '').toLowerCase();
        var path = await T.dialog.save({
          defaultPath: filename,
          filters: ext ? [{ name: ext.toUpperCase() + ' file', extensions: [ext] }] : undefined
        });
        if (!path) { if (phone) await hand(held, new Blob([])).catch(function () {}); throw fail('declined', 'Save cancelled'); }
        step('write', 0);
        if (!phone) { await T.fs.writeFile(path, new Uint8Array(await data.arrayBuffer())); return path; }
        var r = null; try { r = await T.core.invoke('share_save', { piece: { name: held, to: path } }); } catch (e) { throw fail('unfinished', String(e)); }
        if (!r || r.size !== data.size) throw fail('unfinished', 'wrong size');
        return path;
      }
    });
  };
})();
