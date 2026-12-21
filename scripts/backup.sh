#!/usr/bin/env bash
# Back up Replay's data: the Postgres database and the recordings bucket (S3/R2/MinIO).
# Needs only Docker on the host; pg_dump and rclone run in throwaway containers.
#
# Reads the same variables as the app (pass the app's env file):
#   DATABASE_URL (or POSTGRES_URL)
#   R2_ENDPOINT / S3_ENDPOINT, R2_BUCKET / S3_BUCKET,
#   R2_ACCESS_KEY_ID / S3_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY / S3_SECRET_ACCESS_KEY, R2_REGION / S3_REGION
# Options (env):
#   BACKUP_DIR         where to write backups (default ./backups)
#   BACKUP_KEEP_DAYS   delete database dumps older than this (default 14)
#   BACKUP_SKIP_FILES  1 = database only
#   DOCKER_NETWORK     docker network to join, when the database/bucket hosts are container names
#   PG_IMAGE           pg_dump image; its major version must be >= the server's (default postgres:16-alpine)
#
# Usage:  set -a; . /path/to/replay.env; set +a; scripts/backup.sh
# Restore: see docs/operations.md.
set -euo pipefail

DB_URL="${DATABASE_URL:-${POSTGRES_URL:-}}"
ENDPOINT="${R2_ENDPOINT:-${S3_ENDPOINT:-}}"
BUCKET="${R2_BUCKET:-${R2_BUCKET_NAME:-${S3_BUCKET:-}}}"
ACCESS_KEY="${R2_ACCESS_KEY_ID:-${S3_ACCESS_KEY_ID:-}}"
SECRET_KEY="${R2_SECRET_ACCESS_KEY:-${S3_SECRET_ACCESS_KEY:-}}"
REGION="${R2_REGION:-${S3_REGION:-auto}}"
BACKUP_DIR="${BACKUP_DIR:-./backups}"
KEEP_DAYS="${BACKUP_KEEP_DAYS:-14}"
PG_IMAGE="${PG_IMAGE:-postgres:16-alpine}"
RCLONE_IMAGE="${RCLONE_IMAGE:-rclone/rclone:1.68}"

[ -n "$DB_URL" ] || { echo "backup: DATABASE_URL is not set" >&2; exit 1; }
mkdir -p "$BACKUP_DIR/db" "$BACKUP_DIR/files"
BACKUP_DIR="$(cd "$BACKUP_DIR" && pwd)"
NET_ARGS=()
[ -n "${DOCKER_NETWORK:-}" ] && NET_ARGS=(--network "$DOCKER_NETWORK")
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"

# 1. Database: custom-format dump (compressed, restorable with pg_restore). Written to a
#    temp name first so a failed dump never looks like a good backup.
DUMP="$BACKUP_DIR/db/replay-$STAMP.dump"
docker run --rm "${NET_ARGS[@]}" -e DB_URL="$DB_URL" -v "$BACKUP_DIR/db:/out" "$PG_IMAGE" \
  sh -c 'pg_dump --format=custom --no-owner --no-privileges --dbname="$DB_URL" --file=/out/.partial.dump'
mv "$BACKUP_DIR/db/.partial.dump" "$DUMP"
echo "backup: database -> $DUMP ($(du -h "$DUMP" | cut -f1))"

# 2. Recordings: incremental mirror of the bucket (only new/changed objects are copied).
#    Objects deleted from the bucket are kept here, so an accidental delete stays recoverable.
if [ "${BACKUP_SKIP_FILES:-0}" != "1" ]; then
  if [ -z "$ENDPOINT" ] || [ -z "$BUCKET" ] || [ -z "$ACCESS_KEY" ] || [ -z "$SECRET_KEY" ]; then
    echo "backup: bucket settings incomplete (endpoint/bucket/keys); set BACKUP_SKIP_FILES=1 to skip" >&2
    exit 1
  fi
  docker run --rm "${NET_ARGS[@]}" -v "$BACKUP_DIR/files:/data" \
    -e RCLONE_CONFIG_SRC_TYPE=s3 -e RCLONE_CONFIG_SRC_PROVIDER=Other \
    -e RCLONE_CONFIG_SRC_ENDPOINT="$ENDPOINT" -e RCLONE_CONFIG_SRC_REGION="$REGION" \
    -e RCLONE_CONFIG_SRC_ACCESS_KEY_ID="$ACCESS_KEY" -e RCLONE_CONFIG_SRC_SECRET_ACCESS_KEY="$SECRET_KEY" \
    -e RCLONE_CONFIG_SRC_FORCE_PATH_STYLE=true \
    "$RCLONE_IMAGE" copy "src:$BUCKET" /data --transfers 8 --stats-one-line --stats 0
  echo "backup: files -> $BACKUP_DIR/files ($(du -sh "$BACKUP_DIR/files" | cut -f1))"
fi

# 3. Retention for database dumps.
find "$BACKUP_DIR/db" -name 'replay-*.dump' -mtime +"$KEEP_DAYS" -delete
echo "backup: done"
