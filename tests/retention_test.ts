import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import appWorker from '../workers/app.ts';
import { CLEANUP_CRON } from '../workers/lib/cron.ts';
import { createPostgresD1Adapter, ensurePostgresSchema } from '../server/postgres.ts';
import type { D1Database, D1PreparedStatement, D1Result, R2Bucket, R2ObjectBody, WorkerEnv } from '../workers/env.d.ts';
import { commitUpload, deleteProject, initUpload, library, manageRunAction } from '../workers/lib/storage.ts';
import { PURGING, setRetention, sweepRetention } from '../workers/lib/retention.ts';
import { DAY_MS } from '../shared/retention.ts';

// Automatic cleanup deletes users' recordings, so every scenario runs on SQLite (= D1) and on a real Postgres.
const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function sqliteD1(sqlite: DatabaseSync): D1Database {
  const makeStmt = (sql: string, bound: SQLInputValue[] = []): D1PreparedStatement => ({
    bind: (...values: unknown[]) => makeStmt(sql, values.map((v) => (v === undefined ? null : (v as SQLInputValue)))),
    async first<T = Record<string, unknown>>(): Promise<T | null> {
      return (sqlite.prepare(sql).get(...bound) as T) ?? null;
    },
    async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
      return { results: sqlite.prepare(sql).all(...bound) as T[], success: true };
    },
    async run<T = Record<string, unknown>>(): Promise<D1Result<T>> {
      return { results: [] as T[], success: true, meta: { changes: Number(sqlite.prepare(sql).run(...bound).changes) } };
    },
  });
  // Like D1, a batch runs as one unit: the statements are executed without yielding in between.
  return {
    prepare: (q) => makeStmt(q),
    async batch<T = Record<string, unknown>>(statements: D1PreparedStatement[]) {
      sqlite.exec('BEGIN');
      try {
        const pending = statements.map((s) => s.run<T>()); // each run() executes synchronously
        sqlite.exec('COMMIT');
        return await Promise.all(pending);
      } catch (err) {
        sqlite.exec('ROLLBACK');
        throw err;
      }
    },
  };
}

function memoryR2() {
  const files = new Map<string, Uint8Array>();
  const hooks: { beforeDelete?: (keys: string[]) => Promise<void> | void } = {};
  const bucket: R2Bucket = {
    head: async (key) => (files.has(key) ? { key, size: files.get(key)!.byteLength } : null),
    async get(key) {
      const data = files.get(key);
      if (!data) return null;
      const text = new TextDecoder().decode(data);
      return { key, size: data.byteLength, text: async () => text, json: async () => JSON.parse(text), arrayBuffer: async () => data.slice().buffer } as unknown as R2ObjectBody;
    },
    async put(key, value) {
      files.set(key, typeof value === 'string' ? new TextEncoder().encode(value) : new Uint8Array(value as Uint8Array));
      return null;
    },
    async delete(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      await hooks.beforeDelete?.(list);
      for (const k of list) files.delete(k);
    },
  };
  return { files, hooks, bucket };
}

const NOW = Date.now();
const ago = (days: number, ms = 0) => new Date(NOW - days * DAY_MS - ms).toISOString();
const A = 'a'.repeat(16);
const B = 'b'.repeat(16);
const C = 'c'.repeat(16);
const rid = (n: number) => String(n).padStart(20, '0');
const owner = { userId: 'u-owner', role: 'user' as const };
const other = { userId: 'u-other', role: 'user' as const };
const admin = { userId: 'u-admin', role: 'admin' as const };
const guest = { userId: 'u-guest', role: 'user' as const };

async function world(db: D1Database, pool?: pg.Pool) {
  const r2 = memoryR2();
  const env = { DB: db, BUCKET: r2.bucket, SHARE_PUBLIC_URL: 'https://replay.example.com' } as WorkerEnv;
  const sql = (q: string, ...values: unknown[]) => db.prepare(q).bind(...values).run();
  for (const u of [owner, other, admin, guest]) {
    await sql("INSERT INTO users (id, email, salt, password_hash, role, status, created_at) VALUES (?, ?, 'x', 'x', ?, 'active', ?)", u.userId, `${u.userId}@example.com`, u.role, ago(900));
  }
  for (const [id, user] of [[A, owner], [B, other], [C, owner]] as const) {
    await sql("INSERT INTO projects (id, name, path, owner_user_id, created_at) VALUES (?, ?, '', ?, ?)", id, `Folder ${id[0]}`, user.userId, ago(900));
  }
  await sql("INSERT INTO user_shares (id, resource_type, project_id, run_scope, shared_with_user_id, granted_by_user_id, created_at) VALUES ('f', 'folder', ?, '', 'u-guest', 'u-owner', ?)", A, ago(1));
  const key = (n: number, file: string, p = A) => `recordings/${p}/${rid(n)}/${file}`;
  const add = async (n: number, o: { p?: string; created?: string; deleted?: string; archived?: string } = {}) => {
    const p = o.p || A;
    await r2.bucket.put(key(n, 'run.json', p), JSON.stringify({ id: rid(n), projectId: p, title: `Tes ${n}`, status: 'passed', events: [], share: { visibility: 'public' } }));
    await r2.bucket.put(key(n, 'video.webm', p), 'video');
    await r2.bucket.put(key(n, 'guide/001.webp', p), 'gambar');
    await r2.bucket.put(key(n, 'guide.json', p), JSON.stringify({ v: 1, steps: [{ n: 1, text: 'Buka', action: 'click', waktu: ago(1), url: 'https://a.test/', image: '001.webp' }] }));
    await sql(
      "INSERT INTO runs (project_id, id, title, status, started_at, video_key, video_ext, archived_at, deleted_at, created_at) VALUES (?, ?, ?, 'passed', ?, ?, 'webm', ?, ?, ?)",
      p, rid(n), `Tes ${n}`, ago(800), key(n, 'video.webm', p), o.archived ?? null, o.deleted ?? null, o.created ?? ago(1),
    );
  };
  const ids = async (where: string) => (await db.prepare(`SELECT id FROM runs WHERE ${where} ORDER BY id`).all<{ id: string }>()).results.map((r) => Number(r.id));
  const count = async (from: string) => Number((await db.prepare(`SELECT COUNT(*) AS n FROM ${from}`).first<{ n: number }>())!.n);
  return {
    env, db, pool, sql, r2, add, key, ids, count,
    trash: () => ids('deleted_at IS NOT NULL'),
    active: () => ids('deleted_at IS NULL'),
    filesOf: (n: number, p = A) => [...r2.files.keys()].filter((k) => k.startsWith(`recordings/${p}/${rid(n)}/`)).length,
    retention: (days: number, p = A) => sql('INSERT INTO project_retention (project_id, days, updated_at) VALUES (?, ?, ?) ON CONFLICT (project_id) DO UPDATE SET days = excluded.days', p, days, ago(0)),
    /** Pretends the first sweep on this server was `days` ago. */
    started: (days: number, ms = 0) => sql("INSERT INTO app_settings (key, value, updated_at) VALUES ('trash_purge_start', ?, ?)", ago(days, ms), ago(0)),
    act: (action: string, n: number, extra = {}) => manageRunAction(env, { action, projectId: A, runId: rid(n), ...extra }, owner),
    sweep: (days = 0, opts = {}) => sweepRetention(env, { now: NOW + days * DAY_MS, ...opts }),
  };
}
type World = Awaited<ReturnType<typeof world>>;

async function quiet<T>(fn: () => Promise<T>): Promise<T> {
  const original = console.error;
  console.error = () => {};
  try {
    return await fn();
  } finally {
    console.error = original;
  }
}

/** Runs one scenario on both databases, each time on a fresh one. */
function both(name: string, fn: (w: World, t: TestContext) => Promise<void>) {
  test(`hapus otomatis (SQLite): ${name}`, async (t) => {
    const sqlite = new DatabaseSync(':memory:');
    try {
      sqlite.exec('PRAGMA foreign_keys = ON;');
      sqlite.exec(await readFile(path.join(rootDir, 'workers', 'schema.sql'), 'utf8'));
      await fn(await world(sqliteD1(sqlite)), t);
    } finally {
      sqlite.close();
    }
  });
  test(`hapus otomatis (Postgres): ${name}`, async (t) => {
    const adminUrl = process.env.TEST_PG_ADMIN_URL || 'postgres://postgres@127.0.0.1:5432/postgres';
    const client = new pg.Client({ connectionString: adminUrl, connectionTimeoutMillis: 2000 });
    try {
      await client.connect();
    } catch {
      return t.skip('Postgres is not reachable (TEST_PG_ADMIN_URL, default 127.0.0.1:5432)');
    }
    const dbName = `replay_ret_${process.pid}_${Date.now()}`;
    await client.query(`CREATE DATABASE ${dbName}`);
    const url = new URL(adminUrl);
    url.pathname = `/${dbName}`;
    const pool = new pg.Pool({ connectionString: url.href });
    try {
      await ensurePostgresSchema(pool);
      await ensurePostgresSchema(pool); // every boot
      await fn(await world(createPostgresD1Adapter(pool), pool), t);
    } finally {
      await pool.end();
      await client.query(`DROP DATABASE IF EXISTS ${dbName}`);
      await client.end();
    }
  });
}

both('moves runs to the trash at the exact age, only in folders that turned it on, never archived ones', async (w) => {
  await w.add(1, { created: ago(30) }); // exactly 30 days
  await w.add(2, { created: ago(30, -1000) }); // one second short
  await w.add(3, { created: ago(400), archived: ago(100) });
  await w.add(4, { created: ago(400), p: B }); // another owner, off
  await w.add(5, { created: ago(400), p: C }); // same owner, off
  await w.sql("INSERT INTO shares (token_hash, project_id, run_id, visibility, created_at) VALUES ('h1', ?, ?, 'public', ?), ('h2', ?, ?, 'public', ?)", A, rid(1), ago(1), A, rid(2), ago(1));
  assert.deepEqual(await w.sweep(), { trashed: 0, purged: 0 }, 'off by default');
  await w.retention(30);
  assert.deepEqual(await w.sweep(), { trashed: 1, purged: 0 });
  assert.deepEqual(await w.trash(), [1]);
  assert.equal(await w.count('shares'), 1, 'only the trashed run loses its public link');
  assert.equal('share' in JSON.parse(new TextDecoder().decode(w.r2.files.get(w.key(1, 'run.json')))), false);
  assert.equal(w.filesOf(1), 4, 'the files stay');
  // startedAt is 800 days old everywhere: it plays no part.
  assert.deepEqual(await w.sweep(1), { trashed: 1, purged: 0 });
  assert.deepEqual(await w.active(), [3, 4, 5]);
  // The full life of run 1: 30 more days in the trash, then gone with its files.
  assert.deepEqual(await w.sweep(29.99), { trashed: 0, purged: 0 });
  assert.deepEqual(await w.sweep(30), { trashed: 0, purged: 1 });
  assert.equal(w.filesOf(1), 0);
  assert.equal(await w.count('shares'), 0);
});

both('trash is purged after 30 days, files and row together; trash from before the first sweep gets 30 days from there', async (w) => {
  await w.add(1, { deleted: ago(300) });
  await w.add(2, { deleted: ago(29) });
  await w.add(3, { created: ago(400) });
  await w.add(4, { created: ago(400), archived: ago(399), deleted: ago(300), p: B }); // an archived run the owner deleted by hand
  await w.sql("INSERT INTO user_shares (id, resource_type, project_id, run_scope, shared_with_user_id, granted_by_user_id, created_at) VALUES ('r', 'recording', ?, ?, 'u-guest', 'u-owner', ?)", A, rid(1), ago(1));
  const purgeDates = async () => Object.fromEntries((await library(w.db, owner)).flatMap((p) => p.trash.map((r) => [Number(r.id), Math.round((Date.parse(r.purgeAt!) - NOW) / DAY_MS)])));
  assert.deepEqual(await purgeDates(), { 1: 30, 2: 30 }, 'before the first sweep');
  assert.deepEqual(await w.sweep(), { trashed: 0, purged: 0 }, 'nothing vanishes right after the release');
  await Promise.all([w.sweep(3), w.sweep(3)]);
  const start = await w.db.prepare("SELECT value FROM app_settings WHERE key = 'trash_purge_start'").first<{ value: string }>();
  assert.equal(start!.value, new Date(NOW).toISOString(), 'stored once');
  assert.deepEqual(await purgeDates(), { 1: 30, 2: 30 });
  assert.deepEqual(await w.sweep(30 - 1 / DAY_MS), { trashed: 0, purged: 0 });
  assert.deepEqual(await w.sweep(30), { trashed: 0, purged: 3 });
  assert.deepEqual(await w.active(), [3]);
  assert.deepEqual([w.filesOf(1), w.filesOf(2), w.filesOf(4, B), w.filesOf(3)], [0, 0, 0, 4]);
  assert.equal(await w.count("user_shares WHERE resource_type = 'recording'"), 0);
  assert.equal(await w.count('user_shares'), 1, 'the folder share is untouched');
  // Later trash counts from its own date.
  await w.sql('UPDATE runs SET deleted_at = ?', new Date(NOW + 31 * DAY_MS).toISOString());
  assert.deepEqual(await purgeDates(), { 3: 61 });
});

both('two servers racing for the first sweep store one start moment', async (w) => {
  await w.add(1, { deleted: ago(300) });
  const results = await Promise.all([0, 1, 2, 3].map((d) => w.sweep(d / 1000)));
  assert.ok(results.every((r) => r.purged === 0));
  assert.equal(await w.count("app_settings WHERE key = 'trash_purge_start'"), 1);
});

both('restored, unarchived, moved and re-uploaded runs start a new period instead of going back at the next sweep', async (w) => {
  await w.started(100);
  await w.retention(30);
  await w.retention(30, C);
  for (const n of [1, 2, 3]) await w.add(n, { created: ago(90), deleted: ago(5) });
  await w.add(4, { created: ago(90), archived: ago(80) });
  await w.add(5, { created: ago(90), p: C, archived: ago(80) });
  await w.add(6, { created: ago(90), deleted: ago(5) });
  await w.act('restore', 1);
  await manageRunAction(w.env, { action: 'restore-all' }, owner);
  await w.act('unarchive', 4);
  await w.act('delete', 6);
  const up = async (n: number) => {
    const init = await initUpload(w.env, { projectId: A, runId: rid(n), title: `Tes ${n}`, hasVideo: false }, owner);
    await commitUpload(w.env, { uploadToken: init.uploadToken, events: [] }, owner);
  };
  await up(6);
  await up(7); // a first upload: its own created_at is enough
  assert.deepEqual(await w.sweep(0.01), { trashed: 0, purged: 0 });
  assert.deepEqual(await w.active(), [1, 2, 3, 4, 5, 6, 7]);
  assert.equal(await w.count('retention_restarts'), 5);

  // Moving into a folder that cleans up: archived runs keep the exemption, others start over. The restart row moves along.
  await w.act('move', 1, { destinationId: C });
  assert.deepEqual(await w.sweep(1), { trashed: 0, purged: 0 });
  assert.deepEqual(await w.ids(`project_id = '${C}' AND deleted_at IS NULL`), [1, 5]);
  assert.equal(await w.count(`retention_restarts WHERE project_id = '${C}'`), 1);
  // Not for ever: a full period later they are due like any other run.
  assert.deepEqual(await w.sweep(31), { trashed: 6, purged: 0 });
  assert.deepEqual(await w.active(), [5]);
  await deleteProject(w.db, w.env.BUCKET, A, '', owner);
  assert.equal(await w.count(`project_retention WHERE project_id = '${A}'`), 0);
  assert.equal(await w.count(`retention_restarts WHERE project_id = '${A}'`), 0);
});

both('when files cannot be deleted the row stays and the next sweep finishes the job', async (w) => {
  await w.started(100);
  await w.add(1, { deleted: ago(40) });
  w.r2.hooks.beforeDelete = (keys) => {
    if (keys.some((k) => k.endsWith('video.webm'))) throw new Error('R2 down');
  };
  assert.deepEqual(await quiet(() => w.sweep()), { trashed: 0, purged: 0 });
  assert.deepEqual(await w.trash(), [1]);
  assert.equal(w.filesOf(1), 4);
  // Deletion has begun: a restore would bring back a broken recording, a new upload could lose its files.
  await assert.rejects(w.act('restore', 1), (e: { status?: number }) => e.status === 409);
  await manageRunAction(w.env, { action: 'restore-all' }, owner);
  assert.deepEqual(await w.trash(), [1]);
  await assert.rejects(initUpload(w.env, { projectId: A, runId: rid(1), title: 'Tes 1', hasVideo: false }, owner), (e: { status?: number }) => e.status === 409);
  assert.equal(await w.count('pending_uploads'), 0);
  // Fails halfway: guide.json, which names the images, is still there for the retry.
  w.r2.hooks.beforeDelete = (keys) => {
    if (keys.some((k) => k.endsWith('guide.json'))) throw new Error('R2 down again');
  };
  assert.equal((await quiet(() => w.sweep())).purged, 0);
  assert.deepEqual([...w.r2.files.keys()], [w.key(1, 'guide.json')]);
  w.r2.hooks.beforeDelete = undefined;
  assert.equal((await w.sweep()).purged, 1);
  assert.equal(w.r2.files.size, 0);
  assert.deepEqual(await w.trash(), []);
});

both('conditions are checked again at delete time: restores and uploads that come in between win', async (w) => {
  await w.started(100);
  await w.add(1, { deleted: ago(40) });
  // An open upload session for the same run: neither purged nor (when active) trashed.
  const session = await initUpload(w.env, { projectId: A, runId: rid(1), title: 'Tes 1', videoExt: 'webm' }, owner);
  assert.equal((await w.sweep()).purged, 0);
  await w.r2.bucket.put(w.key(1, 'video.webm'), new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 1]));
  await commitUpload(w.env, { uploadToken: session.uploadToken, events: [] }, owner);
  assert.equal((await w.sweep()).purged, 0);
  assert.deepEqual(await w.active(), [1]);
  await w.retention(30);
  await w.add(2, { created: ago(90) });
  const second = await initUpload(w.env, { projectId: A, runId: rid(2), title: 'Tes 2', hasVideo: false }, owner);
  assert.equal((await w.sweep()).trashed, 0);
  await w.sql('DELETE FROM pending_uploads');
  assert.ok(second.uploadToken);

  // The owner acts between the sweep's first look and its write.
  const between = async (kind: 'trash' | 'purge', step: () => Promise<unknown>) => {
    let done = false;
    const target = (q: string) => q.startsWith('SELECT project_id, id FROM runs') && q.includes(kind === 'trash' ? 'project_retention)' : 'ORDER BY deleted_at');
    const wrap = (stmt: D1PreparedStatement): D1PreparedStatement => ({
      ...stmt,
      bind: (...v) => wrap(stmt.bind(...v)),
      async all<T>() {
        const res = await stmt.all<T>();
        assert.equal(res.results.length, 1);
        done = true;
        await step();
        return res;
      },
    });
    const DB: D1Database = { batch: (s) => w.db.batch(s), prepare: (q) => (target(q) ? wrap(w.db.prepare(q)) : w.db.prepare(q)) };
    const res = await sweepRetention({ DB, BUCKET: w.env.BUCKET }, { now: NOW });
    assert.ok(done);
    return res;
  };
  await w.sql('UPDATE runs SET deleted_at = ? WHERE id = ?', ago(40), rid(2));
  assert.deepEqual(await between('purge', () => w.act('restore', 2)), { trashed: 0, purged: 0 });
  assert.deepEqual(await w.active(), [1, 2]);
  assert.equal(w.filesOf(2), 4);

  await w.sql('DELETE FROM retention_restarts');
  await w.sql('UPDATE runs SET created_at = ? WHERE id = ?', ago(1), rid(1));
  assert.deepEqual(await between('trash', () => w.act('archive', 2)), { trashed: 0, purged: 0 });
  await w.sql('UPDATE runs SET archived_at = NULL');
  assert.deepEqual(await between('trash', () => setRetention(w.db, { projectId: A, days: 0 }, owner)), { trashed: 0, purged: 0 });
  assert.deepEqual(await w.active(), [1, 2]);
});

both('a restore racing a sweep either wins with all files or is refused; it never brings back a broken run', async (w) => {
  await w.started(100);
  for (let n = 1; n <= 12; n++) await w.add(n, { deleted: ago(40) });
  const tries = await Promise.allSettled([w.sweep(), ...Array.from({ length: 12 }, (_, i) => w.act('restore', i + 1)), w.sweep()]);
  assert.equal(tries[0].status, 'fulfilled');
  const active = await w.active();
  for (let n = 1; n <= 12; n++) {
    const restored = tries[n].status === 'fulfilled';
    assert.equal(active.includes(n), restored, `run ${n}`);
    assert.equal(w.filesOf(n), restored ? 4 : 0, `files of run ${n}`);
  }
  assert.deepEqual(await w.trash(), []);
});

both('Postgres: a re-upload that commits while the sweep waits for the row keeps the run out of the trash', async (w, t) => {
  if (!w.pool) return t.skip('SQLite and D1 run one write at a time');
  await w.add(1, { created: ago(90) });
  await w.retention(30);
  const client = await w.pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('UPDATE runs SET deleted_at = NULL'); // what commitUpload does to the row
    const sweep = w.sweep();
    await new Promise((r) => setTimeout(r, 200)); // now blocked on the row
    await client.query('INSERT INTO retention_restarts (project_id, run_id, restarted_at) VALUES ($1, $2, $3)', [A, rid(1), ago(0)]);
    await client.query('COMMIT');
    assert.equal((await sweep).trashed, 0);
    assert.deepEqual(await w.active(), [1]);
  } finally {
    client.release();
  }
});

both('more items than one round, and two sweeps in parallel', async (w) => {
  await w.started(100);
  await w.retention(60);
  for (let n = 1; n <= 60; n++) await w.add(n, { deleted: ago(40) });
  for (let n = 61; n <= 90; n++) await w.add(n, { created: ago(70) });
  await w.add(99);
  const first = await w.sweep();
  assert.deepEqual(first, { trashed: 25, purged: 50 });
  const [a, b] = await Promise.all([w.sweep(), w.sweep()]);
  assert.equal(a.trashed + b.trashed, 5);
  assert.equal(a.purged + b.purged, 10);
  assert.deepEqual(await w.active(), [99]);
  assert.equal((await w.trash()).length, 30);
  assert.equal(w.r2.files.size, 31 * 4);
  assert.deepEqual(await w.sweep(), { trashed: 0, purged: 0 });
});

both('setting: owner only, fixed choices, and a confirmed count before anything is saved', async (w) => {
  await w.add(1, { created: ago(100) });
  await w.add(2, { created: ago(70) });
  await w.add(3, { created: ago(500), archived: ago(400) });
  await w.add(4, { created: ago(500), deleted: ago(1) });
  const set = (days: unknown, confirmCount?: unknown, actor: typeof owner | typeof admin = owner) => setRetention(w.db, { projectId: A, days, confirmCount }, actor);
  const saved = async () => (await library(w.db, owner)).find((p) => p.id === A)!.retentionDays;
  for (const who of [other, guest, admin]) await assert.rejects(set(30, 99, who), (e: { status?: number }) => e.status === 403);
  for (const bad of [7, 1, -30, 30.5, '30', null, undefined, Infinity, true]) await assert.rejects(set(bad, 99), (e: { status?: number }) => e.status === 400, String(bad));
  assert.equal(await saved(), 0);

  assert.deepEqual(await set(90), { ok: false, needsConfirm: true, days: 90, count: 1 });
  assert.deepEqual(await set(90, 0), { ok: false, needsConfirm: true, days: 90, count: 1 }, 'more became due than the owner saw');
  assert.deepEqual(await set(90, 'x'), { ok: false, needsConfirm: true, days: 90, count: 1 });
  assert.equal(await saved(), 0);
  assert.deepEqual(await set(90, 1), { ok: true, days: 90 });
  assert.deepEqual(await set(60), { ok: false, needsConfirm: true, days: 60, count: 2 }, 'shorter asks again');
  assert.equal(await saved(), 90);
  assert.deepEqual(await set(180), { ok: true, days: 180 }, 'longer does not');
  assert.deepEqual(await set(365, undefined), { ok: true, days: 365 });
  assert.deepEqual(await set(0), { ok: true, days: 0 });
  assert.equal(await saved(), 0);

  // Only the owner sees the setting; nobody else gets purge dates or the trash.
  await set(30, 9);
  for (const who of [guest, admin]) {
    const folder = (await library(w.db, who)).find((p) => p.id === A)!;
    assert.equal(folder.retentionDays, undefined);
    assert.deepEqual(folder.trash, []);
  }
});

test('hapus otomatis: HTTP action, and both sweeps run from the Worker cron even when one fails', async () => {
  const sqlite = new DatabaseSync(':memory:');
  try {
    sqlite.exec('PRAGMA foreign_keys = ON;');
    sqlite.exec(await readFile(path.join(rootDir, 'workers', 'schema.sql'), 'utf8'));
    // The live D1 gets the same tables from the migration, more than once if need be.
    const migration = await readFile(path.join(rootDir, 'workers', 'migrate-2026-12-31-retention.sql'), 'utf8');
    sqlite.exec('DROP TABLE project_retention; DROP TABLE retention_restarts; DROP INDEX idx_runs_deleted;');
    sqlite.exec(migration);
    sqlite.exec(migration);
    const w = await world(sqliteD1(sqlite));
    await w.add(1, { created: ago(100) });
    await w.sql('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)', createHash('sha256').update('tok').digest('hex'), 'u-owner', Date.now() + 3600_000);
    const post = async (body: unknown, cookie = 'replay_session=tok') => {
      const res = await appWorker.fetch(
        new Request('https://app.example.com/api/replay/projects/action', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify(body) }),
        w.env,
      );
      return [res.status, await res.json()];
    };
    assert.equal((await post({ action: 'retention', projectId: A, days: 30 }, ''))[0], 401);
    assert.equal((await post({ action: 'retention', projectId: B, days: 30, confirmCount: 9 }))[0], 403);
    assert.deepEqual(await post({ action: 'retention', projectId: A, days: 30 }), [200, { ok: false, needsConfirm: true, days: 30, count: 1 }]);
    assert.deepEqual(await post({ action: 'retention', projectId: A, days: 30, confirmCount: 1 }), [200, { ok: true, days: 30 }]);

    sqlite.exec('DROP TABLE pending_uploads; CREATE TABLE pending_uploads (project_id TEXT, run_id TEXT, expires_at_x INTEGER)'); // both sweeps fail
    const cron = async () => {
      const waits: Promise<unknown>[] = [];
      await appWorker.scheduled({ cron: CLEANUP_CRON }, w.env, { waitUntil: (p) => void waits.push(p), passThroughOnException() {} });
      return (await Promise.allSettled(waits)).map((r) => r.status);
    };
    assert.equal((await quiet(cron)).length, 2);
    sqlite.exec('DROP TABLE pending_uploads; CREATE TABLE pending_uploads (project_id TEXT, run_id TEXT, expires_at INTEGER, video_key TEXT, guide_images TEXT)');
    sqlite.exec("INSERT INTO pending_uploads VALUES ('x', 'y', 0, NULL, NULL)"); // no token_hash column: only sweepExpiredUploads fails
    await quiet(cron);
    assert.deepEqual(await w.trash(), [1]);
    assert.notEqual((await w.db.prepare('SELECT deleted_at FROM runs').first<{ deleted_at: string }>())!.deleted_at, PURGING);
  } finally {
    sqlite.close();
  }
});
