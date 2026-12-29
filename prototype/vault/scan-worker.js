// Looks for a QR code in one camera picture, away from the page so that the
// screen keeps moving (see scan.js).
importScripts('qr-read.js');
onmessage = (e) => { const { data, side } = e.data, r = jsQR(new Uint8ClampedArray(data), side, side, { inversionAttempts: 'dontInvert' }); postMessage({ text: r ? r.data : '' }); };
postMessage({ up: true });
