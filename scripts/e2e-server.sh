#!/usr/bin/env bash
# Menyiapkan stack e2e yang bersih lalu menjalankan server Node Replay (foreground).
# Dipanggil oleh `webServer` di playwright.config.ts; bisa juga dijalankan manual untuk debug.
#   - MinIO + Mailpit lewat docker-compose.e2e.yml (bucket dikosongkan, inbox Mailpit dihapus)
#   - database Postgres $E2E_DB di-drop & dibuat ulang (skema dibuat server saat boot)
#   - build ulang dist/ kalau belum ada atau ada sumber frontend yang lebih baru
set -euo pipefail
cd "$(dirname "$0")/.."

E2E_PORT="${E2E_PORT:-3100}"
E2E_DB="${E2E_DB:-replay_e2e}"
E2E_PG_ADMIN_URL="${E2E_PG_ADMIN_URL:-postgres://postgres@127.0.0.1:5432/postgres}"
E2E_BUCKET="${E2E_BUCKET:-replay-e2e}"
COMPOSE=(docker compose -f docker-compose.e2e.yml)

echo "[e2e] docker: MinIO (:9100) + Mailpit (SMTP :1025, API :8025)"
"${COMPOSE[@]}" up -d --wait >&2

"${COMPOSE[@]}" exec -T minio sh -c "
  mc alias set e2e http://127.0.0.1:9000 replaye2e replaye2e-secret >/dev/null &&
  mc rb --force e2e/$E2E_BUCKET >/dev/null 2>&1 || true
  mc mb -p e2e/$E2E_BUCKET >/dev/null" >&2
curl -fsS -X DELETE http://127.0.0.1:8025/api/v1/messages >/dev/null

echo "[e2e] postgres: reset database $E2E_DB"
psql "$E2E_PG_ADMIN_URL" -v ON_ERROR_STOP=1 -q \
  -c "DROP DATABASE IF EXISTS \"$E2E_DB\" WITH (FORCE)" \
  -c "CREATE DATABASE \"$E2E_DB\"" >&2

if [[ ! -f dist/index.html || -n "${E2E_BUILD:-}" ]] ||
   [[ -n "$(find src shared index.html login.html share.html unsubscribe.html public agent-kit CHANGELOG.md package.json -newer dist/index.html -type f 2>/dev/null | head -1)" ]]; then
  echo "[e2e] build dist/"
  npm run build >&2
fi

# Basis URL tanpa path, agar bisa ganti host/port; koneksi ke db replay_e2e di server yang sama.
DATABASE_URL="${E2E_DATABASE_URL:-${E2E_PG_ADMIN_URL%/*}/$E2E_DB}"

export DATABASE_URL PORT="$E2E_PORT" HOST=127.0.0.1 \
  SHARE_PUBLIC_URL="http://127.0.0.1:$E2E_PORT" \
  R2_ENDPOINT=http://127.0.0.1:9100 R2_BUCKET="$E2E_BUCKET" R2_REGION=us-east-1 R2_FORCE_PATH_STYLE=true \
  R2_ACCESS_KEY_ID=replaye2e R2_SECRET_ACCESS_KEY=replaye2e-secret \
  TIMEBOX_BASE_URL="http://127.0.0.1:$((E2E_PORT + 1))" TIMEBOX_TOKEN_KEY=ZTJlLW9ubHktdGltZWJveC1rZXktMzItYnl0ZXMhISE= \
  SMTP_HOST=127.0.0.1 SMTP_PORT=1025 SMTP_SECURE=false MAIL_FROM="Replay E2E <replay@e2e.test>" \
  BATCH_EMAIL_QUIET_MS=3000 BATCH_EMAIL_SWEEP_INTERVAL_MS=1000
unset RESEND_API_KEY GOOGLE_CLIENT_ID GOOGLE_CLIENT_SECRET PGHOST PGDATABASE

echo "[e2e] server: http://127.0.0.1:$E2E_PORT"
exec node server/index.ts
