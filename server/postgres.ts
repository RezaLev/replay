import pg from 'pg';
import type { D1Database, D1PreparedStatement, D1Result } from '../workers/env.d.ts';

pg.types.setTypeParser(20, (val: string) => Number(val));

export interface PgQueryable {
  query<T extends Record<string, unknown> = Record<string, unknown>>(
    text: string,
    values?: unknown[],
  ): Promise<{ rows: T[]; rowCount: number | null }>;
}

export interface PgPoolLike extends PgQueryable {
  connect(): Promise<PgQueryable & { release(): void }>;
}

export const POSTGRES_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  salt TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  iterations INTEGER NOT NULL DEFAULT 100000,
  role TEXT NOT NULL DEFAULT 'user',
  status TEXT NOT NULL DEFAULT 'active',
  email_verified_at TEXT,
  blocked_at TEXT,
  blocked_reason TEXT,
  created_at TEXT NOT NULL
);

ALTER TABLE users ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'user';
ALTER TABLE users ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active';
ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified_at TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS blocked_at TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS blocked_reason TEXT;

CREATE TABLE IF NOT EXISTS email_allowlist (
  id TEXT PRIMARY KEY,
  pattern TEXT NOT NULL UNIQUE,
  note TEXT NOT NULL DEFAULT '',
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS auth_tokens (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose TEXT NOT NULL,
  expires_at BIGINT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_auth_tokens_user ON auth_tokens(user_id);
CREATE INDEX IF NOT EXISTS idx_auth_tokens_expires ON auth_tokens(expires_at);

CREATE TABLE IF NOT EXISTS auth_rate_limits (
  key TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  reset_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS api_keys (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  prefix TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  scopes TEXT NOT NULL,
  last_used_at TEXT,
  revoked_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_api_keys_user ON api_keys(user_id);

CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  path TEXT NOT NULL DEFAULT '',
  owner_user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL
);
ALTER TABLE projects ADD COLUMN IF NOT EXISTS owner_user_id TEXT REFERENCES users(id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS idx_projects_owner ON projects(owner_user_id);

CREATE TABLE IF NOT EXISTS runs (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  title TEXT NOT NULL,
  report_title TEXT,
  status TEXT NOT NULL DEFAULT 'unknown',
  started_at TEXT,
  duration DOUBLE PRECISION,
  approximate INTEGER NOT NULL DEFAULT 0,
  video_start TEXT,
  video_key TEXT,
  video_ext TEXT,
  video_bytes BIGINT NOT NULL DEFAULT 0,
  event_count INTEGER NOT NULL DEFAULT 0,
  note_count INTEGER NOT NULL DEFAULT 0,
  annotations TEXT,
  archived_at TEXT,
  deleted_at TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (project_id, id)
);
CREATE INDEX IF NOT EXISTS idx_runs_started ON runs(started_at DESC);
CREATE INDEX IF NOT EXISTS idx_runs_status ON runs(status);
CREATE INDEX IF NOT EXISTS idx_runs_history ON runs(project_id, title, started_at);
ALTER TABLE runs ADD COLUMN IF NOT EXISTS batch_id TEXT;
ALTER TABLE runs ADD COLUMN IF NOT EXISTS batch_label TEXT;
CREATE INDEX IF NOT EXISTS idx_runs_batch ON runs(project_id, batch_id);

CREATE TABLE IF NOT EXISTS scenarios (
  project_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  langkah TEXT NOT NULL DEFAULT '[]',
  ekspektasi TEXT NOT NULL DEFAULT '[]',
  bukti TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (project_id, run_id),
  FOREIGN KEY (project_id, run_id) REFERENCES runs(project_id, id) ON DELETE CASCADE ON UPDATE CASCADE
);

-- Replies on the steps of a recording (Diskusi). The note of a step stays in runs.annotations. Rows follow their run:
-- a move changes project_id, a purge deletes them. A deleted author leaves the reply without a name.
CREATE TABLE IF NOT EXISTS step_comments (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  step_index INTEGER NOT NULL,
  author_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (project_id, run_id) REFERENCES runs(project_id, id) ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_step_comments_run ON step_comments(project_id, run_id, step_index);
CREATE INDEX IF NOT EXISTS idx_step_comments_author ON step_comments(author_user_id);
CREATE TABLE IF NOT EXISTS step_comment_mentions (
  comment_id TEXT NOT NULL REFERENCES step_comments(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (comment_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_step_comment_mentions_user ON step_comment_mentions(user_id);

-- Automatic cleanup (workers/lib/retention.ts): days until a folder's recordings move to the trash. No row = off.
CREATE TABLE IF NOT EXISTS project_retention (
  project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  days INTEGER NOT NULL,
  updated_at TEXT NOT NULL
);

-- Runs whose age counts from here instead of runs.created_at: restored, unarchived, moved or uploaded again.
CREATE TABLE IF NOT EXISTS retention_restarts (
  project_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  restarted_at TEXT NOT NULL,
  PRIMARY KEY (project_id, run_id),
  FOREIGN KEY (project_id, run_id) REFERENCES runs(project_id, id) ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_runs_deleted ON runs(deleted_at) WHERE deleted_at IS NOT NULL;

-- Planned scenarios of a folder (Import skenario): every Playwright test in the repo, run or not. The Skema tab
-- shows catalog titles without a run as "Belum dijalankan". Replaced/merged by POST /api/replay/scenarios/import.
CREATE TABLE IF NOT EXISTS scenario_catalog (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  file TEXT NOT NULL DEFAULT '',
  line INTEGER,
  langkah TEXT NOT NULL DEFAULT '[]',
  tags TEXT NOT NULL DEFAULT '[]',
  imported_at TEXT NOT NULL,
  PRIMARY KEY (project_id, title)
);

-- When Replay first saw each planned scenario ("Pertama tercatat" in the Skema tab). Kept apart from scenario_catalog
-- because a replace import deletes and re-inserts the catalog rows; imports only ever add rows here.
CREATE TABLE IF NOT EXISTS scenario_first_seen (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  first_seen_at TEXT NOT NULL,
  PRIMARY KEY (project_id, title)
);

CREATE TABLE IF NOT EXISTS shares (
  token_hash TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  visibility TEXT NOT NULL DEFAULT 'public',
  expires_at TEXT,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_shares_run ON shares(project_id, run_id);
CREATE TABLE IF NOT EXISTS project_public_links (
  project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  token TEXT NOT NULL,
  expires_at TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL
);


CREATE TABLE IF NOT EXISTS user_shares (
  id TEXT PRIMARY KEY,
  resource_type TEXT NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  run_scope TEXT NOT NULL DEFAULT '',
  shared_with_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  granted_by_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_user_shares_unique ON user_shares(resource_type, project_id, run_scope, shared_with_user_id);
CREATE INDEX IF NOT EXISTS idx_user_shares_target ON user_shares(shared_with_user_id);
CREATE INDEX IF NOT EXISTS idx_user_shares_project ON user_shares(project_id);

CREATE TABLE IF NOT EXISTS pending_uploads (
  token_hash TEXT PRIMARY KEY,
  owner_user_id TEXT,
  project_id TEXT NOT NULL,
  project_name TEXT NOT NULL,
  project_path TEXT NOT NULL DEFAULT '',
  run_id TEXT NOT NULL,
  title TEXT NOT NULL,
  report_title TEXT,
  status TEXT NOT NULL DEFAULT 'passed',
  started_at TEXT NOT NULL,
  duration DOUBLE PRECISION,
  video_ext TEXT,
  video_key TEXT,
  expires_at BIGINT NOT NULL
);
ALTER TABLE pending_uploads ADD COLUMN IF NOT EXISTS owner_user_id TEXT;
ALTER TABLE pending_uploads ADD COLUMN IF NOT EXISTS batch_id TEXT;
ALTER TABLE pending_uploads ADD COLUMN IF NOT EXISTS batch_label TEXT;
ALTER TABLE pending_uploads ADD COLUMN IF NOT EXISTS guide_images TEXT;
CREATE INDEX IF NOT EXISTS idx_pending_uploads_expires ON pending_uploads(expires_at);

-- Timebox integration (workers/lib/timebox.ts). Tokens and the PKCE verifier are AES-GCM ciphertext, never plain text.
CREATE TABLE IF NOT EXISTS timebox_clients (
  issuer TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  client_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (issuer, redirect_uri)
);
CREATE TABLE IF NOT EXISTS timebox_oauth_states (
  state_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  session_hash TEXT NOT NULL,
  verifier TEXT NOT NULL,
  client_id TEXT NOT NULL,
  return_to TEXT NOT NULL,
  expires_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS timebox_connections (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  client_id TEXT NOT NULL,
  access_token TEXT NOT NULL,
  refresh_token TEXT,
  expires_at BIGINT NOT NULL,
  rev TEXT NOT NULL,
  refresh_until BIGINT NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

-- Folder menu → Proyek Timebox (workers/lib/timebox.ts): the project a new task of this folder starts with. No row = none.
CREATE TABLE IF NOT EXISTS folder_timebox (
  project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  timebox_project_id TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- "Notifikasi email": one email per finished test batch with failures (workers/lib/notify.ts).
-- Per folder setting; enabled_since: only batches with recordings received after it are ever mailed.
CREATE TABLE IF NOT EXISTS folder_notify (
  project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  enabled INTEGER NOT NULL DEFAULT 0,
  enabled_since BIGINT NOT NULL,
  updated_at TEXT NOT NULL
);
-- user_id is set when the address belonged to an account when it was added, so deleting that account removes the row.
CREATE TABLE IF NOT EXISTS notify_recipients (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (project_id, email)
);
-- Kept when the owner removes the address, and when the folder is deleted: the same path gives the same folder id again.
CREATE TABLE IF NOT EXISTS notify_optouts (
  project_id TEXT NOT NULL,
  email TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (project_id, email)
);
CREATE TABLE IF NOT EXISTS notify_unsub_tokens (
  token_hash TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  expires_at BIGINT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_notify_unsub_expires ON notify_unsub_tokens(expires_at);
-- Batches that received a recording while the setting was on. claim_id is set once, by the sweep that mails the batch.
CREATE TABLE IF NOT EXISTS notify_batches (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  batch_id TEXT NOT NULL,
  last_activity BIGINT NOT NULL,
  claim_id TEXT,
  claimed_at BIGINT,
  PRIMARY KEY (project_id, batch_id)
);
CREATE INDEX IF NOT EXISTS idx_notify_batches_open ON notify_batches(last_activity) WHERE claim_id IS NULL;
-- Emails still to send for a claimed batch, one row per recipient. next_attempt_at is NULL while one is being sent.
CREATE TABLE IF NOT EXISTS notify_deliveries (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  batch_id TEXT NOT NULL,
  email TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at BIGINT,
  created_at BIGINT NOT NULL,
  PRIMARY KEY (project_id, batch_id, email)
);
CREATE INDEX IF NOT EXISTS idx_notify_deliveries_due ON notify_deliveries(next_attempt_at);
`;

export function toPostgresSql(sql: string): string {
  let out = '';
  let param = 0;
  let inString = false;
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (ch === "'") {
      out += ch;
      if (inString && sql[i + 1] === "'") {
        out += "'";
        i++;
      } else {
        inString = !inString;
      }
      continue;
    }
    if (ch === '?' && !inString) {
      param++;
      out += `$${param}`;
      continue;
    }
    out += ch;
  }
  return out;
}

export function createPostgresD1Adapter(pool: PgPoolLike): D1Database {
  const statementMeta = new WeakMap<D1PreparedStatement, { sql: string; values: unknown[] }>();

  async function execOn<T extends Record<string, unknown>>(
    target: PgQueryable,
    sql: string,
    values: unknown[],
  ): Promise<D1Result<T>> {
    const res = await target.query<T>(sql, values);
    return {
      results: res.rows,
      success: true,
      meta: { changes: res.rowCount ?? 0 },
    };
  }

  const makeStmt = (rawSql: string, values: unknown[] = []): D1PreparedStatement => {
    const pgSql = toPostgresSql(rawSql);
    const stmt: D1PreparedStatement = {
      bind(...nextValues: unknown[]) {
        return makeStmt(
          rawSql,
          nextValues.map((v) => (v === undefined ? null : v)),
        );
      },
      async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
        const res = await pool.query<Record<string, unknown>>(pgSql, values);
        const row = res.rows[0];
        if (!row) return null;
        if (colName) return (row[colName] as T) ?? null;
        return row as T;
      },
      async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
        return execOn<T & Record<string, unknown>>(pool, pgSql, values);
      },
      async run<T = Record<string, unknown>>(): Promise<D1Result<T>> {
        return execOn<T & Record<string, unknown>>(pool, pgSql, values);
      },
    };
    statementMeta.set(stmt, { sql: pgSql, values });
    return stmt;
  };

  return {
    prepare(query: string) {
      return makeStmt(query);
    },
    async batch<T = Record<string, unknown>>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> {
      if (statements.length === 0) return [];
      const client = await pool.connect();
      const results: D1Result<T>[] = [];
      try {
        await client.query('BEGIN');
        for (const stmt of statements) {
          const meta = statementMeta.get(stmt);
          if (!meta) {
            results.push(await stmt.run<T>());
          } else {
            results.push(await execOn<T & Record<string, unknown>>(client, meta.sql, meta.values));
          }
        }
        await client.query('COMMIT');
        return results;
      } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw err;
      } finally {
        client.release();
      }
    },
  };
}

export async function ensurePostgresSchema(pool: PgQueryable): Promise<void> {
  await pool.query(POSTGRES_SCHEMA_SQL);
  await pool.query(`
    UPDATE users
    SET role = 'admin', status = 'active', email_verified_at = COALESCE(email_verified_at, created_at)
    WHERE id = (SELECT id FROM users ORDER BY created_at ASC LIMIT 1)
      AND NOT EXISTS (SELECT 1 FROM users WHERE role = 'admin');

    UPDATE users
    SET email_verified_at = COALESCE(email_verified_at, created_at)
    WHERE status = 'active' AND email_verified_at IS NULL;

    UPDATE projects
    SET owner_user_id = (SELECT id FROM users WHERE role = 'admin' ORDER BY created_at ASC LIMIT 1)
    WHERE owner_user_id IS NULL
      AND EXISTS (SELECT 1 FROM users WHERE role = 'admin');
  `);
  await pool.query(
    `INSERT INTO app_settings (key, value, updated_at) VALUES ('registration_mode', 'allowlist', $1) ON CONFLICT (key) DO NOTHING`,
    [new Date().toISOString()],
  );
}

export function createPostgresPoolFromEnv(env: Record<string, string | undefined> = process.env): pg.Pool {
  const connectionString = env.DATABASE_URL || env.POSTGRES_URL;
  const sslMode = (env.PGSSL || env.PGSSLMODE || '').toLowerCase();
  const ssl = sslMode === 'true' || sslMode === 'require' ? { rejectUnauthorized: false } : undefined;
  const pool = new pg.Pool({
    ...(connectionString
      ? { connectionString }
      : {
          host: env.PGHOST || '127.0.0.1',
          port: env.PGPORT ? Number(env.PGPORT) : 5432,
          database: env.PGDATABASE || 'replay_staging',
          user: env.PGUSER || 'postgres',
          password: env.PGPASSWORD,
        }),
    ssl,
    max: env.PGPOOL_MAX ? Number(env.PGPOOL_MAX) : 10,
  });
  // Postgres restarting or dropping connections emits 'error' on the pool (idle ones) or on the client (between two queries
  // of a transaction). Without a listener Node exits; with one, the pool opens new connections for the next queries.
  const lost = (err: Error) => console.error('Koneksi Postgres terputus:', err.message);
  pool.on('error', lost);
  pool.on('connect', (client) => client.on('error', lost));
  return pool;
}
