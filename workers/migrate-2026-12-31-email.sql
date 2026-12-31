-- D1 upgrade for "Notifikasi email" (one email per finished test batch with failures).
-- schema.sql contains the same tables for fresh databases; the Node/Postgres server creates them at boot.
-- Idempotent. Apply BEFORE deploying the Worker that uses it (saving any recording with a batch queries folder_notify):
--   npx wrangler d1 execute replay-db --remote -c workers/wrangler.app.toml --file=workers/migrate-2026-12-31-email.sql
-- "Notifikasi email": one email per finished test batch with failures (workers/lib/notify.ts).
-- Per folder setting; enabled_since: only batches with recordings received after it are ever mailed.
CREATE TABLE IF NOT EXISTS folder_notify (
  project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  enabled INTEGER NOT NULL DEFAULT 0,
  enabled_since INTEGER NOT NULL,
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
  expires_at INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_notify_unsub_expires ON notify_unsub_tokens(expires_at);
-- Batches that received a recording while the setting was on. claim_id is set once, by the sweep that mails the batch.
CREATE TABLE IF NOT EXISTS notify_batches (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  batch_id TEXT NOT NULL,
  last_activity INTEGER NOT NULL,
  claim_id TEXT,
  claimed_at INTEGER,
  PRIMARY KEY (project_id, batch_id)
);
CREATE INDEX IF NOT EXISTS idx_notify_batches_open ON notify_batches(last_activity) WHERE claim_id IS NULL;
-- Emails still to send for a claimed batch, one row per recipient. next_attempt_at is NULL while one is being sent.
CREATE TABLE IF NOT EXISTS notify_deliveries (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  batch_id TEXT NOT NULL,
  email TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (project_id, batch_id, email)
);
CREATE INDEX IF NOT EXISTS idx_notify_deliveries_due ON notify_deliveries(next_attempt_at);
