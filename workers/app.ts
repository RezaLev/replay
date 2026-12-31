import type { ExecutionContext, WorkerEnv } from './env.d.ts';
import { handleAdminRoutes } from './lib/admin.ts';
import { handleAuthRoutes, originOk, requireAuth } from './lib/auth.ts';
import { handleCommentRoutes } from './lib/comments.ts';
import { handleMcpWorker } from './lib/mcp.ts';
import shareWorker, { SHARE_ROUTE_RE } from './share.ts';
import { CLEANUP_CRON, EMAIL_CRON } from './lib/cron.ts';
import { withMailerFromEnv } from './lib/mailer.ts';
import { handleNotifyRoutes, sweepBatchEmails } from './lib/notify.ts';
import { serveR2Object } from './lib/media.ts';
import { setRetention, sweepRetention } from './lib/retention.ts';
import { handleTimeboxRoutes } from './lib/timebox.ts';
import {
  addUserShare,
  assertRunReadAccess,
  commitUpload,
  createProject,
  deleteProject,
  importScenarios,
  initUpload,
  library,
  listResourceShares,
  resendShareInvite,
  manageRunAction,
  removeUserShare,
  renameProject,
  shareProjectPrivate,
  shareProjectPublic,
  reportData,
  runHistory,
  runJsonKey,
  storageStats,
  videoObjectKey,
  guideKey,
  guideJsonKey,
  writeUploadedVideoToR2,
  writeUploadedGuideImageToR2,
  type AccessActor,
  type ImportScenariosInput,
  type InitUploadInput,
  type ManageRunInput,
  sweepExpiredUploads,
} from './lib/storage.ts';
import { exportReport, isFormat } from '../shared/report/format.ts';
import { guideImageType } from '../shared/guide.ts';
import { KIT_VERSION } from '../shared/kitVersion.ts';
import { errStatus, jsonResponse, readBodyText, type ApiScope } from './lib/types.ts';

interface ProjectActionBody {
  action?: string;
  name?: string;
  path?: string;
  projectId?: string;
  destinationId?: string;
  expiresIn?: string;
  days?: number;
  confirmCount?: number;
}

const requestBaseUrl = (request: Request) => new URL(request.url).origin;
const actorOf = (user: { id: string; role: 'admin' | 'user' }): AccessActor => ({ userId: user.id, role: user.role });

// Everything the app loads is same-origin (no CDN, no inline scripts), so the CSP can stay strict.
// style-src needs 'unsafe-inline' for React style props rendered into HTML attributes.
export const APP_SECURITY_HEADERS: Record<string, string> = {
  'Content-Security-Policy': [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "media-src 'self' blob:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; '),
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
};

export function withAppSecurityHeaders(res: Response): Response {
  if (res.status === 101) return res;
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries(APP_SECURITY_HEADERS)) {
    if (!out.headers.has(k)) out.headers.set(k, v);
  }
  return out;
}

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    // Public share pages live on the same domain as the app (same as the Node server); they keep their own stricter headers.
    if (SHARE_ROUTE_RE.test(new URL(request.url).pathname)) return shareWorker.fetch(request, env);
    return withAppSecurityHeaders(await handleApp(request, withMailerFromEnv(env)));
  },
  /**
   * Cron triggers (workers/wrangler.app.toml [triggers]). Emails and cleanup have their own schedule, because one invocation
   * on the free plan may run only 50 D1 queries. One waitUntil per job, so a failing job does not stop the others.
   */
  async scheduled(controller: { cron?: string } | undefined, env: WorkerEnv, ctx: ExecutionContext): Promise<void> {
    const cron = controller?.cron;
    if (cron !== CLEANUP_CRON) {
      ctx.waitUntil(
        sweepBatchEmails(withMailerFromEnv(env)).then((r) => {
          if (r.sent || r.failed) console.log(`sweepBatchEmails: ${r.sent} terkirim, ${r.failed} gagal`);
        }),
      );
    }
    if (cron !== EMAIL_CRON) {
      ctx.waitUntil(
        sweepExpiredUploads(env).then((r) => {
          if (r.rows) console.log(`sweepExpiredUploads: ${r.rows} sesi, ${r.objects} objek`);
        }),
      );
      ctx.waitUntil(
        sweepRetention(env)
          .then((r) => {
            if (r.trashed || r.purged) console.log(`sweepRetention: ${r.trashed} ke Tempat sampah, ${r.purged} dihapus permanen`);
          })
          .catch((err) => console.error('sweepRetention gagal:', err)),
      );
    }
  },
};

async function handleApp(request: Request, env: WorkerEnv): Promise<Response> {
  const url = new URL(request.url);
  const pathname = url.pathname;

  const authHandled = await handleAuthRoutes(request, url, env);
  if (authHandled !== null) return authHandled;
  if (pathname.startsWith('/api/auth/')) return jsonResponse({ error: 'Endpoint tidak ditemukan.' }, 404);

  const adminHandled = await handleAdminRoutes(request, url, env);
  if (adminHandled !== null) return adminHandled;

  const commentsHandled = await handleCommentRoutes(request, url, env);
  if (commentsHandled !== null) return commentsHandled;
  const notifyHandled = await handleNotifyRoutes(request, url, env);
  if (notifyHandled !== null) return notifyHandled;

  if (pathname === '/api/replay/kit-version') {
    // Public: lets an agent check whether its copy of replay-agent-kit.zip is current (skills/replay/VERSION).
    if (request.method !== 'GET') return jsonResponse({ error: 'Metode tidak didukung.' }, 405);
    return jsonResponse({ kitVersion: KIT_VERSION, download: `${requestBaseUrl(request)}/replay-agent-kit.zip` });
  }

  if (pathname === '/api/replay/recordings/action') {
    if (request.method !== 'POST') return jsonResponse({ error: 'Metode tidak didukung.' }, 405);
    if (!originOk(request)) return jsonResponse({ error: 'Asal permintaan tidak diizinkan.' }, 403);
    const auth = await requireAuth(request, env.DB);
    if ('response' in auth) return auth.response;
    if (!request.headers.get('content-type')?.startsWith('application/json')) {
      return jsonResponse({ error: 'Format permintaan tidak didukung.' }, 415);
    }
    const raw = await readBodyText(request, 16384);
    if (raw === null) return jsonResponse({ error: 'Permintaan terlalu besar.' }, 413);
    let body: ManageRunInput;
    try {
      body = JSON.parse(raw || '{}') as ManageRunInput;
    } catch {
      return jsonResponse({ error: 'Permintaan tidak valid.' }, 400);
    }
    if (auth.cred.via === 'key') {
      const need: ApiScope = body.action === 'share-public' || body.action === 'share-private' ? 'share' : 'write';
      if (!auth.cred.scopes.includes(need)) return jsonResponse({ error: 'API key tidak memiliki scope yang diperlukan.' }, 403);
    }
    try {
      return jsonResponse(await manageRunAction(env, body, actorOf(auth.cred.user)));
    } catch (e) {
      return jsonResponse({ error: e instanceof Error ? e.message : 'Permintaan tidak dapat diselesaikan.' }, errStatus(e) || 400);
    }
  }

  if (pathname === '/api/replay/projects/action') {
    if (request.method !== 'POST') return jsonResponse({ error: 'Metode tidak didukung.' }, 405);
    if (!originOk(request)) return jsonResponse({ error: 'Asal permintaan tidak diizinkan.' }, 403);
    const auth = await requireAuth(request, env.DB);
    if ('response' in auth) return auth.response;
    if (!request.headers.get('content-type')?.startsWith('application/json')) {
      return jsonResponse({ error: 'Format permintaan tidak didukung.' }, 415);
    }
    const raw = await readBodyText(request, 16384);
    if (raw === null) return jsonResponse({ error: 'Permintaan terlalu besar.' }, 413);
    let body: ProjectActionBody;
    try {
      body = JSON.parse(raw || '{}') as ProjectActionBody;
    } catch {
      return jsonResponse({ error: 'Permintaan tidak valid.' }, 400);
    }
    if (auth.cred.via === 'key') {
      const need: ApiScope = body.action === 'share-public' || body.action === 'share-private' ? 'share' : 'write';
      if (!auth.cred.scopes.includes(need)) return jsonResponse({ error: 'API key tidak memiliki scope yang diperlukan.' }, 403);
    }
    try {
      const actor = actorOf(auth.cred.user);
      if (body.action === 'share-public') return jsonResponse(await shareProjectPublic(env, body.projectId, body.expiresIn, actor));
      if (body.action === 'share-private') return jsonResponse(await shareProjectPrivate(env.DB, body.projectId, actor));
      if (body.action === 'create') return jsonResponse({ ok: true, project: await createProject(env.DB, body.name, body.path, actor) });
      if (body.action === 'rename') return jsonResponse({ ok: true, project: await renameProject(env.DB, body.projectId, body.name, actor) });
      if (body.action === 'delete') return jsonResponse(await deleteProject(env.DB, env.BUCKET, body.projectId, body.destinationId, actor));
      if (body.action === 'retention') return jsonResponse(await setRetention(env.DB, body, actor));
      return jsonResponse({ error: 'Aksi folder tidak dikenal.' }, 400);
    } catch (e) {
      return jsonResponse(
        { error: e instanceof Error ? e.message : 'Permintaan folder tidak dapat diselesaikan.' },
        errStatus(e) || 400,
      );
    }
  }

  if (pathname === '/api/replay/shares/resend') {
    if (request.method !== 'POST') return jsonResponse({ error: 'Metode tidak didukung.' }, 405);
    const auth = await requireAuth(request, env.DB, 'share');
    if ('response' in auth) return auth.response;
    if (!originOk(request)) return jsonResponse({ error: 'Asal permintaan tidak diizinkan.' }, 403);
    const raw = await readBodyText(request, 16384);
    if (raw === null) return jsonResponse({ error: 'Permintaan terlalu besar.' }, 413);
    try {
      const body = JSON.parse(raw || '{}') as { projectId?: string; runId?: string; email?: string };
      await resendShareInvite(env, request, { ...actorOf(auth.cred.user), email: auth.cred.user.email }, {
        projectId: body.projectId || '',
        runId: body.runId || undefined,
        email: body.email || '',
      });
      return jsonResponse({ ok: true });
    } catch (e) {
      return jsonResponse({ error: e instanceof SyntaxError ? 'Permintaan tidak valid.' : e instanceof Error ? e.message : 'Gagal mengirim ulang undangan.' }, errStatus(e) || 400);
    }
  }

  if (pathname === '/api/replay/shares') {
    const auth = await requireAuth(request, env.DB, request.method === 'GET' ? 'read' : 'share');
    if ('response' in auth) return auth.response;
    const actor = actorOf(auth.cred.user);
    if (request.method === 'GET') {
      try {
        const projectId = url.searchParams.get('projectId') || '';
        const runId = url.searchParams.get('runId') || undefined;
        return jsonResponse({ items: await listResourceShares(env.DB, actor, { projectId, runId }) });
      } catch (e) {
        return jsonResponse({ error: e instanceof Error ? e.message : 'Gagal memuat daftar share.' }, errStatus(e) || 400);
      }
    }
    if (request.method === 'POST') {
      if (!originOk(request)) return jsonResponse({ error: 'Asal permintaan tidak diizinkan.' }, 403);
      const raw = await readBodyText(request, 16384);
      if (raw === null) return jsonResponse({ error: 'Permintaan terlalu besar.' }, 413);
      let body: { projectId?: string; runId?: string; email?: string };
      try {
        body = JSON.parse(raw || '{}') as { projectId?: string; runId?: string; email?: string };
      } catch {
        return jsonResponse({ error: 'Permintaan tidak valid.' }, 400);
      }
      try {
        const added = await addUserShare(env, request, { ...actor, email: auth.cred.user.email }, {
          projectId: body.projectId || '',
          runId: body.runId || undefined,
          email: body.email || '',
        });
        return jsonResponse({ ok: true, ...added });
      } catch (e) {
        return jsonResponse({ error: e instanceof Error ? e.message : 'Gagal membagikan akses.' }, errStatus(e) || 400);
      }
    }
    if (request.method === 'DELETE') {
      if (!originOk(request)) return jsonResponse({ error: 'Asal permintaan tidak diizinkan.' }, 403);
      try {
        await removeUserShare(env.DB, actor, url.searchParams.get('id'));
        return jsonResponse({ ok: true });
      } catch (e) {
        return jsonResponse({ error: e instanceof Error ? e.message : 'Gagal mencabut akses.' }, errStatus(e) || 400);
      }
    }
    return jsonResponse({ error: 'Metode tidak didukung.' }, 405);
  }

  if (pathname === '/api/replay/projects') {
    if (request.method !== 'GET') return jsonResponse({ error: 'Metode tidak didukung.' }, 405);
    const auth = await requireAuth(request, env.DB, 'read');
    if ('response' in auth) return auth.response;
    return jsonResponse(await library(env.DB, actorOf(auth.cred.user), env.SHARE_PUBLIC_URL || ''));
  }

  if (pathname === '/api/replay/report' || pathname === '/api/replay/export') {
    if (request.method !== 'GET') return jsonResponse({ error: 'Metode tidak didukung.' }, 405);
    const auth = await requireAuth(request, env.DB, 'read');
    if ('response' in auth) return auth.response;
    try {
      const query = new URL(request.url).searchParams;
      const data = await reportData(env.DB, query.get('projectId') || '', actorOf(auth.cred.user));
      if (pathname.endsWith('/report')) return jsonResponse(data);
      const format = query.get('format') || '';
      if (!isFormat(format)) return jsonResponse({ error: 'Format tidak didukung.' }, 400);
      const file = await exportReport(data, format);
      return new Response(new Uint8Array(file.body), {
        headers: { 'Content-Type': file.contentType, 'Content-Disposition': `attachment; filename="${file.filename}"`, 'Cache-Control': 'no-store' },
      });
    } catch (e) {
      return jsonResponse({ error: e instanceof Error ? e.message : 'Laporan tidak dapat dibuat.' }, errStatus(e) || 400);
    }
  }

  if (pathname === '/api/replay/history') {
    if (request.method !== 'GET') return jsonResponse({ error: 'Metode tidak didukung.' }, 405);
    const auth = await requireAuth(request, env.DB, 'read');
    if ('response' in auth) return auth.response;
    try {
      return jsonResponse(
        await runHistory(env.DB, url.searchParams.get('projectId') || '', url.searchParams.get('runId') || '', actorOf(auth.cred.user)),
      );
    } catch (e) {
      return jsonResponse({ error: e instanceof Error ? e.message : 'Riwayat tidak dapat dimuat.' }, errStatus(e) || 400);
    }
  }

  if (pathname === '/api/replay/storage') {
    if (request.method !== 'GET') return jsonResponse({ error: 'Metode tidak didukung.' }, 405);
    const auth = await requireAuth(request, env.DB, 'read');
    if ('response' in auth) return auth.response;
    return jsonResponse(await storageStats(env.DB, actorOf(auth.cred.user)));
  }

  if (pathname === '/api/replay/upload/init') {
    if (request.method !== 'POST') return jsonResponse({ error: 'Metode tidak didukung.' }, 405);
    if (!originOk(request)) return jsonResponse({ error: 'Asal permintaan tidak diizinkan.' }, 403);
    const auth = await requireAuth(request, env.DB, 'write');
    if ('response' in auth) return auth.response;
    if (!request.headers.get('content-type')?.startsWith('application/json')) {
      return jsonResponse({ error: 'Format permintaan tidak didukung.' }, 415);
    }
    const raw = await readBodyText(request, 16384);
    if (raw === null) return jsonResponse({ error: 'Permintaan terlalu besar.' }, 413);
    try {
      const body = JSON.parse(raw || '{}') as InitUploadInput;
      return jsonResponse(await initUpload(env, { ...body, baseUrl: requestBaseUrl(request) }, actorOf(auth.cred.user)));
    } catch (e) {
      return jsonResponse({ error: e instanceof Error ? e.message : 'Gagal memulai upload.' }, errStatus(e) || 400);
    }
  }

  if (pathname === '/api/replay/scenarios/import') {
    // Import skenario: planned scenarios of a folder (playwright test --list). Same auth as upload/init.
    if (request.method !== 'POST') return jsonResponse({ error: 'Metode tidak didukung.' }, 405);
    if (!originOk(request)) return jsonResponse({ error: 'Asal permintaan tidak diizinkan.' }, 403);
    const auth = await requireAuth(request, env.DB, 'write');
    if ('response' in auth) return auth.response;
    if (!request.headers.get('content-type')?.startsWith('application/json')) {
      return jsonResponse({ error: 'Format permintaan tidak didukung.' }, 415);
    }
    const raw = await readBodyText(request, 4 * 1024 * 1024);
    if (raw === null) return jsonResponse({ error: 'Daftar skenario terlalu besar.' }, 413);
    let body: ImportScenariosInput;
    try {
      body = JSON.parse(raw || '{}') as ImportScenariosInput;
    } catch {
      return jsonResponse({ error: 'Permintaan tidak valid.' }, 400);
    }
    try {
      return jsonResponse(await importScenarios(env.DB, actorOf(auth.cred.user), body));
    } catch (e) {
      return jsonResponse({ error: e instanceof Error ? e.message : 'Gagal mengimpor skenario.' }, errStatus(e) || 400);
    }
  }

  const guideUploadMatch = pathname.match(/^\/api\/replay\/upload\/([A-Za-z0-9_-]{43})\/guide\/(\d{3}\.(?:jpg|webp))$/);
  if (guideUploadMatch) {
    if (request.method !== 'PUT') return jsonResponse({ error: 'Metode tidak didukung.' }, 405);
    try {
      return jsonResponse(await writeUploadedGuideImageToR2(env, guideUploadMatch[1], guideUploadMatch[2], request));
    } catch (e) {
      return jsonResponse({ error: e instanceof Error ? e.message : 'Gagal mengunggah gambar panduan.' }, errStatus(e) || 400);
    }
  }

  const uploadMatch = pathname.match(/^\/api\/replay\/upload\/([A-Za-z0-9_-]{43})$/);
  if (uploadMatch) {
    if (request.method !== 'PUT') return jsonResponse({ error: 'Metode tidak didukung.' }, 405);
    try {
      return jsonResponse(await writeUploadedVideoToR2(env, uploadMatch[1], request));
    } catch (e) {
      return jsonResponse({ error: e instanceof Error ? e.message : 'Gagal mengunggah video.' }, errStatus(e) || 400);
    }
  }

  if (pathname === '/api/replay/upload/commit') {
    if (request.method !== 'POST') return jsonResponse({ error: 'Metode tidak didukung.' }, 405);
    if (!originOk(request)) return jsonResponse({ error: 'Asal permintaan tidak diizinkan.' }, 403);
    const auth = await requireAuth(request, env.DB, 'write');
    if ('response' in auth) return auth.response;
    if (!request.headers.get('content-type')?.startsWith('application/json')) {
      return jsonResponse({ error: 'Format permintaan tidak didukung.' }, 415);
    }
    const raw = await readBodyText(request, 12 * 1024 * 1024);
    if (raw === null) return jsonResponse({ error: 'Payload rekaman terlalu besar.' }, 413);
    try {
      const body = JSON.parse(raw || '{}') as {
        uploadToken?: string;
        events?: unknown[];
        videoStart?: string | null;
        approximate?: boolean;
        skema?: unknown;
        guide?: unknown;
      };
      return jsonResponse(await commitUpload(env, body, actorOf(auth.cred.user)));
    } catch (e) {
      return jsonResponse({ error: e instanceof Error ? e.message : 'Gagal menyimpan rekaman.' }, errStatus(e) || 400);
    }
  }

  const timeboxHandled = await handleTimeboxRoutes(request, url, env);
  if (timeboxHandled !== null) return timeboxHandled;

  if (pathname.startsWith('/api/replay/')) {
    return jsonResponse({ error: 'Endpoint tidak ditemukan.' }, 404);
  }

  if (pathname === '/mcp') {
    const auth = await requireAuth(request, env.DB);
    if ('response' in auth) return auth.response;
    return handleMcpWorker(request, auth.cred, env, requestBaseUrl(request));
  }

  const fileMatch = pathname.match(/^\/replay-files\/([a-f0-9]{16})\/([a-f0-9]{20})\/(run\.json|guide\.json|guide\/\d{3}\.(?:jpg|webp)|video\.(?:webm|mp4))$/);
  if (fileMatch) {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return jsonResponse({ error: 'Metode tidak didukung.' }, 405);
    }
    const auth = await requireAuth(request, env.DB, 'read');
    if ('response' in auth) return auth.response;
    const [, projectId, runId, filename] = fileMatch;
    try {
      await assertRunReadAccess(env.DB, projectId, runId, actorOf(auth.cred.user));
    } catch (e) {
      return jsonResponse({ error: e instanceof Error ? e.message : 'Akses ditolak.' }, errStatus(e) || 403);
    }
    // Auth-gated: a shared cache (Cloudflare caches .webm/.jpg/.webp by extension)
    // must never store these, or it would serve them to anyone without a login.
    const privateFile = { 'Cache-Control': 'private, no-cache' };
    if (filename.startsWith('guide/')) {
      return serveR2Object(request, env.BUCKET, guideKey(projectId, runId, filename.slice(6)), guideImageType(filename), privateFile);
    }
    const key =
      filename === 'run.json'
        ? runJsonKey(projectId, runId)
        : filename === 'guide.json'
          ? guideJsonKey(projectId, runId)
          : videoObjectKey(projectId, runId, filename.endsWith('.mp4') ? 'mp4' : 'webm');
    const contentType = filename.endsWith('.json')
      ? 'application/json; charset=utf-8'
      : filename.endsWith('.mp4')
        ? 'video/mp4'
        : 'video/webm';
    return serveR2Object(request, env.BUCKET, key, contentType, privateFile);
  }

  if (pathname === '/agent-setup.txt' && env.ASSETS) {
    const res = await env.ASSETS.fetch(request);
    if (!res.ok) return res;
    const body = (await res.text()).replaceAll('<REPLAY_URL>', url.origin);
    return new Response(body, {
      status: 200,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'public, max-age=0, must-revalidate',
      },
    });
  }

  if (env.ASSETS) return env.ASSETS.fetch(request);
  return new Response('Not found', { status: 404 });
}
