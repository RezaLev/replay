-- D1 upgrade for "Pertama tercatat" (when Replay first saw each scenario, shown in the Skema tab).
-- schema.sql contains the same table for fresh databases; the Node/Postgres server creates it at boot.
-- Idempotent. Apply BEFORE deploying the Worker that uses it (the Skema report, exports, Import skenario and folder delete query it):
--   npx wrangler d1 execute replay-db --remote -c workers/wrangler.app.toml --file=workers/migrate-2026-12-30.sql
CREATE TABLE IF NOT EXISTS scenario_first_seen (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  first_seen_at TEXT NOT NULL,
  PRIMARY KEY (project_id, title)
);

-- Scenarios already in the catalog: their last import is the earliest import date still known. Saved now, so an
-- import between this migration and the deploy cannot move it.
INSERT INTO scenario_first_seen (project_id, title, first_seen_at)
SELECT project_id, title, imported_at FROM scenario_catalog WHERE true
ON CONFLICT (project_id, title) DO NOTHING;
