# Rencana: Auth, Agent Access (MCP/API Key), UI/UX Profesional, dan Full Hosting

Status: **Fase 1–3 selesai di lokal** (auth+API key `4463023`, MCP `/mcp`
`810a389`, UI/UX tokens+dashboard). Berikutnya Fase 4 hosting.
Tanggal: 2026-12-17

## Tujuan

Mengubah Replay dari alat lokal menjadi produk yang bisa di-hosting penuh:
login pengguna, akses agent via MCP/API key, dan infrastruktur gratis
di Cloudflare (Workers + R2 + D1).

## Keputusan arsitektur

| Komponen | Pilihan | Alasan |
|---|---|---|
| Compute/API | Cloudflare Workers (`replay-app` + `replay-share`) | Free 100k req/hari, nol cold start, sudah ada akun |
| Storage file/video | Cloudflare R2 (10 GB free, egress gratis) | Video webm besar; R2 tidak menagih bandwidth |
| Database | Cloudflare D1 (SQLite, 500 MB free) | Index metadata; cukup untuk skala personal |
| Auth manusia | **Login in-app** (email/password → session cookie) | User minta halaman login; porting ke D1 mulus. Cloudflare Access tetap opsional di depan `replay-app` nanti |
| Auth agent | API key `rk_…` (sha256 di DB, scopes) + endpoint MCP | Standar untuk agent akses |
| SPA | Workers Static Assets menyajikan `dist/` | Frontend tidak berubah (semua fetch relative) |

Catatan: DB untuk metadata auth/key adalah D1 di produksi; di lokal fase
pengembangan disimpan di file JSON (`data/`) lewat storage adapter yang
sama bentuknya, sehingga kode API tidak berubah saat migrasi.

## Fase 1 — Auth & API Key (full-stack, jalan lokal & hosted)

### 1.1 Model data
- `users`: id, email, passwordHash (PBKDF2-SHA256 via WebCrypto), createdAt
- `sessions`: tokenHash, userId, expiresAt — cookie `replay_session`
  httpOnly, SameSite=Lax, Secure saat HTTPS
- `api_keys`: id, userId, name, prefix (`rk_abc…` untuk identifikasi),
  keyHash (sha256), scopes (`read`, `write`, `share`), lastUsedAt,
  revokedAt, createdAt
- Penyimpanan: `data/auth.json` lokal → migrasi ke tabel D1 saat hosting.

### 1.2 Endpoint auth (serve di server yang sama dengan API replay)
- `POST /api/auth/register` — hanya saat belum ada user (bootstrap);
  setelah itu 403
- `POST /api/auth/login` — set cookie session
- `POST /api/auth/logout`
- `GET /api/auth/me` — user aktif atau 401
- API key: `POST/GET/DELETE /api/auth/keys` (list/create/revoke;
  plaintext key hanya tampil sekali saat create)
- Middleware: endpoint `/api/replay/*` dan `/api/auth/*` (selain login/
  register/me) wajib session ATAU `Authorization: Bearer rk_…` valid.
  Scope `read` untuk GET, `write` untuk aksi manage, `share` untuk
  share-public/rotate.
- CSRF: cookie SameSite=Lax + header `X-Requested-With` cek sederhana
  untuk endpoint mutasi.

### 1.3 Halaman login & registrasi
- Route `/login` di SPA (hash/router sederhana — saat ini SPA tanpa
  router; tambah state `view`/`hash` mini-router atau halaman terpisah
  `login.html` sebagai entry Vite ketiga).
- Desain: kartu terpusat, brand Replay, email+password, error inline,
  redirect ke library setelah login. Demo recording tetap bisa dibuka
  tanpa login (read-only publik).
- Jika `users` kosong → form jadi "Buat akun admin pertama".

### 1.4 UI manajemen API key
- Halaman/section **Pengaturan** di sidebar library:
  - Daftar key: nama, prefix, scopes, last used, status
  - Buat key: input nama + centang scopes → tampil sekali dengan tombol
    salin
  - Cabut key
- Dokumentasi singkat cara pakai: `Authorization: Bearer rk_…` untuk
  REST, dan untuk MCP (bagian 2).

## Fase 2 — Agent access: MCP server

### 2.1 Endpoint MCP
- `POST /mcp` (streamable HTTP, JSON-RPC) di server yang sama.
- Auth: `Authorization: Bearer rk_…` dengan scope minimal `read`
  (untuk tool tulis butuh `write`/`share`).
- Tool yang diekspos (v1):
  - `list_projects` — daftar proyek + jumlah rekaman
  - `list_recordings` — filter project/status/tanggal
  - `get_recording` — metadata + events (sudah lewat `redact()`)
  - `get_share_link` — buat/tampilkan tautan publik (scope `share`)
  - `add_annotation` — catatan per langkah (scope `write`)
- Implementasi: handler JSON-RPC manual (~150 baris, tanpa dependency
  SDK) di `scripts/mcp-server.mjs` untuk lokal; nanti diport ke Worker
  route `/mcp`. Atau library `@modelcontextprotocol/sdk` — diputuskan
  saat implementasi; manual lebih ringan untuk 5 tool.

### 2.2 Integrasi agent
- Dokumentasikan cara menambah MCP server di client (mis.
  `{"mcpServers":{"replay":{"url":"https://replay-app.workers.dev/mcp","headers":{"Authorization":"Bearer rk_…"}}}}`).
- Skill/plugin opsional: `.devin/skills/` atau docs cara agent memakai
  tool-nya untuk review rekaman.

## Fase 3 — UI/UX profesional

### 3.1 Design tokens
- Konsolidasikan warna/spacing/radius ke CSS variables di `:root`
  (saat ini hex tersebar); dipakai kedua entry (library & share).
- Skala tipografi konsisten; pertahankan Inter.

### 3.2 Struktur aplikasi
- **Login page** (Fase 1.3).
- **Settings page** — API keys (Fase 1.4), info versi, status server.
- **Dashboard ringkas** di atas grid rekaman: total rekaman, pass rate,
  jumlah shared, ukuran storage — dari field `eventCount`/`noteCount`/
  `shareVisibility` yang sudah ada.
- Empty/loading/error states seragam (skeleton sudah ada).

### 3.3 Polish
- Transisi & focus state konsisten (sebagian sudah).
- Dark mode: opsional — evaluasi setelah tokens ada; jangan blokir.
- Responsif mobile sudah ada; rapikan filter pills & toolbar di ≤600px.

## Fase 4 — Full hosting (eksekusi setelah Fase 1–3 stabil)

1. **Skema D1** — `users`, `sessions`, `api_keys`, `projects`, `runs`,
   `shares` (tokenHash sha256 — kompatibel dengan data lama), `trash`.
   Events JSON tetap di R2 (limit row D1 2 MB).
2. **Worker `replay-app`** — port endpoint `/api/replay/*` (termasuk
   `/api/replay/projects/action` & `empty-trash`), `/api/auth/*` (termasuk
   `/api/auth/password`), `/mcp` dari `vite.config.ts` & `scripts/*.ts`;
   static assets `dist/`; auth session+key.
3. **Worker `replay-share`** — port `lookup()`/`redact()`/rate limit
   `share-server.ts` ke `/s/`, `/api/shared/`, `/video/` (publik,
   tanpa auth — token 256-bit tetap satu-satunya kunci).
4. **Migrasi data** — `scripts/migrate-to-r2.ts`: upload `recordings/`
   → R2 (layout `recordings/<project>/<run>/…`) + isi index D1 +
   `data/auth.json` → tabel auth.
5. **Deploy SPA** — `dist/` via Workers Static Assets dengan SPA fallback
   ke `index.html` untuk route `/`, `/archive`, `/trash`, `/settings`,
   `/demo`, `/folders/*`, `/recordings/*` (tetap melayani `/login.html`
   dan mengecualikan `/api/*`, `/mcp`, `/replay-files/*`).
6. **Opsional** — Cloudflare Access di depan `replay-app` sebagai lapis
   kedua (gratis ≤50 user).
7. **`collect.py` & MCP upload** — upload lewat API Key `rk_…` (scope
   `write`) via `POST /api/replay/upload/init` / MCP `request_upload`:
   Worker menerbitkan **R2 Presigned PUT URL** sekali pakai (10 menit, 1
   objek saja — tanpa membocorkan `R2_ACCESS_KEY_ID`/`SECRET` permanen dan
   **nol bandwidth video melewati Worker**), lalu agent `PUT` video langsung
   ke R2 dan panggil `commit` (`POST /api/replay/upload/commit` / MCP
   `commit_recording`) untuk menulis `run.json` ke R2 + index D1. Mode lokal
   tetap berjalan jika `REPLAY_URL`/`REPLAY_API_KEY` tidak diset.
8. **Cleanup** — nonaktifkan launchd share-server + tunnel setelah
   verifikasi e2e; update README (mode hosted vs lokal).

## Batasan & risiko

- **R2 free 10 GB** — video webm bisa cepat penuh; R2 tetap murah
  ($0.015/GB/bln) sebagai fallback.
- **Auth tulisan sendiri** — PBKDF2 + cookie httpOnly + SameSite=Lax
  cukup untuk skala personal; bukan pengganti audit keamanan formal.
- **MCP tanpa SDK** — JSON-RPC manual harus disiplin versi protocol
  (`2025-06-18`/`2025-03-26`); batasi ke method `initialize`,
  `tools/list`, `tools/call`, `ping`.
- **Dual-mode complexity** — menjaga mode lokal (file) dan hosted
  (D1+R2) tetap jalan butuh storage adapter yang bersih; jangan biarkan
  dua implementasi menyimpang.
- **Data lama** — `tokenHash` share lama tetap valid setelah migrasi
  karena formatnya sama (sha256 hex).

## Urutan eksekusi yang diusulkan

1. Fase 1 (auth + API key) — fondasi untuk semua akses
2. Fase 2 (MCP) — nilai agent langsung terasa
3. Fase 3 (UI/UX) — login page, settings, dashboard, tokens
4. Fase 4 (hosting) — migrasi infrastruktur
