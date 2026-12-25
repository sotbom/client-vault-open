// Client Vault update service (Cloudflare Worker).
//
// GET /updates/<target>/<arch>/<current_version>
//   200 + {version, notes, pub_date, url, signature} when a newer version exists,
//   204 when the app is up to date. This is the format Tauri's updater expects
//   (Windows), and the Android update check reads the same answer.
//   Test builds are offered only with the owner's test key in an x-cv-test
//   header (accounts.js, POST /v1/owner/test). Everything else here answers
//   with released versions only.
// GET /latest         newest release for every platform (for people, not apps)
// GET /download/android, /download/windows
//                     redirect to the newest file: a fixed link to bookmark
//                     that works without a GitHub sign-in
// GET /files/<key>    the release file from R2
//
// /v1/...             accounts and encrypted sync, see accounts.js
//
// Release rows (D1) and files (R2) are written by the GitHub workflow.

import { accounts, wantsTests } from './accounts.js';

const PLATFORMS = new Set(['windows-x86_64', 'android-aarch64']);
const DOWNLOADS = { android: 'android-aarch64', windows: 'windows-x86_64' };

export function compareVersions(a, b) {
  const pa = String(a).split(/[.+-]/).map((n) => parseInt(n, 10) || 0);
  const pb = String(b).split(/[.+-]/).map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0) ? 1 : -1;
  }
  return 0;
}

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': '*',
};

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...CORS },
  });
}

// The newest build for a platform. Test builds count only when asked for.
async function latest(env, platform, tests = false) {
  return env.DB.prepare(
    "SELECT version, build, notes, pub_date, file_key, signature, channel FROM releases WHERE platform = ?1 AND (channel = 'release' OR ?2 = 1) ORDER BY build DESC LIMIT 1"
  ).bind(platform, tests ? 1 : 0).first();
}

function fileUrl(origin, key) {
  return origin + '/files/' + key.split('/').map(encodeURIComponent).join('/');
}

export default {
  async fetch(request, env) {
    if (new URL(request.url).pathname.startsWith('/v1/')) return accounts(request, env);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    if (request.method !== 'GET' && request.method !== 'HEAD') return json({ error: 'method not allowed' }, 405);

    const url = new URL(request.url);
    const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);

    if (parts[0] === 'updates' && parts.length === 4) {
      const [, target, arch, current] = parts;
      const platform = `${target}-${arch}`;
      if (!PLATFORMS.has(platform)) return new Response(null, { status: 204, headers: CORS });
      const row = await latest(env, platform, await wantsTests(env, request));
      if (!row || compareVersions(row.version, current) <= 0) return new Response(null, { status: 204, headers: CORS });
      return json({
        version: row.version,
        notes: row.notes,
        pub_date: row.pub_date,
        url: fileUrl(url.origin, row.file_key),
        signature: row.signature || '',
        ...(row.channel === 'test' ? { test: true } : {}),
      });
    }

    if (parts[0] === 'download' && parts.length === 2 && DOWNLOADS[parts[1]]) {
      const row = await latest(env, DOWNLOADS[parts[1]]);
      if (!row) return json({ error: 'no release yet' }, 404);
      return new Response(null, { status: 302, headers: { location: fileUrl(url.origin, row.file_key), 'cache-control': 'no-store', ...CORS } });
    }

    if (parts[0] === 'latest' && parts.length === 1) {
      const out = {};
      for (const p of PLATFORMS) {
        const row = await latest(env, p);
        if (row) out[p] = { version: row.version, build: row.build, pub_date: row.pub_date, notes: row.notes, url: fileUrl(url.origin, row.file_key) };
      }
      return json(out);
    }

    if (parts[0] === 'files' && parts.length > 1) {
      const key = parts.slice(1).join('/');
      if (!/^releases\/[A-Za-z0-9._-]+$/.test(key)) return json({ error: 'not found' }, 404);
      const obj = request.method === 'HEAD' ? await env.FILES.head(key) : await env.FILES.get(key);
      if (!obj) return json({ error: 'not found' }, 404);
      const name = key.split('/').pop();
      const type = name.endsWith('.apk') ? 'application/vnd.android.package-archive' : 'application/octet-stream';
      const headers = new Headers({
        'content-type': type,
        'content-disposition': `attachment; filename="${name}"`,
        'cache-control': 'public, max-age=31536000, immutable',
        etag: obj.httpEtag,
        ...CORS,
      });
      if (obj.size != null) headers.set('content-length', String(obj.size));
      return new Response(request.method === 'HEAD' ? null : obj.body, { headers });
    }

    if (parts.length === 0) return new Response('Client Vault update service\n', { headers: { 'content-type': 'text/plain', ...CORS } });
    return json({ error: 'not found' }, 404);
  },
};
