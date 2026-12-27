// In-app updates.
// Every install asks the Cloudflare update service (window.CV_UPDATE_URL, set
// at build time in update-config.js) whether a newer version exists: when the
// app opens, every 6 hours, and when it comes back after 30 minutes away.
// A newer version takes over the screen: the app blurs, a coloured panel drops
// in with what's new, one "Update now" button and a quiet "Remind me later".
//  - Windows: Update now downloads, checks the signature, installs and restarts.
//  - Android: Update now opens the new APK, and Android asks to confirm.
// On the owner's devices, Account > Test versions can switch on test builds. It
// keeps a key in localStorage (cv.test) that is sent along with the check.
// With no update address (a build before Cloudflare is set up) nothing shows.
// window.cvShowUpdate(info) shows the screen with sample data, for testing.
(function () {
  var T = window.__TAURI__;
  var BASE = String(window.CV_UPDATE_URL || '').replace(/\/+$/, '');
  var android = /Android/i.test(navigator.userAgent);
  var platform = android ? 'android/aarch64' : 'windows/x86_64';
  // The key behind "Get test versions", or nothing.
  function testHeaders() { var k = ''; try { k = localStorage.getItem('cv.test') || ''; } catch (e) {} return k ? { 'x-cv-test': k } : {}; }
  var shownFor = null, lastCheck = 0, busy = false;

  var css = document.createElement('style');
  // One field of the app's neon green, in light and dark alike, so it reads as
  // a moment of its own. Sizes follow the golden-ratio steps in index.html.
  css.textContent = [
    '#cv-up{position:fixed;inset:0;z-index:99999;display:flex;align-items:center;justify-content:center;padding:1.3125rem;',
    'background:rgba(2,8,5,.5);-webkit-backdrop-filter:blur(21px);backdrop-filter:blur(21px);animation:cvUpFade .233s ease-out both}',
    '#cv-up .pn{position:relative;width:min(34rem,100%);max-height:100%;overflow:auto;border-radius:2.125rem;padding:3.4375rem 2.618rem 1.3125rem;color:#02140b;background:#00ec72;',
    'box-shadow:0 2.125rem 5.5rem rgba(0,0,0,.45);font:400 1rem/1.5 Geist,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;animation:cvUpDrop .754s var(--spring,cubic-bezier(.2,1.25,.35,1)) .055s both}',
    '#cv-up .lk{display:block;width:3.4375rem;overflow:visible;filter:drop-shadow(0 .11rem .14rem rgba(0,80,42,.5))}',
    '#cv-up .lk path{transform-origin:66px 46px;animation:cvUpLock .987s var(--spring,ease-out) .61s backwards}',
    '#cv-up h2{margin:1.3125rem 0 .3rem;font-weight:600;font-size:clamp(2.058rem,8vw,2.618rem);line-height:1.05;letter-spacing:-.04em}',
    '#cv-up .ver{opacity:.72}',
    '#cv-up ul{margin:2.125rem 0 0;padding:0;list-style:none;display:grid;gap:.8125rem}',
    '#cv-up li{position:relative;padding-left:1.618rem;font-weight:500;line-height:1.4}',
    '#cv-up li:before{content:"";position:absolute;left:.1rem;top:.5em;width:.5rem;height:.5rem;border-radius:50%;background:#02140b}',
    '#cv-up .go{display:block;width:100%;height:3.4375rem;margin-top:2.125rem;border:0;border-radius:1.3125rem;font:600 1.08rem Geist,system-ui,sans-serif;cursor:pointer;background:#02140b;color:#fff;transition:transform .233s cubic-bezier(.22,1,.36,1),background-color .233s}',
    '#cv-up .go:hover{background:#0b2a1b}#cv-up .go:active{transform:scale(.97)}#cv-up .go:disabled{opacity:.85;cursor:default}',
    '#cv-up .later{display:block;margin:.5rem auto 0;border:0;background:none;color:rgba(2,20,11,.68);font:500 .95rem Geist,system-ui,sans-serif;min-height:2.75rem;padding:0 1rem;cursor:pointer}',
    '#cv-up .later:hover{color:#02140b}',
    '#cv-up button:focus-visible{outline:2px solid #02140b;outline-offset:3px}',
    '#cv-up .msg{text-align:center;font-size:.88rem;min-height:1.3em}',
    '@supports (corner-shape: squircle){#cv-up .pn,#cv-up .go{corner-shape:squircle}#cv-up li:before{corner-shape:round}}',
    '@keyframes cvUpFade{from{opacity:0}}',
    '@keyframes cvUpDrop{from{transform:translateY(-110vh)}}',
    '@keyframes cvUpLock{from,38%{transform:translateY(-13px)}}',
    '@media (max-width:899px){#cv-up{padding:0}#cv-up .pn{width:100%;height:100%;border-radius:0;display:flex;flex-direction:column;padding:2.125rem 1.3125rem 1.3125rem}#cv-up .lk{margin-top:auto}#cv-up ul{margin-bottom:auto}#cv-up .go,#cv-up .lk{flex:none}}',
    '@media (prefers-reduced-motion:reduce){#cv-up,#cv-up .pn,#cv-up .lk path{animation:none}}'
  ].join('');
  document.head.appendChild(css);

  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function close() { var b = document.getElementById('cv-up'); if (b) b.remove(); }
  function say(t) { var m = document.querySelector('#cv-up .msg'); if (m) m.textContent = t; }

  // Release notes come from the merge commit: a title line, then "- " lines.
  function points(notes) {
    var lines = String(notes || '').split('\n').map(function (l) { return l.trim(); }).filter(Boolean);
    var list = lines.filter(function (l) { return /^[-*•]\s+/.test(l); }).map(function (l) { return l.replace(/^[-*•]\s+/, ''); });
    if (!list.length && lines[0]) list = [lines[0].replace(/\s*\(#\d+\)\s*$/, '')];
    return list.slice(0, 6);
  }

  function show(info, current) {
    close();
    var list = points(info.notes);
    var box = document.createElement('div');
    box.id = 'cv-up';
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
    box.setAttribute('aria-label', 'Update available');
    box.innerHTML = '<div class="pn"><svg class="lk" viewBox="0 0 89 111" aria-hidden="true"><path d="M23.27 57V30.59a21.23 21.23 0 0 1 42.46 0V57" fill="none" stroke="#fff" stroke-width="14.73"/><rect x="2.44" y="42.87" width="84.12" height="66.13" rx="17.68" fill="#fff"/><g fill="#00a656" stroke="#00a656" stroke-linejoin="round"><circle cx="44.5" cy="69.33" r="9.22" stroke="none"/><path d="M41.54 72.62 38.25 90.07H50.75L47.46 72.62Z" stroke-width="2.63"/></g></svg>' +
      '<h2>' + (info.test ? 'A test version is ready' : 'A new version is ready') + '</h2><div class="ver">Client Vault ' + esc(info.version) + '. You have ' + esc(current) + '.</div>' +
      (list.length ? '<ul aria-label="What\'s new">' + list.map(function (p) { return '<li>' + esc(p) + '</li>'; }).join('') + '</ul>' : '<ul></ul>') +
      '<button class="go" data-cv="update">Update now</button>' +
      '<button class="later" data-cv="later">Remind me later</button><div class="msg"></div></div>';
    box.addEventListener('click', function (e) {
      var act = e.target && e.target.getAttribute('data-cv');
      if (act === 'later' && !busy) close();
      else if (act === 'update') update(info, e.target);
    });
    document.body.appendChild(box);
    var go = box.querySelector('.go'); if (go) go.focus();
  }

  function openLink(url) {
    if (T && T.opener && T.opener.openUrl) return T.opener.openUrl(url);
    window.open(url, '_blank'); return Promise.resolve();
  }

  async function update(info, btn) {
    if (busy) return;
    if (android || !T || !T.updater) {
      try { await openLink(info.url); say('The download opened in your browser. Open the file when it finishes, and Android will ask to install it.'); }
      catch (e) { say('Could not open the download. Try again in a moment.'); }
      return;
    }
    busy = true; btn.disabled = true; btn.textContent = 'Checking…';
    try {
      var u = await T.updater.check({ headers: testHeaders() });
      if (!u) { btn.textContent = 'Already up to date'; busy = false; return; }
      var total = 0, got = 0;
      await u.downloadAndInstall(function (ev) {
        if (ev.event === 'Started') total = ev.data.contentLength || 0;
        else if (ev.event === 'Progress') { got += ev.data.chunkLength || 0; btn.textContent = total ? 'Downloading ' + Math.round(got * 100 / total) + '%' : 'Downloading…'; }
        else if (ev.event === 'Finished') btn.textContent = 'Installing…';
      });
      btn.textContent = 'Restarting…';
    } catch (e) {
      busy = false; btn.disabled = false; btn.textContent = 'Update now';
      say('The update could not be installed here. Opening the download instead.');
      openLink(info.url).catch(function () {});
    }
  }

  async function check() {
    lastCheck = Date.now();
    try {
      var current = await T.app.getVersion();
      var r = await fetch(BASE + '/updates/' + platform + '/' + encodeURIComponent(current), { cache: 'no-store', headers: testHeaders() });
      if (r.status !== 200) return;
      var info = await r.json();
      if (!info || !info.version || !info.url || info.version === shownFor) return;
      shownFor = info.version;
      show(info, current);
    } catch (e) { /* offline or service not reachable: try again later */ }
  }

  window.cvShowUpdate = function (info) { show(info || { version: '0.0.0', notes: 'Test\n- First point\n- Second point', url: '#' }, 'this version'); };
  if (!T || !BASE) return;
  window.cvCheckForUpdates = function () { shownFor = null; return check(); };
  setTimeout(check, 3000);
  setInterval(check, 6 * 60 * 60 * 1000);
  document.addEventListener('visibilitychange', function () { if (!document.hidden && Date.now() - lastCheck > 30 * 60 * 1000) check(); });
})();
