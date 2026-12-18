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
  created_at TEXT NOT NULL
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
  created_at TEXT NOT NULL
);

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

CREATE TABLE IF NOT EXISTS shares (
  token_hash TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  visibility TEXT NOT NULL DEFAULT 'public',
  expires_at TEXT,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_shares_run ON shares(project_id, run_id);

CREATE TABLE IF NOT EXISTS pending_uploads (
  token_hash TEXT PRIMARY KEY,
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
CREATE INDEX IF NOT EXISTS idx_pending_uploads_expires ON pending_uploads(expires_at);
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
}

export function createPostgresPoolFromEnv(env: Record<string, string | undefined> = process.env): pg.Pool {
  const connectionString = env.DATABASE_URL || env.POSTGRES_URL;
  const sslMode = (env.PGSSL || env.PGSSLMODE || '').toLowerCase();
  const ssl = sslMode === 'true' || sslMode === 'require' ? { rejectUnauthorized: false } : undefined;
  return new pg.Pool({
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
}
