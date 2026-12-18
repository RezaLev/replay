import type { WorkerEnv } from './env.d.ts';
import { handleAuthRoutes, originOk, requireAuth } from './lib/auth.ts';
import { handleMcpWorker } from './lib/mcp.ts';
import { serveR2Object } from './lib/media.ts';
import {
  commitUpload,
  createProject,
  deleteProject,
  initUpload,
  library,
  manageRunAction,
  renameProject,
  reportData,
  runJsonKey,
  storageStats,
  videoObjectKey,
  writeUploadedVideoToR2,
  type InitUploadInput,
  type ManageRunInput,
} from './lib/storage.ts';
import { exportReport, isFormat } from '../shared/report/format.ts';
import { errStatus, jsonResponse, readBodyText, type ApiScope } from './lib/types.ts';

interface ProjectActionBody {
  action?: string;
  name?: string;
  path?: string;
  projectId?: string;
  destinationId?: string;
}

const requestBaseUrl = (request: Request) => new URL(request.url).origin;

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    const url = new URL(request.url);
    const pathname = url.pathname;

    const authHandled = await handleAuthRoutes(request, url, env.DB);
    if (authHandled !== null) return authHandled;
    if (pathname.startsWith('/api/auth/')) return jsonResponse({ error: 'Endpoint tidak ditemukan.' }, 404);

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
        return jsonResponse(await manageRunAction(env, body));
      } catch (e) {
        return jsonResponse({ error: e instanceof Error ? e.message : 'Permintaan tidak dapat diselesaikan.' }, errStatus(e) || 400);
      }
    }

    if (pathname === '/api/replay/projects/action') {
      if (request.method !== 'POST') return jsonResponse({ error: 'Metode tidak didukung.' }, 405);
      if (!originOk(request)) return jsonResponse({ error: 'Asal permintaan tidak diizinkan.' }, 403);
      const auth = await requireAuth(request, env.DB, 'write');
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
      try {
        if (body.action === 'create') return jsonResponse({ ok: true, project: await createProject(env.DB, body.name, body.path) });
        if (body.action === 'rename') return jsonResponse({ ok: true, project: await renameProject(env.DB, body.projectId, body.name) });
        if (body.action === 'delete') return jsonResponse(await deleteProject(env.DB, env.BUCKET, body.projectId, body.destinationId));
        return jsonResponse({ error: 'Aksi folder tidak dikenal.' }, 400);
      } catch (e) {
        return jsonResponse(
          { error: e instanceof Error ? e.message : 'Permintaan folder tidak dapat diselesaikan.' },
          errStatus(e) || 400,
        );
      }
    }

    if (pathname === '/api/replay/projects') {
      if (request.method !== 'GET') return jsonResponse({ error: 'Metode tidak didukung.' }, 405);
      const auth = await requireAuth(request, env.DB, 'read');
      if ('response' in auth) return auth.response;
      return jsonResponse(await library(env.DB));
    }

    if (pathname === '/api/replay/report' || pathname === '/api/replay/export') {
      if (request.method !== 'GET') return jsonResponse({ error: 'Metode tidak didukung.' }, 405);
      const auth = await requireAuth(request, env.DB, 'read');
      if ('response' in auth) return auth.response;
      try {
        const query = new URL(request.url).searchParams;
        const data = await reportData(env.DB, query.get('projectId') || '');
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

    if (pathname === '/api/replay/storage') {
      if (request.method !== 'GET') return jsonResponse({ error: 'Metode tidak didukung.' }, 405);
      const auth = await requireAuth(request, env.DB, 'read');
      if ('response' in auth) return auth.response;
      return jsonResponse(await storageStats(env.DB));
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
        return jsonResponse(await initUpload(env, { ...body, baseUrl: requestBaseUrl(request) }));
      } catch (e) {
        return jsonResponse({ error: e instanceof Error ? e.message : 'Gagal memulai upload.' }, errStatus(e) || 400);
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
      const raw = await readBodyText(request, 8 * 1024 * 1024);
      if (raw === null) return jsonResponse({ error: 'Payload rekaman terlalu besar.' }, 413);
      try {
        const body = JSON.parse(raw || '{}') as {
          uploadToken?: string;
          events?: unknown[];
          videoStart?: string | null;
          approximate?: boolean;
          skema?: unknown;
        };
        return jsonResponse(await commitUpload(env, body));
      } catch (e) {
        return jsonResponse({ error: e instanceof Error ? e.message : 'Gagal menyimpan rekaman.' }, errStatus(e) || 400);
      }
    }

    if (pathname.startsWith('/api/replay/')) {
      return jsonResponse({ error: 'Endpoint tidak ditemukan.' }, 404);
    }

    if (pathname === '/mcp') {
      const auth = await requireAuth(request, env.DB);
      if ('response' in auth) return auth.response;
      return handleMcpWorker(request, auth.cred, env, requestBaseUrl(request));
    }

    const fileMatch = pathname.match(/^\/replay-files\/([a-f0-9]{16})\/([a-f0-9]{20})\/(run\.json|video\.(?:webm|mp4))$/);
    if (fileMatch) {
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        return jsonResponse({ error: 'Metode tidak didukung.' }, 405);
      }
      const auth = await requireAuth(request, env.DB, 'read');
      if ('response' in auth) return auth.response;
      const [, projectId, runId, filename] = fileMatch;
      const key =
        filename === 'run.json'
          ? runJsonKey(projectId, runId)
          : videoObjectKey(projectId, runId, filename.endsWith('.mp4') ? 'mp4' : 'webm');
      const contentType = filename.endsWith('.json')
        ? 'application/json; charset=utf-8'
        : filename.endsWith('.mp4')
          ? 'video/mp4'
          : 'video/webm';
      return serveR2Object(request, env.BUCKET, key, contentType);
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
  },
};
