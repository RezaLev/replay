# Panduan Deploy Gratis ke Cloudflare (Workers + D1 + R2)

Panduan ini menjelaskan cara men-deploy **Replay** secara penuh (aplikasi web, API, auth, MCP, upload video, dan halaman share publik) di ekosistem Cloudflare tanpa VPS dan tanpa biaya bulanan selama pemakaian berada dalam kuota Free Tier.

## Arsitektur produksi

```
Browser / AI Agent ──▶ replay-app.<subdomain>.workers.dev
                         ├─ Static Assets (dist/: app, login, /agent-setup.txt)
                         ├─ Cloudflare D1 (replay-db: users, api_keys, projects, runs, shares)
                         ├─ /mcp & /api/* (API key rk_… / session cookie)
                         └─ R2 Presigned PUT URL ──▶ Agent PUT video langsung ke R2 (0 byte lewat Worker)

Pengguna publik    ──▶ replay-share.<subdomain>.workers.dev
                         ├─ /s/<token>, /api/shared/<token>, /video/<token>
                         └─ D1 + R2 yang sama (hanya rekaman publik, token 256-bit, data sensitif disaring)
```

---

## Prasyarat

- Node.js 22+ (disarankan Node 24) dan npm.
- Akun Cloudflare (Gratis).
- Kartu kredit/debit atau PayPal untuk verifikasi aktivasi R2 sekali di Dashboard Cloudflare (tagihan tetap **$0/bulan** selama di dalam kuota gratis).

---

## Langkah 1 — Login Wrangler & Aktifkan R2

1. Clone repo dan install dependency:
   ```sh
   git clone https://github.com/RezaLev/replay.git
   cd replay
   npm install
   ```
2. Login ke Cloudflare lewat Wrangler:
   ```sh
   npx wrangler login
   ```
3. Buka **Cloudflare Dashboard → R2 Object Storage**, lalu selesaikan **Activate R2** (paket `$0 / month`).

---

## Langkah 2 — Buat Database D1, Bucket R2, & Token S3 R2

1. Buat database D1:
   ```sh
   npx wrangler d1 create replay-db
   ```
   Salin nilai `database_id` yang tampil di terminal.
2. Buat bucket R2:
   ```sh
   npx wrangler r2 bucket create replay-recordings
   ```
3. Buat **Account R2 API Token** untuk fitur Presigned PUT URL:
   - Buka **Cloudflare Dashboard → R2 Object Storage → Manage API Tokens → Create Account API Token**.
   - Pilih permission **Object Read & Write**.
   - Pilih **Apply to specific buckets only → `replay-recordings`** (least privilege).
   - Simpan `Access Key ID` dan `Secret Access Key` yang tampil (ditampilkan sekali saja).

---

## Langkah 3 — Sesuaikan Konfigurasi Wrangler

1. Buka [workers/wrangler.app.toml](../workers/wrangler.app.toml) dan isi:
   - `database_id` sesuai hasil Langkah 2.
   - `SHARE_PUBLIC_URL` dengan URL publik aplikasi (mis. `https://replay-app.<subdomain-workers-anda>.workers.dev` atau custom domain Anda). `replay-app` melayani halaman share (`/s/…`) sendiri, dan URL ini juga dipakai untuk link aktivasi/reset password di email.
   - `R2_ACCOUNT_ID` (Account ID 32 karakter Cloudflare Anda) dan `R2_BUCKET_NAME = "replay-recordings"`.
2. Buka [workers/wrangler.share.toml](../workers/wrangler.share.toml) dan isi `database_id` yang sama.

> **Catatan keamanan:** Jangan pernah menulis `R2_ACCESS_KEY_ID` atau `R2_SECRET_ACCESS_KEY` ke file `.toml` atau commit ke Git. Keduanya dimasukkan lewat `wrangler secret put` pada Langkah 5.

---

## Langkah 4 — Build SPA & Terapkan Skema / Migrasi D1 + R2

1. Build bundle produksi:
   ```sh
   npm run build
   ```
2. Terapkan skema tabel ke D1 remote:
   ```sh
   npx wrangler d1 execute replay-db --remote -c workers/wrangler.app.toml --file=workers/schema.sql
   ```
   - **Upgrade database lama (sebelum multi-user):** jika D1 dibuat dengan skema lama (tabel `users` belum punya kolom `role`), jalankan migrasi ini **sebelum** `schema.sql`. User paling lama otomatis jadi admin dan pemilik semua project:
     ```sh
     npx wrangler d1 execute replay-db --remote -c workers/wrangler.app.toml --file=workers/migrate-multiuser.sql
     npx wrangler d1 execute replay-db --remote -c workers/wrangler.app.toml --file=workers/schema.sql
     ```
     Gejala kalau terlewat: `/api/auth/status` membalas error 1101 atau 500.
   - **Upgrade database yang sudah berjalan:** jalankan file `workers/migrate-*.sql` yang belum pernah diterapkan, masing-masing sekali (mis. `workers/migrate-2026-12-23b.sql` menambah `pending_uploads.guide_images` untuk unggah gambar Panduan lewat `guideImages`), `workers/migrate-2026-12-23c.sql` membuat tabel `scenario_catalog` untuk Import skenario, dan `workers/migrate-2026-12-30.sql` membuat tabel `scenario_first_seen` untuk tanggal "Pertama tercatat" di Skema. Galat "duplicate column" berarti sudah pernah diterapkan.
3. **(Opsional, jika sudah punya data lokal di `recordings/` & `data/auth.json`):**
   - Jika akun lokal lama masih memakai PBKDF2 210k iterasi, login ulang sekali di dev server lokal (`npm run dev`) agar hash otomatis diperbarui ke `100000` iterasi (batas Web Crypto Cloudflare Workers).
   - Jalankan preview migrasi lalu unggah objek ke R2 dan generate `workers/seed.sql`:
     ```sh
     npm run migrate:r2 -- --dry-run
     R2_ACCOUNT_ID="<account_id>" \
     R2_BUCKET_NAME="replay-recordings" \
     R2_ACCESS_KEY_ID="<r2_access_key_id>" \
     R2_SECRET_ACCESS_KEY="<r2_secret_access_key>" \
     npm run migrate:r2
     npx wrangler d1 execute replay-db --remote -c workers/wrangler.app.toml --file=workers/seed.sql
     ```
   - Jika mulai dari kosong (tanpa data lokal), lewati sub-langkah ini dan langsung buat akun admin pertama melalui halaman `/login.html` setelah Worker ter-deploy.

---

## Langkah 5 — Deploy Worker & Pasang Secret R2

1. Deploy Worker share publik dan aplikasi utama:
   ```sh
   npx wrangler deploy -c workers/wrangler.share.toml
   npx wrangler deploy -c workers/wrangler.app.toml
   ```
2. Pasang secret S3 R2 di `replay-app` (agar `request_upload` dan `/api/replay/upload/init` menerbitkan R2 Presigned PUT URL langsung ke R2):
   ```sh
   npx wrangler secret put R2_ACCESS_KEY_ID -c workers/wrangler.app.toml
   npx wrangler secret put R2_SECRET_ACCESS_KEY -c workers/wrangler.app.toml
   ```
3. Cron trigger: `workers/wrangler.app.toml` punya `[triggers] crons = ["*/5 * * * *", "7,37 * * * *"]`, yang memanggil handler `scheduled` di `workers/app.ts`. Jadwal tiap 5 menit mengirim notifikasi email untuk batch yang punya tes gagal (`sweepBatchEmails`). Jadwal menit ke-7 dan ke-37 menyapu sesi unggah yang kedaluwarsa (`pending_uploads`) beserta objek presigned yang tidak pernah di-commit, lalu menjalankan hapus otomatis rekaman lama (`sweepRetention`, lihat [operations.md](operations.md#4-cloudflare)). Keduanya dipisah karena paket gratis hanya mengizinkan 50 query D1 per jalan; paket itu juga membatasi 5 cron trigger per akun. `wrangler deploy` memasang cron dari file itu, jadi tidak ada langkah manual; cek di **Worker → Settings → Triggers → Cron Triggers**. Untuk mencobanya lokal: `npx wrangler dev -c workers/wrangler.app.toml --test-scheduled`, lalu buka `curl "http://localhost:8787/__scheduled?cron=*/5+*+*+*+*"`. Server Node menjalankan sapuan yang sama dengan interval sendiri.
4. Pastikan `SHARE_PUBLIC_URL` di [workers/wrangler.app.toml](../workers/wrangler.app.toml) sama dengan URL `replay-app`. Worker `replay-share` terpisah bersifat opsional: hanya perlu kalau link share lama yang memakai domainnya masih harus jalan.

---

## Deploy otomatis dari GitHub (Workers Builds)

Kedua Worker bisa disambungkan ke repo GitHub lewat **Worker → Settings → Builds → Git repository**, dengan branch produksi `main`. Setiap push ke `main` lalu membangun dan men-deploy ulang Worker:

| Worker | Build command | Deploy command |
|---|---|---|
| `replay-app` | `npm run build` | `npx wrangler deploy -c workers/wrangler.app.toml` |
| `replay-share` | `npm run build` | `npx wrangler deploy -c workers/wrangler.share.toml` |

Workers Builds **tidak** menjalankan migrasi D1. Kalau skema berubah, terapkan `schema.sql` (atau file migrasi) secara manual sebelum atau sesudah push.

---

## Mode pendaftaran, email (Resend), login Google & branding

Semua opsional. Tanpa konfigurasi ini aplikasi tetap jalan: login email + kata sandi, admin menambah pengguna dengan kata sandi awal.

| Variabel | Jenis | Fungsi |
| --- | --- | --- |
| `APP_NAME` | var | Nama aplikasi di UI, judul tab, dan email (default `Replay`). |
| `APP_ORG` | var | Nama organisasi di footer halaman login (kosong = tidak ditampilkan). |
| `RESEND_API_KEY` | **secret** | API key [Resend](https://resend.com) untuk email aktivasi, reset kata sandi, dan undangan. |
| `MAIL_FROM` | var | Pengirim, mis. `Replay <noreply@domain-anda.com>`. Domainnya harus terverifikasi di Resend. Default `onboarding@resend.dev` (hanya bisa mengirim ke email pemilik akun Resend). |
| `GOOGLE_CLIENT_ID` | var | OAuth Client ID (Web application) dari Google Cloud Console. |
| `GOOGLE_CLIENT_SECRET` | **secret** | Pasangan Client ID di atas. Tombol "Masuk dengan Google" muncul kalau keduanya terisi. |
| `TIMEBOX_TOKEN_KEY` | **secret** | Kunci enkripsi token Timebox, 32 byte acak (`openssl rand -base64 32`). Tanpa ini, rekaman gagal hanya punya tombol salin untuk Timebox. Jalankan dulu migrasinya, lihat [operations.md](operations.md) bagian 4. |

Var ditulis di `[vars]` [workers/wrangler.app.toml](../workers/wrangler.app.toml) (deploy menimpa var yang diisi lewat dashboard). Secret dipasang sekali dan tidak tersentuh deploy:

```sh
npx wrangler secret put RESEND_API_KEY -c workers/wrangler.app.toml
npx wrangler secret put GOOGLE_CLIENT_SECRET -c workers/wrangler.app.toml
```

**Resend:** tambahkan domain di Resend → Domains, lalu salin record DNS (MX + TXT SPF untuk subdomain `send`, TXT DKIM `resend._domainkey`) ke DNS Cloudflare sebagai DNS only. Tunggu status *Verified*.

**Google:** di Google Cloud Console → APIs & Services, buat OAuth consent screen (External, scope `openid` + `email`), lalu Credentials → Create OAuth client ID → Web application:
- Authorized JavaScript origins: `https://<domain-anda>`
- Authorized redirect URIs: `https://<domain-anda>/api/auth/google/callback`

Redirect URI dibentuk dari `SHARE_PUBLIC_URL`, jadi keduanya harus memakai domain yang sama.

**Mode pendaftaran** diatur admin di *Pengguna & akses*:
- **Public:** halaman login menampilkan "Daftar" dan login Google bisa membuat akun baru. Kalau allowlist berisi entri, hanya email/domain yang cocok yang boleh mendaftar.
- **Private:** tidak ada pendaftaran mandiri. Admin mengundang lewat email (pengguna menentukan kata sandi sendiri dari link, berlaku 7 hari) atau membuat akun dengan kata sandi awal. Login Google hanya untuk akun yang sudah ada atau sudah diundang.

Pengguna pertama yang mendaftar di instance baru otomatis menjadi admin.

---

## Tips Agar Tetap di Batas Gratis ($0/bulan)

Cloudflare tidak memiliki *hard-stop billing* otomatis dari sisi dashboard, sehingga kombinasi pembatasan di aplikasi + aturan bucket sangat penting:

| Komponen | Kuota Gratis | Pengaman yang Disarankan |
|---|---|---|
| **Cloudflare R2** | 10 GB/bln, 1 jt Class A, 10 jt Class B, egress **$0** | Hard cap built-in `9.5 GB` di Worker + Budget Alert `$0.01` + Hapus otomatis per folder |
| **Cloudflare D1** | 500 MB storage, 5 jt read/hari, 100 rb write/hari | Hanya metadata & index disimpan di D1; JSON event besar disimpan di R2 |
| **Cloudflare Workers** | 100 rb request/hari (Free plan) | Video dikirim langsung ke R2 via Presigned PUT URL (tidak membebani Worker) |

### 1. Gunakan Hard Cap Aplikasi Built-in (`9.5 GB`)
Di [workers/lib/storage.ts](../workers/lib/storage.ts), `initUpload` otomatis memeriksa total ukuran video dan gambar Panduan di D1. Jika sudah mencapai **`9.5 GB`** (atau nilai custom pada var `R2_MAX_BYTES`), server menolak upload baru dengan `HTTP 507`. Tiap rekaman juga dibatasi maksimal **`500 MB`** (video + gambar Panduan) dan 1 MB per gambar. Batas ini juga berlaku untuk PUT presigned: bila klien mengirim `videoBytes`, ukurannya dicek saat init dan dikunci di URL (`Content-Length` ikut ditandatangani). Tanpa `videoBytes`, ukurannya dicek ulang saat commit. Objek dari sesi yang tidak pernah di-commit dihapus oleh cron (lihat Langkah 5).

### 2. Pasang Budget Alert `$0.01`
Di **Cloudflare Dashboard → R2 Object Storage → Overview**, klik **Add Budget Alert**, isi threshold **`0.01` USD** dengan email Anda. Anda akan langsung menerima email peringatan sebelum tagihan membesar.

### 3. Nyalakan Hapus Otomatis per Folder (Bukan Lifecycle Rule R2)
Agar storage R2 tidak terus menumpuk dari CI/agent harian, pemilik folder memilih batas umur di Replay: menu ⋯ folder → **Hapus otomatis** (30, 60, 90, 180, atau 365 hari; bawaannya mati). Rekaman yang melewati batas dipindahkan ke Tempat sampah, lalu file dan datanya dihapus bersama 30 hari kemudian. Rekaman di Arsip tidak ikut. Detailnya di [operations.md](operations.md#4-cloudflare).

**Jangan** memasang lifecycle rule R2 yang menghapus objek di `recordings/`. Aturan itu hanya menghapus file: rekamannya tetap tampil di Replay tetapi videonya tidak bisa diputar, dan ukurannya tetap dihitung di batas `9.5 GB`. Aturan itu juga menghapus file rekaman di Arsip. Versi lama panduan ini menyarankannya, jadi periksa dan hapus bila pernah dipasang:
```sh
npx wrangler r2 bucket lifecycle list replay-recordings
npx wrangler r2 bucket lifecycle remove replay-recordings --name expire-recordings-90d   # sesuaikan dengan nama di daftar
```
Rekaman yang filenya sudah terlanjur terhapus tidak bisa dikembalikan; hapus dari Replay seperti biasa. Pastikan juga aturan **Default Multipart Abort Rule** aktif untuk membersihkan sisa upload multipart yang gagal setelah beberapa hari.

### 4. Hemat Ukuran Rekaman Playwright & Hindari Loop Upload
- Rekam video dengan viewport standar secukupnya (mis. 1280×720) dan hanya jalankan saat verifikasi E2E yang perlu bukti visual, bukan di setiap unit test.
- Saat menjalankan `scripts/collect.py` secara remote (`REPLAY_URL` + `REPLAY_API_KEY`), pastikan scope API key dibatasi ke `write` saja (atau `read,write`) jika agent tidak perlu membuat link publik.
- Hapus folder uji coba / rekaman tidak terpakai lewat UI atau MCP `manage_folder` / `manage_recording`. `manage_recording` dengan `action: "delete"` hanya memindahkan rekaman ke Tempat sampah; ruang R2 baru kosong setelah **Hapus permanen** atau **Hapus semua** di halaman Tempat sampah.

### 5. Opsi Lapisan Proteksi Tambahan (Cloudflare Access)
Untuk tim internal, Anda bisa menambahkan **Cloudflare Zero Trust / Access** gratis hingga **50 user** di depan domain `replay-app` (biarkan `replay-share` tanpa Access agar tautan `/s/<token>` tetap bisa dibuka publik).
