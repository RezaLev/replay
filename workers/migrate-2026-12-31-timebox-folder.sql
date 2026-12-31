-- D1 upgrade for the default Timebox project of a folder. schema.sql contains the same table for fresh databases;
-- the Node/Postgres server creates it at boot. Idempotent. Apply BEFORE deploying the Worker that uses it:
--   npx wrangler d1 execute replay-db --remote -c workers/wrangler.app.toml --file=workers/migrate-2026-12-31-timebox-folder.sql
-- Folder menu → Proyek Timebox (workers/lib/timebox.ts): the project a new task of this folder starts with. No row = none.
CREATE TABLE IF NOT EXISTS folder_timebox (
  project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  timebox_project_id TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
