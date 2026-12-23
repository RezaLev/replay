-- D1 upgrade for Import skenario (scenario catalog per folder, shown in the Skema tab as "Tidak dijalankan").
-- schema.sql contains the same statement for fresh databases; the Node/Postgres server creates it at boot.
-- Idempotent. Apply BEFORE deploying the Worker that reads it (the Skema report queries this table):
--   npx wrangler d1 execute replay-db --remote -c workers/wrangler.app.toml --file=workers/migrate-2026-12-23c.sql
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
