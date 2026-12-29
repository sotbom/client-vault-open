// Client Vault: adding a phone by pointing it at the other screen.
//
// The QR code holds what a person would type: the storage address and the
// one-time code, nothing more. It is drawn and read on the device. The code
// works once and for ten minutes, like the typed one, because it is the same.
(function (g) {
  'use strict';
  const HEAD = 'CLIENTVAULT', V = '1', here = g.document?.currentScript?.src;

  // Capital letters, digits and a few signs only: a QR code packs those tighter,
  // so its squares stay big and an ordinary phone camera reads them easily.
  const text = (address, code) => [HEAD, V, address, g.CVCore.cleanCode(code)].join(':').toUpperCase();
  // What a scanned text is: { address, code }, 'newer' when it comes from a later
  // version of the app, or null for any other QR code.
  function read(s) {
    const p = String(s || '').trim().split(':'); if (p[0].toUpperCase() !== HEAD) return null;
    if (p[1] !== V) return 'newer';
    const address = g.CVOwn.cleanAddress(p[2]), code = g.CVCore.cleanCode(p[3]);
    return p.length === 4 && address && code ? { address, code } : null;
  }

  let lib; const load = (f) => new Promise((ok, no) => { const s = document.createElement('script'); s.src = new URL(f, here); s.onload = ok; s.onerror = () => no(new Error(f + ' did not load')); document.head.append(s); });
  // The picture. Always dark on white, with the white edge that readers need.
  async function draw(t) {
    if (!g.qrcode) await (lib ||= load('qr-draw.js').finally(() => { lib = null; }));
    const q = g.qrcode(0, 'M'); q.addData(t, 'Alphanumeric'); q.make();
    const n = q.getModuleCount(), edge = 4; let d = '';
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (q.isDark(y, x)) { let w = 1; while (x + w < n && q.isDark(y, x + w)) w++; d += `M${x + edge} ${y + edge}h${w}v1h-${w}z`; x += w; }
    return `<svg class="qr" viewBox="0 0 ${n + 2 * edge} ${n + 2 * edge}" shape-rendering="crispEdges" role="img" aria-label="QR code to add a phone"><path fill="#fff" d="M0 0h${n + 2 * edge}v${n + 2 * edge}H0z"/><path fill="#000" d="${d}"/></svg>`;
  }

  // Shows the back camera in `video` and calls found(text) for each QR code in
  // the middle of the picture, which is the part the person sees. Pictures are
  // read in a worker and thrown away at once.
  const SIDE = 600;
  async function watch(video, found) {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } } });
    let on = true, idle = false, timer = 0, w;
    const stop = () => { on = false; clearTimeout(timer); w?.terminate(); for (const t of stream.getTracks()) t.stop(); if (video.srcObject === stream) video.srcObject = null; };
    try {
      video.srcObject = stream; await video.play();
      const [track] = stream.getVideoTracks(); if (track.getCapabilities?.().focusMode?.includes('continuous')) track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {});
      w = new Worker(new URL('scan-worker.js', here)); await new Promise((ok, no) => { w.onmessage = ok; w.onerror = (e) => { e.preventDefault(); no(new Error('no worker')); }; });
    } catch (e) { stop(); throw e; }
    const c = document.createElement('canvas'), x = c.getContext('2d', { willReadFrequently: true });
    const look = () => {
      if (!on || idle) return; const a = video.videoWidth, b = video.videoHeight, s = Math.min(a, b);
      if (!s || video.readyState < 2) { timer = setTimeout(look, 100); return; }
      c.width = c.height = Math.min(SIDE, s); x.drawImage(video, (a - s) / 2, (b - s) / 2, s, s, 0, 0, c.width, c.width);
      const p = x.getImageData(0, 0, c.width, c.width).data; w.postMessage({ data: p.buffer, side: c.width }, [p.buffer]);
    };
    w.onmessage = (e) => { if (!on || idle) return; if (e.data.text) found(e.data.text); timer = setTimeout(look, 60); };
    w.onerror = (e) => { e.preventDefault(); if (on) timer = setTimeout(look, 300); };
    look();
    return { stop, hold() { idle = true; clearTimeout(timer); video.pause(); }, go() { if (!on || !idle) return; idle = false; video.play().catch(() => {}); look(); } };
  }
  g.CVScan = { text, read, draw, watch };
})(globalThis);
