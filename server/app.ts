import type { IncomingMessage, ServerResponse } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { Readable, pipeline } from 'node:stream';
import appWorker from '../workers/app.ts';
import shareWorker, { SHARE_ROUTE_RE } from '../workers/share.ts';
import type { Fetcher, WorkerEnv } from '../workers/env.d.ts';

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.webm': 'video/webm',
  '.mp4': 'video/mp4',
  '.woff2': 'font/woff2',
  '.zip': 'application/zip',
};


export function createStaticAssetFetcher(distDir: string): Fetcher {
  const root = path.resolve(distDir);

  async function tryReadFile(relPath: string): Promise<{ data: Buffer; filePath: string } | null> {
    const cleanRel = relPath.replace(/^\/+/, '');
    const resolved = path.resolve(root, cleanRel);
    if (resolved !== root && !resolved.startsWith(`${root}${path.sep}`)) return null;
    try {
      const info = await stat(resolved);
      if (!info.isFile()) return null;
      const data = await readFile(resolved);
      return { data, filePath: resolved };
    } catch {
      return null;
    }
  }

  return {
    async fetch(input: Request | string | URL, init?: RequestInit): Promise<Response> {
      const req = input instanceof Request ? input : new Request(input, init);
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        return new Response('Method not allowed', { status: 405 });
      }
      const pathname = decodeURIComponent(new URL(req.url).pathname);
      const targetPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');

      let hit = await tryReadFile(targetPath);
      if (!hit && !path.posix.extname(targetPath)) {
        hit = await tryReadFile(`${targetPath}.html`);
      }
      if (!hit && !path.posix.extname(targetPath)) {
        hit = await tryReadFile('index.html');
      }
      if (!hit) {
        return new Response('Not found', { status: 404 });
      }

      const ext = path.extname(hit.filePath).toLowerCase();
      const contentType = CONTENT_TYPES[ext] || 'application/octet-stream';
      const isImmutableAsset = pathname.startsWith('/assets/');
      const headers = new Headers({
        'Content-Type': contentType,
        'Content-Length': String(hit.data.byteLength),
        'Cache-Control': isImmutableAsset ? 'public, max-age=31536000, immutable' : 'public, max-age=0, must-revalidate',
      });

      return new Response(req.method === 'HEAD' ? null : new Uint8Array(hit.data), { status: 200, headers });
    },
  };
}

export interface NodeAppOptions {
  env: Omit<WorkerEnv, 'ASSETS'> & { ASSETS?: Fetcher };
  distDir: string;
}

export function createNodeAppHandler(options: NodeAppOptions): (request: Request) => Promise<Response> {
  const assets = options.env.ASSETS ?? createStaticAssetFetcher(options.distDir);

  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const pathname = url.pathname;

    if (pathname === '/healthz') {
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        return new Response('Method not allowed', { status: 405 });
      }
      try {
        await options.env.DB.prepare('SELECT 1 AS ok').first();
        return new Response(request.method === 'HEAD' ? null : JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Database check failed';
        return new Response(request.method === 'HEAD' ? null : JSON.stringify({ ok: false, error: message }), {
          status: 503,
          headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
        });
      }
    }

    const effectiveEnv: WorkerEnv = {
      ...options.env,
      ASSETS: assets,
      SHARE_PUBLIC_URL: options.env.SHARE_PUBLIC_URL || url.origin,
      // The fallback above comes from the Host header, which must never become an OAuth redirect URI: no public URL, no Timebox.
      TIMEBOX_TOKEN_KEY: options.env.SHARE_PUBLIC_URL ? options.env.TIMEBOX_TOKEN_KEY : undefined,
    };

    if (pathname === '/login.html' && (request.method === 'GET' || request.method === 'HEAD')) {
      return new Response(null, { status: 302, headers: { Location: '/login' } });
    }

    if (SHARE_ROUTE_RE.test(pathname)) {
      return shareWorker.fetch(request, effectiveEnv);
    }

    return appWorker.fetch(request, effectiveEnv);
  };
}

function firstHeaderValue(value: string | string[] | undefined): string {
  const raw = Array.isArray(value) ? value[0] : value;
  return (raw || '').split(',')[0].trim();
}

function parseCfVisitorScheme(header: string | string[] | undefined): 'https' | 'http' | '' {
  const raw = Array.isArray(header) ? header[0] : header;
  if (!raw) return '';
  try {
    const parsed = JSON.parse(raw) as { scheme?: unknown };
    if (parsed.scheme === 'https' || parsed.scheme === 'http') return parsed.scheme;
  } catch {
    // Abaikan header cf-visitor yang tidak valid
  }
  return '';
}

function parsePublicOrigin(publicUrl?: string): { proto: 'https' | 'http'; host: string } | null {
  if (!publicUrl) return null;
  try {
    const u = new URL(publicUrl);
    const proto = u.protocol === 'https:' ? 'https' : u.protocol === 'http:' ? 'http' : null;
    if (!proto || !u.host) return null;
    return { proto, host: u.host };
  } catch {
    return null;
  }
}

export function toWebRequest(req: IncomingMessage, publicUrl?: string): Request {
  const cfScheme = parseCfVisitorScheme(req.headers['cf-visitor']);
  const protoHeader = firstHeaderValue(req.headers['x-forwarded-proto']);
  const publicOrigin = parsePublicOrigin(publicUrl);
  const host =
    firstHeaderValue(req.headers['x-forwarded-host']) ||
    firstHeaderValue(req.headers.host) ||
    publicOrigin?.host ||
    '127.0.0.1';
  const proto =
    cfScheme ||
    (protoHeader === 'https' ? 'https' : '') ||
    (publicOrigin?.proto === 'https' && publicOrigin.host.toLowerCase() === host.toLowerCase() ? 'https' : '') ||
    (protoHeader === 'http' ? 'http' : 'http');
  const url = `${proto}://${host}${req.url || '/'}`;

  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) {
    if (v === undefined) continue;
    if (Array.isArray(v)) {
      for (const item of v) headers.append(k, item);
    } else {
      headers.set(k, v);
    }
  }

  const method = (req.method || 'GET').toUpperCase();
  if (method === 'GET' || method === 'HEAD') {
    return new Request(url, { method, headers });
  }

  const body = Readable.toWeb(req) as ReadableStream<Uint8Array>;
  return new Request(url, {
    method,
    headers,
    body,
    duplex: 'half',
  } as RequestInit & { duplex: 'half' });
}

export async function writeWebResponse(res: ServerResponse, webRes: Response): Promise<void> {
  const headers: Record<string, string | string[]> = {};
  const setCookies = typeof webRes.headers.getSetCookie === 'function' ? webRes.headers.getSetCookie() : [];
  webRes.headers.forEach((value, key) => {
    if (key.toLowerCase() === 'set-cookie') return;
    headers[key] = value;
  });
  if (setCookies.length > 0) {
    headers['set-cookie'] = setCookies;
  }

  res.writeHead(webRes.status, webRes.statusText, headers);
  if (!webRes.body) {
    res.end();
    return;
  }

  const nodeStream = Readable.fromWeb(webRes.body as unknown as import('node:stream/web').ReadableStream);
  // pipeline (not pipe): when the client goes away mid-body (aborted video range requests, closed tabs) the source
  // is destroyed too, which cancels the upstream S3 GET and frees its socket instead of leaking it until the pool runs dry.
  pipeline(nodeStream, res, () => {});
}

export function createNodeHttpListener(handler: (request: Request) => Promise<Response>, publicUrl?: string) {
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    try {
      const webReq = toWebRequest(req, publicUrl);
      const webRes = await handler(webReq);
      await writeWebResponse(res, webRes);
    } catch (err) {
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      }
      if (!res.writableEnded) {
        res.end(JSON.stringify({ error: err instanceof Error ? err.message : 'Internal server error' }));
      }
    }
  };
}
