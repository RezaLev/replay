-- D1 upgrade for replies on recording steps (Diskusi).
-- schema.sql contains the same tables for fresh databases; the Node/Postgres server creates them at boot.
-- Idempotent. Apply BEFORE deploying the Worker that uses it (the recording lists count replies, so without it they fail):
--   npx wrangler d1 execute replay-db --remote -c workers/wrangler.app.toml --file=workers/migrate-2026-12-31-discussion.sql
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
