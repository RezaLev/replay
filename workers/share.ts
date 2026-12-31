import type { WorkerEnv } from './env.d.ts';
import { serveR2Object } from './lib/media.ts';
import { guideImageType } from '../shared/guide.ts';
import { exportReport, isFormat } from '../shared/report/format.ts';
import {
  guideKey,
  lookupPublicProject,
  lookupPublicRun,
  lookupPublicShare,
  publicRunMeta,
  publicProjectInfo,
  publicRunBody,
  reportData,
  videoObjectKey,
} from './lib/storage.ts';
import { unsubscribe, unsubscribeInfo } from './lib/notify.ts';
import { jsonResponse } from './lib/types.ts';

const SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self'; media-src 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'",
};

/** Public share routes. replay-app and the Node server hand these to this worker so one domain serves everything. */
export const SHARE_ROUTE_RE = /^\/(?:(?:s|api\/shared|video|unsubscribe|api\/unsubscribe)\/[A-Za-z0-9_-]{43}|guide\/[A-Za-z0-9_-]{43}\/\d{3}\.(?:jpg|webp)|(?:p|api\/public)\/[A-Za-z0-9_-]{43}(?:\/[A-Za-z0-9_.-]+)*\/?)$/;

const hits = new Map<string, { count: number; reset: number }>();
function limited(ip: string, limit: number): boolean {
  const now = Date.now();
  const key = `${ip}:${limit}`;
  let h = hits.get(key);
  if (!h || now > h.reset) {
    h = { count: 0, reset: now + 60000 };
    hits.set(key, h);
  }
  h.count++;
  if (hits.size > 10000) hits.clear();
  return h.count > limit;
}

function withSecurityHeaders(res: Response): Response {
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) headers.set(k, v);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

const NOT_FOUND = () => new Response('Tidak tersedia', { status: 404, headers: SECURITY_HEADERS });

async function serveSharedHtml(request: Request, env: WorkerEnv, page: string): Promise<Response> {
  if (!env.ASSETS) return new Response('Asset tidak tersedia', { status: 500, headers: SECURITY_HEADERS });
  let htmlRes = await env.ASSETS.fetch(new Request(new URL(page, request.url), { method: request.method }));
  // Asset configs with html_handling "auto-trailing-slash" (replay-app) redirect /share.html to /share.
  const moved = htmlRes.status >= 300 && htmlRes.status < 400 ? htmlRes.headers.get('Location') : null;
  if (moved) htmlRes = await env.ASSETS.fetch(new Request(new URL(moved, request.url), { method: request.method }));
  const headers = new Headers(htmlRes.headers);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) headers.set(k, v);
  headers.set('Content-Type', 'text/html; charset=utf-8');
  return new Response(request.method === 'HEAD' ? null : htmlRes.body, { status: htmlRes.status, headers });
}

/** Read-only viewer of a publicly shared folder: /p/<token>[/...] (page) and /api/public/<token>/... (data). */
async function servePublicProject(request: Request, env: WorkerEnv, url: URL, kind: string, token: string, rest: string): Promise<Response> {
  const project = await lookupPublicProject(env.DB, token);
  if (!project) return NOT_FOUND();

  if (kind === 'p') {
    if (!/^(?:\/[A-Za-z0-9_-]+)*\/?$/.test(rest)) return NOT_FOUND();
    return serveSharedHtml(request, env, '/public.html');
  }

  if (rest === '' || rest === '/') return jsonResponse(await publicProjectInfo(env.DB, project.projectId, project.projectName), 200, SECURITY_HEADERS);

  if (rest === '/report' || rest === '/export') {
    const data = await reportData(env.DB, project.projectId, null);
    if (rest === '/report') return jsonResponse(data, 200, SECURITY_HEADERS);
    const format = url.searchParams.get('format') || '';
    if (!isFormat(format)) return jsonResponse({ error: 'Format tidak didukung.' }, 400, SECURITY_HEADERS);
    const file = await exportReport(data, format);
    return new Response(request.method === 'HEAD' ? null : new Uint8Array(file.body), {
      headers: { ...SECURITY_HEADERS, 'Content-Type': file.contentType, 'Content-Disposition': `attachment; filename="${file.filename}"` },
    });
  }

  const run = rest.match(/^\/(runs|video)\/([a-f0-9]{20})$/) || rest.match(/^\/(guide)\/([a-f0-9]{20})\/(\d{3}\.(?:jpg|webp))$/);
  if (!run) return NOT_FOUND();
  if (run[1] === 'runs') {
    const found = await lookupPublicRun(env.DB, env.BUCKET, project.projectId, project.projectName, run[2]);
    return found ? jsonResponse(await publicRunBody(env.BUCKET, found), 200, SECURITY_HEADERS) : NOT_FOUND();
  }
  // media: D1 row check only, no run.json read from R2 per range request
  const meta = await publicRunMeta(env.DB, project.projectId, run[2]);
  if (!meta) return NOT_FOUND();
  if (run[1] === 'guide') {
    return serveR2Object(request, env.BUCKET, guideKey(project.projectId, run[2], run[3]), guideImageType(run[3]), SECURITY_HEADERS);
  }
  if (!meta.videoExt) return NOT_FOUND();
  return serveR2Object(
    request,
    env.BUCKET,
    meta.videoKey || videoObjectKey(project.projectId, run[2], meta.videoExt),
    meta.videoExt === 'mp4' ? 'video/mp4' : 'video/webm',
    SECURITY_HEADERS,
  );
}

/**
 * "Berhenti berlangganan" link in batch emails: /unsubscribe/<token> (page) and /api/unsubscribe/<token> (what it shows).
 * Only a POST to the page's own URL unsubscribes (its button, or a mail app's one-click List-Unsubscribe-Post):
 * mail scanners open links. No Origin check: the token is the only authority, there is no cookie to abuse.
 */
async function serveUnsubscribe(request: Request, env: WorkerEnv, kind: string, token: string): Promise<Response> {
  if (request.method === 'POST') {
    return (await unsubscribe(env, token)) ? jsonResponse({ ok: true }, 200, SECURITY_HEADERS) : NOT_FOUND();
  }
  if (kind === 'unsubscribe') return serveSharedHtml(request, env, '/unsubscribe.html');
  const info = await unsubscribeInfo(env, token);
  return info ? jsonResponse(info, 200, SECURITY_HEADERS) : NOT_FOUND();
}

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    const unsub = new URL(request.url).pathname.match(/^\/(unsubscribe|api\/unsubscribe)\/([A-Za-z0-9_-]{43})$/);
    if (request.method !== 'GET' && request.method !== 'HEAD' && !(request.method === 'POST' && unsub?.[1] === 'unsubscribe')) {
      return new Response(null, { status: 405, headers: SECURITY_HEADERS });
    }

    const url = new URL(request.url);
    const ip = request.headers.get('cf-connecting-ip') || request.headers.get('x-forwarded-for') || 'unknown';
    const isData = Boolean(unsub) || url.pathname.startsWith('/api/shared/') || (url.pathname.startsWith('/api/public/') && !/\/(video|guide)\//.test(url.pathname));
    if (limited(ip, isData ? 120 : 300)) {
      return new Response('Terlalu banyak permintaan', {
        status: 429,
        headers: { ...SECURITY_HEADERS, 'Retry-After': '60' },
      });
    }

    if (/^\/(?:assets\/[A-Za-z0-9_.-]+|icons\/[a-z0-9-]+\.svg|favicon\.(?:svg|ico))$/.test(url.pathname)) {
      if (!env.ASSETS) return new Response('Not found', { status: 404, headers: SECURITY_HEADERS });
      const assetRes = await env.ASSETS.fetch(request);
      return withSecurityHeaders(assetRes);
    }

    if (unsub) return serveUnsubscribe(request, env, unsub[1], unsub[2]);

    const publicMatch = url.pathname.match(/^\/(p|api\/public)\/([A-Za-z0-9_-]{43})(\/.*)?$/);
    if (publicMatch) return servePublicProject(request, env, url, publicMatch[1], publicMatch[2], publicMatch[3] || '');

    const guideImg = url.pathname.match(/^\/guide\/([A-Za-z0-9_-]{43})\/(\d{3}\.(?:jpg|webp))$/);
    if (guideImg) {
      const foundImg = await lookupPublicShare(env.DB, env.BUCKET, guideImg[1]);
      if (!foundImg) return new Response('Rekaman tidak tersedia', { status: 404, headers: SECURITY_HEADERS });
      return serveR2Object(request, env.BUCKET, guideKey(foundImg.projectId, foundImg.runId, guideImg[2]), guideImageType(guideImg[2]), SECURITY_HEADERS);
    }

    const match = url.pathname.match(/^\/(s|api\/shared|video)\/([A-Za-z0-9_-]{43})$/);
    if (!match) return new Response('Tidak ditemukan', { status: 404, headers: SECURITY_HEADERS });

    const found = await lookupPublicShare(env.DB, env.BUCKET, match[2]);
    if (!found) return new Response('Rekaman tidak tersedia', { status: 404, headers: SECURITY_HEADERS });

    const kind = match[1];
    if (kind === 's') {
      if (!env.ASSETS) return new Response('Asset tidak tersedia', { status: 500, headers: SECURITY_HEADERS });
      return serveSharedHtml(request, env, '/share.html');
    }

    if (kind === 'api/shared') {
      return jsonResponse(await publicRunBody(env.BUCKET, found), 200, SECURITY_HEADERS);
    }

    const videoExt = found.record.video?.endsWith('.mp4') ? 'mp4' : found.record.video?.endsWith('.webm') ? 'webm' : null;
    if (!videoExt) return new Response(null, { status: 404, headers: SECURITY_HEADERS });
    const key = found.videoKey || videoObjectKey(found.projectId, found.runId, videoExt);
    const contentType = videoExt === 'mp4' ? 'video/mp4' : 'video/webm';
    return serveR2Object(request, env.BUCKET, key, contentType, SECURITY_HEADERS);
  },
};
