-- D1 upgrade for automatic cleanup (retention per folder, trash deleted after 30 days).
-- schema.sql contains the same tables for fresh databases; the Node/Postgres server creates them at boot.
-- Idempotent. Apply BEFORE deploying the Worker that uses it (the library, uploads, restore, move and folder delete query it):
--   npx wrangler d1 execute replay-db --remote -c workers/wrangler.app.toml --file=workers/migrate-2026-12-31-retention.sql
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
