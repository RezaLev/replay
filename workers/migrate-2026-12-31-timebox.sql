-- D1 upgrade for the Timebox integration (one connection per user). schema.sql contains the same tables for fresh databases;
-- the Node/Postgres server creates them at boot. Idempotent. Apply BEFORE setting TIMEBOX_TOKEN_KEY:
--   npx wrangler d1 execute replay-db --remote -c workers/wrangler.app.toml --file=workers/migrate-2026-12-31-timebox.sql
-- Timebox integration (workers/lib/timebox.ts). Tokens and the PKCE verifier are AES-GCM ciphertext, never plain text.
CREATE TABLE IF NOT EXISTS timebox_clients (
  issuer TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  client_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (issuer, redirect_uri)
);
CREATE TABLE IF NOT EXISTS timebox_oauth_states (
  state_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  session_hash TEXT NOT NULL,
  verifier TEXT NOT NULL,
  client_id TEXT NOT NULL,
  return_to TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS timebox_connections (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  client_id TEXT NOT NULL,
  access_token TEXT NOT NULL,
  refresh_token TEXT,
  expires_at INTEGER NOT NULL,
  rev TEXT NOT NULL,
  refresh_until INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
