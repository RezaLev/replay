import { readFile, writeFile, rename, mkdir, access, readdir, rm, stat } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes, createHash } from 'node:crypto';
import { buildReport, cleanSkema } from '../shared/report/build.ts';
import type { CatalogEntry, ReportData, Sighting, SkemaInput } from '../shared/report/types.ts';
import { RUN_TITLE_MAX, cleanCatalog, cleanCatalogMode } from '../shared/report/catalog.ts';
import { KIT_VERSION } from '../shared/kitVersion.ts';
import {
  GUIDE_IMAGE_RE,
  GUIDE_MAX_IMAGE_BYTES,
  RECORDING_MAX_BYTES,
  mb,
  cleanGuide,
  decodeGuideImages,
  guideImageType,
  imageMagicOk,
  parseGuideImageNames,
  validGuideNote,
  withGuideNote,
  type GuideUpload,
} from '../shared/guide.ts';
import { orderedEvents, parseFailureAnalysis } from '../shared/failureAnalysis.ts';
import { normalizeRunStatus } from '../shared/status.ts';
import { byStatusThenCreated } from '../shared/runOrder.ts';
import { buildRunHistory, type RunHistory } from '../shared/history.ts';
import { INVALID_BATCH_MESSAGE, parseBatch } from '../shared/batch.ts';
import { errCode, httpError, type ProjectMeta, type ProjectWithRuns, type RunRecord, type RunSummary } from './types.ts';

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'recordings');
const ID = /^[a-f0-9]{16}$/;
const RUN = /^[a-f0-9]{20}$/;
export const validIds = (projectId?: string, runId?: string) => ID.test(projectId || '') && RUN.test(runId || '');
export const validProjectId = (projectId?: string) => ID.test(projectId || '');

let libraryCache: { at: number; data: ProjectWithRuns[] | null } = { at: 0, data: null };
export function invalidateLibrary(): void {
  libraryCache.at = 0;
}

/** Folder-level public link kept in project.json (local mode). token is stored so the owner can copy the link again. */
export interface PublicShare { token: string; tokenHash: string; expiresAt: string | null; link: string }

export async function library(): Promise<ProjectWithRuns[]> {
  if (libraryCache.data && Date.now() - libraryCache.at < 1500) return libraryCache.data;
  const projects: ProjectWithRuns[] = [];
  for (const id of await readdir(root).catch(() => [] as string[])) {
    if (!ID.test(id)) continue;
    try {
      const { publicShare, ...project } = JSON.parse(await readFile(path.join(root, id, 'project.json'), 'utf8')) as ProjectMeta & { publicShare?: PublicShare };
      const live = publicShare && (!publicShare.expiresAt || Date.parse(publicShare.expiresAt) > Date.now());
      const runs: RunSummary[] = [];
      for (const run of await readdir(path.join(root, id))) {
        if (!RUN.test(run)) continue;
        try {
          const file = path.join(root, id, run, 'run.json');
          const { events, share, failureAnalysis: _a, ...summary } = JSON.parse(await readFile(file, 'utf8')) as RunRecord;
          const born = await stat(file).catch(() => null); // local mode has no created_at: use the file's creation time
          runs.push({
            ...summary,
            ...(born ? { createdAt: new Date(born.birthtimeMs || born.mtimeMs).toISOString() } : {}),
            eventCount: Array.isArray(events) ? events.length : 0,
            noteCount: summary.annotations ? Object.keys(summary.annotations).length : 0,
            shareVisibility: share?.visibility === 'public' ? 'public' : 'private',
            shareExpiresAt: share?.expiresAt || null,
          });
        } catch {}
      }
      runs.sort(byStatusThenCreated);
      const trash: RunSummary[] = [];
      for (const run of await readdir(path.join(root, '.trash', id)).catch(() => [] as string[])) {
        if (!RUN.test(run)) continue;
        try {
          const { events: _e, share: _s, failureAnalysis: _a, ...summary } = JSON.parse(await readFile(path.join(root, '.trash', id, run, 'run.json'), 'utf8')) as RunRecord;
          trash.push({ ...summary, deleted: true });
        } catch {}
      }
      projects.push({
        ...project,
        publicVisibility: live ? 'public' : 'private',
        publicExpiresAt: live ? publicShare.expiresAt : null,
        ...(live ? { publicLink: publicShare.link } : {}),
        sharedWithCount: 0,
        runs,
        trash,
      });
    } catch {}
  }
  const sorted = projects.sort((a, b) => a.name.localeCompare(b.name));
  libraryCache = { at: Date.now(), data: sorted };
  return sorted;
}

export async function readRun(projectId: string, runId: string, { trash = false } = {}): Promise<{ record: RunRecord; dir: string }> {
  const dir = trash ? path.join(root, '.trash', projectId, runId) : path.join(root, projectId, runId);
  const record = JSON.parse(await readFile(path.join(dir, 'run.json'), 'utf8')) as RunRecord;
  if (record.id !== runId || record.projectId !== projectId) throw httpError(409, 'Identitas rekaman tidak sesuai.');
  return { record, dir };
}

export async function readLocalGuide(projectId: string, runId: string) {
  try {
    return cleanGuide(JSON.parse(await readFile(path.join(root, projectId, runId, 'guide.json'), 'utf8')));
  } catch {
    return null;
  }
}

export async function writeRun(dir: string, record: RunRecord): Promise<void> {
  const tmp = path.join(dir, `.run-${process.pid}-${Date.now()}.tmp`);
  await writeFile(tmp, JSON.stringify(record, null, 2));
  await rename(tmp, path.join(dir, 'run.json'));
}

export async function shareBaseUrl(): Promise<string> {
  try {
    const tunnel = JSON.parse(await readFile(path.join(root, '..', '.share-tunnel.json'), 'utf8')) as { url: string; pid: number };
    if (!/^https:\/\/[a-z0-9-]+\.trycloudflare\.com$/.test(tunnel.url) || !Number.isInteger(tunnel.pid)) throw 0;
    process.kill(tunnel.pid, 0);
    const ready = await fetch('http://127.0.0.1:20241/ready', { signal: AbortSignal.timeout(2000) });
    if (!ready.ok) throw 0;
    return tunnel.url;
  } catch {
    throw httpError(503, 'Server berbagi belum terhubung. Jalankan npm run share terlebih dahulu.');
  }
}

const PERIODS: Record<string, number | null> = { '1d': 86400000, '7d': 604800000, '30d': 2592000000, never: null };
export async function createShareLink(record: RunRecord, expiresIn = '7d'): Promise<{ link: string; expiresAt: string | null }> {
  if (record.archivedAt) throw httpError(409, 'Pulihkan rekaman dari arsip sebelum membagikannya.');
  if (!Object.hasOwn(PERIODS, expiresIn)) throw httpError(400, 'Masa berlaku tidak valid.');
  const token = randomBytes(32).toString('base64url');
  const ttl = PERIODS[expiresIn];
  record.share = {
    visibility: 'public',
    tokenHash: createHash('sha256').update(token).digest('hex'),
    expiresAt: ttl === null ? null : new Date(Date.now() + ttl).toISOString(),
  };
  return { link: `${await shareBaseUrl()}/s/${token}`, expiresAt: record.share.expiresAt };
}

export async function writeJsonAtomic(filePath: string, data: unknown): Promise<void> {
  const tmp = path.join(path.dirname(filePath), `.tmp-${process.pid}-${Date.now()}`);
  await writeFile(tmp, JSON.stringify(data, null, 2));
  await rename(tmp, filePath);
}

function cleanFolderName(name: unknown): string {
  if (typeof name !== 'string' || !name.trim() || name.trim().length > 100) {
    throw httpError(400, 'Nama folder wajib diisi dan maksimal 100 karakter.');
  }
  return name.trim();
}

export async function createProject(name: unknown, projectPath: unknown = ''): Promise<ProjectWithRuns> {
  invalidateLibrary();
  const cleanName = cleanFolderName(name);
  const rawPath = typeof projectPath === 'string' ? projectPath.trim() : '';
  if (rawPath.length > 300) throw httpError(400, 'Path proyek maksimal 300 karakter.');
  const cleanPath = rawPath.length > 1 ? rawPath.replace(/\/+$/, '') : rawPath;
  const id = cleanPath ? createHash('sha256').update(cleanPath).digest('hex').slice(0, 16) : randomBytes(8).toString('hex');
  const dir = path.join(root, id);
  try {
    await access(path.join(dir, 'project.json'));
    throw httpError(409, 'Folder untuk path tersebut sudah ada.');
  } catch (e) {
    if (errCode(e) !== 'ENOENT') throw e;
  }
  await mkdir(dir, { recursive: true });
  const project: ProjectMeta = { id, name: cleanName, path: cleanPath };
  await writeJsonAtomic(path.join(dir, 'project.json'), project);
  invalidateLibrary();
  return { ...project, runs: [], trash: [] };
}

export async function renameProject(projectId: unknown, name: unknown): Promise<ProjectMeta> {
  invalidateLibrary();
  if (typeof projectId !== 'string' || !validProjectId(projectId)) throw httpError(400, 'Identitas folder tidak valid.');
  const cleanName = cleanFolderName(name);
  const metaPath = path.join(root, projectId, 'project.json');
  let project: ProjectMeta;
  try {
    project = JSON.parse(await readFile(metaPath, 'utf8')) as ProjectMeta;
  } catch (e) {
    throw httpError(errCode(e) === 'ENOENT' ? 404 : 400, 'Folder tidak ditemukan.');
  }
  project.name = cleanName;
  await writeJsonAtomic(metaPath, project);
  invalidateLibrary();
  return project;
}

export async function deleteProject(projectId: unknown, destinationId: unknown = ''): Promise<{ ok: true }> {
  invalidateLibrary();
  if (typeof projectId !== 'string' || !validProjectId(projectId)) throw httpError(400, 'Identitas folder tidak valid.');
  const srcDir = path.join(root, projectId);
  try {
    await access(path.join(srcDir, 'project.json'));
  } catch (e) {
    throw httpError(errCode(e) === 'ENOENT' ? 404 : 400, 'Folder tidak ditemukan.');
  }

  if (destinationId) {
    if (typeof destinationId !== 'string' || !validProjectId(destinationId) || destinationId === projectId) {
      throw httpError(400, 'Pilih folder tujuan yang berbeda.');
    }
    try {
      await access(path.join(root, destinationId, 'project.json'));
    } catch (e) {
      throw httpError(errCode(e) === 'ENOENT' ? 404 : 400, 'Folder tujuan tidak ditemukan.');
    }
    for (const runId of await readdir(srcDir)) {
      if (!RUN.test(runId)) continue;
      const from = path.join(srcDir, runId);
      const to = path.join(root, destinationId, runId);
      try {
        await access(to);
        throw httpError(409, 'Terdapat rekaman dengan identitas sama di folder tujuan.');
      } catch (e) {
        if (errCode(e) !== 'ENOENT') throw e;
      }
      const metaPath = path.join(from, 'run.json');
      try {
        const record = JSON.parse(await readFile(metaPath, 'utf8')) as RunRecord;
        const prev = JSON.stringify(record);
        record.projectId = destinationId;
        if (record.video) record.video = record.video.replace(`/replay-files/${projectId}/${runId}/`, `/replay-files/${destinationId}/${runId}/`);
        await writeJsonAtomic(metaPath, record);
        try {
          await rename(from, to);
        } catch (err) {
          await writeFile(metaPath, prev);
          throw err;
        }
      } catch (err) {
        if (errCode(err) !== 'ENOENT') throw err;
        await rename(from, to);
      }
    }
  }

  await rm(srcDir, { recursive: true, force: true });
  await rm(path.join(root, '.trash', projectId), { recursive: true, force: true });
  invalidateLibrary();
  return { ok: true };
}

export async function emptyTrash(): Promise<{ ok: true }> {
  invalidateLibrary();
  const trashRoot = path.join(root, '.trash');
  for (const id of await readdir(trashRoot).catch(() => [] as string[])) {
    if (!ID.test(id)) continue;
    await rm(path.join(trashRoot, id), { recursive: true, force: true });
  }
  await rm(trashRoot, { recursive: true, force: true }).catch(() => {});
  invalidateLibrary();
  return { ok: true };
}

async function restoreAll(): Promise<{ ok: true }> {
  for (const project of await library()) {
    for (const run of project.trash) await manageRunAction({ action: 'restore', projectId: project.id, runId: run.id });
  }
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
  /** action=failure-analysis: {cause, evidence, suggestion, agent}; an empty cause removes it. */
  analysis?: unknown;
}

export async function manageRunAction(input: ManageRunInput): Promise<{ ok: true; link?: string; expiresAt?: string | null }> {
  invalidateLibrary();
  const { action, projectId, runId, title, destinationId, expiresIn, index, note } = input;
  if (action === 'empty-trash') return emptyTrash();
  if (action === 'restore-all') return restoreAll();
  if (!validIds(projectId, runId)) throw httpError(400, 'Identitas rekaman tidak valid.');

  const folder = action === 'restore' || action === 'purge' ? path.join(root, '.trash', projectId!, runId!) : path.join(root, projectId!, runId!);
  const metaPath = path.join(folder, 'run.json');
  let record: RunRecord;
  try {
    record = JSON.parse(await readFile(metaPath, 'utf8')) as RunRecord;
  } catch (e) {
    throw httpError(errCode(e) === 'ENOENT' ? 404 : 400, errCode(e) === 'ENOENT' ? 'Rekaman atau folder tidak ditemukan.' : 'Permintaan tidak dapat diselesaikan.');
  }
  if (record.id !== runId || record.projectId !== projectId) throw httpError(409, 'Identitas rekaman tidak sesuai.');

  if (action === 'restore') {
    const destination = path.join(root, projectId!, runId!);
    try {
      await access(destination);
      throw httpError(409, 'Rekaman dengan identitas yang sama sudah ada.');
    } catch (e) {
      if (errCode(e) !== 'ENOENT') throw e;
    }
    try {
      await access(path.join(root, projectId!, 'project.json'));
    } catch (e) {
      throw httpError(errCode(e) === 'ENOENT' ? 404 : 400, 'Folder proyek asal tidak ditemukan.');
    }
    await rename(folder, destination);
    invalidateLibrary();
    return { ok: true };
  }
  if (action === 'delete') {
    const target = path.join(root, '.trash', projectId!, runId!);
    await rm(target, { recursive: true, force: true }); // an older copy with the same id
    await mkdir(path.dirname(target), { recursive: true });
    if (record.share) {
      delete record.share; // the public link ends for good, like archiving
      await writeRun(folder, record);
    }
    await rename(folder, target);
    invalidateLibrary();
    return { ok: true };
  }
  if (action === 'purge') {
    await rm(folder, { recursive: true });
    invalidateLibrary();
    return { ok: true };
  }
  if (action === 'move') {
    if (!validProjectId(destinationId) || destinationId === projectId) throw httpError(400, 'Pilih folder tujuan yang berbeda.');
    try {
      await access(path.join(root, destinationId!, 'project.json'));
    } catch (e) {
      throw httpError(errCode(e) === 'ENOENT' ? 404 : 400, 'Folder tujuan tidak ditemukan.');
    }
    const target = path.join(root, destinationId!, runId!);
    try {
      await access(target);
      throw httpError(409, 'Rekaman sudah ada di folder tujuan.');
    } catch (e) {
      if (errCode(e) !== 'ENOENT') throw e;
    }
    const previous = JSON.stringify(record);
    record.projectId = destinationId!;
    if (record.video) record.video = record.video.replace(`/replay-files/${projectId}/${runId}/`, `/replay-files/${destinationId}/${runId}/`);
    await writeJsonAtomic(metaPath, record);
    try {
      await rename(folder, target);
    } catch (e) {
      await writeFile(metaPath, previous);
      throw e;
    }
    invalidateLibrary();
    return { ok: true };
  }

  let share: { link: string; expiresAt: string | null } | null = null;
  if (action === 'share-public') {
    share = await createShareLink(record, expiresIn || '7d');
  } else if (action === 'share-private') {
    delete record.share;
  } else if (action === 'rename') {
    if (typeof title !== 'string' || !title.trim() || title.trim().length > 200) {
      throw httpError(400, 'Nama wajib diisi dan maksimal 200 karakter.');
    }
    record.title = title.trim();
    delete record.reportTitle;
  } else if (action === 'archive') {
    record.archivedAt = new Date().toISOString();
    delete record.share;
  } else if (action === 'unarchive') {
    delete record.archivedAt;
  } else if (action === 'annotate') {
    if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index > 9999 || typeof note !== 'string' || note.length > 2000) {
      throw httpError(400, 'Catatan tidak valid.');
    }
    record.annotations ??= {};
    if (note.trim()) record.annotations[index] = note.trim();
    else delete record.annotations[index];
    if (!Object.keys(record.annotations).length) delete record.annotations;
  } else if (action === 'guide-note') {
    if (!validGuideNote(index, note)) throw httpError(400, 'Deskripsi langkah tidak valid.');
    const notes = withGuideNote(record.guideNotes, index, note as string);
    if (notes) record.guideNotes = notes; else delete record.guideNotes;
  } else if (action === 'failure-analysis') {
    const analysis = parseFailureAnalysis(input.analysis, record);
    if (analysis) record.failureAnalysis = analysis; else delete record.failureAnalysis;
  } else {
    throw httpError(400, 'Aksi tidak dikenal.');
  }

  await writeRun(folder, record);
  invalidateLibrary();
  return share ? { ok: true, link: share.link, expiresAt: share.expiresAt } : { ok: true };
}

async function dirSize(dirPath: string): Promise<number> {
  let total = 0;
  for (const entry of await readdir(dirPath, { withFileTypes: true }).catch(() => [])) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) total += await dirSize(full);
    else if (entry.isFile()) {
      const s = await stat(full).catch(() => null);
      if (s) total += s.size;
    }
  }
  return total;
}

export interface StorageStats {
  totalBytes: number;
  activeBytes: number;
  trashBytes: number;
  recordingCount: number;
  trashCount: number;
  limitBytes: number;
  projects: { id: string; name: string; bytes: number; count: number }[];
}

export async function storageStats(): Promise<StorageStats> {
  const projects = await library();
  const perProject: { id: string; name: string; bytes: number; count: number }[] = [];
  let activeBytes = 0;
  let recordingCount = 0;
  let trashCount = 0;
  for (const p of projects) {
    const bytes = await dirSize(path.join(root, p.id));
    activeBytes += bytes;
    recordingCount += p.runs.length;
    trashCount += p.trash.length;
    perProject.push({ id: p.id, name: p.name, bytes, count: p.runs.length });
  }
  perProject.sort((a, b) => b.bytes - a.bytes);
  const trashBytes = await dirSize(path.join(root, '.trash'));
  return {
    totalBytes: activeBytes + trashBytes,
    activeBytes,
    trashBytes,
    recordingCount,
    trashCount,
    limitBytes: 10 * 1024 * 1024 * 1024,
    projects: perProject,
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
  const raw = orderedEvents(record.events as RawEventLike[] | undefined); // player order, so `index` = the player's step number
  const annotations = record.annotations || {};
  const steps = raw
    .filter(({ item: e }) => typeof e?.langkah === 'string')
    .map(({ item: e, event }, index) => ({
      index,
      event,
      langkah: e.langkah!,
      waktu: e.waktu || e.timestamp || e.time || null,
      ...(annotations[index] ? { note: annotations[index] } : {}),
    }));
  const network = raw.filter(({ item: e }) => e?.metode && e?.url);
  const failedRequests = network
    .filter(({ item: e }) => (e.status ?? 0) >= 400)
    .map(({ item: e, event }) => ({
      event,
      metode: e.metode,
      url: e.url,
      status: e.status,
      waktu: e.waktu || e.timestamp || e.time || null,
      payload: e.payload ?? null,
      response: e.response ?? null,
    }));
  const consoleLogs = raw.filter(({ item: e }) => e?.type === 'console' || e?.jenis === 'console');
  const consoleErrors = consoleLogs
    .filter(({ item: e }) => e.level === 'error' || e.level === 'warning')
    .map(({ item: e, event }) => ({
      event,
      level: e.level || 'error',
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
    annotations,
    steps,
    failedRequests,
    consoleErrors,
    stats: {
      totalSteps: steps.length,
      totalNetwork: network.length,
      failedRequestCount: failedRequests.length,
      totalConsole: consoleLogs.length,
      consoleErrorCount: consoleErrors.length,
    },
  };
}

export async function getFailureSummary({
  projectId,
  runId,
  limit = 5,
}: {
  projectId?: string;
  runId?: string;
  limit?: number;
} = {}) {
  const projects = await library();
  if (projectId && runId) {
    if (!validIds(projectId, runId)) throw httpError(400, 'projectId/runId tidak valid.');
    const { record } = await readRun(projectId, runId);
    const projName = projects.find((p) => p.id === projectId)?.name || '';
    return summarizeRunFailure(projName, record);
  }
  if (projectId && !validProjectId(projectId)) throw httpError(400, 'projectId tidak valid.');
  const failed = projects
    .filter((p) => !projectId || p.id === projectId)
    .flatMap((p) => p.runs.filter((r) => !r.archivedAt && r.status === 'failed').map((r) => ({ project: p, run: r })))
    .sort((a, b) => (b.run.startedAt || '').localeCompare(a.run.startedAt || ''))
    .slice(0, Math.min(Math.max(1, limit), 20));
  const results = [];
  for (const item of failed) {
    try {
      const { record } = await readRun(item.project.id, item.run.id);
      results.push(summarizeRunFailure(item.project.name, record));
    } catch {}
  }
  return results;
}

const SECRET_KEY = /password|authorization|token|cookie|secret|api[_-]?key|session/i;
function scrubUploaded(value: unknown): unknown {
  if (Array.isArray(value)) return value.slice(0, 2000).map(scrubUploaded);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, SECRET_KEY.test(k) ? '[disembunyikan]' : scrubUploaded(v)]),
    );
  }
  if (typeof value === 'string') return value.slice(0, 16384);
  return value;
}

interface PendingUpload {
  tokenHash: string;
  projectId: string;
  projectName: string;
  projectPath: string;
  runId: string;
  title: string;
  reportTitle?: string;
  batchId: string | null;
  batchLabel: string | null;
  status: string;
  startedAt: string;
  duration?: number;
  videoExt: 'webm' | 'mp4' | null;
  uploaded: boolean;
  /** Names requested via guideImages at init; only these are accepted by the upload route. */
  guideNames: Set<string>;
  /** Panduan images PUT to guideUploadUrls, held until commit (dev mode has no object storage). */
  guideImages: Map<string, Uint8Array>;
  expiresAt: number;
}

const pendingUploads = new Map<string, PendingUpload>();
const UPLOAD_TTL_MS = 30 * 60 * 1000;
const TOO_BIG = `Ukuran video dan gambar panduan melebihi batas ${mb(RECORDING_MAX_BYTES)} per rekaman.`;

function pruneUploads(): void {
  const now = Date.now();
  for (const [k, v] of pendingUploads) {
    if (v.expiresAt <= now) pendingUploads.delete(k);
  }
  if (pendingUploads.size > 500) pendingUploads.clear();
}

export interface InitUploadInput {
  projectId?: string;
  projectName?: string;
  projectPath?: string;
  runId?: string;
  title?: string;
  reportTitle?: string;
  batchId?: string;
  batchLabel?: string;
  status?: string;
  startedAt?: string;
  duration?: number;
  hasVideo?: boolean;
  videoExt?: string;
  guideImages?: unknown;
  /** Accepted for API parity with the server; dev mode has no presigned URLs, so sizes are not locked. */
  videoBytes?: unknown;
  guideImageBytes?: unknown;
  baseUrl?: string;
}

export async function initUpload(input: InitUploadInput) {
  pruneUploads();
  const cleanTitle = typeof input.title === 'string' && input.title.trim() ? input.title.trim().slice(0, 200) : '';
  if (!cleanTitle) throw httpError(400, 'Judul rekaman wajib diisi.');

  let projectId = typeof input.projectId === 'string' && validProjectId(input.projectId) ? input.projectId : '';
  const rawPath = typeof input.projectPath === 'string' ? input.projectPath.trim().slice(0, 300) : '';
  const cleanPath = rawPath.length > 1 ? rawPath.replace(/\/+$/, '') : rawPath;
  const cleanProjectName = typeof input.projectName === 'string' && input.projectName.trim()
    ? input.projectName.trim().slice(0, 100)
    : cleanPath ? path.basename(cleanPath) : 'Unggahan';

  if (projectId) {
    try {
      await access(path.join(root, projectId, 'project.json'));
    } catch {
      if (!input.projectName) throw httpError(404, 'Folder proyek tidak ditemukan.');
    }
  } else {
    const seed = cleanPath || `manual:${cleanProjectName}`;
    projectId = createHash('sha256').update(seed).digest('hex').slice(0, 16);
  }

  const runId = typeof input.runId === 'string' && RUN.test(input.runId)
    ? input.runId
    : randomBytes(10).toString('hex');

  const hasVideo = input.hasVideo !== false;
  let videoExt: 'webm' | 'mp4' | null = null;
  if (hasVideo) {
    const ext = (input.videoExt || 'webm').toLowerCase().replace(/^\./, '');
    if (ext !== 'webm' && ext !== 'mp4') throw httpError(400, 'Format video harus webm atau mp4.');
    videoExt = ext;
  }

  const batch = parseBatch(input.batchId, input.batchLabel);
  if (!batch) throw httpError(400, INVALID_BATCH_MESSAGE);
  const guideImageNames = parseGuideImageNames(input.guideImages);
  if (!Array.isArray(guideImageNames)) throw httpError(400, guideImageNames.error);
  const status = normalizeRunStatus(input.status);
  const startedAt = typeof input.startedAt === 'string' && Number.isFinite(Date.parse(input.startedAt))
    ? input.startedAt
    : new Date().toISOString();
  const duration = typeof input.duration === 'number' && Number.isFinite(input.duration) && input.duration >= 0
    ? input.duration
    : undefined;

  const uploadToken = randomBytes(32).toString('base64url');
  const tokenHash = createHash('sha256').update(uploadToken).digest('hex');
  const expiresAt = Date.now() + UPLOAD_TTL_MS;

  pendingUploads.set(tokenHash, {
    tokenHash,
    projectId,
    projectName: cleanProjectName,
    projectPath: cleanPath,
    runId,
    title: cleanTitle,
    reportTitle: typeof input.reportTitle === 'string' ? input.reportTitle.trim().slice(0, 200) : undefined,
    ...batch,
    status,
    startedAt,
    duration,
    videoExt,
    uploaded: !hasVideo,
    guideNames: new Set(guideImageNames),
    guideImages: new Map(),
    expiresAt,
  });

  const base = (input.baseUrl || '').replace(/\/+$/, '');
  return {
    uploadToken,
    uploadUrl: hasVideo ? `${base}/api/replay/upload/${uploadToken}` : null,
    method: hasVideo ? 'PUT' : null,
    contentType: videoExt === 'mp4' ? 'video/mp4' : videoExt === 'webm' ? 'video/webm' : null,
    guideUploadUrls: Object.fromEntries(guideImageNames.map((n) => [n, `${base}/api/replay/upload/${uploadToken}/guide/${n}`])),
    guideUploads: Object.fromEntries(
      guideImageNames.map((n) => [n, { url: `${base}/api/replay/upload/${uploadToken}/guide/${n}`, contentType: guideImageType(n) }]),
    ),
    expiresAt: new Date(expiresAt).toISOString(),
    projectId,
    runId,
    kitVersion: KIT_VERSION,
  };
}

function getPendingUpload(uploadToken: string): PendingUpload {
  pruneUploads();
  if (!/^[A-Za-z0-9_-]{43}$/.test(uploadToken || '')) throw httpError(401, 'Token upload tidak valid atau kedaluwarsa.');
  const tokenHash = createHash('sha256').update(uploadToken).digest('hex');
  const entry = pendingUploads.get(tokenHash);
  if (!entry || entry.expiresAt <= Date.now()) {
    pendingUploads.delete(tokenHash);
    throw httpError(401, 'Token upload tidak valid atau kedaluwarsa.');
  }
  return entry;
}

export async function writeUploadedVideo(uploadToken: string, req: IncomingMessage): Promise<{ ok: true; bytes: number }> {
  const entry = getPendingUpload(uploadToken);
  if (!entry.videoExt) throw httpError(400, 'Sesi upload ini tidak menerima file video.');
  const contentLength = Number(req.headers['content-length'] || 0);
  if (contentLength > RECORDING_MAX_BYTES) throw httpError(413, TOO_BIG);

  const dir = path.join(root, entry.projectId, entry.runId);
  await mkdir(dir, { recursive: true });
  const target = path.join(dir, `video.${entry.videoExt}`);
  const tmp = path.join(dir, `.video-${process.pid}-${Date.now()}.tmp`);

  let bytes = 0;
  try {
    await new Promise<void>((resolve, reject) => {
      const ws = createWriteStream(tmp);
      let settled = false;
      const fail = (err: Error) => {
        if (settled) return;
        settled = true;
        ws.destroy();
        reject(err);
      };
      req.on('data', (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes > RECORDING_MAX_BYTES) fail(httpError(413, TOO_BIG));
      });
      req.on('error', (err) => fail(err));
      ws.on('error', (err) => fail(err));
      ws.on('finish', () => {
        if (!settled) {
          settled = true;
          resolve();
        }
      });
      req.pipe(ws);
    });
    if (bytes === 0) throw httpError(400, 'File video kosong.');
    await rename(tmp, target);
    entry.uploaded = true;
    return { ok: true, bytes };
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

/** Dev-mode twin of the Worker's guide upload route: keep one Panduan image in memory until commit. */
export async function writeUploadedGuideImage(uploadToken: string, name: string, req: IncomingMessage): Promise<{ ok: true; bytes: number }> {
  const entry = getPendingUpload(uploadToken);
  if (!GUIDE_IMAGE_RE.test(name) || !entry.guideNames.has(name)) {
    throw httpError(400, 'Nama gambar panduan tidak diminta lewat guideImages saat upload/init.');
  }
  const tooBig = `Ukuran gambar panduan melebihi batas ${mb(GUIDE_MAX_IMAGE_BYTES)}.`;
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > GUIDE_MAX_IMAGE_BYTES) throw httpError(413, tooBig);
    chunks.push(chunk);
  }
  const bytes = new Uint8Array(Buffer.concat(chunks));
  if (!imageMagicOk(name, bytes)) throw httpError(400, 'Isi file tidak cocok dengan ekstensi gambar (WebP/JPEG).');
  entry.guideImages.set(name, bytes);
  return { ok: true, bytes: bytes.length };
}

async function writeGuide(dir: string, input: unknown, staged: Map<string, Uint8Array>, budget: number) {
  const guide = cleanGuide(input);
  if (!guide) return null;
  const images = decodeGuideImages((input as GuideUpload).images, guide, budget);
  let total = 0;
  for (const bytes of images.values()) total += bytes.length;
  for (const step of guide.steps) {
    const bytes = step.image && !images.has(step.image) ? staged.get(step.image) : undefined;
    if (bytes && total + bytes.length <= budget) {
      images.set(step.image!, bytes);
      total += bytes.length;
    }
  }
  const missing: string[] = [];
  for (const step of guide.steps) {
    if (step.image && !images.has(step.image)) {
      if (!missing.includes(step.image)) missing.push(step.image);
      step.image = null;
    }
  }
  const imgDir = path.join(dir, 'guide');
  await rm(imgDir, { recursive: true, force: true });
  if (images.size) await mkdir(imgDir, { recursive: true });
  for (const [name, bytes] of images) await writeFile(path.join(imgDir, name), bytes);
  await writeJsonAtomic(path.join(dir, 'guide.json'), guide);
  return { guideSteps: guide.steps.length, guideImages: images.size, guideMissingImages: missing };
}

export async function commitUpload(input: {
  uploadToken?: string;
  events?: unknown[];
  videoStart?: string | null;
  approximate?: boolean;
  skema?: unknown;
  guide?: unknown;
}) {
  const entry = getPendingUpload(String(input.uploadToken || ''));
  const dir = path.join(root, entry.projectId, entry.runId);
  let videoBytes = 0;
  if (entry.videoExt) {
    const videoFile = path.join(dir, `video.${entry.videoExt}`);
    try {
      videoBytes = (await stat(videoFile)).size;
    } catch {
      throw httpError(400, 'File video belum diunggah ke uploadUrl.');
    }
  }

  const projectDir = path.join(root, entry.projectId);
  await mkdir(dir, { recursive: true });
  const projectFile = path.join(projectDir, 'project.json');
  try {
    await access(projectFile);
  } catch {
    await writeJsonAtomic(projectFile, { id: entry.projectId, name: entry.projectName, path: entry.projectPath });
  }

  let annotations: Record<string, string> | undefined;
  let guideNotes: Record<string, string> | undefined;
  try {
    const prev = JSON.parse(await readFile(path.join(dir, 'run.json'), 'utf8')) as RunRecord;
    if (prev.annotations && typeof prev.annotations === 'object') annotations = prev.annotations;
    if (prev.guideNotes && typeof prev.guideNotes === 'object') guideNotes = prev.guideNotes;
  } catch {}

  const events = Array.isArray(input.events) ? (scrubUploaded(input.events) as unknown[]) : [];
  const record: RunRecord = {
    id: entry.runId,
    projectId: entry.projectId,
    title: entry.title,
    ...(entry.reportTitle ? { reportTitle: entry.reportTitle } : {}),
    ...(entry.batchId ? { batchId: entry.batchId } : {}),
    ...(entry.batchLabel ? { batchLabel: entry.batchLabel } : {}),
    status: entry.status,
    startedAt: entry.startedAt,
    ...(entry.duration !== undefined ? { duration: entry.duration } : {}),
    approximate: Boolean(input.approximate),
    videoStart: typeof input.videoStart === 'string' ? input.videoStart : null,
    video: entry.videoExt ? `/replay-files/${entry.projectId}/${entry.runId}/video.${entry.videoExt}` : null,
    events,
    ...(annotations ? { annotations } : {}),
    ...(guideNotes ? { guideNotes } : {}),
    // failureAnalysis is not carried over: it describes the previous result.
  };

  await writeRun(dir, record);
  const skema = cleanSkema(input.skema);
  if (skema) await writeJsonAtomic(path.join(dir, 'skema.json'), { v: 1, ...skema });
  const savedGuide = input.guide !== undefined ? await writeGuide(dir, input.guide, entry.guideImages, RECORDING_MAX_BYTES - videoBytes) : null;
  pendingUploads.delete(entry.tokenHash);
  invalidateLibrary();
  return {
    ok: true,
    projectId: entry.projectId,
    runId: entry.runId,
    url: `/recordings/${entry.projectId}/${entry.runId}`,
    eventCount: events.length,
    hasVideo: Boolean(entry.videoExt),
    guideSteps: savedGuide?.guideSteps ?? 0,
    guideImages: savedGuide?.guideImages ?? 0,
    ...(savedGuide?.guideMissingImages.length ? { guideMissingImages: savedGuide.guideMissingImages } : {}),
    skema: Boolean(skema),
  };
}

export async function reportData(projectId: string): Promise<ReportData> {
  if (!validProjectId(projectId)) throw httpError(400, 'Proyek tidak valid.');
  const project = (await library()).find((p) => p.id === projectId);
  if (!project) throw httpError(404, 'Proyek tidak ditemukan.');
  const inputs: SkemaInput[] = [];
  for (const run of [...project.runs].sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''))) {
    if (run.archivedAt) continue;
    let skema = null;
    try {
      skema = cleanSkema(JSON.parse(await readFile(path.join(root, projectId, run.id, 'skema.json'), 'utf8')));
    } catch {}
    inputs.push({
      runId: run.id, title: run.title, status: run.status, startedAt: run.startedAt, duration: run.duration,
      langkah: skema?.langkah ?? [], ekspektasi: skema?.ekspektasi ?? [], bukti: skema?.bukti ?? null, hasSkema: Boolean(skema),
    });
  }
  const sightings = [...project.runs.map((r) => ({ title: r.title, at: r.startedAt })), ...(await localFirstSeen(projectId))];
  return buildReport(projectId, project.name, inputs, await readLocalCatalog(projectId), sightings);
}

const readLocalJson = async (projectId: string, name: string): Promise<Record<string, unknown> | null> =>
  readFile(path.join(root, projectId, name), 'utf8').then((raw) => JSON.parse(raw) as Record<string, unknown> | null).catch(() => null);

/**
 * Dev-mode twin of scenario_first_seen: when each catalog title was first imported. Kept in catalog-first-seen.json
 * because import_scenarios.py also rewrites catalog.json (with only a file-level importedAt), so titles that have no
 * date yet are saved here on every report and before every import. The catalog is read first: an import saves the
 * dates before it writes the catalog, so a new catalog is never paired with older dates.
 */
async function localFirstSeen(projectId: string): Promise<Sighting[]> {
  const catalog = await readLocalJson(projectId, 'catalog.json');
  const saved = (await readLocalJson(projectId, 'catalog-first-seen.json'))?.scenarios;
  const dated = (v: unknown): v is string => typeof v === 'string' && Number.isFinite(Date.parse(v));
  const known = new Map<string, string>();
  for (const s of Array.isArray(saved) ? (saved as { title?: unknown; at?: unknown }[]) : []) {
    if (typeof s?.title === 'string' && dated(s.at)) known.set(s.title, s.at);
  }
  const before = known.size;
  const importedAt = catalog?.importedAt;
  const scenarios = cleanCatalog(catalog?.scenarios);
  if (dated(importedAt) && Array.isArray(scenarios)) {
    for (const { title } of scenarios) if (!known.has(title)) known.set(title, importedAt);
  }
  const all = [...known].map(([title, at]) => ({ title, at }));
  // A report must still load from a read-only folder: failing to save only means trying again next time.
  if (known.size > before) await writeJsonAtomic(path.join(root, projectId, 'catalog-first-seen.json'), { v: 1, scenarios: all }).catch(() => {});
  return all;
}

/** recordings/<projectId>/catalog.json, written by import_scenarios.py (local mode) or importScenarios() below. */
async function readLocalCatalog(projectId: string): Promise<CatalogEntry[]> {
  const clean = cleanCatalog((await readLocalJson(projectId, 'catalog.json'))?.scenarios);
  return Array.isArray(clean) ? clean : [];
}

/** Dev-mode twin of catalogCounts() in workers/lib/storage.ts: catalog size + never-run scenarios per folder. */
export async function catalogCounts(): Promise<Map<string, { scenarios: number; notRun: number }>> {
  const out = new Map<string, { scenarios: number; notRun: number }>();
  const key = (t: string) => t.slice(0, RUN_TITLE_MAX);
  for (const p of await library()) {
    const catalog = await readLocalCatalog(p.id);
    if (!catalog.length) continue;
    const ran = new Set(p.runs.filter((r) => !r.archivedAt).map((r) => key(r.title)));
    out.set(p.id, { scenarios: catalog.length, notRun: catalog.filter((c) => !ran.has(key(c.title))).length });
  }
  return out;
}

/** Dev-mode twin of importScenarios() in workers/lib/storage.ts: folder = sha256(projectPath) like collect.py local mode. */
export async function importScenarios(input: { projectId?: unknown; projectName?: unknown; projectPath?: unknown; scenarios?: unknown; mode?: unknown }) {
  const mode = cleanCatalogMode(input.mode);
  if (!mode) throw httpError(400, "mode harus 'replace' atau 'merge'.");
  const scenarios = cleanCatalog(input.scenarios);
  if (!Array.isArray(scenarios)) throw httpError(400, scenarios.error);
  if (mode === 'replace' && scenarios.length === 0) {
    throw httpError(400, "Daftar skenario kosong: katalog tidak diganti. Periksa hasil 'playwright test --list' (mungkin ada galat di file spec), atau pakai mode 'merge'.");
  }
  let projectId: string;
  if (typeof input.projectId === 'string' && input.projectId) {
    if (!validProjectId(input.projectId)) throw httpError(400, 'Identitas folder tidak valid.');
    try {
      await access(path.join(root, input.projectId, 'project.json'));
    } catch {
      throw httpError(404, 'Folder tidak ditemukan.');
    }
    projectId = input.projectId;
  } else {
    const rawPath = typeof input.projectPath === 'string' ? input.projectPath.trim().slice(0, 300) : '';
    const cleanPath = rawPath.length > 1 ? rawPath.replace(/\/+$/, '') : rawPath;
    if (!cleanPath) throw httpError(400, 'Isi projectPath (path absolut repo, sama dengan collect.py) atau projectId.');
    const name = typeof input.projectName === 'string' && input.projectName.trim() ? input.projectName.trim().slice(0, 100) : path.basename(cleanPath);
    projectId = createHash('sha256').update(cleanPath).digest('hex').slice(0, 16);
    const projectFile = path.join(root, projectId, 'project.json');
    await mkdir(path.dirname(projectFile), { recursive: true });
    try {
      await access(projectFile);
    } catch {
      await writeJsonAtomic(projectFile, { id: projectId, name, path: cleanPath });
    }
  }
  const before = await readLocalCatalog(projectId);
  const incoming = new Set(scenarios.map((x) => x.title));
  const next = mode === 'replace' ? scenarios : [...before.filter((x) => !incoming.has(x.title)), ...scenarios];
  const removed = mode === 'replace' ? before.filter((x) => !incoming.has(x.title)).length : 0;
  await localFirstSeen(projectId); // saves the current importedAt before it is overwritten
  await writeJsonAtomic(path.join(root, projectId, 'catalog.json'), { v: 1, importedAt: new Date().toISOString(), scenarios: next });
  invalidateLibrary();
  return { ok: true, projectId, url: `/folders/${projectId}`, mode, imported: scenarios.length, removed };
}

/** Dev-mode twin of runHistory() in workers/lib/storage.ts (single user: the whole folder is readable). */
export async function runHistory(projectId: string, runId: string): Promise<RunHistory> {
  if (!validIds(projectId, runId)) throw httpError(400, 'Identitas rekaman tidak valid.');
  const project = (await library()).find((p) => p.id === projectId);
  const current = project?.runs.find((r) => r.id === runId) || project?.trash.find((r) => r.id === runId);
  if (!project || !current) throw httpError(404, 'Rekaman atau folder tidak ditemukan.');
  return buildRunHistory(projectId, runId, current.title, project.runs.filter((r) => r.title === current.title));
}
