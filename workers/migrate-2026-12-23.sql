-- D1 upgrade for the 2026-12-23 tasks. schema.sql contains the same statements for fresh databases.
--   wrangler d1 execute replay-db --remote --file=workers/migrate-2026-12-23.sql

-- Task 1 (Riwayat pengujian): attempts of one scenario = same project_id + title, newest first.
CREATE INDEX IF NOT EXISTS idx_runs_history ON runs(project_id, title, started_at);

-- Task 3 (Batch): runs uploaded by one test invocation share batch_id. Not idempotent (D1 has no
-- ADD COLUMN IF NOT EXISTS): run these once; a "duplicate column" error means they are already applied.
ALTER TABLE runs ADD COLUMN batch_id TEXT;
ALTER TABLE runs ADD COLUMN batch_label TEXT;
ALTER TABLE pending_uploads ADD COLUMN batch_id TEXT;
ALTER TABLE pending_uploads ADD COLUMN batch_label TEXT;
CREATE INDEX IF NOT EXISTS idx_runs_batch ON runs(project_id, batch_id);
