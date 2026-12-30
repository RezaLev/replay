import http from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, readdir, stat, appendFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanGuide, guideImageType } from '../shared/guide.ts';
import { isAppium } from '../shared/recordingKind.ts';
import type { ProjectMeta, RunRecord } from './types.ts';

interface LookupHit {
  record: RunRecord;
  project: string;
  run: string;
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'recordings');
const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist');
const assetTypes: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webm': 'video/webm',
  '.mp4': 'video/mp4',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};
const port = Number(process.env.REPLAY_SHARE_PORT || 4179);
const secretKey = /password|authorization|token|cookie|secret|api[_-]?key/i;

function redact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, secretKey.test(key) ? '[disembunyikan]' : redact(item)]),
    );
  }
  if (typeof value === 'string') {
    const text = value.replace(/(bearer\s+)[A-Za-z0-9._~+/-]+/gi, '$1[disembunyikan]');
    try {
      const u = new URL(text);
      for (const key of u.searchParams.keys()) if (secretKey.test(key)) u.searchParams.set(key, '[disembunyikan]');
      return u.toString();
    } catch {
      return text;
    }
  }
  return value;
}

const headers: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; media-src 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'",
};
const accessLog = path.join(root, '.share-access.log');
const lookupCache = new Map<string, { at: number; found: LookupHit | null }>();

async function lookup(token: string): Promise<LookupHit | null> {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const cached = lookupCache.get(token);
  if (cached && Date.now() - cached.at < 2000) return cached.found;
  const wanted = createHash('sha256').update(token).digest();
  let found: LookupHit | null = null;
  for (const project of await readdir(root).catch(() => [] as string[])) {
    if (!/^[a-f0-9]{16}$/.test(project)) continue;
    for (const run of await readdir(path.join(root, project)).catch(() => [] as string[])) {
      if (!/^[a-f0-9]{20}$/.test(run)) continue;
      try {
        const record = JSON.parse(await readFile(path.join(root, project, run, 'run.json'), 'utf8')) as RunRecord;
        const hash = record.share?.tokenHash;
        if (
          record.share?.visibility !== 'public' ||
          record.archivedAt ||
          (record.share.expiresAt && (!Number.isFinite(Date.parse(record.share.expiresAt)) || Date.parse(record.share.expiresAt) <= Date.now())) ||
          typeof hash !== 'string' ||
          !/^[a-f0-9]{64}$/.test(hash)
        ) {
          continue;
        }
        if (timingSafeEqual(wanted, Buffer.from(hash, 'hex'))) {
          found = { record, project, run };
          break;
        }
      } catch {}
    }
    if (found) break;
  }
  if (lookupCache.size > 500) lookupCache.clear();
  lookupCache.set(token, { at: Date.now(), found });
  return found;
}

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

http.createServer(async (req, res) => {
  for (const [key, value] of Object.entries(headers)) res.setHeader(key, value);
  const ip = req.socket.remoteAddress || 'unknown';
  const url = new URL(req.url || '/', 'http://localhost');
  const finish = () => {
    appendFile(accessLog, `${new Date().toISOString()} ${ip} ${req.method} ${url.pathname} ${res.statusCode}\n`).catch(() => {});
  };
  res.on('finish', finish);
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405).end();
    return;
  }
  if (limited(ip, url.pathname.startsWith('/api/shared/') ? 60 : 300)) {
    res.writeHead(429, { 'Retry-After': '60' });
    res.end('Terlalu banyak permintaan');
    return;
  }
  const asset = url.pathname.match(/^\/(assets\/[A-Za-z0-9_.-]+|icons\/[a-z0-9-]+\.svg|favicon\.(?:svg|ico))$/);
  if (asset) {
    try {
      const file = path.join(dist, asset[1]);
      const info = await stat(file);
      if (!info.isFile()) throw Error();
      res.setHeader('Content-Type', assetTypes[path.extname(file)] || 'application/octet-stream');
      res.setHeader('Content-Length', info.size);
      if (req.method === 'HEAD') res.end();
      else createReadStream(file).pipe(res);
    } catch {
      res.writeHead(404).end();
    }
    return;
  }
  const guideImg = url.pathname.match(/^\/guide\/([A-Za-z0-9_-]{43})\/(\d{3}\.(?:jpg|webp))$/);
  if (guideImg) {
    const foundImg = await lookup(guideImg[1]);
    if (!foundImg) {
      res.writeHead(404).end('Rekaman tidak tersedia');
      return;
    }
    try {
      const file = path.join(root, foundImg.project, foundImg.run, 'guide', guideImg[2]);
      const info = await stat(file);
      res.setHeader('Content-Type', guideImageType(guideImg[2]));
      res.setHeader('Content-Length', info.size);
      if (req.method === 'HEAD') res.end();
      else createReadStream(file).pipe(res);
    } catch {
      res.writeHead(404).end();
    }
    return;
  }
  const match = url.pathname.match(/^\/(s|api\/shared|video)\/([A-Za-z0-9_-]{43})$/);
  if (!match) {
    res.writeHead(404).end('Tidak ditemukan');
    return;
  }
  const found = await lookup(match[2]);
  if (!found) {
    res.writeHead(404).end('Rekaman tidak tersedia');
    return;
  }
  if (match[1] === 's') {
    const data = await readFile(path.join(dist, 'share.html'));
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(req.method === 'HEAD' ? undefined : data);
    return;
  }
  if (match[1] === 'api/shared') {
    const { record } = found;
    let projectName = '';
    try {
      const project = JSON.parse(await readFile(path.join(root, found.project, 'project.json'), 'utf8')) as ProjectMeta;
      projectName = project.name || '';
    } catch {}
    let guide = null;
    try {
      guide = cleanGuide(JSON.parse(await readFile(path.join(root, found.project, found.run, 'guide.json'), 'utf8')));
    } catch {}
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({
      title: record.title,
      projectName,
      reportTitle: record.reportTitle,
      status: record.status,
      startedAt: record.startedAt,
      events: redact(record.events || []),
      annotations: redact(record.annotations || {}),
      guideNotes: redact(record.guideNotes || {}),
      hasVideo: !!record.video,
      appium: isAppium(record),
      videoStart: record.videoStart || null,
      approximate: record.approximate,
      guide: guide ? redact(guide) : null,
    }));
    return;
  }
  const name = path.basename(found.record.video || '');
  if (!/^video\.(webm|mp4)$/.test(name)) {
    res.writeHead(404).end();
    return;
  }
  try {
    const file = path.join(root, found.project, found.run, name);
    const info = await stat(file);
    res.setHeader('Content-Type', name.endsWith('.webm') ? 'video/webm' : 'video/mp4');
    res.setHeader('Accept-Ranges', 'bytes');
    const range = req.headers.range;
    if (range) {
      const m = /^bytes=(\d+)-(\d*)$/.exec(range);
      if (!m) {
        res.writeHead(416).end();
        return;
      }
      const start = Number(m[1]);
      const end = m[2] ? Math.min(Number(m[2]), info.size - 1) : info.size - 1;
      if (start > end || start >= info.size) {
        res.writeHead(416).end();
        return;
      }
      res.writeHead(206, { 'Content-Range': `bytes ${start}-${end}/${info.size}`, 'Content-Length': end - start + 1 });
      if (req.method === 'HEAD') res.end();
      else createReadStream(file, { start, end }).pipe(res);
    } else {
      res.setHeader('Content-Length', info.size);
      if (req.method === 'HEAD') res.end();
      else createReadStream(file).pipe(res);
    }
  } catch {
    res.writeHead(404).end();
  }
}).listen(port, '127.0.0.1', () => console.log(`Replay share server listening on 127.0.0.1:${port}`));
