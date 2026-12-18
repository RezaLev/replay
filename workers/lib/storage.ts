import type { D1Database, R2Bucket, WorkerEnv } from '../env.d.ts';
import { presignR2PutUrl } from './sigv4.ts';
import { buildReport, cleanSkema } from '../../shared/report/build.ts';
import type { ReportData, SkemaInput } from '../../shared/report/types.ts';
import {
  httpError,
  randomHex,
  randomToken,
  scrubUploaded,
  sha256Hex,
  type ProjectMeta,
  type ProjectWithRuns,
  type RunRecord,
  type RunSummary,
} from './types.ts';

const ID_RE = /^[a-f0-9]{16}$/;
const RUN_RE = /^[a-f0-9]{20}$/;
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
const PERIODS: Record<string, number | null> = { '1d': 86400000, '7d': 604800000, '30d': 2592000000, never: null };
const UPLOAD_TTL_MS = 10 * 60 * 1000;
export const MAX_VIDEO_BYTES = 250 * 1024 * 1024;
const FREE_R2_LIMIT_BYTES = 10 * 1024 * 1024 * 1024;
const DEFAULT_FREE_UPLOAD_CAP_BYTES = Math.floor(9.5 * 1024 * 1024 * 1024);

export const validIds = (projectId?: string, runId?: string) => ID_RE.test(projectId || '') && RUN_RE.test(runId || '');
export const validProjectId = (projectId?: string) => ID_RE.test(projectId || '');

export const runJsonKey = (projectId: string, runId: string) => `recordings/${projectId}/${runId}/run.json`;
export const videoObjectKey = (projectId: string, runId: string, ext: 'webm' | 'mp4') =>
  `recordings/${projectId}/${runId}/video.${ext}`;

interface ProjectRow {
  id: string;
  name: string;
  path: string;
  created_at: string;
}

interface RunRow {
  project_id: string;
  id: string;
  title: string;
  report_title: string | null;
  status: string;
  started_at: string | null;
  duration: number | null;
  approximate: number;
  video_start: string | null;
  video_key: string | null;
  video_ext: string | null;
  video_bytes: number;
  event_count: number;
  note_count: number;
  annotations: string | null;
  archived_at: string | null;
  deleted_at: string | null;
  share_visibility?: string | null;
  share_expires_at?: string | null;
}

interface PendingUploadRow {
  token_hash: string;
  project_id: string;
  project_name: string;
  project_path: string;
  run_id: string;
  title: string;
  report_title: string | null;
  status: string;
  started_at: string;
  duration: number | null;
  video_ext: string | null;
  video_key: string | null;
  expires_at: number;
}

function parseJsonObject<T>(raw: string | null | undefined): T | undefined {
  if (!raw) return undefined;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return undefined;
  }
}

function rowToRunSummary(row: RunRow): RunSummary {
  const annotations = parseJsonObject<Record<string, string>>(row.annotations);
  const summary: RunSummary = {
    id: row.id,
    projectId: row.project_id,
    title: row.title,
    ...(row.report_title ? { reportTitle: row.report_title } : {}),
    status: row.status,
    ...(row.started_at ? { startedAt: row.started_at } : {}),
    ...(row.duration !== null && row.duration !== undefined ? { duration: Number(row.duration) } : {}),
    approximate: Boolean(row.approximate),
    videoStart: row.video_start ?? null,
    video: row.video_ext ? `/replay-files/${row.project_id}/${row.id}/video.${row.video_ext}` : null,
    ...(annotations ? { annotations } : {}),
    ...(row.archived_at ? { archivedAt: row.archived_at } : {}),
    eventCount: Number(row.event_count || 0),
    noteCount: Number(row.note_count || 0),
    shareVisibility: row.share_visibility === 'public' ? 'public' : 'private',
    shareExpiresAt: row.share_expires_at || null,
  };
  if (row.deleted_at) summary.deleted = true;
  return summary;
}

export async function library(db: D1Database): Promise<ProjectWithRuns[]> {
  const [projectsRes, runsRes] = await Promise.all([
    db.prepare('SELECT id, name, path, created_at FROM projects ORDER BY name ASC').all<ProjectRow>(),
    db
      .prepare(
        `SELECT r.*, s.visibility AS share_visibility, s.expires_at AS share_expires_at
         FROM runs r
         LEFT JOIN shares s ON s.project_id = r.project_id AND s.run_id = r.id
         ORDER BY r.started_at DESC, r.created_at DESC`,
      )
      .all<RunRow>(),
  ]);

  const byProject = new Map<string, ProjectWithRuns>();
  for (const p of projectsRes.results) {
    byProject.set(p.id, { id: p.id, name: p.name, path: p.path, runs: [], trash: [] });
  }
  for (const r of runsRes.results) {
    const project = byProject.get(r.project_id);
    if (!project) continue;
    const summary = rowToRunSummary(r);
    if (r.deleted_at) project.trash.push(summary);
    else project.runs.push(summary);
  }
  return [...byProject.values()];
}

export async function readRun(
  db: D1Database,
  bucket: R2Bucket,
  projectId: string,
  runId: string,
  { includeDeleted = false } = {},
): Promise<{ record: RunRecord; row: RunRow }> {
  const row = await db
    .prepare('SELECT * FROM runs WHERE project_id = ? AND id = ?')
    .bind(projectId, runId)
    .first<RunRow>();
  if (!row || (!includeDeleted && row.deleted_at)) throw httpError(404, 'Rekaman atau folder tidak ditemukan.');

  const obj = await bucket.get(runJsonKey(projectId, runId));
  let record: RunRecord;
  if (obj) {
    record = (await obj.json<RunRecord>()) as RunRecord;
  } else {
    const summary = rowToRunSummary(row);
    record = { ...summary, events: [] };
  }
  if (record.id !== runId || record.projectId !== projectId) throw httpError(409, 'Identitas rekaman tidak sesuai.');
  return { record, row };
}

function cleanFolderName(name: unknown): string {
  if (typeof name !== 'string' || !name.trim() || name.trim().length > 100) {
    throw httpError(400, 'Nama folder wajib diisi dan maksimal 100 karakter.');
  }
  return name.trim();
}

export async function createProject(db: D1Database, name: unknown, projectPath: unknown = ''): Promise<ProjectWithRuns> {
  const cleanName = cleanFolderName(name);
  const rawPath = typeof projectPath === 'string' ? projectPath.trim() : '';
  if (rawPath.length > 300) throw httpError(400, 'Path proyek maksimal 300 karakter.');
  const cleanPath = rawPath.length > 1 ? rawPath.replace(/\/+$/, '') : rawPath;
  const id = cleanPath ? (await sha256Hex(cleanPath)).slice(0, 16) : randomHex(8);

  const existing = await db.prepare('SELECT id FROM projects WHERE id = ?').bind(id).first<{ id: string }>();
  if (existing) throw httpError(409, 'Folder untuk path tersebut sudah ada.');

  await db
    .prepare('INSERT INTO projects (id, name, path, created_at) VALUES (?, ?, ?, ?)')
    .bind(id, cleanName, cleanPath, new Date().toISOString())
    .run();
  return { id, name: cleanName, path: cleanPath, runs: [], trash: [] };
}

export async function renameProject(db: D1Database, projectId: unknown, name: unknown): Promise<ProjectMeta> {
  if (typeof projectId !== 'string' || !validProjectId(projectId)) throw httpError(400, 'Identitas folder tidak valid.');
  const cleanName = cleanFolderName(name);
  const project = await db.prepare('SELECT id, name, path FROM projects WHERE id = ?').bind(projectId).first<ProjectMeta>();
  if (!project) throw httpError(404, 'Folder tidak ditemukan.');
  await db.prepare('UPDATE projects SET name = ? WHERE id = ?').bind(cleanName, projectId).run();
  return { id: project.id, name: cleanName, path: project.path };
}

async function copyR2Object(bucket: R2Bucket, fromKey: string, toKey: string, contentType?: string): Promise<void> {
  const obj = await bucket.get(fromKey);
  if (!obj) return;
  await bucket.put(toKey, await obj.arrayBuffer(), {
    httpMetadata: { contentType: contentType || obj.httpMetadata?.contentType },
  });
}

async function moveRunBetweenProjects(
  db: D1Database,
  bucket: R2Bucket,
  sourceProjectId: string,
  destinationProjectId: string,
  row: RunRow,
): Promise<void> {
  const runId = row.id;
  const collision = await db
    .prepare('SELECT id FROM runs WHERE project_id = ? AND id = ?')
    .bind(destinationProjectId, runId)
    .first<{ id: string }>();
  if (collision) throw httpError(409, 'Rekaman sudah ada di folder tujuan.');

  const oldRunKey = runJsonKey(sourceProjectId, runId);
  const newRunKey = runJsonKey(destinationProjectId, runId);
  const ext = row.video_ext === 'mp4' ? 'mp4' : row.video_ext === 'webm' ? 'webm' : null;
  const newVideoKey = ext ? videoObjectKey(destinationProjectId, runId, ext) : null;

  const existingObj = await bucket.get(oldRunKey);
  if (existingObj) {
    const record = (await existingObj.json<RunRecord>()) as RunRecord;
    record.projectId = destinationProjectId;
    if (record.video) {
      record.video = record.video.replace(
        `/replay-files/${sourceProjectId}/${runId}/`,
        `/replay-files/${destinationProjectId}/${runId}/`,
      );
    }
    await bucket.put(newRunKey, JSON.stringify(record, null, 2), {
      httpMetadata: { contentType: 'application/json; charset=utf-8' },
    });
  }
  if (row.video_key && newVideoKey) {
    await copyR2Object(bucket, row.video_key, newVideoKey, ext === 'mp4' ? 'video/mp4' : 'video/webm');
  }

  await db.batch([
    db
      .prepare('UPDATE runs SET project_id = ?, video_key = ? WHERE project_id = ? AND id = ?')
      .bind(destinationProjectId, newVideoKey, sourceProjectId, runId),
    db
      .prepare('UPDATE shares SET project_id = ? WHERE project_id = ? AND run_id = ?')
      .bind(destinationProjectId, sourceProjectId, runId),
  ]);

  const toDelete = [oldRunKey];
  if (row.video_key) toDelete.push(row.video_key);
  await bucket.delete(toDelete);
}

export async function deleteProject(
  db: D1Database,
  bucket: R2Bucket,
  projectId: unknown,
  destinationId: unknown = '',
): Promise<{ ok: true }> {
  if (typeof projectId !== 'string' || !validProjectId(projectId)) throw httpError(400, 'Identitas folder tidak valid.');
  const existing = await db.prepare('SELECT id FROM projects WHERE id = ?').bind(projectId).first<{ id: string }>();
  if (!existing) throw httpError(404, 'Folder tidak ditemukan.');

  if (destinationId) {
    if (typeof destinationId !== 'string' || !validProjectId(destinationId) || destinationId === projectId) {
      throw httpError(400, 'Pilih folder tujuan yang berbeda.');
    }
    const dest = await db.prepare('SELECT id FROM projects WHERE id = ?').bind(destinationId).first<{ id: string }>();
    if (!dest) throw httpError(404, 'Folder tujuan tidak ditemukan.');
    const { results: activeRuns } = await db
      .prepare('SELECT * FROM runs WHERE project_id = ? AND deleted_at IS NULL')
      .bind(projectId)
      .all<RunRow>();
    for (const row of activeRuns) {
      await moveRunBetweenProjects(db, bucket, projectId, destinationId, row);
    }
  }

  const { results: remaining } = await db
    .prepare('SELECT id, video_key FROM runs WHERE project_id = ?')
    .bind(projectId)
    .all<{ id: string; video_key: string | null }>();
  const r2Keys: string[] = [];
  for (const r of remaining) {
    r2Keys.push(runJsonKey(projectId, r.id));
    if (r.video_key) r2Keys.push(r.video_key);
  }
  if (r2Keys.length) await bucket.delete(r2Keys);

  await db.batch([
    db.prepare('DELETE FROM shares WHERE project_id = ?').bind(projectId),
    db.prepare('DELETE FROM runs WHERE project_id = ?').bind(projectId),
    db.prepare('DELETE FROM projects WHERE id = ?').bind(projectId),
  ]);
  return { ok: true };
}

export async function emptyTrash(db: D1Database, bucket: R2Bucket): Promise<{ ok: true }> {
  const { results } = await db
    .prepare('SELECT project_id, id, video_key FROM runs WHERE deleted_at IS NOT NULL')
    .all<{ project_id: string; id: string; video_key: string | null }>();
  const r2Keys: string[] = [];
  for (const r of results) {
    r2Keys.push(runJsonKey(r.project_id, r.id));
    if (r.video_key) r2Keys.push(r.video_key);
  }
  if (r2Keys.length) await bucket.delete(r2Keys);
  await db.prepare('DELETE FROM runs WHERE deleted_at IS NOT NULL').run();
  return { ok: true };
}

export interface ManageRunInput {
  action?: string;
  projectId?: string;
  runId?: string;
  title?: string;
  destinationId?: string;
  expiresIn?: string;
  index?: number;
  note?: string;
}

export async function manageRunAction(
  env: Pick<WorkerEnv, 'DB' | 'BUCKET' | 'SHARE_PUBLIC_URL'>,
  input: ManageRunInput,
): Promise<{ ok: true; link?: string; expiresAt?: string | null }> {
  const { DB: db, BUCKET: bucket } = env;
  const { action, projectId, runId, title, destinationId, expiresIn, index, note } = input;
  if (action === 'empty-trash') return emptyTrash(db, bucket);
  if (!validIds(projectId, runId)) throw httpError(400, 'Identitas rekaman tidak valid.');

  const includeDeleted = action === 'restore' || action === 'purge';
  const row = await db
    .prepare('SELECT * FROM runs WHERE project_id = ? AND id = ?')
    .bind(projectId!, runId!)
    .first<RunRow>();
  if (!row || (!includeDeleted && row.deleted_at) || (includeDeleted && !row.deleted_at)) {
    throw httpError(404, 'Rekaman atau folder tidak ditemukan.');
  }

  if (action === 'restore') {
    await db.prepare('UPDATE runs SET deleted_at = NULL WHERE project_id = ? AND id = ?').bind(projectId!, runId!).run();
    return { ok: true };
  }
  if (action === 'purge' || action === 'delete') {
    const keys = [runJsonKey(projectId!, runId!)];
    if (row.video_key) keys.push(row.video_key);
    await bucket.delete(keys);
    await db.batch([
      db.prepare('DELETE FROM shares WHERE project_id = ? AND run_id = ?').bind(projectId!, runId!),
      db.prepare('DELETE FROM runs WHERE project_id = ? AND id = ?').bind(projectId!, runId!),
    ]);
    return { ok: true };
  }
  if (action === 'move') {
    if (!validProjectId(destinationId) || destinationId === projectId) {
      throw httpError(400, 'Pilih folder tujuan yang berbeda.');
    }
    const dest = await db.prepare('SELECT id FROM projects WHERE id = ?').bind(destinationId!).first<{ id: string }>();
    if (!dest) throw httpError(404, 'Folder tujuan tidak ditemukan.');
    await moveRunBetweenProjects(db, bucket, projectId!, destinationId!, row);
    return { ok: true };
  }

  const { record } = await readRun(db, bucket, projectId!, runId!);
  let shareOut: { link: string; expiresAt: string | null } | null = null;

  if (action === 'share-public') {
    if (record.archivedAt || row.archived_at) throw httpError(409, 'Pulihkan rekaman dari arsip sebelum membagikannya.');
    const periodKey = expiresIn || '7d';
    if (!Object.hasOwn(PERIODS, periodKey)) throw httpError(400, 'Masa berlaku tidak valid.');
    const shareBase = (env.SHARE_PUBLIC_URL || '').trim().replace(/\/+$/, '');
    if (!/^https?:\/\/.+/.test(shareBase)) {
      throw httpError(503, 'SHARE_PUBLIC_URL belum dikonfigurasi pada Worker.');
    }
    const rawToken = randomToken(32);
    const tokenHash = await sha256Hex(rawToken);
    const ttl = PERIODS[periodKey];
    const expiresAt = ttl === null ? null : new Date(Date.now() + ttl).toISOString();
    record.share = { visibility: 'public', tokenHash, expiresAt };
    await db.batch([
      db.prepare('DELETE FROM shares WHERE project_id = ? AND run_id = ?').bind(projectId!, runId!),
      db
        .prepare(
          'INSERT INTO shares (token_hash, project_id, run_id, visibility, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        )
        .bind(tokenHash, projectId!, runId!, 'public', expiresAt, new Date().toISOString()),
    ]);
    shareOut = { link: `${shareBase}/s/${rawToken}`, expiresAt };
  } else if (action === 'share-private') {
    delete record.share;
    await db.prepare('DELETE FROM shares WHERE project_id = ? AND run_id = ?').bind(projectId!, runId!).run();
  } else if (action === 'rename') {
    if (typeof title !== 'string' || !title.trim() || title.trim().length > 200) {
      throw httpError(400, 'Nama wajib diisi dan maksimal 200 karakter.');
    }
    record.title = title.trim();
    delete record.reportTitle;
    await db
      .prepare('UPDATE runs SET title = ?, report_title = NULL WHERE project_id = ? AND id = ?')
      .bind(record.title, projectId!, runId!)
      .run();
  } else if (action === 'archive') {
    const nowIso = new Date().toISOString();
    record.archivedAt = nowIso;
    delete record.share;
    await db.batch([
      db.prepare('UPDATE runs SET archived_at = ? WHERE project_id = ? AND id = ?').bind(nowIso, projectId!, runId!),
      db.prepare('DELETE FROM shares WHERE project_id = ? AND run_id = ?').bind(projectId!, runId!),
    ]);
  } else if (action === 'unarchive') {
    delete record.archivedAt;
    await db.prepare('UPDATE runs SET archived_at = NULL WHERE project_id = ? AND id = ?').bind(projectId!, runId!).run();
  } else if (action === 'annotate') {
    if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index > 9999 || typeof note !== 'string' || note.length > 2000) {
      throw httpError(400, 'Catatan tidak valid.');
    }
    record.annotations ??= {};
    if (note.trim()) record.annotations[index] = note.trim();
    else delete record.annotations[index];
    if (!Object.keys(record.annotations).length) delete record.annotations;
    const noteCount = record.annotations ? Object.keys(record.annotations).length : 0;
    const annotationsJson = record.annotations ? JSON.stringify(record.annotations) : null;
    await db
      .prepare('UPDATE runs SET annotations = ?, note_count = ? WHERE project_id = ? AND id = ?')
      .bind(annotationsJson, noteCount, projectId!, runId!)
      .run();
  } else {
    throw httpError(400, 'Aksi tidak dikenal.');
  }

  await bucket.put(runJsonKey(projectId!, runId!), JSON.stringify(record, null, 2), {
    httpMetadata: { contentType: 'application/json; charset=utf-8' },
  });
  return shareOut ? { ok: true, link: shareOut.link, expiresAt: shareOut.expiresAt } : { ok: true };
}

export async function storageStats(db: D1Database) {
  const [projectsRes, runsRes] = await Promise.all([
    db.prepare('SELECT id, name FROM projects').all<{ id: string; name: string }>(),
    db
      .prepare(
        `SELECT project_id,
                SUM(CASE WHEN deleted_at IS NULL THEN video_bytes ELSE 0 END) AS active_bytes,
                SUM(CASE WHEN deleted_at IS NOT NULL THEN video_bytes ELSE 0 END) AS trash_bytes,
                SUM(CASE WHEN deleted_at IS NULL THEN 1 ELSE 0 END) AS active_count,
                SUM(CASE WHEN deleted_at IS NOT NULL THEN 1 ELSE 0 END) AS trash_count
         FROM runs
         GROUP BY project_id`,
      )
      .all<{ project_id: string; active_bytes: number; trash_bytes: number; active_count: number; trash_count: number }>(),
  ]);

  const byProject = new Map(runsRes.results.map((r) => [r.project_id, r]));
  let activeBytes = 0;
  let trashBytes = 0;
  let recordingCount = 0;
  let trashCount = 0;
  const projects = projectsRes.results.map((p) => {
    const agg = byProject.get(p.id);
    const bytes = Number(agg?.active_bytes || 0);
    const count = Number(agg?.active_count || 0);
    activeBytes += bytes;
    trashBytes += Number(agg?.trash_bytes || 0);
    recordingCount += count;
    trashCount += Number(agg?.trash_count || 0);
    return { id: p.id, name: p.name, bytes, count };
  });
  projects.sort((a, b) => b.bytes - a.bytes);
  return {
    totalBytes: activeBytes + trashBytes,
    activeBytes,
    trashBytes,
    recordingCount,
    trashCount,
    limitBytes: FREE_R2_LIMIT_BYTES,
    projects,
  };
}

interface RawEventLike {
  langkah?: string;
  waktu?: string;
  timestamp?: string;
  time?: string;
  metode?: string;
  url?: string;
  status?: number;
  payload?: unknown;
  response?: unknown;
  type?: string;
  jenis?: string;
  level?: string;
  message?: string;
  pesan?: string;
}

function summarizeRunFailure(projectName: string, record: RunRecord) {
  const raw = (Array.isArray(record.events) ? record.events : []) as RawEventLike[];
  const annotations = record.annotations || {};
  const steps = raw
    .filter((e) => typeof e?.langkah === 'string')
    .map((e, index) => ({
      index,
      langkah: e.langkah!,
      waktu: e.waktu || e.timestamp || e.time || null,
      ...(annotations[index] ? { note: annotations[index] } : {}),
    }));
  const failedRequests = raw
    .filter((e) => e?.metode && e?.url && (e.status ?? 0) >= 400)
    .map((e) => ({
      metode: e.metode,
      url: e.url,
      status: e.status,
      waktu: e.waktu || e.timestamp || e.time || null,
      payload: e.payload ?? null,
      response: e.response ?? null,
    }));
  const consoleErrors = raw
    .filter((e) => (e?.type === 'console' || e?.jenis === 'console') && (e.level === 'error' || e.level === 'warning'))
    .map((e) => ({
      level: e.level,
      message: e.message || e.pesan || '',
      waktu: e.waktu || e.timestamp || e.time || null,
    }));
  return {
    projectId: record.projectId,
    projectName,
    runId: record.id,
    title: record.title,
    status: record.status,
    startedAt: record.startedAt || null,
    duration: record.duration ?? null,
    steps,
    failedRequests: failedRequests.slice(0, 30),
    consoleErrors: consoleErrors.slice(0, 30),
  };
}

export async function getFailureSummary(
  db: D1Database,
  bucket: R2Bucket,
  { projectId, runId, limit = 5 }: { projectId?: string; runId?: string; limit?: number } = {},
) {
  if (projectId && runId) {
    if (!validIds(projectId, runId)) throw httpError(400, 'projectId/runId tidak valid.');
    const proj = await db.prepare('SELECT name FROM projects WHERE id = ?').bind(projectId).first<{ name: string }>();
    const { record } = await readRun(db, bucket, projectId, runId);
    return summarizeRunFailure(proj?.name || '', record);
  }
  if (projectId && !validProjectId(projectId)) throw httpError(400, 'projectId tidak valid.');

  const clamped = Math.min(Math.max(1, limit), 20);
  const query = projectId
    ? `SELECT r.project_id, r.id, p.name AS project_name
       FROM runs r JOIN projects p ON p.id = r.project_id
       WHERE r.deleted_at IS NULL AND r.archived_at IS NULL AND r.status = 'failed' AND r.project_id = ?
       ORDER BY r.started_at DESC LIMIT ?`
    : `SELECT r.project_id, r.id, p.name AS project_name
       FROM runs r JOIN projects p ON p.id = r.project_id
       WHERE r.deleted_at IS NULL AND r.archived_at IS NULL AND r.status = 'failed'
       ORDER BY r.started_at DESC LIMIT ?`;

  const stmt = projectId ? db.prepare(query).bind(projectId, clamped) : db.prepare(query).bind(clamped);
  const { results } = await stmt.all<{ project_id: string; id: string; project_name: string }>();
  const out = [];
  for (const row of results) {
    try {
      const { record } = await readRun(db, bucket, row.project_id, row.id);
      out.push(summarizeRunFailure(row.project_name, record));
    } catch {}
  }
  return out;
}

export interface InitUploadInput {
  projectId?: string;
  projectName?: string;
  projectPath?: string;
  runId?: string;
  title?: string;
  reportTitle?: string;
  status?: string;
  startedAt?: string;
  duration?: number;
  hasVideo?: boolean;
  videoExt?: string;
  baseUrl?: string;
}

export async function initUpload(env: WorkerEnv, input: InitUploadInput) {
  const { DB: db } = env;
  const now = Date.now();
  await db.prepare('DELETE FROM pending_uploads WHERE expires_at <= ?').bind(now).run();

  const parsedCap = Number(env.R2_MAX_BYTES || 0);
  const uploadCapBytes = parsedCap > 0 && Number.isFinite(parsedCap) ? parsedCap : DEFAULT_FREE_UPLOAD_CAP_BYTES;
  const usage = await db.prepare('SELECT COALESCE(SUM(video_bytes), 0) AS total_bytes FROM runs').first<{ total_bytes: number }>();
  if (Number(usage?.total_bytes || 0) >= uploadCapBytes) {
    throw httpError(507, 'Batas aman paket gratis R2 tercapai. Hapus rekaman lama sebelum mengunggah lagi.');
  }

  const cleanTitle = typeof input.title === 'string' && input.title.trim() ? input.title.trim().slice(0, 200) : '';
  if (!cleanTitle) throw httpError(400, 'Judul rekaman wajib diisi.');

  let projectId = typeof input.projectId === 'string' && validProjectId(input.projectId) ? input.projectId : '';
  const rawPath = typeof input.projectPath === 'string' ? input.projectPath.trim().slice(0, 300) : '';
  const cleanPath = rawPath.length > 1 ? rawPath.replace(/\/+$/, '') : rawPath;
  const cleanProjectName =
    typeof input.projectName === 'string' && input.projectName.trim()
      ? input.projectName.trim().slice(0, 100)
      : cleanPath
        ? cleanPath.split('/').filter(Boolean).pop() || 'Unggahan'
        : 'Unggahan';

  if (projectId) {
    const existing = await db.prepare('SELECT id FROM projects WHERE id = ?').bind(projectId).first<{ id: string }>();
    if (!existing && !input.projectName) throw httpError(404, 'Folder proyek tidak ditemukan.');
  } else {
    const seed = cleanPath || `manual:${cleanProjectName}`;
    projectId = (await sha256Hex(seed)).slice(0, 16);
  }

  const runId = typeof input.runId === 'string' && RUN_RE.test(input.runId) ? input.runId : randomHex(10);
  const hasVideo = input.hasVideo !== false;
  let videoExt: 'webm' | 'mp4' | null = null;
  if (hasVideo) {
    const ext = (input.videoExt || 'webm').toLowerCase().replace(/^\./, '');
    if (ext !== 'webm' && ext !== 'mp4') throw httpError(400, 'Format video harus webm atau mp4.');
    videoExt = ext;
  }

  const status =
    typeof input.status === 'string' && ['passed', 'failed', 'skipped', 'unknown'].includes(input.status) ? input.status : 'passed';
  const startedAt =
    typeof input.startedAt === 'string' && Number.isFinite(Date.parse(input.startedAt)) ? input.startedAt : new Date().toISOString();
  const duration = typeof input.duration === 'number' && Number.isFinite(input.duration) && input.duration >= 0 ? input.duration : null;
  const reportTitle = typeof input.reportTitle === 'string' ? input.reportTitle.trim().slice(0, 200) || null : null;

  const uploadToken = randomToken(32);
  const tokenHash = await sha256Hex(uploadToken);
  const expiresAt = now + UPLOAD_TTL_MS;
  const videoKey = videoExt ? videoObjectKey(projectId, runId, videoExt) : null;

  await db
    .prepare(
      `INSERT INTO pending_uploads
       (token_hash, project_id, project_name, project_path, run_id, title, report_title, status, started_at, duration, video_ext, video_key, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      tokenHash,
      projectId,
      cleanProjectName,
      cleanPath,
      runId,
      cleanTitle,
      reportTitle,
      status,
      startedAt,
      duration,
      videoExt,
      videoKey,
      expiresAt,
    )
    .run();

  let uploadUrl: string | null = null;
  if (hasVideo && videoKey) {
    const bucketName = env.R2_BUCKET_NAME || env.R2_BUCKET;
    const endpoint = env.R2_ENDPOINT || (env.R2_ACCOUNT_ID ? `https://${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com` : '');
    if (endpoint && bucketName && env.R2_ACCESS_KEY_ID && env.R2_SECRET_ACCESS_KEY) {
      uploadUrl = await presignR2PutUrl(
        {
          endpoint,
          region: env.R2_REGION || 'auto',
          bucketName,
          accessKeyId: env.R2_ACCESS_KEY_ID,
          secretAccessKey: env.R2_SECRET_ACCESS_KEY,
        },
        videoKey,
        Math.floor(UPLOAD_TTL_MS / 1000),
      );
    } else {
      const base = (input.baseUrl || '').replace(/\/+$/, '');
      uploadUrl = `${base}/api/replay/upload/${uploadToken}`;
    }
  }

  return {
    uploadToken,
    uploadUrl,
    method: hasVideo ? 'PUT' : null,
    contentType: videoExt === 'mp4' ? 'video/mp4' : videoExt === 'webm' ? 'video/webm' : null,
    expiresAt: new Date(expiresAt).toISOString(),
    projectId,
    runId,
  };
}

async function getPendingUpload(db: D1Database, uploadToken: string): Promise<PendingUploadRow> {
  if (!TOKEN_RE.test(uploadToken || '')) throw httpError(401, 'Token upload tidak valid atau kedaluwarsa.');
  const tokenHash = await sha256Hex(uploadToken);
  const row = await db.prepare('SELECT * FROM pending_uploads WHERE token_hash = ?').bind(tokenHash).first<PendingUploadRow>();
  if (!row || Number(row.expires_at) <= Date.now()) {
    if (row) await db.prepare('DELETE FROM pending_uploads WHERE token_hash = ?').bind(tokenHash).run();
    throw httpError(401, 'Token upload tidak valid atau kedaluwarsa.');
  }
  return row;
}

export async function writeUploadedVideoToR2(env: WorkerEnv, uploadToken: string, request: Request): Promise<{ ok: true; bytes: number }> {
  const row = await getPendingUpload(env.DB, uploadToken);
  if (!row.video_ext || !row.video_key) throw httpError(400, 'Sesi upload ini tidak menerima file video.');
  const contentLength = Number(request.headers.get('content-length') || 0);
  if (contentLength > MAX_VIDEO_BYTES) throw httpError(413, 'Ukuran video melebihi batas 250 MB.');
  if (!request.body) throw httpError(400, 'File video kosong.');

  const bodyBuf = await request.arrayBuffer();
  if (bodyBuf.byteLength === 0) throw httpError(400, 'File video kosong.');
  if (bodyBuf.byteLength > MAX_VIDEO_BYTES) throw httpError(413, 'Ukuran video melebihi batas 250 MB.');

  const contentType = row.video_ext === 'mp4' ? 'video/mp4' : 'video/webm';
  await env.BUCKET.put(row.video_key, bodyBuf, { httpMetadata: { contentType } });
  return { ok: true, bytes: bodyBuf.byteLength };
}

export async function commitUpload(
  env: WorkerEnv,
  input: { uploadToken?: string; events?: unknown[]; videoStart?: string | null; approximate?: boolean; skema?: unknown },
) {
  const { DB: db, BUCKET: bucket } = env;
  const row = await getPendingUpload(db, String(input.uploadToken || ''));

  let videoBytes = 0;
  if (row.video_key) {
    const head = await bucket.head(row.video_key);
    if (!head) throw httpError(400, 'File video belum diunggah ke uploadUrl.');
    videoBytes = head.size;
  }

  let annotations: Record<string, string> | undefined;
  const prevObj = await bucket.get(runJsonKey(row.project_id, row.run_id));
  if (prevObj) {
    try {
      const prev = (await prevObj.json<RunRecord>()) as RunRecord;
      if (prev.annotations && typeof prev.annotations === 'object') annotations = prev.annotations;
    } catch {}
  }

  const events = Array.isArray(input.events) ? (scrubUploaded(input.events) as unknown[]) : [];
  const record: RunRecord = {
    id: row.run_id,
    projectId: row.project_id,
    title: row.title,
    ...(row.report_title ? { reportTitle: row.report_title } : {}),
    status: row.status,
    startedAt: row.started_at,
    ...(row.duration !== null && row.duration !== undefined ? { duration: Number(row.duration) } : {}),
    approximate: Boolean(input.approximate),
    videoStart: typeof input.videoStart === 'string' ? input.videoStart : null,
    video: row.video_ext ? `/replay-files/${row.project_id}/${row.run_id}/video.${row.video_ext}` : null,
    events,
    ...(annotations ? { annotations } : {}),
  };

  await bucket.put(runJsonKey(row.project_id, row.run_id), JSON.stringify(record, null, 2), {
    httpMetadata: { contentType: 'application/json; charset=utf-8' },
  });

  const skema = cleanSkema(input.skema);
  const nowIso = new Date().toISOString();
  const noteCount = annotations ? Object.keys(annotations).length : 0;
  await db.batch([
    db
      .prepare('INSERT INTO projects (id, name, path, created_at) VALUES (?, ?, ?, ?) ON CONFLICT (id) DO NOTHING')
      .bind(row.project_id, row.project_name, row.project_path, nowIso),
    db
      .prepare(
        `INSERT INTO runs
         (project_id, id, title, report_title, status, started_at, duration, approximate, video_start, video_key, video_ext, video_bytes, event_count, note_count, annotations, archived_at, deleted_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?)
         ON CONFLICT (project_id, id) DO UPDATE SET
           title = excluded.title,
           report_title = excluded.report_title,
           status = excluded.status,
           started_at = excluded.started_at,
           duration = excluded.duration,
           approximate = excluded.approximate,
           video_start = excluded.video_start,
           video_key = excluded.video_key,
           video_ext = excluded.video_ext,
           video_bytes = excluded.video_bytes,
           event_count = excluded.event_count,
           note_count = excluded.note_count,
           annotations = excluded.annotations,
           deleted_at = NULL`,
      )
      .bind(
        row.project_id,
        row.run_id,
        row.title,
        row.report_title,
        row.status,
        row.started_at,
        row.duration,
        input.approximate ? 1 : 0,
        typeof input.videoStart === 'string' ? input.videoStart : null,
        row.video_key,
        row.video_ext,
        videoBytes,
        events.length,
        noteCount,
        annotations ? JSON.stringify(annotations) : null,
        nowIso,
      ),
    ...(skema
      ? [
          db
            .prepare(
              `INSERT INTO scenarios (project_id, run_id, langkah, ekspektasi, bukti, created_at)
               VALUES (?, ?, ?, ?, ?, ?)
               ON CONFLICT (project_id, run_id) DO UPDATE SET
                 langkah = excluded.langkah, ekspektasi = excluded.ekspektasi, bukti = excluded.bukti`,
            )
            .bind(row.project_id, row.run_id, JSON.stringify(skema.langkah), JSON.stringify(skema.ekspektasi), skema.bukti, nowIso),
        ]
      : []),
    db.prepare('DELETE FROM pending_uploads WHERE token_hash = ?').bind(row.token_hash),
  ]);

  return {
    ok: true,
    projectId: row.project_id,
    runId: row.run_id,
    url: `/recordings/${row.project_id}/${row.run_id}`,
  };
}

export async function lookupPublicShare(
  db: D1Database,
  bucket: R2Bucket,
  token: string,
): Promise<{ projectId: string; runId: string; projectName: string; record: RunRecord; videoKey: string | null } | null> {
  if (!TOKEN_RE.test(token)) return null;
  const hash = await sha256Hex(token);
  const row = await db
    .prepare(
      `SELECT s.project_id, s.run_id, s.visibility, s.expires_at,
              r.archived_at, r.deleted_at, r.video_key,
              p.name AS project_name
       FROM shares s
       JOIN runs r ON r.project_id = s.project_id AND r.id = s.run_id
       JOIN projects p ON p.id = s.project_id
       WHERE s.token_hash = ?`,
    )
    .bind(hash)
    .first<{
      project_id: string;
      run_id: string;
      visibility: string;
      expires_at: string | null;
      archived_at: string | null;
      deleted_at: string | null;
      video_key: string | null;
      project_name: string;
    }>();

  if (!row || row.visibility !== 'public' || row.archived_at || row.deleted_at) return null;
  if (row.expires_at) {
    const exp = Date.parse(row.expires_at);
    if (!Number.isFinite(exp) || exp <= Date.now()) return null;
  }

  const obj = await bucket.get(runJsonKey(row.project_id, row.run_id));
  if (!obj) return null;
  const record = (await obj.json<RunRecord>()) as RunRecord;
  return {
    projectId: row.project_id,
    runId: row.run_id,
    projectName: row.project_name || '',
    record,
    videoKey: row.video_key,
  };
}

export async function reportData(db: D1Database, projectId: string): Promise<ReportData> {
  if (!/^[a-f0-9]{16}$/.test(projectId)) throw httpError(400, 'Proyek tidak valid.');
  const project = await db.prepare('SELECT id, name FROM projects WHERE id = ?').bind(projectId).first<{ id: string; name: string }>();
  if (!project) throw httpError(404, 'Proyek tidak ditemukan.');
  const { results } = await db
    .prepare(
      `SELECT r.id, r.title, r.status, r.started_at, r.duration, s.langkah, s.ekspektasi, s.bukti
       FROM runs r LEFT JOIN scenarios s ON s.project_id = r.project_id AND s.run_id = r.id
       WHERE r.project_id = ? AND r.deleted_at IS NULL AND r.archived_at IS NULL`,
    )
    .bind(projectId)
    .all<{ id: string; title: string; status: string; started_at: string | null; duration: number | null; langkah: string | null; ekspektasi: string | null; bukti: string | null }>();
  const inputs: SkemaInput[] = results.map((r) => {
    const skema = r.langkah === null ? null : cleanSkema({ langkah: safeJson(r.langkah), ekspektasi: safeJson(r.ekspektasi), bukti: r.bukti });
    return {
      runId: r.id, title: r.title, status: r.status, startedAt: r.started_at, duration: r.duration,
      langkah: skema?.langkah ?? [], ekspektasi: skema?.ekspektasi ?? [], bukti: skema?.bukti ?? null, hasSkema: Boolean(skema),
    };
  });
  return buildReport(project.id, project.name, inputs);
}

function safeJson(v: string | null): unknown {
  try {
    return v ? JSON.parse(v) : [];
  } catch {
    return [];
  }
}
