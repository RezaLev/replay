-- One-time D1 upgrade from the single-user schema to multi-user RBAC.
-- Mirrors ensurePostgresSchema() in server/postgres.ts. Run once, BEFORE schema.sql
-- (schema.sql indexes projects.owner_user_id, which an old database does not have yet):
--   wrangler d1 execute replay-db --remote --file=workers/migrate-multiuser.sql
--   wrangler d1 execute replay-db --remote --file=workers/schema.sql
-- SQLite has no ADD COLUMN IF NOT EXISTS: re-running fails on the ALTERs (duplicate column), which is harmless.

ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'user';
ALTER TABLE users ADD COLUMN status TEXT NOT NULL DEFAULT 'active';
ALTER TABLE users ADD COLUMN email_verified_at TEXT;
ALTER TABLE users ADD COLUMN blocked_at TEXT;
ALTER TABLE users ADD COLUMN blocked_reason TEXT;
ALTER TABLE projects ADD COLUMN owner_user_id TEXT REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE pending_uploads ADD COLUMN owner_user_id TEXT;
CREATE INDEX IF NOT EXISTS idx_projects_owner ON projects(owner_user_id);

-- The oldest user becomes the admin and owns every project that has no owner yet.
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

CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
INSERT OR IGNORE INTO app_settings (key, value, updated_at) VALUES ('registration_mode', 'allowlist', datetime('now'));
