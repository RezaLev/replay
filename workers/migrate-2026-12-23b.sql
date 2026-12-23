-- D1 upgrade for Panduan images via presigned URLs (request_upload / upload/init `guideImages`).
-- schema.sql already contains this column for fresh databases. Apply once, BEFORE deploying the Worker
-- that writes it (otherwise upload/init fails on the missing column):
--   wrangler d1 execute replay-db --remote --file=workers/migrate-2026-12-23b.sql
-- Not idempotent (D1 has no ADD COLUMN IF NOT EXISTS): a "duplicate column" error means it is already applied.

-- JSON array of guide image names requested at init; the upload route and commit accept only these.
ALTER TABLE pending_uploads ADD COLUMN guide_images TEXT;
