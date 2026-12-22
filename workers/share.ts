import type { WorkerEnv } from './env.d.ts';
import { serveR2Object } from './lib/media.ts';
import { guideImageType } from '../shared/guide.ts';
import { guideKey, lookupPublicShare, readGuide, videoObjectKey } from './lib/storage.ts';
import { jsonResponse, redactForShare } from './lib/types.ts';

const SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self'; media-src 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'",
};

/** Public share routes. replay-app and the Node server hand these to this worker so one domain serves everything. */
export const SHARE_ROUTE_RE = /^\/(?:(?:s|api\/shared|video)\/[A-Za-z0-9_-]{43}|guide\/[A-Za-z0-9_-]{43}\/\d{3}\.(?:jpg|webp))$/;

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

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response(null, { status: 405, headers: SECURITY_HEADERS });
    }

    const url = new URL(request.url);
    const ip = request.headers.get('cf-connecting-ip') || request.headers.get('x-forwarded-for') || 'unknown';
    if (limited(ip, url.pathname.startsWith('/api/shared/') ? 60 : 300)) {
      return new Response('Terlalu banyak permintaan', {
        status: 429,
        headers: { ...SECURITY_HEADERS, 'Retry-After': '60' },
      });
    }

    if (/^\/assets\/[A-Za-z0-9_.-]+$/.test(url.pathname)) {
      if (!env.ASSETS) return new Response('Not found', { status: 404, headers: SECURITY_HEADERS });
      const assetRes = await env.ASSETS.fetch(request);
      return withSecurityHeaders(assetRes);
    }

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
      let htmlRes = await env.ASSETS.fetch(new Request(new URL('/share.html', request.url), { method: request.method }));
      // Asset configs with html_handling "auto-trailing-slash" (replay-app) redirect /share.html to /share.
      const moved = htmlRes.status >= 300 && htmlRes.status < 400 ? htmlRes.headers.get('Location') : null;
      if (moved) htmlRes = await env.ASSETS.fetch(new Request(new URL(moved, request.url), { method: request.method }));
      const headers = new Headers(htmlRes.headers);
      for (const [k, v] of Object.entries(SECURITY_HEADERS)) headers.set(k, v);
      headers.set('Content-Type', 'text/html; charset=utf-8');
      return new Response(request.method === 'HEAD' ? null : htmlRes.body, { status: htmlRes.status, headers });
    }

    if (kind === 'api/shared') {
      const { record, projectName } = found;
      const guide = await readGuide(env.BUCKET, found.projectId, found.runId);
      return jsonResponse(
        {
          title: record.title,
          projectName,
          reportTitle: record.reportTitle,
          status: record.status,
          startedAt: record.startedAt,
          events: redactForShare(record.events || []),
          annotations: redactForShare(record.annotations || {}),
          guideNotes: redactForShare(record.guideNotes || {}),
          hasVideo: !!record.video,
          videoStart: record.videoStart || null,
          approximate: record.approximate,
          guide: guide ? redactForShare(guide) : null,
        },
        200,
        SECURITY_HEADERS,
      );
    }

    const videoExt = found.record.video?.endsWith('.mp4') ? 'mp4' : found.record.video?.endsWith('.webm') ? 'webm' : null;
    if (!videoExt) return new Response(null, { status: 404, headers: SECURITY_HEADERS });
    const key = found.videoKey || videoObjectKey(found.projectId, found.runId, videoExt);
    const contentType = videoExt === 'mp4' ? 'video/mp4' : 'video/webm';
    return serveR2Object(request, env.BUCKET, key, contentType, SECURITY_HEADERS);
  },
};
