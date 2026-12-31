import { DAY_MS, RETENTION_DAYS, TRASH_DAYS } from '../../shared/retention.ts';
import type { D1Database, D1PreparedStatement, WorkerEnv } from '../env.d.ts';
import {
  assertProjectWriteAccess,
  PENDING_SWEEP_GRACE_MS,
  purgeRuns,
  trashRun,
  type AccessActor,
  type RunRef,
} from './storage.ts';
import { httpError, type ProjectWithRuns } from './types.ts';

// Automatic cleanup, in two steps so nothing vanishes without TRASH_DAYS of recovery:
// 1. a run older than its folder's retention moves to the trash, like a manual delete (off by default, archived runs exempt);
// 2. a run that has been in the trash for TRASH_DAYS is deleted for good, files and row.

/**
 * deleted_at of a run whose permanent deletion has begun: some files may already be gone, so it can no longer be
 * restored. One value on the row itself, so marking and restoring exclude each other on both databases. A valid date
 * in the far past, so an interrupted purge is simply due again at the next sweep.
 */
export const PURGING = '1970-01-01T00:00:00.000Z';

/** Runs handled per sweep and step. The rest waits for the next sweep. */
export const RETENTION_TRASH_BATCH = 25;
export const RETENTION_PURGE_BATCH = 50;
/** Two binds per run plus two cutoffs, below D1's 100 per statement. */
const CLAIM_CHUNK = 25;

const TRASH_START_KEY = 'trash_purge_start';
const iso = (ms: number) => new Date(ms).toISOString();

/** Start of a run's age: when Replay received it, or its last restart (see restartAge). */
const AGE_START = `COALESCE((SELECT s.restarted_at FROM retention_restarts s
    WHERE s.project_id = runs.project_id AND s.run_id = runs.id), runs.created_at)`;

/** No upload session that can still commit this run: its new files share the keys of the old ones. Binds: the expiry cutoff. */
const NO_UPLOAD = `NOT EXISTS (SELECT 1 FROM pending_uploads u
    WHERE u.project_id = runs.project_id AND u.run_id = runs.id AND u.expires_at > ?)`;

/** Runs past their folder's retention. No setting makes the comparison NULL, so nothing matches. Binds: dueBinds(). */
const DUE = `runs.deleted_at IS NULL AND runs.archived_at IS NULL
  AND ${AGE_START} <= (SELECT CASE t.days ${RETENTION_DAYS.map((d) => `WHEN ${d} THEN ?`).join(' ')} END
    FROM project_retention t WHERE t.project_id = runs.project_id)
  AND ${NO_UPLOAD}`;
const dueBinds = (now: number) => [...RETENTION_DAYS.map((d) => iso(now - d * DAY_MS)), now - PENDING_SWEEP_GRACE_MS];

/**
 * Starts a run's age again. Used when the owner brings a run back (restore, unarchive, move) or uploads it again, so the
 * next sweep does not take away what they just asked for. A run received at this very moment needs no row.
 */
export function restartAge(db: D1Database, projectId: string, runId: string, nowIso: string): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO retention_restarts (project_id, run_id, restarted_at)
       SELECT project_id, id, ? FROM runs WHERE project_id = ? AND id = ? AND created_at < ?
       ON CONFLICT (project_id, run_id) DO UPDATE SET restarted_at = excluded.restarted_at`,
    )
    .bind(nowIso, projectId, runId, nowIso);
}

/** Restores every trashed run of a user. Only runs whose age restarts in the same batch, so none can slip through without. */
export function restoreAllStatements(db: D1Database, userId: string, nowIso: string): D1PreparedStatement[] {
  return [
    db
      .prepare(
        `INSERT INTO retention_restarts (project_id, run_id, restarted_at)
         SELECT project_id, id, ? FROM runs
         WHERE deleted_at IS NOT NULL AND project_id IN (SELECT id FROM projects WHERE owner_user_id = ?)
         ON CONFLICT (project_id, run_id) DO UPDATE SET restarted_at = excluded.restarted_at`,
      )
      .bind(nowIso, userId),
    db
      .prepare(
        `UPDATE runs SET deleted_at = NULL
         WHERE deleted_at IS NOT NULL AND deleted_at <> ? AND project_id IN (SELECT id FROM projects WHERE owner_user_id = ?)
           AND EXISTS (SELECT 1 FROM retention_restarts s WHERE s.project_id = runs.project_id AND s.run_id = runs.id AND s.restarted_at = ?)`,
      )
      .bind(PURGING, userId, nowIso),
  ];
}

/** True when a sweep has begun deleting this run for good. */
export async function isPurging(db: D1Database, projectId: string, runId: string): Promise<boolean> {
  return !!(await db.prepare('SELECT id FROM runs WHERE project_id = ? AND id = ? AND deleted_at = ?').bind(projectId, runId, PURGING).first());
}

export interface RetentionInput {
  projectId?: unknown;
  /** One of RETENTION_DAYS, or 0 to turn it off. */
  days?: unknown;
  /** The number of recordings the owner agreed to move to the trash now (from the needsConfirm answer). */
  confirmCount?: unknown;
}

export type RetentionResult = { ok: true; days: number } | { ok: false; needsConfirm: true; days: number; count: number };

/**
 * Sets a folder's retention (owner only). Turning it on or shortening it saves nothing until the owner confirms how many
 * recordings go to the trash now; when more became due since, it asks again.
 */
export async function setRetention(db: D1Database, input: RetentionInput, actor: AccessActor, now = Date.now()): Promise<RetentionResult> {
  const { projectId, days, confirmCount } = input;
  if (typeof projectId !== 'string') throw httpError(400, 'Identitas folder tidak valid.');
  await assertProjectWriteAccess(db, projectId, actor);
  if (days === 0) {
    await db.prepare('DELETE FROM project_retention WHERE project_id = ?').bind(projectId).run();
    return { ok: true, days: 0 };
  }
  if (typeof days !== 'number' || !(RETENTION_DAYS as readonly number[]).includes(days)) {
    throw httpError(400, `Batas hapus otomatis harus 0 (mati), ${RETENTION_DAYS.join(', ')} hari.`);
  }
  const current = await db.prepare('SELECT days FROM project_retention WHERE project_id = ?').bind(projectId).first<{ days: number }>();
  if (!current || days < Number(current.days)) {
    const due = await db
      .prepare(`SELECT COUNT(*) AS n FROM runs WHERE project_id = ? AND deleted_at IS NULL AND archived_at IS NULL AND ${AGE_START} <= ?`)
      .bind(projectId, iso(now - days * DAY_MS))
      .first<{ n: number }>();
    const count = Number(due?.n || 0);
    if (typeof confirmCount !== 'number' || !(confirmCount >= count)) return { ok: false, needsConfirm: true, days, count };
  }
  await db
    .prepare(
      `INSERT INTO project_retention (project_id, days, updated_at) VALUES (?, ?, ?)
       ON CONFLICT (project_id) DO UPDATE SET days = excluded.days, updated_at = excluded.updated_at`,
    )
    .bind(projectId, days, iso(now))
    .run();
  return { ok: true, days };
}

async function readTrashStart(db: D1Database): Promise<number | null> {
  const row = await db.prepare('SELECT value FROM app_settings WHERE key = ?').bind(TRASH_START_KEY).first<{ value: string }>();
  if (!row) return null;
  const at = Date.parse(row.value);
  if (!Number.isFinite(at)) throw new Error(`app_settings.${TRASH_START_KEY} tidak valid: ${row.value}`); // never guess: purge nothing
  return at;
}

/**
 * When this server first ran the cleanup, stored once: the first writer wins, everyone reads the stored value.
 * Trash from before that moment gets its full TRASH_DAYS from here.
 */
async function trashStart(db: D1Database, now: number): Promise<number> {
  const stored = await readTrashStart(db);
  if (stored !== null) return stored;
  await db
    .prepare('INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT (key) DO NOTHING')
    .bind(TRASH_START_KEY, iso(now), iso(now))
    .run();
  return (await readTrashStart(db)) ?? now;
}

/** Adds the owner-only cleanup fields to the library: the folder's setting, and the purge date of each trashed run. */
export async function withRetention(db: D1Database, projects: ProjectWithRuns[], now = Date.now()): Promise<ProjectWithRuns[]> {
  const owned = projects.filter((p) => p.access === 'owner');
  if (!owned.length) return projects;
  const [{ results }, start] = await Promise.all([
    db
      .prepare('SELECT t.project_id, t.days FROM project_retention t JOIN projects p ON p.id = t.project_id WHERE p.owner_user_id = ?')
      .bind(owned[0].ownerUserId ?? null)
      .all<{ project_id: string; days: number }>(),
    readTrashStart(db).catch(() => null),
  ]);
  const days = new Map(results.map((r) => [r.project_id, Number(r.days)]));
  for (const p of owned) {
    p.retentionDays = days.get(p.id) ?? 0;
    for (const r of p.trash) r.purgeAt = iso(Math.max(Date.parse(r.deletedAt || '') || 0, start ?? now) + TRASH_DAYS * DAY_MS);
  }
  return projects;
}

/** Step 1. Each run is checked again when it is moved, so one archived, restored or uploaded again meanwhile stays. */
async function trashDueRuns(env: Pick<WorkerEnv, 'DB' | 'BUCKET'>, now: number, limit: number): Promise<number> {
  const { results } = await env.DB.prepare(
    `SELECT project_id, id FROM runs WHERE project_id IN (SELECT project_id FROM project_retention) AND ${DUE} ORDER BY created_at LIMIT ?`,
  )
    .bind(...dueBinds(now), limit)
    .all<{ project_id: string; id: string }>();
  let trashed = 0;
  for (const r of results) {
    try {
      if (await trashRun(env.DB, env.BUCKET, r.project_id, r.id, { at: iso(now), onlyIf: { sql: DUE, values: dueBinds(now) } })) trashed += 1;
    } catch (err) {
      console.error('sweepRetention: run not moved to the trash, kept for the next sweep', err);
    }
  }
  return trashed;
}

/**
 * Step 2. Marks runs as PURGING before touching a file, so a restore either wins (the run is no longer due) or is refused.
 * Uploads: this marks, then looks for sessions; initUpload stores its session, then looks for the mark. One of them
 * always sees the other. When files cannot be deleted the marked row stays and the next sweep tries again.
 */
async function purgeOldTrash(env: Pick<WorkerEnv, 'DB' | 'BUCKET'>, now: number, limit: number): Promise<number> {
  const db = env.DB;
  const cutoff = now - TRASH_DAYS * DAY_MS;
  if ((await trashStart(db, now)) > cutoff) return 0;
  const uploadCutoff = now - PENDING_SWEEP_GRACE_MS;
  const { results } = await db
    .prepare(`SELECT project_id, id FROM runs WHERE deleted_at <= ? AND ${NO_UPLOAD} ORDER BY deleted_at LIMIT ?`)
    .bind(iso(cutoff), uploadCutoff, limit)
    .all<{ project_id: string; id: string }>();
  let purged = 0;
  for (let i = 0; i < results.length; i += CLAIM_CHUNK) {
    const chunk = results.slice(i, i + CLAIM_CHUNK);
    const these = `(${chunk.map(() => '(project_id = ? AND id = ?)').join(' OR ')})`;
    const ids = chunk.flatMap((r) => [r.project_id, r.id]);
    try {
      await db
        .prepare(`UPDATE runs SET deleted_at = ? WHERE ${these} AND deleted_at <= ? AND ${NO_UPLOAD}`)
        .bind(PURGING, ...ids, iso(cutoff), uploadCutoff)
        .run();
      const marked = await db
        .prepare(`SELECT project_id, id, video_key FROM runs WHERE ${these} AND deleted_at = ? AND ${NO_UPLOAD}`)
        .bind(...ids, PURGING, uploadCutoff)
        .all<RunRef>();
      purged += await purgeRuns(db, env.BUCKET, marked.results, PURGING);
    } catch (err) {
      console.error('sweepRetention: trash kept for the next sweep', err);
    }
  }
  return purged;
}

/**
 * Automatic cleanup, run by the Worker cron and the Node server's interval next to sweepExpiredUploads. Bounded per run,
 * and safe when sweeps overlap: every step checks its conditions again in the statement that changes the row.
 */
export async function sweepRetention(
  env: Pick<WorkerEnv, 'DB' | 'BUCKET'>,
  opts: { now?: number; trashLimit?: number; purgeLimit?: number } = {},
): Promise<{ trashed: number; purged: number }> {
  const now = opts.now ?? Date.now();
  const purged = await purgeOldTrash(env, now, opts.purgeLimit ?? RETENTION_PURGE_BATCH);
  const trashed = await trashDueRuns(env, now, opts.trashLimit ?? RETENTION_TRASH_BATCH);
  return { trashed, purged };
}
