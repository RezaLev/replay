// Local-mode (vite dev) implementation of the folder-level public link. Mirrors workers/share.ts:
// /p/<token> (page) and /api/public/<token>/... (read-only data), plus owner actions on project.json.
import { createHash, randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, readdir, stat } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { guideImageType } from '../shared/guide.ts';
import { isAppium } from '../shared/recordingKind.ts';
import { exportReport, isFormat } from '../shared/report/format.ts';
import { redactForShare } from '../workers/lib/types.ts';
import { invalidateLibrary, library, readLocalGuide, readRun, reportData, root, validIds, validProjectId, writeJsonAtomic, type PublicShare } from './recordings.ts';
import { httpError } from './types.ts';

const PERIODS: Record<string, number | null> = { '1d': 86400000, '7d': 604800000, '30d': 2592000000, never: null };
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const sha = (t: string) => createHash('sha256').update(t).digest('hex');
const projectFile = (id: string) => path.join(root, id, 'project.json');

async function readProject(projectId: unknown): Promise<Record<string, unknown>> {
  if (typeof projectId !== 'string' || !validProjectId(projectId)) throw httpError(400, 'Identitas folder tidak valid.');
  try {
    return JSON.parse(await readFile(projectFile(projectId), 'utf8')) as Record<string, unknown>;
  } catch {
    throw httpError(404, 'Folder tidak ditemukan.');
  }
}

export async function setProjectPublic(projectId: unknown, expiresIn: unknown, baseUrl: string) {
  const project = await readProject(projectId);
  const key = typeof expiresIn === 'string' && expiresIn ? expiresIn : '7d';
  if (!Object.hasOwn(PERIODS, key)) throw httpError(400, 'Masa berlaku tidak valid.');
  const token = randomBytes(32).toString('base64url');
  const ttl = PERIODS[key];
  const expiresAt = ttl === null ? null : new Date(Date.now() + ttl).toISOString();
  const publicShare: PublicShare = { token, tokenHash: sha(token), expiresAt, link: `${baseUrl.replace(/\/+$/, '')}/p/${token}` };
  await writeJsonAtomic(projectFile(projectId as string), { ...project, publicShare }); // one link per folder: replaces the old one
  projectCache.clear();
  invalidateLibrary();
  return { ok: true as const, link: publicShare.link, expiresAt };
}

export async function setProjectPrivate(projectId: unknown) {
  const { publicShare: _drop, ...project } = await readProject(projectId);
  await writeJsonAtomic(projectFile(projectId as string), project);
  projectCache.clear();
  invalidateLibrary();
  return { ok: true as const };
}

// token hash -> project, so video range requests do not rescan every project.json; cleared on any change and
// short-lived so renames / deletes made elsewhere show up quickly
const projectCache = new Map<string, { id: string; name: string; expiresAt: string | null; at: number }>();

async function findProject(token: string): Promise<{ id: string; name: string } | null> {
  if (!TOKEN.test(token)) return null;
  const hash = sha(token);
  const hit = projectCache.get(hash);
  if (hit && Date.now() - hit.at < 5000) return !hit.expiresAt || Date.parse(hit.expiresAt) > Date.now() ? hit : null;
  for (const id of await readdir(root).catch(() => [] as string[])) {
    if (!validProjectId(id)) continue;
    try {
      const p = JSON.parse(await readFile(projectFile(id), 'utf8')) as { name?: string; publicShare?: PublicShare };
      const s = p.publicShare;
      if (!s || s.tokenHash !== hash) continue;
      if (s.expiresAt && !(Date.parse(s.expiresAt) > Date.now())) return null;
      const found = { id, name: p.name || '', expiresAt: s.expiresAt, at: Date.now() };
      projectCache.set(hash, found);
      return found;
    } catch {}
  }
  return null;
}

const json = (res: ServerResponse, status: number, data: unknown) => {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(data));
};
const notFound = (res: ServerResponse) => { res.statusCode = 404; res.end('Tidak tersedia'); };

async function sendFile(req: IncomingMessage, res: ServerResponse, file: string, type: string) {
  try {
    const st = await stat(file);
    res.setHeader('Content-Type', type);
    res.setHeader('Accept-Ranges', 'bytes');
    const m = type.startsWith('video/') ? /^bytes=(\d+)-(\d*)$/.exec(String(req.headers.range || '')) : null;
    if (!m) {
      res.setHeader('Content-Length', st.size);
      createReadStream(file).pipe(res);
      return;
    }
    const start = Number(m[1]);
    const end = m[2] ? Math.min(Number(m[2]), st.size - 1) : st.size - 1;
    if (start > end || start >= st.size) { res.statusCode = 416; res.end(); return; }
    res.statusCode = 206;
    res.setHeader('Content-Range', `bytes ${start}-${end}/${st.size}`);
    res.setHeader('Content-Length', end - start + 1);
    createReadStream(file, { start, end }).pipe(res);
  } catch {
    notFound(res);
  }
}

/** Returns true when the request was answered. For /p/<token> pages it returns false after validating, so the caller serves public.html. */
export async function handlePublicFolder(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
  const m = url.pathname.match(/^\/(p|api\/public)\/([A-Za-z0-9_-]{43})(\/.*)?$/);
  if (!m) return false;
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.statusCode = 405; res.end(); return true; }
  const project = await findProject(m[2]);
  if (!project) { notFound(res); return true; }
  if (m[1] === 'p') return false;

  const rest = m[3] || '';
  try {
    if (rest === '' || rest === '/') {
      const found = (await library()).find((p) => p.id === project.id);
      const runs = (found?.runs || []).filter((r) => !r.archivedAt).map((r) => ({
        id: r.id, title: r.title, status: r.status, startedAt: r.startedAt || null, duration: r.duration ?? null, hasVideo: Boolean(r.video), appium: isAppium(r), eventCount: r.eventCount || 0,
        ...(r.batchId ? { batchId: r.batchId } : {}), ...(r.batchLabel ? { batchLabel: r.batchLabel } : {}),
      }));
      json(res, 200, { name: project.name, runs });
      return true;
    }
    if (rest === '/report' || rest === '/export') {
      const data = await reportData(project.id);
      if (rest === '/report') { json(res, 200, data); return true; }
      const format = url.searchParams.get('format') || '';
      if (!isFormat(format)) { json(res, 400, { error: 'Format tidak didukung.' }); return true; }
      const file = await exportReport(data, format);
      res.statusCode = 200;
      res.setHeader('Content-Type', file.contentType);
      res.setHeader('Content-Disposition', `attachment; filename="${file.filename}"`);
      res.end(Buffer.from(file.body));
      return true;
    }
    const run = rest.match(/^\/(runs|video)\/([a-f0-9]{20})$/) || rest.match(/^\/(guide)\/([a-f0-9]{20})\/(\d{3}\.(?:jpg|webp))$/);
    if (!run || !validIds(project.id, run[2])) { notFound(res); return true; }
    const { record, dir } = await readRun(project.id, run[2]);
    if (record.archivedAt) { notFound(res); return true; }
    if (run[1] === 'runs') {
      const guide = await readLocalGuide(project.id, run[2]);
      json(res, 200, {
        title: record.title, projectName: project.name, reportTitle: record.reportTitle, status: record.status, startedAt: record.startedAt,
        events: redactForShare(record.events || []), annotations: redactForShare(record.annotations || {}), guideNotes: redactForShare(record.guideNotes || {}),
        hasVideo: !!record.video, appium: isAppium(record), videoStart: record.videoStart || null, approximate: record.approximate, guide: guide ? redactForShare(guide) : null,
      });
      return true;
    }
    if (run[1] === 'guide') { await sendFile(req, res, path.join(dir, 'guide', run[3]), guideImageType(run[3])); return true; }
    const ext = record.video?.endsWith('.mp4') ? 'mp4' : record.video?.endsWith('.webm') ? 'webm' : null;
    if (!ext) { notFound(res); return true; }
    await sendFile(req, res, path.join(dir, `video.${ext}`), ext === 'mp4' ? 'video/mp4' : 'video/webm');
    return true;
  } catch {
    notFound(res);
    return true;
  }
}
