import type { D1Database, R2Bucket, WorkerEnv } from '../env.d.ts';
import { presignR2PutUrl, type PresignPutHeaders } from './sigv4.ts';
import { buildReport, cleanSkema } from '../../shared/report/build.ts';
import type { CatalogEntry, ReportData, Sighting, SkemaInput } from '../../shared/report/types.ts';
import { cleanCatalog, cleanCatalogMode } from '../../shared/report/catalog.ts';
import {
  GUIDE_MAX_IMAGE_BYTES,
  RECORDING_MAX_BYTES,
  mb,
  cleanGuide,
  decodeGuideImages,
  guideImageType,
  imageMagicOk,
  GUIDE_IMAGE_RE,
  parseGuideImageNames,
  validGuideNote,
  withGuideNote,
  type GuideData,
  type GuideUpload,
} from '../../shared/guide.ts';
import { orderedEvents, parseFailureAnalysis } from '../../shared/failureAnalysis.ts';
import { normalizeRunStatus } from '../../shared/status.ts';
import { isAppium } from '../../shared/recordingKind.ts';
import { RUN_ORDER_SQL } from '../../shared/runOrder.ts';
import { KIT_VERSION } from '../../shared/kitVersion.ts';
import { HISTORY_LIMIT, toAttempt, type RunHistory } from '../../shared/history.ts';
import { INVALID_BATCH_MESSAGE, parseBatch } from '../../shared/batch.ts';
import { assertShareInviteAllowed, cleanEmailInput, insertInvitedUser, rateLimited, sendInviteEmail, type AuthMailEnv } from './auth.ts';
import { withReplyCounts } from './comments.ts';
import { isPurging, PURGING, restartAge, restoreAllStatements, withRetention } from './retention.ts';
import {
  httpError,
  randomHex,
  randomToken,
  redactForShare,
  scrubUploaded,
  sha256Hex,
  type ProjectMeta,
  type ProjectWithRuns,
  type RunRecord,
  type RunSummary,
  type UserRole,
} from './types.ts';

export interface AccessActor {
  userId: string;
  role: UserRole;
}

export interface UserShareItem {
  id: string;
  userId: string;
  email: string;
  createdAt: string;
  /** "pending": the person was invited by email and has not finished registering yet. */
  status: 'active' | 'pending';
}

/** Outstanding invitations (pending people with a share from this user) a non-admin may have at once. */
export const MAX_PENDING_SHARE_INVITES = 20;
/** Invitation emails per minute a non-admin may trigger from sharing (new invite or resend). */
const SHARE_INVITES_PER_MINUTE = 10;
/** Invitation emails per hour one recipient address may receive from non-admin sharing (new invite or resend). */
export const SHARE_INVITES_PER_RECIPIENT_PER_HOUR = 3;

const ID_RE = /^[a-f0-9]{16}$/;
const RUN_RE = /^[a-f0-9]{20}$/;
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
const PERIODS: Record<string, number | null> = { '1d': 86400000, '7d': 604800000, '30d': 2592000000, never: null };
const UPLOAD_TTL_MS = 30 * 60 * 1000; // a full RECORDING_MAX_BYTES at about 2.5 Mbit/s and up
/** Expired pending uploads are swept only after this extra grace, so a commit that started in time isn't raced. */
export const PENDING_SWEEP_GRACE_MS = 5 * 60 * 1000;
/** Rows handled per sweep (cron, Node interval, or opportunistically at upload init) — keeps each run cheap. */
export const PENDING_SWEEP_BATCH = 50;
/** Rows swept opportunistically inside upload/init (awaited, so kept small). */
export const INIT_SWEEP_BATCH = 5;
const FREE_R2_LIMIT_BYTES = 10 * 1024 * 1024 * 1024;
const DEFAULT_FREE_UPLOAD_CAP_BYTES = Math.floor(9.5 * 1024 * 1024 * 1024);

export const validIds = (projectId?: string, runId?: string) => ID_RE.test(projectId || '') && RUN_RE.test(runId || '');
export const validProjectId = (projectId?: string) => ID_RE.test(projectId || '');

export const runJsonKey = (projectId: string, runId: string) => `recordings/${projectId}/${runId}/run.json`;
export const videoObjectKey = (projectId: string, runId: string, ext: 'webm' | 'mp4') =>
  `recordings/${projectId}/${runId}/video.${ext}`;

export const guideJsonKey = (projectId: string, runId: string) => `recordings/${projectId}/${runId}/guide.json`;
export const guideKey = (projectId: string, runId: string, name: string) => `recordings/${projectId}/${runId}/guide/${name}`;

export async function readGuide(bucket: R2Bucket, projectId: string, runId: string): Promise<GuideData | null> {
  const obj = await bucket.get(guideJsonKey(projectId, runId));
  if (!obj) return null;
  try {
    return cleanGuide(await obj.json<unknown>());
  } catch {
    return null;
  }
}

/** All R2 keys that belong to a run's guide (guide.json + referenced images). */
export async function guideObjectKeys(bucket: R2Bucket, projectId: string, runId: string): Promise<string[]> {
  const guide = await readGuide(bucket, projectId, runId);
  const keys = [guideJsonKey(projectId, runId)];
  for (const step of guide?.steps || []) if (step.image) keys.push(guideKey(projectId, runId, step.image));
  return keys;
}

/** What commit saved for the Panduan: step count, stored images, and referenced images that were not saved. */
export interface GuideSaveResult {
  guideSteps: number;
  guideImages: number;
  guideMissingImages: string[];
  /** Total size of the stored images. */
  bytes: number;
}

/**
 * Writes guide.json and its images. Images come from the inline base64 `images` map or, for names not in
 * it, from objects the client already PUT to the presigned guideUploadUrls (verified here: present, within
 * GUIDE_MAX_IMAGE_BYTES and `budget`, magic bytes match the extension) — but only for names
 * requested in this session's guideImages. Tolerant: a step whose
 * image is missing or invalid keeps its text with `image: null`; invalid uploaded objects are deleted.
 */
async function writeGuide(
  bucket: R2Bucket,
  projectId: string,
  runId: string,
  input: unknown,
  requested: ReadonlySet<string>,
  budget: number,
): Promise<GuideSaveResult | null> {
  const guide = cleanGuide(input);
  if (!guide) return null;
  const previous = await guideObjectKeys(bucket, projectId, runId);
  const images = decodeGuideImages((input as GuideUpload).images, guide, budget);
  let total = 0;
  for (const bytes of images.values()) total += bytes.length;
  const keep = new Set<string>([guideJsonKey(projectId, runId)]);
  const presigned = new Set<string>();
  const rejected: string[] = [];
  // Only names requested via guideImages in THIS upload session count; anything else in the bucket (e.g. an
  // image left by an earlier upload of the same runId) is ignored. Requested names were cleared at init.
  const wanted = [...new Set(guide.steps.map((s) => s.image).filter((x): x is string => !!x && !images.has(x) && requested.has(x)))];
  /** Size of an uploaded image; null when it never arrived, 0 when it is not acceptable. */
  const check = async (name: string): Promise<number | null> => {
    const key = guideKey(projectId, runId, name);
    const head = await bucket.head(key);
    if (!head) return null;
    if (head.size <= 0 || head.size > GUIDE_MAX_IMAGE_BYTES) return 0;
    const start = await bucket.get(key, { range: { offset: 0, length: 12 } });
    return start && imageMagicOk(name, new Uint8Array(await start.arrayBuffer())) ? head.size : 0;
  };
  // A Worker holds 6 connections open at a time.
  for (let i = 0; i < wanted.length; i += 6) {
    const group = wanted.slice(i, i + 6);
    const sizes = await Promise.all(group.map(check));
    for (const [j, name] of group.entries()) {
      const size = sizes[j];
      if (size === null) continue;
      const key = guideKey(projectId, runId, name);
      if (!size || total + size > budget) {
        rejected.push(key);
        continue;
      }
      total += size;
      presigned.add(name);
      keep.add(key);
    }
  }
  const missing: string[] = [];
  for (const step of guide.steps) {
    if (step.image && !images.has(step.image) && !presigned.has(step.image)) {
      if (!missing.includes(step.image)) missing.push(step.image);
      step.image = null;
    }
  }
  for (const [name, bytes] of images) {
    const key = guideKey(projectId, runId, name);
    await bucket.put(key, bytes, { httpMetadata: { contentType: guideImageType(name) } });
    keep.add(key);
  }
  await bucket.put(guideJsonKey(projectId, runId), JSON.stringify(guide), {
    httpMetadata: { contentType: 'application/json; charset=utf-8' },
  });
  const stale = [...new Set([...previous, ...rejected])].filter((k) => !keep.has(k));
  if (stale.length) await bucket.delete(stale);
  return { guideSteps: guide.steps.length, guideImages: images.size + presigned.size, guideMissingImages: missing, bytes: total };
}

interface ProjectRow {
  id: string;
  name: string;
  path: string;
  owner_user_id: string | null;
  owner_email?: string | null;
  created_at: string;
}

interface RunRow {
  created_at?: string;
  project_id: string;
  id: string;
  title: string;
  report_title: string | null;
  batch_id?: string | null;
  batch_label?: string | null;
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
  owner_user_id: string | null;
  project_id: string;
  project_name: string;
  project_path: string;
  run_id: string;
  title: string;
  report_title: string | null;
  batch_id?: string | null;
  batch_label?: string | null;
  status: string;
  started_at: string;
  duration: number | null;
  video_ext: string | null;
  video_key: string | null;
  /** JSON array of Panduan image names requested at init (guideImages); null for older rows. */
  guide_images?: string | null;
  expires_at: number;
}

function pendingGuideImages(row: PendingUploadRow): Set<string> {
  const list = parseJsonObject<unknown>(row.guide_images);
  return new Set(Array.isArray(list) ? list.filter((n): n is string => typeof n === 'string' && GUIDE_IMAGE_RE.test(n)) : []);
}

function parseJsonObject<T>(raw: string | null | undefined): T | undefined {
  if (!raw) return undefined;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return undefined;
  }
}

function rowToRunSummary(
  row: RunRow,
  meta?: { access?: 'owner' | 'shared' | 'admin'; ownerEmail?: string },
): RunSummary {
  const annotations = parseJsonObject<Record<string, string>>(row.annotations);
  const summary: RunSummary = {
    id: row.id,
    projectId: row.project_id,
    title: row.title,
    ...(row.report_title ? { reportTitle: row.report_title } : {}),
    ...(row.batch_id ? { batchId: row.batch_id } : {}),
    ...(row.batch_label ? { batchLabel: row.batch_label } : {}),
    status: row.status,
    ...(row.started_at ? { startedAt: row.started_at } : {}),
    ...(row.created_at ? { createdAt: row.created_at } : {}),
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
    ...(meta?.access ? { access: meta.access } : {}),
    ...(meta?.ownerEmail ? { ownerEmail: meta.ownerEmail } : {}),
  };
  if (row.deleted_at) {
    summary.deleted = true;
    summary.deletedAt = row.deleted_at;
  }
  return summary;
}

export async function assertProjectWriteAccess(db: D1Database, projectId: string, actor: AccessActor): Promise<ProjectRow> {
  if (!validProjectId(projectId)) throw httpError(400, 'Identitas folder tidak valid.');
  const project = await db
    .prepare('SELECT id, name, path, owner_user_id, created_at FROM projects WHERE id = ?')
    .bind(projectId)
    .first<ProjectRow>();
  if (!project) throw httpError(404, 'Folder tidak ditemukan.');
  if (project.owner_user_id !== actor.userId) {
    throw httpError(403, 'Anda hanya dapat mengelola folder dan rekaman milik sendiri.');
  }
  return project;
}

export async function assertProjectReadAccess(
  db: D1Database,
  projectId: string,
  actor: AccessActor,
): Promise<{ project: ProjectRow; access: 'owner' | 'shared' | 'admin' }> {
  if (!validProjectId(projectId)) throw httpError(400, 'Identitas folder tidak valid.');
  const project = await db
    .prepare(
      `SELECT p.id, p.name, p.path, p.owner_user_id, u.email AS owner_email, p.created_at
       FROM projects p LEFT JOIN users u ON u.id = p.owner_user_id
       WHERE p.id = ?`,
    )
    .bind(projectId)
    .first<ProjectRow>();
  if (!project) throw httpError(404, 'Folder tidak ditemukan.');
  if (project.owner_user_id === actor.userId) return { project, access: 'owner' };
  if (actor.role === 'admin') return { project, access: 'admin' };
  const shared = await db
    .prepare(
      `SELECT id FROM user_shares
       WHERE resource_type = 'folder' AND project_id = ? AND shared_with_user_id = ?`,
    )
    .bind(projectId, actor.userId)
    .first<{ id: string }>();
  if (shared) return { project, access: 'shared' };
  throw httpError(403, 'Anda tidak memiliki akses ke folder ini.');
}

export async function assertRunReadAccess(
  db: D1Database,
  projectId: string,
  runId: string,
  actor: AccessActor,
): Promise<{ project: ProjectRow; access: 'owner' | 'shared' | 'admin' }> {
  if (!validIds(projectId, runId)) throw httpError(400, 'Identitas rekaman tidak valid.');
  const project = await db
    .prepare(
      `SELECT p.id, p.name, p.path, p.owner_user_id, u.email AS owner_email, p.created_at
       FROM projects p LEFT JOIN users u ON u.id = p.owner_user_id
       WHERE p.id = ?`,
    )
    .bind(projectId)
    .first<ProjectRow>();
  if (!project) throw httpError(404, 'Rekaman atau folder tidak ditemukan.');
  if (project.owner_user_id === actor.userId) return { project, access: 'owner' };
  // Trashed runs exist only for the folder owner, also when their files are requested directly.
  const notTrashed = async <T>(value: T): Promise<T> => {
    const trashed = await db
      .prepare('SELECT id FROM runs WHERE project_id = ? AND id = ? AND deleted_at IS NOT NULL')
      .bind(projectId, runId)
      .first<{ id: string }>();
    if (trashed) throw httpError(404, 'Rekaman atau folder tidak ditemukan.');
    return value;
  };
  if (actor.role === 'admin') return notTrashed({ project, access: 'admin' as const });
  const shared = await db
    .prepare(
      `SELECT id FROM user_shares
       WHERE project_id = ? AND shared_with_user_id = ?
         AND (resource_type = 'folder' OR (resource_type = 'recording' AND run_scope = ?))`,
    )
    .bind(projectId, actor.userId, runId)
    .first<{ id: string }>();
  if (shared) return notTrashed({ project, access: 'shared' as const });
  throw httpError(403, 'Anda tidak memiliki akses ke rekaman ini.');
}

/** Adds publicVisibility / sharedWithCount to the folders the actor owns (never exposes tokens). */
async function withShareStatus(db: D1Database, projects: ProjectWithRuns[], shareBase = ''): Promise<ProjectWithRuns[]> {
  const owned = projects.filter((p) => p.access === 'owner');
  if (!owned.length) return projects;
  const ownerId = owned[0].ownerUserId; // every 'owner' project belongs to the actor; joining on owner avoids long IN lists (D1 caps bound variables)
  const [links, counts] = await Promise.all([
    db
      .prepare(
        `SELECT l.project_id, l.expires_at, l.token FROM project_public_links l
         JOIN projects p ON p.id = l.project_id WHERE p.owner_user_id = ?`,
      )
      .bind(ownerId ?? null)
      .all<{ project_id: string; expires_at: string | null; token: string }>(),
    db
      .prepare(
        `SELECT us.project_id, COUNT(DISTINCT us.shared_with_user_id) AS n FROM user_shares us
         JOIN projects p ON p.id = us.project_id WHERE p.owner_user_id = ? GROUP BY us.project_id`,
      )
      .bind(ownerId ?? null)
      .all<{ project_id: string; n: number }>(),
  ]);
  const link = new Map(links.results.map((r) => [r.project_id, r.expires_at]));
  const tokens = new Map(links.results.map((r) => [r.project_id, r.token]));
  const base = shareBase.trim().replace(/\/+$/, '');
  const count = new Map(counts.results.map((r) => [r.project_id, Number(r.n)]));
  for (const p of owned) {
    const exp = link.get(p.id);
    const live = link.has(p.id) && (!exp || Date.parse(exp) > Date.now());
    p.publicVisibility = live ? 'public' : 'private';
    p.publicExpiresAt = live ? exp ?? null : null;
    if (live && /^https?:\/\/.+/.test(base)) p.publicLink = `${base}/p/${tokens.get(p.id)}`;
    p.sharedWithCount = count.get(p.id) || 0;
  }
  return projects;
}

export async function library(db: D1Database, actor: AccessActor, shareBase = ''): Promise<ProjectWithRuns[]> {
  const projects = await withShareStatus(db, await libraryRaw(db, actor), shareBase);
  return withReplyCounts(db, await withRetention(db, projects), actor);
}

async function libraryRaw(db: D1Database, actor: AccessActor): Promise<ProjectWithRuns[]> {
  if (actor.role === 'admin') {
    const [projectsRes, runsRes] = await Promise.all([
      db
        .prepare(
          `SELECT p.id, p.name, p.path, p.owner_user_id, u.email AS owner_email, p.created_at
           FROM projects p
           LEFT JOIN users u ON u.id = p.owner_user_id
           ORDER BY p.name ASC`,
        )
        .all<ProjectRow>(),
      db
        .prepare(
          `SELECT r.*, s.visibility AS share_visibility, s.expires_at AS share_expires_at
           FROM runs r
           LEFT JOIN shares s ON s.project_id = r.project_id AND s.run_id = r.id
           ORDER BY ${RUN_ORDER_SQL}`,
        )
        .all<RunRow>(),
    ]);

    const byProject = new Map<string, ProjectWithRuns>();
    for (const p of projectsRes.results) {
      const access = p.owner_user_id === actor.userId ? 'owner' : 'admin';
      byProject.set(p.id, {
        id: p.id,
        name: p.name,
        path: p.path,
        ownerUserId: p.owner_user_id || undefined,
        ownerEmail: p.owner_email || undefined,
        access,
        runs: [],
        trash: [],
      });
    }
    for (const r of runsRes.results) {
      const project = byProject.get(r.project_id);
      if (!project) continue;
      if (r.deleted_at && project.access !== 'owner') continue;
      const summary = rowToRunSummary(r, { access: project.access, ownerEmail: project.ownerEmail });
      if (r.deleted_at) project.trash.push(summary);
      else project.runs.push(summary);
    }
    return [...byProject.values()];
  }

  const [ownedRes, sharedFolderRes, sharedRunRes] = await Promise.all([
    db
      .prepare(
        `SELECT p.id, p.name, p.path, p.owner_user_id, u.email AS owner_email, p.created_at
         FROM projects p
         LEFT JOIN users u ON u.id = p.owner_user_id
         WHERE p.owner_user_id = ?
         ORDER BY p.name ASC`,
      )
      .bind(actor.userId)
      .all<ProjectRow>(),
    db
      .prepare(
        `SELECT p.id, p.name, p.path, p.owner_user_id, u.email AS owner_email, p.created_at
         FROM user_shares us
         JOIN projects p ON p.id = us.project_id
         LEFT JOIN users u ON u.id = p.owner_user_id
         WHERE us.resource_type = 'folder' AND us.shared_with_user_id = ? AND p.owner_user_id != ?
         ORDER BY p.name ASC`,
      )
      .bind(actor.userId, actor.userId)
      .all<ProjectRow>(),
    db
      .prepare(
        `SELECT r.*, s.visibility AS share_visibility, s.expires_at AS share_expires_at,
                p.name AS proj_name, p.path AS proj_path, p.owner_user_id AS proj_owner_user_id, u.email AS proj_owner_email
         FROM user_shares us
         JOIN runs r ON r.project_id = us.project_id AND r.id = us.run_scope
         JOIN projects p ON p.id = r.project_id
         LEFT JOIN users u ON u.id = p.owner_user_id
         LEFT JOIN shares s ON s.project_id = r.project_id AND s.run_id = r.id
         WHERE us.resource_type = 'recording' AND us.shared_with_user_id = ? AND r.deleted_at IS NULL AND p.owner_user_id != ?
         ORDER BY ${RUN_ORDER_SQL}`,
      )
      .bind(actor.userId, actor.userId)
      .all<RunRow & { proj_name: string; proj_path: string; proj_owner_user_id: string | null; proj_owner_email: string | null }>(),
  ]);

  const byProject = new Map<string, ProjectWithRuns>();
  const readableFolderIds: string[] = [];

  for (const p of ownedRes.results) {
    readableFolderIds.push(p.id);
    byProject.set(p.id, {
      id: p.id,
      name: p.name,
      path: p.path,
      ownerUserId: p.owner_user_id || undefined,
      ownerEmail: p.owner_email || undefined,
      access: 'owner',
      runs: [],
      trash: [],
    });
  }
  for (const p of sharedFolderRes.results) {
    if (byProject.has(p.id)) continue;
    readableFolderIds.push(p.id);
    byProject.set(p.id, {
      id: p.id,
      name: p.name,
      path: p.path,
      ownerUserId: p.owner_user_id || undefined,
      ownerEmail: p.owner_email || undefined,
      access: 'shared',
      runs: [],
      trash: [],
    });
  }

  if (readableFolderIds.length > 0) {
    const placeholders = readableFolderIds.map(() => '?').join(', ');
    const { results: folderRuns } = await db
      .prepare(
        `SELECT r.*, s.visibility AS share_visibility, s.expires_at AS share_expires_at
         FROM runs r
         LEFT JOIN shares s ON s.project_id = r.project_id AND s.run_id = r.id
         WHERE r.project_id IN (${placeholders})
         ORDER BY ${RUN_ORDER_SQL}`,
      )
      .bind(...readableFolderIds)
      .all<RunRow>();

    for (const r of folderRuns) {
      const project = byProject.get(r.project_id);
      if (!project) continue;
      if (r.deleted_at && project.access !== 'owner') continue;
      const summary = rowToRunSummary(r, { access: project.access, ownerEmail: project.ownerEmail });
      if (r.deleted_at) project.trash.push(summary);
      else project.runs.push(summary);
    }
  }

  for (const r of sharedRunRes.results) {
    let project = byProject.get(r.project_id);
    if (!project) {
      project = {
        id: r.project_id,
        name: r.proj_name,
        path: r.proj_path,
        ownerUserId: r.proj_owner_user_id || undefined,
        ownerEmail: r.proj_owner_email || undefined,
        access: 'shared',
        recordingsOnly: true,
        runs: [],
        trash: [],
      };
      byProject.set(r.project_id, project);
    }
    if (project.runs.some((x) => x.id === r.id)) continue;
    project.runs.push(
      rowToRunSummary(r, {
        access: 'shared',
        ownerEmail: r.proj_owner_email || undefined,
      }),
    );
  }

  return [...byProject.values()];
}

export async function readRun(
  db: D1Database,
  bucket: R2Bucket,
  projectId: string,
  runId: string,
  actor: AccessActor,
  { includeDeleted = false } = {},
): Promise<{ record: RunRecord; row: RunRow; access: 'owner' | 'shared' | 'admin' }> {
  const { access } = await assertRunReadAccess(db, projectId, runId, actor);
  const row = await db
    .prepare('SELECT * FROM runs WHERE project_id = ? AND id = ?')
    .bind(projectId, runId)
    .first<RunRow>();
  if (!row || ((!includeDeleted || access !== 'owner') && row.deleted_at)) {
    throw httpError(404, 'Rekaman atau folder tidak ditemukan.');
  }

  const obj = await bucket.get(runJsonKey(projectId, runId));
  let record: RunRecord;
  if (obj) {
    record = (await obj.json<RunRecord>()) as RunRecord;
  } else {
    const summary = rowToRunSummary(row, { access });
    record = { ...summary, events: [] };
  }
  if (record.id !== runId || record.projectId !== projectId) throw httpError(409, 'Identitas rekaman tidak sesuai.');
  return { record, row, access };
}

function cleanFolderName(name: unknown): string {
  if (typeof name !== 'string' || !name.trim() || name.trim().length > 100) {
    throw httpError(400, 'Nama folder wajib diisi dan maksimal 100 karakter.');
  }
  return name.trim();
}

export async function createProject(
  db: D1Database,
  name: unknown,
  projectPath: unknown = '',
  actor: AccessActor,
): Promise<ProjectWithRuns> {
  const cleanName = cleanFolderName(name);
  const rawPath = typeof projectPath === 'string' ? projectPath.trim() : '';
  if (rawPath.length > 300) throw httpError(400, 'Path proyek maksimal 300 karakter.');
  const cleanPath = rawPath.length > 1 ? rawPath.replace(/\/+$/, '') : rawPath;
  if (cleanPath) {
    const samePath = await db
      .prepare('SELECT id FROM projects WHERE owner_user_id = ? AND path = ?')
      .bind(actor.userId, cleanPath)
      .first<{ id: string }>();
    if (samePath) throw httpError(409, 'Folder untuk path tersebut sudah ada.');
  }
  const id = cleanPath ? (await sha256Hex(`${actor.userId}:${cleanPath}`)).slice(0, 16) : randomHex(8);

  const existing = await db.prepare('SELECT id FROM projects WHERE id = ?').bind(id).first<{ id: string }>();
  if (existing) throw httpError(409, 'Folder untuk path tersebut sudah ada.');

  await db
    .prepare('INSERT INTO projects (id, name, path, owner_user_id, created_at) VALUES (?, ?, ?, ?, ?)')
    .bind(id, cleanName, cleanPath, actor.userId, new Date().toISOString())
    .run();
  return { id, name: cleanName, path: cleanPath, ownerUserId: actor.userId, access: 'owner', runs: [], trash: [] };
}

export async function renameProject(
  db: D1Database,
  projectId: unknown,
  name: unknown,
  actor: AccessActor,
): Promise<ProjectMeta> {
  if (typeof projectId !== 'string' || !validProjectId(projectId)) throw httpError(400, 'Identitas folder tidak valid.');
  const project = await assertProjectWriteAccess(db, projectId, actor);
  const cleanName = cleanFolderName(name);
  await db.prepare('UPDATE projects SET name = ? WHERE id = ?').bind(cleanName, projectId).run();
  return { id: project.id, name: cleanName, path: project.path, ownerUserId: project.owner_user_id || undefined, access: 'owner' };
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

  const oldGuideKeys = await guideObjectKeys(bucket, sourceProjectId, runId);
  for (const oldKey of oldGuideKeys) {
    const newKey = oldKey.replace(`recordings/${sourceProjectId}/`, `recordings/${destinationProjectId}/`);
    await copyR2Object(bucket, oldKey, newKey, oldKey.endsWith('.json') ? 'application/json; charset=utf-8' : guideImageType(oldKey));
  }

  await db.batch([
    db
      .prepare('UPDATE runs SET project_id = ?, video_key = ? WHERE project_id = ? AND id = ?')
      .bind(destinationProjectId, newVideoKey, sourceProjectId, runId),
    db
      .prepare('UPDATE shares SET project_id = ? WHERE project_id = ? AND run_id = ?')
      .bind(destinationProjectId, sourceProjectId, runId),
    db
      .prepare("UPDATE user_shares SET project_id = ? WHERE resource_type = 'recording' AND project_id = ? AND run_scope = ?")
      .bind(destinationProjectId, sourceProjectId, runId),
    restartAge(db, destinationProjectId, runId, new Date().toISOString()), // an old run is not swept right after moving in
  ]);

  const toDelete = [oldRunKey, ...oldGuideKeys];
  if (row.video_key) toDelete.push(row.video_key);
  await bucket.delete(toDelete);
}

export async function deleteProject(
  db: D1Database,
  bucket: R2Bucket,
  projectId: unknown,
  destinationId: unknown = '',
  actor?: AccessActor,
): Promise<{ ok: true }> {
  if (typeof projectId !== 'string' || !validProjectId(projectId)) throw httpError(400, 'Identitas folder tidak valid.');
  if (actor) {
    await assertProjectWriteAccess(db, projectId, actor);
  } else {
    const existing = await db.prepare('SELECT id FROM projects WHERE id = ?').bind(projectId).first<{ id: string }>();
    if (!existing) throw httpError(404, 'Folder tidak ditemukan.');
  }

  if (destinationId) {
    if (typeof destinationId !== 'string' || !validProjectId(destinationId) || destinationId === projectId) {
      throw httpError(400, 'Pilih folder tujuan yang berbeda.');
    }
    if (actor) {
      await assertProjectWriteAccess(db, destinationId, actor);
    } else {
      const dest = await db.prepare('SELECT id FROM projects WHERE id = ?').bind(destinationId).first<{ id: string }>();
      if (!dest) throw httpError(404, 'Folder tujuan tidak ditemukan.');
    }
    const { results: activeRuns } = await db
      .prepare('SELECT * FROM runs WHERE project_id = ? AND deleted_at IS NULL')
      .bind(projectId)
      .all<RunRow>();
    for (const row of activeRuns) {
      await moveRunBetweenProjects(db, bucket, projectId, destinationId, row);
    }
  }

  const { results: remaining } = await db
    .prepare('SELECT project_id, id, video_key FROM runs WHERE project_id = ?')
    .bind(projectId)
    .all<RunRef>();
  await purgeRuns(db, bucket, remaining);

  await db.batch([
    db.prepare('DELETE FROM user_shares WHERE project_id = ?').bind(projectId),
    db.prepare('DELETE FROM shares WHERE project_id = ?').bind(projectId),
    db.prepare('DELETE FROM project_public_links WHERE project_id = ?').bind(projectId),
    db.prepare('DELETE FROM project_retention WHERE project_id = ?').bind(projectId),
    db.prepare('DELETE FROM runs WHERE project_id = ?').bind(projectId),
    db.prepare('DELETE FROM scenario_catalog WHERE project_id = ?').bind(projectId),
    db.prepare('DELETE FROM scenario_first_seen WHERE project_id = ?').bind(projectId),
    db.prepare('DELETE FROM projects WHERE id = ?').bind(projectId),
  ]);
  return { ok: true };
}

/** Folder-level public link: at most one per folder (project_id is the primary key). Returns the raw URL once. */
export async function shareProjectPublic(
  env: WorkerEnv,
  projectId: unknown,
  expiresIn: unknown,
  actor: AccessActor,
): Promise<{ ok: true; link: string; expiresAt: string | null }> {
  if (typeof projectId !== 'string') throw httpError(400, 'Identitas folder tidak valid.');
  await assertProjectWriteAccess(env.DB, projectId, actor);
  const periodKey = typeof expiresIn === 'string' && expiresIn ? expiresIn : '7d';
  if (!Object.hasOwn(PERIODS, periodKey)) throw httpError(400, 'Masa berlaku tidak valid.');
  const base = (env.SHARE_PUBLIC_URL || '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\/.+/.test(base)) throw httpError(503, 'SHARE_PUBLIC_URL belum dikonfigurasi pada Worker.');
  const rawToken = randomToken(32);
  const ttl = PERIODS[periodKey];
  const expiresAt = ttl === null ? null : new Date(Date.now() + ttl).toISOString();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM project_public_links WHERE project_id = ?').bind(projectId),
    env.DB
      .prepare('INSERT INTO project_public_links (project_id, token_hash, token, expires_at, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(projectId, await sha256Hex(rawToken), rawToken, expiresAt, actor.userId, new Date().toISOString()),
  ]);
  return { ok: true, link: `${base}/p/${rawToken}`, expiresAt };
}

export async function shareProjectPrivate(db: D1Database, projectId: unknown, actor: AccessActor): Promise<{ ok: true }> {
  if (typeof projectId !== 'string') throw httpError(400, 'Identitas folder tidak valid.');
  await assertProjectWriteAccess(db, projectId, actor);
  await db.prepare('DELETE FROM project_public_links WHERE project_id = ?').bind(projectId).run();
  return { ok: true };
}

export type RunRef = Pick<RunRow, 'project_id' | 'id' | 'video_key'>;

/** Runs purged per round: the OR list below binds two params per run and D1 allows 100 per statement. */
const PURGE_CHUNK = 25;
/** R2 deletes at most 1000 keys per call. */
const R2_DELETE_MAX = 1000;

/**
 * Permanently removes runs: files, then shares and rows. In rounds, so when a large trash fails halfway
 * the finished part stays done and a retry continues with the rest. guide.json goes last: it names the images, so a
 * retry still finds the ones that are left. With `onlyDeletedAt`, rows whose deleted_at changed meanwhile stay.
 * Returns the number of rows removed.
 */
export async function purgeRuns(db: D1Database, bucket: R2Bucket, rows: RunRef[], onlyDeletedAt?: string): Promise<number> {
  let removed = 0;
  for (let i = 0; i < rows.length; i += PURGE_CHUNK) {
    const chunk = rows.slice(i, i + PURGE_CHUNK);
    const keys = (
      await Promise.all(
        chunk.map(async (r) => [
          runJsonKey(r.project_id, r.id),
          ...(await guideImageKeysStrict(bucket, r.project_id, r.id)),
          ...(r.video_key ? [r.video_key] : []),
        ]),
      )
    ).flat();
    for (let k = 0; k < keys.length; k += R2_DELETE_MAX) await bucket.delete(keys.slice(k, k + R2_DELETE_MAX));
    if (chunk.length) await bucket.delete(chunk.map((r) => guideJsonKey(r.project_id, r.id)));
    const anyOf = (column: string) => chunk.map(() => `(project_id = ? AND ${column} = ?)`).join(' OR ');
    const ids = chunk.flatMap((r) => [r.project_id, r.id]);
    const gone = (table: string, column: string) =>
      `NOT EXISTS (SELECT 1 FROM runs r WHERE r.project_id = ${table}.project_id AND r.id = ${table}.${column})`;
    const [runs] = await db.batch([
      db
        .prepare(`DELETE FROM runs WHERE (${anyOf('id')})${onlyDeletedAt ? ' AND deleted_at = ?' : ''}`)
        .bind(...ids, ...(onlyDeletedAt ? [onlyDeletedAt] : [])),
      db
        .prepare(`DELETE FROM user_shares WHERE resource_type = 'recording' AND (${anyOf('run_scope')}) AND ${gone('user_shares', 'run_scope')}`)
        .bind(...ids),
      db.prepare(`DELETE FROM shares WHERE (${anyOf('run_id')}) AND ${gone('shares', 'run_id')}`).bind(...ids),
    ]);
    removed += Number(runs.meta?.changes || 0);
  }
  return removed;
}

/** Images named in a run's guide.json. A failed read throws, so the run is kept and retried instead of leaving them behind. */
async function guideImageKeysStrict(bucket: R2Bucket, projectId: string, runId: string): Promise<string[]> {
  const obj = await bucket.get(guideJsonKey(projectId, runId));
  const guide = obj ? cleanGuide(parseJsonObject(await obj.text())) : null;
  return (guide?.steps || []).flatMap((step) => (step.image ? [guideKey(projectId, runId, step.image)] : []));
}

/** Permanently removes every trashed run in the folders the actor owns. */
export async function emptyTrash(db: D1Database, bucket: R2Bucket, actor: AccessActor): Promise<{ ok: true }> {
  const { results } = await db
    .prepare(
      `SELECT r.project_id, r.id, r.video_key
       FROM runs r
       JOIN projects p ON p.id = r.project_id
       WHERE r.deleted_at IS NOT NULL AND p.owner_user_id = ?`,
    )
    .bind(actor.userId)
    .all<RunRef>();
  await purgeRuns(db, bucket, results);
  return { ok: true };
}

/** Restores every trashed run in the folders the actor owns. */
async function restoreAll(db: D1Database, actor: AccessActor): Promise<{ ok: true }> {
  await db.batch(restoreAllStatements(db, actor.userId, new Date().toISOString()));
  return { ok: true };
}

/**
 * Moves a run to the trash. Files and user shares stay for a restore; the public link ends for good, like archiving.
 * The cleanup sweep passes `onlyIf`, checked in the same transaction; false = the run no longer qualifies and was left alone.
 */
export async function trashRun(
  db: D1Database,
  bucket: R2Bucket,
  projectId: string,
  runId: string,
  { at = new Date().toISOString(), onlyIf }: { at?: string; onlyIf?: { sql: string; values: unknown[] } } = {},
): Promise<boolean> {
  const [, moved] = await db.batch([
    // Takes the row lock first: on Postgres the next statement then also sees what a concurrent restore or upload saved.
    db.prepare('UPDATE runs SET deleted_at = deleted_at WHERE project_id = ? AND id = ?').bind(projectId, runId),
    db
      .prepare(`UPDATE runs SET deleted_at = ? WHERE project_id = ? AND id = ?${onlyIf ? ` AND ${onlyIf.sql}` : ''}`)
      .bind(at, projectId, runId, ...(onlyIf?.values || [])),
    db
      .prepare(
        `DELETE FROM shares WHERE project_id = ? AND run_id = ?
           AND EXISTS (SELECT 1 FROM runs r WHERE r.project_id = shares.project_id AND r.id = shares.run_id AND r.deleted_at IS NOT NULL)`,
      )
      .bind(projectId, runId),
  ]);
  if (!moved.meta?.changes) return false;
  const record = await bucket.get(runJsonKey(projectId, runId)).then((obj) => obj?.json<RunRecord>());
  if (!record?.share) return true;
  delete record.share;
  await bucket.put(runJsonKey(projectId, runId), JSON.stringify(record, null, 2), {
    httpMetadata: { contentType: 'application/json; charset=utf-8' },
  });
  return true;
}

export async function deleteUserOwnedResources(db: D1Database, bucket: R2Bucket, userId: string): Promise<void> {
  const { results: ownedProjects } = await db
    .prepare('SELECT id FROM projects WHERE owner_user_id = ?')
    .bind(userId)
    .all<{ id: string }>();
  for (const p of ownedProjects) {
    await deleteProject(db, bucket, p.id, '');
  }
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

export async function manageRunAction(
  env: Pick<WorkerEnv, 'DB' | 'BUCKET' | 'SHARE_PUBLIC_URL'>,
  input: ManageRunInput,
  actor: AccessActor,
): Promise<{ ok: true; link?: string; expiresAt?: string | null }> {
  const { DB: db, BUCKET: bucket } = env;
  const { action, projectId, runId, title, destinationId, expiresIn, index, note } = input;
  if (action === 'empty-trash') return emptyTrash(db, bucket, actor);
  if (action === 'restore-all') return restoreAll(db, actor);
  if (!validIds(projectId, runId)) throw httpError(400, 'Identitas rekaman tidak valid.');

  await assertProjectWriteAccess(db, projectId!, actor);

  const includeDeleted = action === 'restore' || action === 'purge';
  const row = await db
    .prepare('SELECT * FROM runs WHERE project_id = ? AND id = ?')
    .bind(projectId!, runId!)
    .first<RunRow>();
  if (!row || (!includeDeleted && row.deleted_at) || (includeDeleted && !row.deleted_at)) {
    throw httpError(404, 'Rekaman atau folder tidak ditemukan.');
  }

  if (action === 'restore') {
    const [restored] = await db.batch([
      db
        .prepare('UPDATE runs SET deleted_at = NULL WHERE project_id = ? AND id = ? AND deleted_at IS NOT NULL AND deleted_at <> ?')
        .bind(projectId!, runId!, PURGING),
      restartAge(db, projectId!, runId!, new Date().toISOString()),
    ]);
    if (!restored.meta?.changes) throw httpError(409, 'Rekaman ini sedang dihapus permanen, jadi tidak dapat dipulihkan lagi.');
    return { ok: true };
  }
  if (action === 'delete') {
    await trashRun(db, bucket, projectId!, runId!);
    return { ok: true };
  }
  if (action === 'purge') {
    await purgeRuns(db, bucket, [row]);
    return { ok: true };
  }
  if (action === 'move') {
    if (!validProjectId(destinationId) || destinationId === projectId) {
      throw httpError(400, 'Pilih folder tujuan yang berbeda.');
    }
    await assertProjectWriteAccess(db, destinationId!, actor);
    await moveRunBetweenProjects(db, bucket, projectId!, destinationId!, row);
    return { ok: true };
  }

  const { record } = await readRun(db, bucket, projectId!, runId!, actor);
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
    await db.batch([
      db.prepare('UPDATE runs SET archived_at = NULL WHERE project_id = ? AND id = ?').bind(projectId!, runId!),
      restartAge(db, projectId!, runId!, new Date().toISOString()),
    ]);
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

  await bucket.put(runJsonKey(projectId!, runId!), JSON.stringify(record, null, 2), {
    httpMetadata: { contentType: 'application/json; charset=utf-8' },
  });
  return shareOut ? { ok: true, link: shareOut.link, expiresAt: shareOut.expiresAt } : { ok: true };
}

export async function storageStats(db: D1Database, actor: AccessActor) {
  const projectsStmt =
    actor.role === 'admin'
      ? db.prepare('SELECT id, name FROM projects')
      : db.prepare('SELECT id, name FROM projects WHERE owner_user_id = ?').bind(actor.userId);
  const runsStmt =
    actor.role === 'admin'
      ? db.prepare(
          `SELECT project_id,
                  SUM(CASE WHEN deleted_at IS NULL THEN video_bytes ELSE 0 END) AS active_bytes,
                  SUM(CASE WHEN deleted_at IS NOT NULL THEN video_bytes ELSE 0 END) AS trash_bytes,
                  SUM(CASE WHEN deleted_at IS NULL THEN 1 ELSE 0 END) AS active_count,
                  SUM(CASE WHEN deleted_at IS NOT NULL THEN 1 ELSE 0 END) AS trash_count
           FROM runs
           GROUP BY project_id`,
        )
      : db
          .prepare(
            `SELECT r.project_id,
                    SUM(CASE WHEN r.deleted_at IS NULL THEN r.video_bytes ELSE 0 END) AS active_bytes,
                    SUM(CASE WHEN r.deleted_at IS NOT NULL THEN r.video_bytes ELSE 0 END) AS trash_bytes,
                    SUM(CASE WHEN r.deleted_at IS NULL THEN 1 ELSE 0 END) AS active_count,
                    SUM(CASE WHEN r.deleted_at IS NOT NULL THEN 1 ELSE 0 END) AS trash_count
             FROM runs r
             JOIN projects p ON p.id = r.project_id
             WHERE p.owner_user_id = ?
             GROUP BY r.project_id`,
          )
          .bind(actor.userId);

  const [projectsRes, runsRes] = await Promise.all([
    projectsStmt.all<{ id: string; name: string }>(),
    runsStmt.all<{ project_id: string; active_bytes: number; trash_bytes: number; active_count: number; trash_count: number }>(),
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
  const failedRequests = raw
    .filter(({ item: e }) => e?.metode && e?.url && (e.status ?? 0) >= 400)
    .map(({ item: e, event }) => ({
      event,
      metode: e.metode,
      url: e.url,
      status: e.status,
      waktu: e.waktu || e.timestamp || e.time || null,
      payload: e.payload ?? null,
      response: e.response ?? null,
    }));
  const consoleErrors = raw
    .filter(({ item: e }) => (e?.type === 'console' || e?.jenis === 'console') && (e.level === 'error' || e.level === 'warning'))
    .map(({ item: e, event }) => ({
      event,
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
  actor?: AccessActor,
) {
  const effActor = actor || { userId: '', role: 'admin' as const };
  if (projectId && runId) {
    if (!validIds(projectId, runId)) throw httpError(400, 'projectId/runId tidak valid.');
    const proj = await db.prepare('SELECT name FROM projects WHERE id = ?').bind(projectId).first<{ name: string }>();
    const { record } = await readRun(db, bucket, projectId, runId, effActor);
    return summarizeRunFailure(proj?.name || '', record);
  }
  if (projectId && !validProjectId(projectId)) throw httpError(400, 'projectId tidak valid.');

  const clamped = Math.min(Math.max(1, limit), 20);
  const readableProjects = await library(db, effActor);
  const candidates = readableProjects
    .filter((p) => !projectId || p.id === projectId)
    .flatMap((p) =>
      p.runs
        .filter((r) => !r.deleted && !r.archivedAt && r.status === 'failed')
        .map((r) => ({ projectId: p.id, projectName: p.name, runId: r.id, startedAt: r.startedAt || '' })),
    )
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
    .slice(0, clamped);

  const out = [];
  for (const row of candidates) {
    try {
      const { record } = await readRun(db, bucket, row.projectId, row.runId, effActor);
      out.push(summarizeRunFailure(row.projectName, record));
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
  /** Optional: one test invocation (≤64 chars of [A-Za-z0-9._:-]); runs sharing it form a batch. */
  batchId?: string;
  batchLabel?: string;
  status?: string;
  startedAt?: string;
  duration?: number;
  hasVideo?: boolean;
  videoExt?: string;
  /** Optional: Panduan image file names (NNN.webp / NNN.jpg, ≤ GUIDE_MAX_UPLOAD_IMAGES) to get presigned PUT URLs for. */
  guideImages?: unknown;
  /** Optional: exact video size in bytes. Checked against RECORDING_MAX_BYTES (with the images) now and signed into the PUT URL. */
  videoBytes?: unknown;
  /** Optional: exact size per guideImages name ({"001.webp": 12345}). Checked now and signed into each PUT URL. */
  guideImageBytes?: unknown;
  baseUrl?: string;
}

const videoContentType = (ext: 'webm' | 'mp4') => (ext === 'mp4' ? 'video/mp4' : 'video/webm');

/** Optional byte count from the init body: undefined when absent, else a positive integer (400 otherwise). */
function optionalByteCount(value: unknown, field: string): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
    throw httpError(400, `${field} harus berupa bilangan bulat positif (ukuran file dalam byte).`);
  }
  return value;
}

/** Validates guideImageBytes against the requested names and the limit per image. */
function parseGuideImageBytes(input: unknown, names: readonly string[]): Map<string, number> {
  const out = new Map<string, number>();
  if (input === undefined || input === null) return out;
  if (typeof input !== 'object' || Array.isArray(input)) {
    throw httpError(400, 'guideImageBytes harus berupa objek {nama: ukuran byte}.');
  }
  for (const [name, raw] of Object.entries(input as Record<string, unknown>)) {
    if (!names.includes(name)) throw httpError(400, `guideImageBytes: ${name.slice(0, 40)} tidak ada di guideImages.`);
    const bytes = optionalByteCount(raw, `guideImageBytes.${name}`);
    if (bytes === undefined) continue;
    if (bytes > GUIDE_MAX_IMAGE_BYTES) throw httpError(413, `Gambar panduan ${name} melebihi batas ${mb(GUIDE_MAX_IMAGE_BYTES)}.`);
    out.set(name, bytes);
  }
  return out;
}

/** First bytes of a video match its extension: EBML header for .webm, an ISO-BMFF box type for .mp4. */
export function videoMagicOk(ext: string, b: Uint8Array): boolean {
  if (ext === 'webm') return b.length >= 4 && b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3;
  if (ext === 'mp4') {
    const box = b.length >= 8 ? String.fromCharCode(b[4], b[5], b[6], b[7]) : '';
    return ['ftyp', 'moov', 'mdat', 'free', 'skip', 'wide'].includes(box);
  }
  return false;
}

function s3Credentials(env: WorkerEnv) {
  const bucketName = env.R2_BUCKET_NAME || env.R2_BUCKET;
  const endpoint = env.R2_ENDPOINT || (env.R2_ACCOUNT_ID ? `https://${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com` : '');
  return endpoint && bucketName && env.R2_ACCESS_KEY_ID && env.R2_SECRET_ACCESS_KEY ? { endpoint, bucketName } : null;
}

/**
 * Presigned R2/S3 PUT URL for `key` when S3 credentials are configured (Worker secrets or the Node server), else null.
 * `lock` is signed into the URL: the client must send exactly that Content-Type (and Content-Length, when given).
 */
async function presignedPutUrl(env: WorkerEnv, key: string, lock: PresignPutHeaders): Promise<string | null> {
  const creds = s3Credentials(env);
  if (!creds || !env.R2_ACCESS_KEY_ID || !env.R2_SECRET_ACCESS_KEY) return null;
  const { endpoint, bucketName } = creds;
  return presignR2PutUrl(
    {
      endpoint,
      region: env.R2_REGION || 'auto',
      bucketName,
      accessKeyId: env.R2_ACCESS_KEY_ID,
      secretAccessKey: env.R2_SECRET_ACCESS_KEY,
    },
    key,
    Math.floor(UPLOAD_TTL_MS / 1000),
    new Date(),
    lock,
  );
}

/** projectName/projectPath of an upload (or scenario import), cleaned exactly like upload/init. */
function cleanUploadFolder(input: { projectName?: unknown; projectPath?: unknown }): { cleanPath: string; cleanProjectName: string } {
  const rawPath = typeof input.projectPath === 'string' ? input.projectPath.trim().slice(0, 300) : '';
  const cleanPath = rawPath.length > 1 ? rawPath.replace(/\/+$/, '') : rawPath;
  const cleanProjectName =
    typeof input.projectName === 'string' && input.projectName.trim()
      ? input.projectName.trim().slice(0, 100)
      : cleanPath
        ? cleanPath.split('/').filter(Boolean).pop() || 'Unggahan'
        : 'Unggahan';
  return { cleanPath, cleanProjectName };
}

/**
 * Folder id for (owner, projectPath): the owner's folder with that path, else the id the folder gets when it is
 * created (hash of owner + path, or + name without a path). upload/init and scenario import share this, so an
 * import and collect.py runs of the same repo land in the same folder.
 */
async function folderIdForPath(db: D1Database, actor: AccessActor, cleanPath: string, cleanProjectName: string): Promise<string> {
  if (cleanPath) {
    const owned = await db
      .prepare('SELECT id FROM projects WHERE owner_user_id = ? AND path = ?')
      .bind(actor.userId, cleanPath)
      .first<{ id: string }>();
    if (owned) return owned.id;
  }
  const seed = `${actor.userId}:${cleanPath || `manual:${cleanProjectName}`}`;
  return (await sha256Hex(seed)).slice(0, 16);
}

const TOO_BIG = `Ukuran video dan gambar panduan melebihi batas ${mb(RECORDING_MAX_BYTES)} per rekaman.`;

export async function initUpload(env: WorkerEnv, input: InitUploadInput, actor: AccessActor) {
  const { DB: db } = env;
  const now = Date.now();
  // Opportunistic cleanup (same sweep as the cron / Node interval, but a small batch so init stays fast).
  // Never fails the upload: the cron picks up whatever is left.
  await sweepExpiredUploads(env, { now, limit: INIT_SWEEP_BATCH }).catch((err) => console.error('sweepExpiredUploads (init):', err));

  const parsedCap = Number(env.R2_MAX_BYTES || 0);
  const uploadCapBytes = parsedCap > 0 && Number.isFinite(parsedCap) ? parsedCap : DEFAULT_FREE_UPLOAD_CAP_BYTES;
  const usage = await db.prepare('SELECT COALESCE(SUM(video_bytes), 0) AS total_bytes FROM runs').first<{ total_bytes: number }>();
  const hasVideoInput = input.hasVideo !== false;
  const declaredVideoBytes = hasVideoInput ? optionalByteCount(input.videoBytes, 'videoBytes') : undefined;
  const guideImages = parseGuideImageNames(input.guideImages);
  if (!Array.isArray(guideImages)) throw httpError(400, guideImages.error);
  const guideImageBytes = parseGuideImageBytes(input.guideImageBytes, guideImages);
  let declaredBytes = declaredVideoBytes || 0;
  for (const bytes of guideImageBytes.values()) declaredBytes += bytes;
  if (declaredBytes > RECORDING_MAX_BYTES) throw httpError(413, TOO_BIG);
  if (Number(usage?.total_bytes || 0) + declaredBytes >= uploadCapBytes) {
    throw httpError(507, 'Batas aman paket gratis R2 tercapai. Hapus rekaman lama dan kosongkan Tempat sampah sebelum mengunggah lagi.');
  }

  const cleanTitle = typeof input.title === 'string' && input.title.trim() ? input.title.trim().slice(0, 200) : '';
  if (!cleanTitle) throw httpError(400, 'Judul rekaman wajib diisi.');

  let projectId = typeof input.projectId === 'string' && validProjectId(input.projectId) ? input.projectId : '';
  const { cleanPath, cleanProjectName } = cleanUploadFolder(input);

  if (projectId) {
    const existing = await db
      .prepare('SELECT id, owner_user_id FROM projects WHERE id = ?')
      .bind(projectId)
      .first<{ id: string; owner_user_id: string | null }>();
    if (existing && existing.owner_user_id !== actor.userId) {
      throw httpError(403, 'Anda hanya dapat mengunggah ke folder milik sendiri.');
    }
    if (!existing && !input.projectName) throw httpError(404, 'Folder proyek tidak ditemukan.');
  } else {
    projectId = await folderIdForPath(db, actor, cleanPath, cleanProjectName);
  }

  const runId = typeof input.runId === 'string' && RUN_RE.test(input.runId) ? input.runId : randomHex(10);
  const hasVideo = hasVideoInput;
  let videoExt: 'webm' | 'mp4' | null = null;
  if (hasVideo) {
    const ext = (input.videoExt || 'webm').toLowerCase().replace(/^\./, '');
    if (ext !== 'webm' && ext !== 'mp4') throw httpError(400, 'Format video harus webm atau mp4.');
    videoExt = ext;
  }

  const status = normalizeRunStatus(input.status);
  const startedAt =
    typeof input.startedAt === 'string' && Number.isFinite(Date.parse(input.startedAt)) ? input.startedAt : new Date().toISOString();
  const duration = typeof input.duration === 'number' && Number.isFinite(input.duration) && input.duration >= 0 ? input.duration : null;
  const reportTitle = typeof input.reportTitle === 'string' ? input.reportTitle.trim().slice(0, 200) || null : null;
  const batch = parseBatch(input.batchId, input.batchLabel);
  if (!batch) throw httpError(400, INVALID_BATCH_MESSAGE);

  const uploadToken = randomToken(32);
  const tokenHash = await sha256Hex(uploadToken);
  const expiresAt = now + UPLOAD_TTL_MS;
  const videoKey = videoExt ? videoObjectKey(projectId, runId, videoExt) : null;

  await db
    .prepare(
      `INSERT INTO pending_uploads
       (token_hash, owner_user_id, project_id, project_name, project_path, run_id, title, report_title, batch_id, batch_label, status, started_at, duration, video_ext, video_key, guide_images, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      tokenHash,
      actor.userId,
      projectId,
      cleanProjectName,
      cleanPath,
      runId,
      cleanTitle,
      reportTitle,
      batch.batchId,
      batch.batchLabel,
      status,
      startedAt,
      duration,
      videoExt,
      videoKey,
      guideImages.length ? JSON.stringify(guideImages) : null,
      expiresAt,
    )
    .run();

  // The other half of the check in purgeOldTrash (retention.ts): the session is stored first, then the mark is read.
  if (await isPurging(db, projectId, runId)) {
    await db.prepare('DELETE FROM pending_uploads WHERE token_hash = ?').bind(tokenHash).run();
    throw httpError(409, 'Rekaman lama dengan ID ini sedang dihapus permanen. Coba unggah lagi beberapa menit lagi.');
  }

  // A requested image must come from this session: drop any object with that name left by an earlier upload
  // of the same runId, so an image that is requested but never PUT ends up missing instead of stale.
  if (guideImages.length) await env.BUCKET.delete(guideImages.map((name) => guideKey(projectId, runId, name)));

  const base = (input.baseUrl || '').replace(/\/+$/, '');
  let uploadUrl: string | null = null;
  const contentType = videoExt ? videoContentType(videoExt) : null;
  if (videoExt && videoKey) {
    // Presigned URLs sign Content-Type (and Content-Length when videoBytes was given): R2/S3 answer 403 otherwise.
    uploadUrl =
      (await presignedPutUrl(env, videoKey, { contentType: videoContentType(videoExt), contentLength: declaredVideoBytes })) ||
      `${base}/api/replay/upload/${uploadToken}`;
  }
  // Panduan images go straight to storage like the video; without S3 credentials they go through the
  // Worker route PUT /api/replay/upload/<token>/guide/<name>. commit_recording verifies them.
  // guideUploadUrls is kept for older clients; guideUploads adds the Content-Type each PUT must send.
  const guideUploadUrls: Record<string, string> = {};
  const guideUploads: Record<string, { url: string; contentType: string; bytes?: number }> = {};
  for (const name of guideImages) {
    const type = guideImageType(name);
    const bytes = guideImageBytes.get(name);
    const url =
      (await presignedPutUrl(env, guideKey(projectId, runId, name), { contentType: type, contentLength: bytes })) ||
      `${base}/api/replay/upload/${uploadToken}/guide/${name}`;
    guideUploadUrls[name] = url;
    guideUploads[name] = { url, contentType: type, ...(bytes !== undefined ? { bytes } : {}) };
  }

  return {
    uploadToken,
    uploadUrl,
    method: hasVideo ? 'PUT' : null,
    contentType,
    ...(declaredVideoBytes !== undefined && videoExt ? { videoBytes: declaredVideoBytes } : {}),
    guideUploadUrls,
    guideUploads,
    expiresAt: new Date(expiresAt).toISOString(),
    projectId,
    runId,
    // Version of the agent kit this server ships (collect.py / agents warn when theirs is older).
    kitVersion: KIT_VERSION,
  };
}

async function getPendingUpload(db: D1Database, uploadToken: string): Promise<PendingUploadRow> {
  if (!TOKEN_RE.test(uploadToken || '')) throw httpError(401, 'Token upload tidak valid atau kedaluwarsa.');
  const tokenHash = await sha256Hex(uploadToken);
  const row = await db.prepare('SELECT * FROM pending_uploads WHERE token_hash = ?').bind(tokenHash).first<PendingUploadRow>();
  // An expired row is left for sweepExpiredUploads, which also removes the objects PUT to its URLs.
  if (!row || Number(row.expires_at) <= Date.now()) throw httpError(401, 'Token upload tidak valid atau kedaluwarsa.');
  return row;
}

export async function writeUploadedVideoToR2(env: WorkerEnv, uploadToken: string, request: Request): Promise<{ ok: true; bytes: number }> {
  const row = await getPendingUpload(env.DB, uploadToken);
  if (!row.video_ext || !row.video_key) throw httpError(400, 'Sesi upload ini tidak menerima file video.');
  const contentLength = Number(request.headers.get('content-length') || 0);
  if (contentLength > RECORDING_MAX_BYTES) throw httpError(413, TOO_BIG);
  if (!request.body) throw httpError(400, 'File video kosong.');

  const bodyBuf = await request.arrayBuffer();
  if (bodyBuf.byteLength === 0) throw httpError(400, 'File video kosong.');
  if (bodyBuf.byteLength > RECORDING_MAX_BYTES) throw httpError(413, TOO_BIG);

  const contentType = row.video_ext === 'mp4' ? 'video/mp4' : 'video/webm';
  await env.BUCKET.put(row.video_key, bodyBuf, { httpMetadata: { contentType } });
  return { ok: true, bytes: bodyBuf.byteLength };
}

/**
 * Fallback for guideUploadUrls when storage has no S3 credentials: PUT one Panduan image through the Worker.
 * Only names requested at init are accepted, and only when presigned URLs were not issued. The body is
 * read incrementally and aborted past GUIDE_MAX_IMAGE_BYTES (chunked bodies have no Content-Length).
 */
export async function writeUploadedGuideImageToR2(
  env: WorkerEnv,
  uploadToken: string,
  name: string,
  request: Request,
): Promise<{ ok: true; bytes: number }> {
  const row = await getPendingUpload(env.DB, uploadToken);
  if (s3Credentials(env)) throw httpError(400, 'Unggah gambar panduan ke guideUploadUrls (URL presigned) dari upload/init.');
  if (!GUIDE_IMAGE_RE.test(name) || !pendingGuideImages(row).has(name)) {
    throw httpError(400, 'Nama gambar panduan tidak diminta lewat guideImages saat upload/init.');
  }
  const tooBig = `Ukuran gambar panduan melebihi batas ${mb(GUIDE_MAX_IMAGE_BYTES)}.`;
  if (Number(request.headers.get('content-length') || 0) > GUIDE_MAX_IMAGE_BYTES) throw httpError(413, tooBig);
  if (!request.body) throw httpError(400, 'File gambar kosong.');
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > GUIDE_MAX_IMAGE_BYTES) {
      await reader.cancel().catch(() => {});
      throw httpError(413, tooBig);
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const c of chunks) {
    bytes.set(c, offset);
    offset += c.byteLength;
  }
  if (!imageMagicOk(name, bytes)) throw httpError(400, 'Isi file tidak cocok dengan ekstensi gambar (WebP/JPEG).');
  await env.BUCKET.put(guideKey(row.project_id, row.run_id, name), bytes, { httpMetadata: { contentType: guideImageType(name) } });
  return { ok: true, bytes: bytes.byteLength };
}

export async function commitUpload(
  env: WorkerEnv,
  input: { uploadToken?: string; events?: unknown[]; videoStart?: string | null; approximate?: boolean; skema?: unknown; guide?: unknown },
  actor: AccessActor,
) {
  const { DB: db, BUCKET: bucket } = env;
  const row = await getPendingUpload(db, String(input.uploadToken || ''));
  if (row.owner_user_id && row.owner_user_id !== actor.userId) {
    throw httpError(403, 'Token upload ini bukan milik akun Anda.');
  }
  const existingProject = await db
    .prepare('SELECT id, owner_user_id FROM projects WHERE id = ?')
    .bind(row.project_id)
    .first<{ id: string; owner_user_id: string | null }>();
  if (existingProject && existingProject.owner_user_id !== actor.userId) {
    throw httpError(403, 'Anda hanya dapat mengunggah ke folder milik sendiri.');
  }
  const ownerId = row.owner_user_id || actor.userId;

  let videoBytes = 0;
  if (row.video_key) {
    const head = await bucket.head(row.video_key);
    if (!head) throw httpError(400, 'File video belum diunggah ke uploadUrl.');
    // A presigned PUT without videoBytes is not size-locked: enforce the limit and the format here. A bad
    // object is deleted and the commit fails (the token stays valid until it expires, so the client can re-PUT).
    let problem: [number, string] | null = null;
    if (head.size <= 0) problem = [400, 'File video kosong.'];
    else if (head.size > RECORDING_MAX_BYTES) problem = [413, TOO_BIG];
    else {
      const start = await bucket.get(row.video_key, { range: { offset: 0, length: 12 } });
      const ext = row.video_ext || row.video_key.split('.').pop() || '';
      if (!start || !videoMagicOk(ext, new Uint8Array(await start.arrayBuffer()))) {
        problem = [400, `Isi file video tidak cocok dengan format .${ext} (WebM/MP4).`];
      }
    }
    if (problem) {
      // Re-upload whose PUT never arrived: the object is still the committed run's live video. Keep it.
      const live = await db
        .prepare('SELECT video_key FROM runs WHERE project_id = ? AND id = ?')
        .bind(row.project_id, row.run_id)
        .first<{ video_key: string | null }>();
      if (live?.video_key === row.video_key) {
        throw httpError(400, 'Video baru belum diterima di uploadUrl (yang ada masih video rekaman sebelumnya). PUT ulang video lalu commit.');
      }
      await bucket.delete(row.video_key);
      throw httpError(problem[0], problem[1]);
    }
    videoBytes = head.size;
  }

  let annotations: Record<string, string> | undefined;
  let guideNotes: Record<string, string> | undefined;
  const prevObj = await bucket.get(runJsonKey(row.project_id, row.run_id));
  if (prevObj) {
    try {
      const prev = (await prevObj.json<RunRecord>()) as RunRecord;
      if (prev.annotations && typeof prev.annotations === 'object') annotations = prev.annotations;
      if (prev.guideNotes && typeof prev.guideNotes === 'object') guideNotes = prev.guideNotes;
    } catch {}
  }

  const events = Array.isArray(input.events) ? (scrubUploaded(input.events) as unknown[]) : [];
  const record: RunRecord = {
    id: row.run_id,
    projectId: row.project_id,
    title: row.title,
    ...(row.report_title ? { reportTitle: row.report_title } : {}),
    ...(row.batch_id ? { batchId: row.batch_id } : {}),
    ...(row.batch_label ? { batchLabel: row.batch_label } : {}),
    status: row.status,
    startedAt: row.started_at,
    ...(row.duration !== null && row.duration !== undefined ? { duration: Number(row.duration) } : {}),
    approximate: Boolean(input.approximate),
    videoStart: typeof input.videoStart === 'string' ? input.videoStart : null,
    video: row.video_ext ? `/replay-files/${row.project_id}/${row.run_id}/video.${row.video_ext}` : null,
    events,
    ...(annotations ? { annotations } : {}),
    ...(guideNotes ? { guideNotes } : {}),
    // failureAnalysis is not carried over: it describes the previous result.
  };

  await bucket.put(runJsonKey(row.project_id, row.run_id), JSON.stringify(record, null, 2), {
    httpMetadata: { contentType: 'application/json; charset=utf-8' },
  });
  const savedGuide = input.guide !== undefined ? await writeGuide(bucket, row.project_id, row.run_id, input.guide, pendingGuideImages(row), RECORDING_MAX_BYTES - videoBytes) : null;

  const skema = cleanSkema(input.skema);
  const nowIso = new Date().toISOString();
  const noteCount = annotations ? Object.keys(annotations).length : 0;
  await db.batch([
    db
      .prepare('INSERT INTO projects (id, name, path, owner_user_id, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING')
      .bind(row.project_id, row.project_name, row.project_path, ownerId, nowIso),
    db
      .prepare(
        `INSERT INTO runs
         (project_id, id, title, report_title, batch_id, batch_label, status, started_at, duration, approximate, video_start, video_key, video_ext, video_bytes, event_count, note_count, annotations, archived_at, deleted_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?)
         ON CONFLICT (project_id, id) DO UPDATE SET
           title = excluded.title,
           report_title = excluded.report_title,
           batch_id = excluded.batch_id,
           batch_label = excluded.batch_label,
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
        row.batch_id ?? null,
        row.batch_label ?? null,
        row.status,
        row.started_at,
        row.duration,
        input.approximate ? 1 : 0,
        typeof input.videoStart === 'string' ? input.videoStart : null,
        row.video_key,
        row.video_ext,
        videoBytes + (savedGuide?.bytes ?? 0), // what the recording takes of R2_MAX_BYTES
        events.length,
        noteCount,
        annotations ? JSON.stringify(annotations) : null,
        nowIso,
      ),
    restartAge(db, row.project_id, row.run_id, nowIso), // uploaded again: created_at stays, the cleanup age starts over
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
    // Notifikasi email (lib/notify.ts): the batch is still running. runs.created_at cannot tell, a re-upload keeps it.
    ...(row.batch_id
      ? [
          db
            .prepare(
              `INSERT INTO notify_batches (project_id, batch_id, last_activity)
               SELECT project_id, ?, ? FROM folder_notify WHERE project_id = ? AND enabled = 1
               ON CONFLICT (project_id, batch_id) DO UPDATE SET last_activity = excluded.last_activity
               WHERE notify_batches.claim_id IS NULL`,
            )
            .bind(row.batch_id, Date.now(), row.project_id),
        ]
      : []),
  ]);

  return {
    ok: true,
    projectId: row.project_id,
    runId: row.run_id,
    url: `/recordings/${row.project_id}/${row.run_id}`,
    eventCount: events.length,
    hasVideo: Boolean(row.video_key),
    guideSteps: savedGuide?.guideSteps ?? 0,
    guideImages: savedGuide?.guideImages ?? 0,
    ...(savedGuide?.guideMissingImages.length ? { guideMissingImages: savedGuide.guideMissingImages } : {}),
    skema: Boolean(skema),
  };
}

export interface SweepOptions {
  now?: number;
  graceMs?: number;
  limit?: number;
}

/**
 * Like guideObjectKeys, but throws when guide.json exists and cannot be read or parsed (e.g. a transient body
 * stream error on S3), instead of treating it as "no guide" — the sweep must not delete images it references.
 */
async function liveGuideKeysStrict(bucket: R2Bucket, projectId: string, runId: string): Promise<string[]> {
  const obj = await bucket.get(guideJsonKey(projectId, runId));
  if (!obj) return [];
  const raw = await obj.json<unknown>(); // throws on read/parse errors → row kept for the next sweep
  const guide = cleanGuide(raw);
  if (!guide) throw new Error(`guide.json tidak valid: ${guideJsonKey(projectId, runId)}`);
  const keys = [guideJsonKey(projectId, runId)];
  for (const step of guide.steps) if (step.image) keys.push(guideKey(projectId, runId, step.image));
  return keys;
}

/**
 * Object keys an expired upload session may have PUT that nothing live uses. Safety rules:
 * - another session for the same (project_id, run_id) that can still commit → nothing (it writes the same keys);
 * - no committed run → the session's video key (stored ext) and every requested Panduan image key;
 * - a committed run exists (re-upload) → only keys the live run does not use: the video key when the run's
 *   video_key differs, and images its guide.json does not reference. Live files are never touched.
 */
async function orphanedUploadKeys(env: Pick<WorkerEnv, 'DB' | 'BUCKET'>, row: PendingUploadRow, cutoff: number): Promise<string[]> {
  const keys = [
    ...(row.video_key ? [row.video_key] : []),
    ...[...pendingGuideImages(row)].map((name) => guideKey(row.project_id, row.run_id, name)),
  ];
  if (!keys.length) return [];
  const inFlight = await env.DB.prepare(
    'SELECT token_hash FROM pending_uploads WHERE project_id = ? AND run_id = ? AND token_hash <> ? AND expires_at > ?',
  )
    .bind(row.project_id, row.run_id, row.token_hash, cutoff)
    .first<{ token_hash: string }>();
  if (inFlight) return [];
  const run = await env.DB.prepare('SELECT video_key FROM runs WHERE project_id = ? AND id = ?')
    .bind(row.project_id, row.run_id)
    .first<{ video_key: string | null }>();
  if (!run) return keys;
  const live = new Set(await liveGuideKeysStrict(env.BUCKET, row.project_id, row.run_id));
  if (run.video_key) live.add(run.video_key);
  return keys.filter((k) => !live.has(k));
}

/**
 * Removes upload sessions that expired more than `graceMs` ago (oldest first, at most `limit`), together with
 * the objects PUT to their presigned URLs that were never committed (see orphanedUploadKeys). Run by the
 * Worker cron, the Node server's interval and opportunistically at upload init. A row whose objects could not
 * be deleted is kept for the next sweep.
 */
export async function sweepExpiredUploads(
  env: Pick<WorkerEnv, 'DB' | 'BUCKET'>,
  opts: SweepOptions = {},
): Promise<{ rows: number; objects: number }> {
  const now = opts.now ?? Date.now();
  const cutoff = now - (opts.graceMs ?? PENDING_SWEEP_GRACE_MS);
  const limit = Math.max(1, Math.floor(opts.limit ?? PENDING_SWEEP_BATCH));
  const { results } = await env.DB.prepare('SELECT * FROM pending_uploads WHERE expires_at <= ? ORDER BY expires_at LIMIT ?')
    .bind(cutoff, limit)
    .all<PendingUploadRow>();
  let rows = 0;
  let objects = 0;
  for (const row of results || []) {
    try {
      const keys = await orphanedUploadKeys(env, row, cutoff);
      if (keys.length) await env.BUCKET.delete(keys);
      await env.DB.prepare('DELETE FROM pending_uploads WHERE token_hash = ?').bind(row.token_hash).run();
      rows += 1;
      objects += keys.length;
    } catch (err) {
      console.error('sweepExpiredUploads: row kept for the next sweep', err);
    }
  }
  return { rows, objects };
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

type PublicRun = { projectId: string; runId: string; projectName: string; record: RunRecord; videoKey: string | null };

/** Folder public link -> project, or null when the token is unknown / expired. */
export async function lookupPublicProject(db: D1Database, token: string): Promise<{ projectId: string; projectName: string } | null> {
  if (!TOKEN_RE.test(token)) return null;
  const row = await db
    .prepare(
      `SELECT l.project_id, l.expires_at, p.name AS project_name
       FROM project_public_links l JOIN projects p ON p.id = l.project_id
       WHERE l.token_hash = ?`,
    )
    .bind(await sha256Hex(token))
    .first<{ project_id: string; expires_at: string | null; project_name: string }>();
  if (!row) return null;
  if (row.expires_at) {
    const exp = Date.parse(row.expires_at);
    if (!Number.isFinite(exp) || exp <= Date.now()) return null;
  }
  return { projectId: row.project_id, projectName: row.project_name || '' };
}

/** Read-only run list of a publicly shared folder (no owner info, no archived/deleted runs). */
export async function publicProjectInfo(db: D1Database, projectId: string, projectName: string) {
  const { results } = await db
    .prepare(
      `SELECT * FROM runs r WHERE project_id = ? AND deleted_at IS NULL AND archived_at IS NULL
       ORDER BY ${RUN_ORDER_SQL}`,
    )
    .bind(projectId)
    .all<RunRow>();
  return {
    name: projectName,
    runs: results.map((r) => ({
      id: r.id,
      title: r.title,
      status: r.status,
      startedAt: r.started_at || null,
      duration: r.duration === null || r.duration === undefined ? null : Number(r.duration),
      hasVideo: Boolean(r.video_ext),
      appium: r.video_ext === 'mp4',
      eventCount: Number(r.event_count || 0),
      ...(r.batch_id ? { batchId: r.batch_id } : {}),
      ...(r.batch_label ? { batchLabel: r.batch_label } : {}),
    })),
  };
}

/** Cheap D1-only check that a run is publicly visible (video / guide requests do not need run.json). */
export async function publicRunMeta(
  db: D1Database,
  projectId: string,
  runId: string,
): Promise<{ videoKey: string | null; videoExt: 'webm' | 'mp4' | null } | null> {
  if (!RUN_RE.test(runId)) return null;
  const row = await db
    .prepare('SELECT video_key, video_ext FROM runs WHERE project_id = ? AND id = ? AND deleted_at IS NULL AND archived_at IS NULL')
    .bind(projectId, runId)
    .first<{ video_key: string | null; video_ext: string | null }>();
  if (!row) return null;
  return { videoKey: row.video_key, videoExt: row.video_ext === 'mp4' || row.video_ext === 'webm' ? row.video_ext : null };
}

export async function lookupPublicRun(
  db: D1Database,
  bucket: R2Bucket,
  projectId: string,
  projectName: string,
  runId: string,
): Promise<PublicRun | null> {
  const row = await publicRunMeta(db, projectId, runId);
  if (!row) return null;
  const obj = await bucket.get(runJsonKey(projectId, runId));
  if (!obj) return null;
  return { projectId, runId, projectName, record: (await obj.json<RunRecord>()) as RunRecord, videoKey: row.videoKey };
}

/** Redacted JSON body shown to anonymous viewers of a single run (shared by /api/shared and /api/public). */
export async function publicRunBody(bucket: R2Bucket, found: PublicRun) {
  const { record, projectName } = found;
  const guide = await readGuide(bucket, found.projectId, found.runId);
  return {
    title: record.title,
    projectName,
    reportTitle: record.reportTitle,
    status: record.status,
    startedAt: record.startedAt,
    events: redactForShare(record.events || []),
    annotations: redactForShare(record.annotations || {}),
    guideNotes: redactForShare(record.guideNotes || {}),
    hasVideo: !!record.video,
    appium: isAppium(record),
    videoStart: record.videoStart || null,
    approximate: record.approximate,
    guide: guide ? redactForShare(guide) : null,
  };
}

/** `actor === null` = anonymous read of a publicly shared folder (caller already verified the public link). */
export async function reportData(db: D1Database, projectId: string, actor: AccessActor | null): Promise<ReportData> {
  if (!/^[a-f0-9]{16}$/.test(projectId)) throw httpError(400, 'Proyek tidak valid.');
  const project = await db
    .prepare('SELECT id, name, owner_user_id FROM projects WHERE id = ?')
    .bind(projectId)
    .first<{ id: string; name: string; owner_user_id: string | null }>();
  if (!project) throw httpError(404, 'Proyek tidak ditemukan.');

  const isFullRead =
    actor === null ||
    project.owner_user_id === actor.userId ||
    actor.role === 'admin' ||
    Boolean(
      await db
        .prepare("SELECT id FROM user_shares WHERE resource_type = 'folder' AND project_id = ? AND shared_with_user_id = ?")
        .bind(projectId, actor.userId)
        .first<{ id: string }>(),
    );

  let results: {
    id: string;
    title: string;
    status: string;
    started_at: string | null;
    duration: number | null;
    langkah: string | null;
    ekspektasi: string | null;
    bukti: string | null;
  }[];

  if (isFullRead) {
    ({ results } = await db
      .prepare(
        `SELECT r.id, r.title, r.status, r.started_at, r.duration, s.langkah, s.ekspektasi, s.bukti
         FROM runs r LEFT JOIN scenarios s ON s.project_id = r.project_id AND s.run_id = r.id
         WHERE r.project_id = ? AND r.deleted_at IS NULL AND r.archived_at IS NULL
         ORDER BY r.created_at DESC`,
      )
      .bind(projectId)
      .all());
  } else {
    ({ results } = await db
      .prepare(
        `SELECT r.id, r.title, r.status, r.started_at, r.duration, s.langkah, s.ekspektasi, s.bukti
         FROM user_shares us
         JOIN runs r ON r.project_id = us.project_id AND r.id = us.run_scope
         LEFT JOIN scenarios s ON s.project_id = r.project_id AND s.run_id = r.id
         WHERE us.resource_type = 'recording' AND us.project_id = ? AND us.shared_with_user_id = ?
           AND r.deleted_at IS NULL AND r.archived_at IS NULL
         ORDER BY r.created_at DESC`,
      )
      .bind(projectId, actor?.userId ?? '')
      .all());
    if (results.length === 0) {
      throw httpError(403, 'Anda tidak memiliki akses ke proyek ini.');
    }
  }

  const inputs: SkemaInput[] = results.map((r) => {
    const skema = r.langkah === null ? null : cleanSkema({ langkah: safeJson(r.langkah), ekspektasi: safeJson(r.ekspektasi), bukti: r.bukti });
    return {
      runId: r.id, title: r.title, status: r.status, startedAt: r.started_at, duration: r.duration,
      langkah: skema?.langkah ?? [], ekspektasi: skema?.ekspektasi ?? [], bukti: skema?.bukti ?? null, hasSkema: Boolean(skema),
    };
  });
  // The catalog lists every planned scenario of the folder: only full readers (owner, admin, folder share) see it.
  // The same goes for the first-seen date: it can come from an import or from a run not shared with this reader.
  const [catalog, sightings] = isFullRead ? await Promise.all([readCatalog(db, projectId), readSightings(db, projectId)]) : [[], []];
  return buildReport(project.id, project.name, inputs, catalog, sightings);
}

/**
 * Everything that dates a scenario: runs (archived ones too, so archiving does not move the date; not the trash), the
 * saved first import, and the current import for titles that were imported only once.
 */
async function readSightings(db: D1Database, projectId: string): Promise<Sighting[]> {
  const { results } = await db
    .prepare(
      `SELECT title, started_at AS seen_at FROM runs WHERE project_id = ? AND deleted_at IS NULL
       UNION ALL SELECT title, first_seen_at FROM scenario_first_seen WHERE project_id = ?
       UNION ALL SELECT title, imported_at FROM scenario_catalog WHERE project_id = ?`,
    )
    .bind(projectId, projectId, projectId)
    .all<{ title: string; seen_at: string | null }>();
  return results.map((r) => ({ title: r.title, at: r.seen_at }));
}

async function readCatalog(db: D1Database, projectId: string): Promise<CatalogEntry[]> {
  const { results } = await db
    .prepare('SELECT title, file, line, langkah, tags FROM scenario_catalog WHERE project_id = ?')
    .bind(projectId)
    .all<{ title: string; file: string | null; line: number | null; langkah: string | null; tags: string | null }>();
  const strings = (raw: string | null) => {
    const v = safeJson(raw);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  };
  return results.map((r) => ({
    title: r.title,
    file: r.file || '',
    line: r.line === null || r.line === undefined ? null : Number(r.line),
    langkah: strings(r.langkah),
    tags: strings(r.tags),
  }));
}

export interface ImportScenariosInput {
  projectId?: unknown;
  projectName?: unknown;
  projectPath?: unknown;
  scenarios?: unknown;
  mode?: unknown;
}

/** Imports per user per minute (the kit imports once per test run). */
const CATALOG_IMPORTS_PER_MINUTE = 30;

/**
 * Import skenario: store the folder's planned scenarios (playwright test --list) so the Skema tab shows the
 * ones that never ran as "Belum dijalankan". The folder is found like upload/init (owner + projectPath, created
 * when missing) or given as projectId (owner only, like uploading). mode 'replace' (default) swaps the whole
 * catalog; 'merge' only upserts. Runs are never touched: a test removed from the code keeps showing from its runs.
 */
export async function importScenarios(db: D1Database, actor: AccessActor, input: ImportScenariosInput) {
  const mode = cleanCatalogMode(input.mode);
  if (!mode) throw httpError(400, "mode harus 'replace' atau 'merge'.");
  const scenarios = cleanCatalog(input.scenarios);
  if (!Array.isArray(scenarios)) throw httpError(400, scenarios.error);
  // An empty list is almost always a broken `playwright test --list` (e.g. a spec with a syntax error): never let it
  // wipe the catalog the client sees. merge with nothing is a harmless no-op.
  if (mode === 'replace' && scenarios.length === 0) {
    throw httpError(400, "Daftar skenario kosong: katalog tidak diganti. Periksa hasil 'playwright test --list' (mungkin ada galat di file spec), atau pakai mode 'merge'.");
  }
  if (await rateLimited(db, `catalog-import:${actor.userId}`, CATALOG_IMPORTS_PER_MINUTE)) {
    throw httpError(429, 'Terlalu banyak import skenario. Coba lagi sebentar lagi.');
  }

  let projectId: string;
  let projectName: string;
  let projectPath: string;
  if (input.projectId !== undefined && input.projectId !== null && input.projectId !== '') {
    if (typeof input.projectId !== 'string') throw httpError(400, 'Identitas folder tidak valid.');
    const project = await assertProjectWriteAccess(db, input.projectId, actor);
    ({ id: projectId, name: projectName, path: projectPath } = project);
  } else {
    if (typeof input.projectPath !== 'string' || !input.projectPath.trim()) {
      throw httpError(400, 'Isi projectPath (path absolut repo, sama dengan collect.py) atau projectId.');
    }
    const { cleanPath, cleanProjectName } = cleanUploadFolder(input);
    projectId = await folderIdForPath(db, actor, cleanPath, cleanProjectName);
    projectName = cleanProjectName;
    projectPath = cleanPath;
    const existing = await db
      .prepare('SELECT owner_user_id FROM projects WHERE id = ?')
      .bind(projectId)
      .first<{ owner_user_id: string | null }>();
    if (existing && existing.owner_user_id !== actor.userId) {
      throw httpError(403, 'Anda hanya dapat mengimpor skenario ke folder milik sendiri.');
    }
  }

  const { results: before } = await db
    .prepare('SELECT title FROM scenario_catalog WHERE project_id = ?')
    .bind(projectId)
    .all<{ title: string }>();
  const incoming = new Set(scenarios.map((x) => x.title));
  const removed = mode === 'replace' ? before.filter((r) => !incoming.has(r.title)).length : 0;
  const nowIso = new Date().toISOString();
  await db.batch([
    db
      .prepare('INSERT INTO projects (id, name, path, owner_user_id, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING')
      .bind(projectId, projectName, projectPath, actor.userId, nowIso),
    // Before imported_at is lost to the DELETE or the upsert: save it for titles that have no first-seen date yet.
    db
      .prepare(
        `INSERT INTO scenario_first_seen (project_id, title, first_seen_at)
         SELECT project_id, title, imported_at FROM scenario_catalog WHERE project_id = ?
         ON CONFLICT (project_id, title) DO NOTHING`,
      )
      .bind(projectId),
    ...(mode === 'replace' ? [db.prepare('DELETE FROM scenario_catalog WHERE project_id = ?').bind(projectId)] : []),
    ...catalogInserts(db, projectId, scenarios, nowIso),
  ]);
  return { ok: true, projectId, url: `/folders/${projectId}`, mode, imported: scenarios.length, removed };
}

/** Rows per multi-row INSERT: 4 bound values each stays within D1's 100 bound parameters per query. */
const CATALOG_ROWS_PER_INSERT = 25;

/**
 * Upserts for a catalog as few multi-row INSERTs as D1 allows (2000 scenarios = 80 statements). project_id
 * (validated 16-hex id), imported_at (our ISO time) and line (validated integer) are written as SQL literals so each
 * row binds only its 4 free-text values.
 */
function catalogInserts(db: D1Database, projectId: string, scenarios: CatalogEntry[], nowIso: string) {
  if (!ID_RE.test(projectId) || !/^[0-9TZ:.-]+$/.test(nowIso)) throw httpError(500, 'Identitas folder tidak valid.');
  const out = [];
  for (let i = 0; i < scenarios.length; i += CATALOG_ROWS_PER_INSERT) {
    const chunk = scenarios.slice(i, i + CATALOG_ROWS_PER_INSERT);
    const values = chunk.map((x) => {
      const line = typeof x.line === 'number' && Number.isInteger(x.line) ? String(x.line) : 'NULL';
      return `('${projectId}', ?, ?, ${line}, ?, ?, '${nowIso}')`;
    });
    out.push(
      db
        .prepare(
          `INSERT INTO scenario_catalog (project_id, title, file, line, langkah, tags, imported_at)
           VALUES ${values.join(', ')}
           ON CONFLICT (project_id, title) DO UPDATE SET
             file = excluded.file, line = excluded.line, langkah = excluded.langkah, tags = excluded.tags, imported_at = excluded.imported_at`,
        )
        .bind(...chunk.flatMap((x) => [x.title, x.file || '', JSON.stringify(x.langkah), JSON.stringify(x.tags || [])])),
    );
  }
  return out;
}

/**
 * Catalog size and never-run scenarios per folder the actor fully reads (owner, admin, folder share), for MCP
 * list_projects. Recording-only shares are left out, like in the Skema report.
 */
export async function catalogCounts(db: D1Database, actor: AccessActor): Promise<Map<string, { scenarios: number; notRun: number }>> {
  const { results } = await db
    .prepare(
      `SELECT c.project_id, COUNT(*) AS total,
              SUM(CASE WHEN EXISTS (
                SELECT 1 FROM runs r
                WHERE r.project_id = c.project_id AND r.title = c.title AND r.deleted_at IS NULL AND r.archived_at IS NULL
              ) THEN 0 ELSE 1 END) AS not_run
       FROM scenario_catalog c
       JOIN projects p ON p.id = c.project_id
       WHERE ? = 'admin' OR p.owner_user_id = ? OR EXISTS (
         SELECT 1 FROM user_shares us
         WHERE us.resource_type = 'folder' AND us.project_id = c.project_id AND us.shared_with_user_id = ?
       )
       GROUP BY c.project_id`,
    )
    .bind(actor.role, actor.userId, actor.userId)
    .all<{ project_id: string; total: number; not_run: number }>();
  return new Map(results.map((r) => [r.project_id, { scenarios: Number(r.total), notRun: Number(r.not_run || 0) }]));
}

/**
 * Every attempt of the run's scenario (same title, same folder), newest first; deleted runs excluded.
 * Access: the caller must be able to read the run itself. Owners, admins and folder shares see all
 * attempts in the folder; a user who only has recording shares sees only the attempts that were
 * shared with them individually (never the existence of the others).
 */
export async function runHistory(db: D1Database, projectId: string, runId: string, actor: AccessActor): Promise<RunHistory> {
  const { access } = await assertRunReadAccess(db, projectId, runId, actor);
  const row = await db
    .prepare('SELECT title, deleted_at FROM runs WHERE project_id = ? AND id = ?')
    .bind(projectId, runId)
    .first<{ title: string; deleted_at: string | null }>();
  if (!row || (row.deleted_at && access !== 'owner')) throw httpError(404, 'Rekaman atau folder tidak ditemukan.');

  const fullRead =
    access !== 'shared' ||
    Boolean(
      await db
        .prepare("SELECT id FROM user_shares WHERE resource_type = 'folder' AND project_id = ? AND shared_with_user_id = ?")
        .bind(projectId, actor.userId)
        .first<{ id: string }>(),
    );
  const where = `r.project_id = ? AND r.title = ? AND r.deleted_at IS NULL
    AND (? = 1 OR EXISTS (
      SELECT 1 FROM user_shares us
      WHERE us.resource_type = 'recording' AND us.project_id = r.project_id AND us.run_scope = r.id AND us.shared_with_user_id = ?))`;
  const params = [projectId, row.title, fullRead ? 1 : 0, actor.userId];
  const [counts, list] = await Promise.all([
    db
      .prepare(
        `SELECT COUNT(*) AS total,
                SUM(CASE WHEN r.status = 'passed' THEN 1 ELSE 0 END) AS passed,
                SUM(CASE WHEN r.status = 'failed' THEN 1 ELSE 0 END) AS failed
         FROM runs r WHERE ${where}`,
      )
      .bind(...params)
      .first<{ total: number | string; passed: number | string | null; failed: number | string | null }>(),
    db
      .prepare(
        `SELECT r.id, r.status, r.started_at, r.duration FROM runs r WHERE ${where}
         ORDER BY CASE WHEN r.started_at IS NULL THEN 1 ELSE 0 END, r.started_at DESC, r.created_at DESC
         LIMIT ${HISTORY_LIMIT}`,
      )
      .bind(...params)
      .all<{ id: string; status: string; started_at: string | null; duration: number | null }>(),
  ]);
  return {
    projectId,
    runId,
    title: row.title,
    total: Number(counts?.total || 0),
    passed: Number(counts?.passed || 0),
    failed: Number(counts?.failed || 0),
    attempts: list.results.map((r) => toAttempt({ id: r.id, status: r.status, startedAt: r.started_at, duration: r.duration }, runId)),
  };
}

export async function listResourceShares(
  db: D1Database,
  actor: AccessActor,
  { projectId, runId }: { projectId: string; runId?: string },
): Promise<UserShareItem[]> {
  await assertProjectWriteAccess(db, projectId, actor);
  const resourceType = runId ? 'recording' : 'folder';
  const runScope = runId ? runId : '';
  if (runId && !RUN_RE.test(runId)) throw httpError(400, 'Identitas rekaman tidak valid.');
  const { results } = await db
    .prepare(
      `SELECT us.id, us.shared_with_user_id AS user_id, u.email, u.status, us.created_at
       FROM user_shares us
       JOIN users u ON u.id = us.shared_with_user_id
       WHERE us.resource_type = ? AND us.project_id = ? AND us.run_scope = ? AND u.status IN ('active', 'pending')
       ORDER BY u.email ASC`,
    )
    .bind(resourceType, projectId, runScope)
    .all<{ id: string; user_id: string; email: string; status: string; created_at: string }>();
  return results.map((r) => ({
    id: r.id,
    userId: r.user_id,
    email: r.email,
    createdAt: r.created_at,
    status: r.status === 'pending' ? 'pending' : 'active',
  }));
}

/** Checks write access and the run, and returns what the invitation email names. */
async function shareResource(
  db: D1Database,
  actor: AccessActor,
  projectId: string,
  runId: string | undefined,
): Promise<{ resourceType: 'folder' | 'recording'; runScope: string; shared: { kind: 'folder' | 'rekaman'; name: string } }> {
  const project = await assertProjectWriteAccess(db, projectId, actor);
  if (!runId) return { resourceType: 'folder', runScope: '', shared: { kind: 'folder', name: project.name } };
  if (!RUN_RE.test(runId)) throw httpError(400, 'Identitas rekaman tidak valid.');
  const run = await db
    .prepare('SELECT id, title FROM runs WHERE project_id = ? AND id = ? AND deleted_at IS NULL')
    .bind(projectId, runId)
    .first<{ id: string; title: string }>();
  if (!run) throw httpError(404, 'Rekaman tidak ditemukan.');
  return { resourceType: 'recording', runScope: runId, shared: { kind: 'rekaman', name: run.title } };
}

async function assertInviteRate(db: D1Database, actor: AccessActor, recipientEmail: string): Promise<void> {
  if (actor.role === 'admin') return;
  if (await rateLimited(db, `share-invite:${actor.userId}`, SHARE_INVITES_PER_MINUTE)) {
    throw httpError(429, 'Terlalu banyak undangan dikirim. Coba lagi sebentar lagi.');
  }
  if (await rateLimited(db, `share-invite-to:${recipientEmail}`, SHARE_INVITES_PER_RECIPIENT_PER_HOUR, 3600000)) {
    throw httpError(429, 'Undangan ke email ini sudah terlalu sering dikirim. Coba lagi dalam satu jam.');
  }
}

/** Who sends a share invitation: the access actor plus the email shown as the inviter. */
export type ShareInviter = AccessActor & { email: string };

/**
 * Shares a folder (or one recording) with a person by email. An email without an account gets a pending
 * account and an invitation email naming what was shared (sign-up rules apply unless the actor is an
 * admin); once they accept, the share is already in place. A pending person is re-invited.
 */
export async function addUserShare(
  env: AuthMailEnv,
  request: Request,
  actor: ShareInviter,
  { projectId, runId, email }: { projectId: string; runId?: string; email: string },
): Promise<{ item: UserShareItem; invited: boolean }> {
  const db = env.DB;
  const { resourceType, runScope, shared } = await shareResource(db, actor, projectId, runId);

  if (!String(email || '').trim()) throw httpError(400, 'Email penerima wajib diisi.');
  const cleanEmail = cleanEmailInput(email);
  let target = await db
    .prepare('SELECT id, email, status FROM users WHERE email = ?')
    .bind(cleanEmail)
    .first<{ id: string; email: string; status: string }>();
  if (target?.id === actor.userId) throw httpError(400, 'Tidak perlu membagikan ke akun Anda sendiri.');
  if (target && target.status !== 'active' && target.status !== 'pending') {
    throw httpError(400, 'Akun pengguna tersebut belum aktif atau sedang diblokir.');
  }

  const existing = target
    ? await db
        .prepare(
          `SELECT id, created_at FROM user_shares
           WHERE resource_type = ? AND project_id = ? AND run_scope = ? AND shared_with_user_id = ?`,
        )
        .bind(resourceType, projectId, runScope, target.id)
        .first<{ id: string; created_at: string }>()
    : null;
  if (target && existing) {
    const status = target.status === 'pending' ? 'pending' : 'active';
    return { item: { id: existing.id, userId: target.id, email: target.email, createdAt: existing.created_at, status }, invited: false };
  }

  // Everything below may send an invitation: check it can go out before anything is stored.
  const needsInvite = !target || target.status === 'pending';
  let createdUserId: string | null = null;
  if (needsInvite) {
    if (!env.MAILER) throw httpError(503, 'Layanan email belum dikonfigurasi, jadi undangan tidak dapat dikirim. Hubungi administrator.');
    if (!target) {
      await assertShareInviteAllowed(db, cleanEmail, actor.role);
      if (actor.role !== 'admin') {
        const row = await db
          .prepare(
            `SELECT COUNT(DISTINCT us.shared_with_user_id) AS n
             FROM user_shares us JOIN users u ON u.id = us.shared_with_user_id
             WHERE us.granted_by_user_id = ? AND u.status = 'pending'`,
          )
          .bind(actor.userId)
          .first<{ n: number | string }>();
        if (Number(row?.n || 0) >= MAX_PENDING_SHARE_INVITES) {
          throw httpError(429, `Anda sudah punya ${MAX_PENDING_SHARE_INVITES} undangan yang belum diterima. Batalkan sebagian dulu.`);
        }
      }
    }
    await assertInviteRate(db, actor, cleanEmail);
    if (!target) {
      try {
        createdUserId = await insertInvitedUser(db, cleanEmail, 'user');
        target = { id: createdUserId, email: cleanEmail, status: 'pending' };
      } catch (err) {
        // A concurrent share to the same new email created the account first: continue as a pending person.
        const raced = await db
          .prepare('SELECT id, email, status FROM users WHERE email = ?')
          .bind(cleanEmail)
          .first<{ id: string; email: string; status: string }>();
        if (raced?.status !== 'pending') throw err;
        target = raced;
        const sharedAlready = await db
          .prepare(
            `SELECT id, created_at FROM user_shares
             WHERE resource_type = ? AND project_id = ? AND run_scope = ? AND shared_with_user_id = ?`,
          )
          .bind(resourceType, projectId, runScope, raced.id)
          .first<{ id: string; created_at: string }>();
        if (sharedAlready) {
          return { item: { id: sharedAlready.id, userId: raced.id, email: raced.email, createdAt: sharedAlready.created_at, status: 'pending' }, invited: false };
        }
      }
    }
  }

  const id = randomToken(16);
  const createdAt = new Date().toISOString();
  try {
    await db
      .prepare(
        `INSERT INTO user_shares (id, resource_type, project_id, run_scope, shared_with_user_id, granted_by_user_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(id, resourceType, projectId, runScope, target!.id, actor.userId, createdAt)
      .run();
    if (needsInvite) await sendInviteEmail(env, request, target!.id, target!.email, actor.email, shared);
  } catch (err) {
    // No half-made invitation: drop the share, and the account if this call created it.
    await db.prepare('DELETE FROM user_shares WHERE id = ?').bind(id).run().catch(() => undefined);
    if (createdUserId) await db.prepare('DELETE FROM users WHERE id = ?').bind(createdUserId).run().catch(() => undefined);
    throw err;
  }
  return {
    item: { id, userId: target!.id, email: target!.email, createdAt, status: needsInvite ? 'pending' : 'active' },
    invited: needsInvite,
  };
}

/** Sends the invitation again to a pending person who has this share (a fresh link; the old one stops working). */
export async function resendShareInvite(
  env: AuthMailEnv,
  request: Request,
  actor: ShareInviter,
  { projectId, runId, email }: { projectId: string; runId?: string; email: string },
): Promise<void> {
  const db = env.DB;
  const { resourceType, runScope, shared } = await shareResource(db, actor, projectId, runId);
  const cleanEmail = String(email || '').trim().toLowerCase();
  const target = await db
    .prepare(
      `SELECT u.id, u.email, u.status FROM user_shares us JOIN users u ON u.id = us.shared_with_user_id
       WHERE us.resource_type = ? AND us.project_id = ? AND us.run_scope = ? AND u.email = ?`,
    )
    .bind(resourceType, projectId, runScope, cleanEmail)
    .first<{ id: string; email: string; status: string }>();
  if (!target) throw httpError(404, 'Akses share tidak ditemukan.');
  if (target.status !== 'pending') throw httpError(400, 'Pengguna tersebut sudah terdaftar; undangan tidak perlu dikirim ulang.');
  await assertInviteRate(db, actor, target.email);
  await sendInviteEmail(env, request, target.id, target.email, actor.email, shared);
}

export async function removeUserShare(db: D1Database, actor: AccessActor, shareId: string | null): Promise<void> {
  if (!shareId) throw httpError(404, 'Akses share tidak ditemukan.');
  const row = await db
    .prepare(
      `SELECT us.id, p.owner_user_id
       FROM user_shares us
       JOIN projects p ON p.id = us.project_id
       WHERE us.id = ?`,
    )
    .bind(shareId)
    .first<{ id: string; owner_user_id: string | null }>();
  if (!row) throw httpError(404, 'Akses share tidak ditemukan.');
  if (row.owner_user_id !== actor.userId) {
    throw httpError(403, 'Anda hanya dapat mencabut akses dari folder atau rekaman milik sendiri.');
  }
  await db.prepare('DELETE FROM user_shares WHERE id = ?').bind(shareId).run();
}

function safeJson(v: string | null): unknown {
  try {
    return v ? JSON.parse(v) : [];
  } catch {
    return [];
  }
}
