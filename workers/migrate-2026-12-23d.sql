-- One-off for existing D1 databases: folder-level public links (PR #3). Idempotent.
CREATE TABLE IF NOT EXISTS project_public_links (
  project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  token TEXT NOT NULL,
  expires_at TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL
);
