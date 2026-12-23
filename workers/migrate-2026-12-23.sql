-- D1 upgrade for the 2026-12-23 tasks. Idempotent; schema.sql contains the same statements for fresh databases.
--   wrangler d1 execute replay-db --remote --file=workers/migrate-2026-12-23.sql

-- Task 1 (Riwayat pengujian): attempts of one scenario = same project_id + title, newest first.
CREATE INDEX IF NOT EXISTS idx_runs_history ON runs(project_id, title, started_at);
