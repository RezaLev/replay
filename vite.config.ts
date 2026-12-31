import { defineConfig, type ViteDevServer } from 'vite';
import { readFile, stat } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as auth from './scripts/auth.ts';
import {
  root,
  library,
  createProject,
  renameProject,
  deleteProject,
  manageRunAction,
  storageStats,
  initUpload,
  writeUploadedVideo,
  writeUploadedGuideImage,
  commitUpload,
  reportData,
  runHistory,
  importScenarios,
  type ManageRunInput,
  type InitUploadInput,
} from './scripts/recordings.ts';
import { exportReport, isFormat } from './shared/report/format.ts';
import { KIT_VERSION } from './shared/kitVersion.ts';
import { guideImageType } from './shared/guide.ts';
import { handleMcp } from './scripts/mcp.ts';
import { handlePublicFolder, setProjectPrivate, setProjectPublic } from './scripts/public-folder.ts';
import { errStatus, type ApiScope, type AuthCredential } from './scripts/types.ts';

interface ProjectActionBody {
  action?: string;
  name?: string;
  path?: string;
  projectId?: string;
  destinationId?: string;
  expiresIn?: string;
}

async function manage(req: IncomingMessage, res: ServerResponse, cred: AuthCredential): Promise<void> {
  if (req.method !== 'POST') return replyJson(res, 405, { error: 'Metode tidak didukung.' });
  if (!originOk(req)) return replyJson(res, 403, { error: 'Asal permintaan tidak diizinkan.' });
  if (!req.headers['content-type']?.startsWith('application/json')) return replyJson(res, 415, { error: 'Format permintaan tidak didukung.' });
  const raw = await readBody(req);
  if (raw === null) return replyJson(res, 413, { error: 'Permintaan terlalu besar.' });
  let body: ManageRunInput;
  try {
    body = JSON.parse(raw || '{}') as ManageRunInput;
  } catch {
    return replyJson(res, 400, { error: 'Permintaan tidak valid.' });
  }
  if (cred.via === 'key') {
    const need: ApiScope = (body.action === 'share-public' || body.action === 'share-private') ? 'share' : 'write';
    if (!cred.scopes.includes(need)) return replyJson(res, 403, { error: 'API key tidak memiliki scope yang diperlukan.' });
  }
  try {
    return replyJson(res, 200, await manageRunAction(body));
  } catch (e) {
    return replyJson(res, errStatus(e) || 400, { error: e instanceof Error ? e.message : 'Permintaan tidak dapat diselesaikan.' });
  }
}

const replyJson = (res: ServerResponse, status: number, data: unknown, headers: Record<string, string> = {}) => {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
  res.end(JSON.stringify(data));
};

async function readBody(req: IncomingMessage, limit = 16384): Promise<string | null> {
  let b = '';
  for await (const c of req) {
    b += c;
    if (b.length > limit) return null;
  }
  return b;
}

function getCookie(req: IncomingMessage, name: string): string | null {
  const h = req.headers.cookie || '';
  for (const p of h.split(';')) {
    const [i, ...v] = p.trim().split('=');
    if (i === name) return decodeURIComponent(v.join('='));
  }
  return null;
}

const originOk = (req: IncomingMessage) => {
  const o = req.headers.origin;
  return !o || o === `http://${req.headers.host}` || o === `https://${req.headers.host}`;
};

const loginHits = new Map<string, { count: number; reset: number }>();
function loginLimited(ip: string): boolean {
  const now = Date.now();
  let h = loginHits.get(ip);
  if (!h || now > h.reset) {
    h = { count: 0, reset: now + 60000 };
    loginHits.set(ip, h);
  }
  h.count++;
  if (loginHits.size > 5000) loginHits.clear();
  return h.count > 10;
}

const SESSION_COOKIE = 'replay_session';
const sessionCookie = (token: string, maxAge: number) => `${SESSION_COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}`;

async function requireAuth(req: IncomingMessage, res: ServerResponse, scope?: ApiScope): Promise<AuthCredential | null> {
  const bearer = req.headers.authorization;
  if (bearer && bearer.startsWith('Bearer ')) {
    const cred = await auth.verifyKey(bearer.slice(7));
    if (!cred) {
      replyJson(res, 401, { error: 'API key tidak valid atau sudah dicabut.' });
      return null;
    }
    if (scope && !cred.scopes.includes(scope)) {
      replyJson(res, 403, { error: 'API key tidak memiliki scope yang diperlukan.' });
      return null;
    }
    return { ...cred, via: 'key' };
  }
  const user = await auth.sessionUser(getCookie(req, SESSION_COOKIE));
  if (!user) {
    replyJson(res, 401, { error: 'Login diperlukan.' });
    return null;
  }
  return { user, scopes: ['read', 'write', 'share'], via: 'session' };
}

async function authApi(req: IncomingMessage, res: ServerResponse, url: URL): Promise<true | null> {
  const p = url.pathname;
  if (p === '/api/auth/status' && req.method === 'GET') {
    replyJson(res, 200, await auth.authStatus());
    return true;
  }
  if (p === '/api/auth/me' && req.method === 'GET') {
    const user = await auth.sessionUser(getCookie(req, SESSION_COOKIE));
    if (user) replyJson(res, 200, { user });
    else replyJson(res, 401, { error: 'Belum masuk.' });
    return true;
  }
  if (p === '/api/auth/register' && req.method === 'POST') {
    if (!originOk(req)) {
      replyJson(res, 403, { error: 'Asal permintaan tidak diizinkan.' });
      return true;
    }
    const body = JSON.parse((await readBody(req)) || '{}') as { email?: unknown; password?: unknown };
    try {
      replyJson(res, 200, { ok: true, user: await auth.register(body.email, body.password) });
    } catch (e) {
      replyJson(res, errStatus(e) || 400, { error: e instanceof Error ? e.message : 'Gagal mendaftar.' });
    }
    return true;
  }
  if (p === '/api/auth/login' && req.method === 'POST') {
    if (!originOk(req)) {
      replyJson(res, 403, { error: 'Asal permintaan tidak diizinkan.' });
      return true;
    }
    const ip = req.socket.remoteAddress || 'unknown';
    if (loginLimited(ip)) {
      replyJson(res, 429, { error: 'Terlalu banyak percobaan. Coba lagi nanti.' });
      return true;
    }
    const body = JSON.parse((await readBody(req)) || '{}') as { email?: unknown; password?: unknown };
    try {
      const r = await auth.login(body.email, body.password);
      res.setHeader('Set-Cookie', sessionCookie(r.token, 2592000));
      replyJson(res, 200, { user: r.user });
    } catch (e) {
      replyJson(res, errStatus(e) || 401, { error: e instanceof Error ? e.message : 'Login gagal.' });
    }
    return true;
  }
  if (p === '/api/auth/logout' && req.method === 'POST') {
    if (!originOk(req)) {
      replyJson(res, 403, { error: 'Asal permintaan tidak diizinkan.' });
      return true;
    }
    await auth.logout(getCookie(req, SESSION_COOKIE));
    res.setHeader('Set-Cookie', sessionCookie('', 0));
    replyJson(res, 200, { ok: true });
    return true;
  }
  if (p === '/api/auth/keys') {
    const cred = await requireAuth(req, res);
    if (!cred) return true;
    if (cred.via !== 'session') {
      replyJson(res, 403, { error: 'API key tidak dapat mengelola key lain.' });
      return true;
    }
    if (req.method === 'GET') {
      replyJson(res, 200, await auth.listKeys(cred.user.id));
      return true;
    }
    if (req.method === 'POST') {
      if (!req.headers['content-type']?.startsWith('application/json')) {
        replyJson(res, 415, { error: 'Format permintaan tidak didukung.' });
        return true;
      }
      const body = JSON.parse((await readBody(req)) || '{}') as { name?: unknown; scopes?: unknown };
      try {
        replyJson(res, 200, await auth.createKey(cred.user.id, body.name, body.scopes));
      } catch (e) {
        replyJson(res, errStatus(e) || 400, { error: e instanceof Error ? e.message : 'Gagal membuat key.' });
      }
      return true;
    }
    if (req.method === 'DELETE') {
      const id = url.searchParams.get('id');
      try {
        await auth.revokeKey(cred.user.id, id);
        replyJson(res, 200, { ok: true });
      } catch (e) {
        replyJson(res, errStatus(e) || 400, { error: e instanceof Error ? e.message : 'Gagal mencabut key.' });
      }
      return true;
    }
  }
  if (p === '/api/auth/password' && req.method === 'POST') {
    if (!originOk(req)) {
      replyJson(res, 403, { error: 'Asal permintaan tidak diizinkan.' });
      return true;
    }
    const cred = await requireAuth(req, res);
    if (!cred) return true;
    if (cred.via !== 'session') {
      replyJson(res, 403, { error: 'API key tidak dapat mengubah kata sandi.' });
      return true;
    }
    if (!req.headers['content-type']?.startsWith('application/json')) {
      replyJson(res, 415, { error: 'Format permintaan tidak didukung.' });
      return true;
    }
    const body = JSON.parse((await readBody(req)) || '{}') as { currentPassword?: unknown; newPassword?: unknown };
    try {
      await auth.changePassword(cred.user.id, body.currentPassword, body.newPassword, getCookie(req, SESSION_COOKIE));
      replyJson(res, 200, { ok: true });
    } catch (e) {
      replyJson(res, errStatus(e) || 400, { error: e instanceof Error ? e.message : 'Gagal mengubah kata sandi.' });
    }
    return true;
  }
  return null;
}

async function manageProjects(req: IncomingMessage, res: ServerResponse, cred: AuthCredential): Promise<void> {
  if (req.method !== 'POST') return replyJson(res, 405, { error: 'Metode tidak didukung.' });
  if (!originOk(req)) return replyJson(res, 403, { error: 'Asal permintaan tidak diizinkan.' });
  if (!req.headers['content-type']?.startsWith('application/json')) return replyJson(res, 415, { error: 'Format permintaan tidak didukung.' });
  const raw = await readBody(req);
  if (raw === null) return replyJson(res, 413, { error: 'Permintaan terlalu besar.' });
  let body: ProjectActionBody;
  try {
    body = JSON.parse(raw || '{}') as ProjectActionBody;
  } catch {
    return replyJson(res, 400, { error: 'Permintaan tidak valid.' });
  }
  try {
    const sharing = body.action === 'share-public' || body.action === 'share-private';
    if (cred.via === 'key' && !cred.scopes.includes(sharing ? 'share' : 'write')) return replyJson(res, 403, { error: 'API key tidak memiliki scope yang diperlukan.' });
    if (body.action === 'share-public') return replyJson(res, 200, await setProjectPublic(body.projectId, body.expiresIn, requestBaseUrl(req)));
    if (body.action === 'share-private') return replyJson(res, 200, await setProjectPrivate(body.projectId));
    if (body.action === 'create') return replyJson(res, 200, { ok: true, project: await createProject(body.name, body.path) });
    if (body.action === 'rename') return replyJson(res, 200, { ok: true, project: await renameProject(body.projectId, body.name) });
    if (body.action === 'delete') return replyJson(res, 200, await deleteProject(body.projectId, body.destinationId));
    return replyJson(res, 400, { error: 'Aksi folder tidak dikenal.' });
  } catch (e) {
    return replyJson(res, errStatus(e) || 400, { error: e instanceof Error ? e.message : 'Permintaan folder tidak dapat diselesaikan.' });
  }
}

const requestBaseUrl = (req: IncomingMessage) => {
  const proto = String(req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim() || 'http';
  return `${proto}://${req.headers.host || '127.0.0.1:5173'}`;
};

function replayApi() {
  return {
    name: 'replay-library',
    configureServer(server: ViteDevServer) {
      server.middlewares.use(async (req, res, next) => {
        const url = new URL(req.url || '/', 'http://localhost');
        const publicHandled = await handlePublicFolder(req, res, url);
        if (publicHandled) return;
        if (url.pathname.startsWith('/p/') && /^\/p\/[A-Za-z0-9_-]{43}(?:\/[A-Za-z0-9_-]+)*\/?$/.test(url.pathname)) {
          req.url = '/public.html';
          return next();
        }
        if (url.pathname === '/api/replay/shares') {
          // multi-user sharing needs the database-backed server; local mode has a single user
          if (req.method === 'GET') return replyJson(res, 200, { items: [] });
          return replyJson(res, 400, { error: 'Berbagi ke pengguna belum tersedia pada mode lokal.' });
        }
        // Replies need accounts; with a 404 the player offers only the owner's note.
        if (url.pathname === '/api/replay/comments') return replyJson(res, 404, { error: 'Diskusi belum tersedia pada mode lokal.' });
        const handled = await authApi(req, res, url);
        if (handled !== null) return;
        if (url.pathname.startsWith('/api/auth/')) return replyJson(res, 404, { error: 'Endpoint tidak ditemukan.' });
        if (url.pathname === '/api/replay/recordings/action') {
          const cred = await requireAuth(req, res);
          return cred ? manage(req, res, cred) : undefined;
        }
        if (url.pathname === '/api/replay/projects/action') {
          const cred = await requireAuth(req, res);
          return cred ? manageProjects(req, res, cred) : undefined;
        }
        if (url.pathname === '/api/replay/projects') {
          const cred = await requireAuth(req, res, 'read');
          if (!cred) return;
          replyJson(res, 200, await library());
          return;
        }
        if (url.pathname === '/api/replay/report' || url.pathname === '/api/replay/export') {
          const cred = await requireAuth(req, res, 'read');
          if (!cred) return;
          try {
            const data = await reportData(url.searchParams.get('projectId') || '');
            if (url.pathname.endsWith('/report')) return replyJson(res, 200, data);
            const format = url.searchParams.get('format') || '';
            if (!isFormat(format)) return replyJson(res, 400, { error: 'Format tidak didukung.' });
            const file = await exportReport(data, format);
            res.statusCode = 200;
            res.setHeader('Content-Type', file.contentType);
            res.setHeader('Content-Disposition', `attachment; filename="${file.filename}"`);
            res.end(Buffer.from(file.body));
          } catch (e) {
            replyJson(res, errStatus(e) || 400, { error: e instanceof Error ? e.message : 'Laporan tidak dapat dibuat.' });
          }
          return;
        }
        if (url.pathname === '/api/replay/history') {
          const cred = await requireAuth(req, res, 'read');
          if (!cred) return;
          try {
            replyJson(res, 200, await runHistory(url.searchParams.get('projectId') || '', url.searchParams.get('runId') || ''));
          } catch (e) {
            replyJson(res, errStatus(e) || 400, { error: e instanceof Error ? e.message : 'Riwayat tidak dapat dimuat.' });
          }
          return;
        }
        if (url.pathname === '/api/replay/storage') {
          const cred = await requireAuth(req, res, 'read');
          if (!cred) return;
          replyJson(res, 200, await storageStats());
          return;
        }
        if (url.pathname === '/api/replay/kit-version') {
          if (req.method !== 'GET') return replyJson(res, 405, { error: 'Metode tidak didukung.' });
          return replyJson(res, 200, { kitVersion: KIT_VERSION, download: `${requestBaseUrl(req)}/replay-agent-kit.zip` });
        }
        if (url.pathname === '/api/replay/upload/init') {
          if (req.method !== 'POST') return replyJson(res, 405, { error: 'Metode tidak didukung.' });
          if (!originOk(req)) return replyJson(res, 403, { error: 'Asal permintaan tidak diizinkan.' });
          const cred = await requireAuth(req, res, 'write');
          if (!cred) return;
          if (!req.headers['content-type']?.startsWith('application/json')) return replyJson(res, 415, { error: 'Format permintaan tidak didukung.' });
          const raw = await readBody(req);
          if (raw === null) return replyJson(res, 413, { error: 'Permintaan terlalu besar.' });
          try {
            const body = JSON.parse(raw || '{}') as InitUploadInput;
            return replyJson(res, 200, await initUpload({ ...body, baseUrl: requestBaseUrl(req) }));
          } catch (e) {
            return replyJson(res, errStatus(e) || 400, { error: e instanceof Error ? e.message : 'Gagal memulai upload.' });
          }
        }
        if (url.pathname === '/api/replay/scenarios/import') {
          if (req.method !== 'POST') return replyJson(res, 405, { error: 'Metode tidak didukung.' });
          if (!originOk(req)) return replyJson(res, 403, { error: 'Asal permintaan tidak diizinkan.' });
          const cred = await requireAuth(req, res, 'write');
          if (!cred) return;
          if (!req.headers['content-type']?.startsWith('application/json')) return replyJson(res, 415, { error: 'Format permintaan tidak didukung.' });
          const raw = await readBody(req, 4 * 1024 * 1024);
          if (raw === null) return replyJson(res, 413, { error: 'Daftar skenario terlalu besar.' });
          try {
            return replyJson(res, 200, await importScenarios(JSON.parse(raw || '{}')));
          } catch (e) {
            return replyJson(res, errStatus(e) || 400, { error: e instanceof SyntaxError ? 'Permintaan tidak valid.' : e instanceof Error ? e.message : 'Gagal mengimpor skenario.' });
          }
        }
        const guideUploadMatch = url.pathname.match(/^\/api\/replay\/upload\/([A-Za-z0-9_-]{43})\/guide\/(\d{3}\.(?:jpg|webp))$/);
        if (guideUploadMatch) {
          if (req.method !== 'PUT') return replyJson(res, 405, { error: 'Metode tidak didukung.' });
          try {
            return replyJson(res, 200, await writeUploadedGuideImage(guideUploadMatch[1], guideUploadMatch[2], req));
          } catch (e) {
            return replyJson(res, errStatus(e) || 400, { error: e instanceof Error ? e.message : 'Gagal mengunggah gambar panduan.' });
          }
        }
        const uploadMatch = url.pathname.match(/^\/api\/replay\/upload\/([A-Za-z0-9_-]{43})$/);
        if (uploadMatch) {
          if (req.method !== 'PUT') return replyJson(res, 405, { error: 'Metode tidak didukung.' });
          try {
            return replyJson(res, 200, await writeUploadedVideo(uploadMatch[1], req));
          } catch (e) {
            return replyJson(res, errStatus(e) || 400, { error: e instanceof Error ? e.message : 'Gagal mengunggah video.' });
          }
        }
        if (url.pathname === '/api/replay/upload/commit') {
          if (req.method !== 'POST') return replyJson(res, 405, { error: 'Metode tidak didukung.' });
          if (!originOk(req)) return replyJson(res, 403, { error: 'Asal permintaan tidak diizinkan.' });
          const cred = await requireAuth(req, res, 'write');
          if (!cred) return;
          if (!req.headers['content-type']?.startsWith('application/json')) return replyJson(res, 415, { error: 'Format permintaan tidak didukung.' });
          const raw = await readBody(req, 12 * 1024 * 1024);
          if (raw === null) return replyJson(res, 413, { error: 'Payload rekaman terlalu besar.' });
          try {
            const body = JSON.parse(raw || '{}') as { uploadToken?: string; events?: unknown[]; videoStart?: string | null; approximate?: boolean; skema?: unknown; guide?: unknown };
            return replyJson(res, 200, await commitUpload(body));
          } catch (e) {
            return replyJson(res, errStatus(e) || 400, { error: e instanceof Error ? e.message : 'Gagal menyimpan rekaman.' });
          }
        }
        if (url.pathname === '/mcp') {
          const cred = await requireAuth(req, res);
          return cred ? handleMcp(req, res, cred, requestBaseUrl(req)) : undefined;
        }
        if (url.pathname === '/agent-setup.txt' && req.method === 'GET') {
          try {
            const raw = await readFile(path.join(dir, 'public', 'agent-setup.txt'), 'utf8');
            res.statusCode = 200;
            res.setHeader('Content-Type', 'text/plain; charset=utf-8');
            res.end(raw.replaceAll('<REPLAY_URL>', requestBaseUrl(req)));
            return;
          } catch {}
        }
        const match = url.pathname.match(/^\/replay-files\/([a-f0-9]{16})\/([a-f0-9]{20})\/(run\.json|guide\.json|guide\/\d{3}\.(?:jpg|webp)|video\.(?:webm|mp4))$/);
        if (!match) {
          if (url.pathname === '/login') req.url = '/login.html';
          return next();
        }
        const cred = await requireAuth(req, res, 'read');
        if (!cred) return;
        const file = path.join(root, ...match.slice(1));
        try {
          const st = await stat(file);
          const type = file.endsWith('.json') ? 'application/json' : match[3].startsWith('guide/') ? guideImageType(file) : file.endsWith('.mp4') ? 'video/mp4' : 'video/webm';
          res.setHeader('Content-Type', type);
          res.setHeader('Cache-Control', 'private, no-cache');
          res.setHeader('Accept-Ranges', 'bytes');
          const range = req.headers.range;
          if (range && type.startsWith('video/')) {
            const m = /^bytes=(\d+)-(\d*)$/.exec(range);
            if (!m) {
              res.statusCode = 416;
              res.end();
              return;
            }
            const start = Number(m[1]);
            const end = m[2] ? Math.min(Number(m[2]), st.size - 1) : st.size - 1;
            if (start > end || start >= st.size) {
              res.statusCode = 416;
              res.end();
              return;
            }
            res.statusCode = 206;
            res.setHeader('Content-Range', `bytes ${start}-${end}/${st.size}`);
            res.setHeader('Content-Length', end - start + 1);
            createReadStream(file, { start, end }).pipe(res);
          } else {
            res.setHeader('Content-Length', st.size);
            createReadStream(file).pipe(res);
          }
        } catch {
          res.statusCode = 404;
          res.end('Not found');
        }
      });
    },
  };
}

const dir = path.dirname(fileURLToPath(import.meta.url));
export default defineConfig({
  plugins: [replayApi()],
  // Windows: a watched folder cannot be renamed, so recordings with guide images could not be moved
  server: { host: '127.0.0.1', watch: { ignored: ['**/recordings/**'] } },
  build: {
    rollupOptions: {
      input: {
        main: path.join(dir, 'index.html'),
        share: path.join(dir, 'share.html'),
        public: path.join(dir, 'public.html'),
        unsubscribe: path.join(dir, 'unsubscribe.html'),
        login: path.join(dir, 'login.html'),
      },
    },
  },
});
