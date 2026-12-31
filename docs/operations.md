# Operasional produksi

Panduan untuk siapa pun yang memegang server Replay (Docker + Postgres + S3/R2) dan akun Cloudflare-nya.

## 1. Backup

Data Replay ada di dua tempat, dan keduanya perlu di-backup:

| Data | Isi | Tempat |
| --- | --- | --- |
| Database Postgres | pengguna, sesi, API key, folder, daftar rekaman, share, allowlist | `DATABASE_URL` |
| Bucket S3/R2 | video, `run.json`, `guide.json`, gambar panduan | `R2_*` / `S3_*` |

`scripts/backup.sh` mem-backup keduanya. Script ini hanya butuh Docker karena `pg_dump` dan `rclone` dijalankan di container sementara. Variabel yang dibaca sama dengan variabel aplikasi:

```sh
set -a; . /etc/replay/replay.env; set +a     # env file yang dipakai container aplikasi
BACKUP_DIR=/var/backups/replay scripts/backup.sh
```

- Database disimpan sebagai `db/replay-<waktu UTC>.dump` (format custom, terkompresi). Dump yang umurnya lebih dari `BACKUP_KEEP_DAYS` hari (bawaan 14) dihapus otomatis.
- File di-*mirror* ke `files/`. Hanya objek baru atau yang berubah yang disalin. Objek yang dihapus dari bucket **tidak** ikut dihapus dari backup.
- Kalau `DATABASE_URL` atau endpoint bucket memakai nama container (mis. `replay-pg`), tambahkan `DOCKER_NETWORK=<nama network>`.
- Versi mayor `PG_IMAGE` (bawaan `postgres:16-alpine`) harus sama dengan atau lebih baru dari versi server Postgres.

Jadwal harian (cron di host), lalu salin `BACKUP_DIR` ke tempat lain (server atau bucket lain). Backup yang disimpan di mesin yang sama tidak membantu kalau mesinnya rusak:

```cron
30 2 * * * cd /opt/replay && set -a && . /etc/replay/replay.env && set +a && BACKUP_DIR=/var/backups/replay scripts/backup.sh >> /var/log/replay-backup.log 2>&1
```

## 2. Restore

Database. Pulihkan ke database **baru** dulu, periksa, baru arahkan aplikasi ke sana:

```sh
createdb replay_restore                       # atau CREATE DATABASE lewat psql
docker run --rm -v /var/backups/replay/db:/in postgres:16-alpine \
  pg_restore --no-owner --dbname="postgres://USER:PASS@HOST:5432/replay_restore" /in/replay-<waktu>.dump
```

File: salin kembali ke bucket dengan rclone (kebalikan arah backup):

```sh
docker run --rm -v /var/backups/replay/files:/data \
  -e RCLONE_CONFIG_DST_TYPE=s3 -e RCLONE_CONFIG_DST_PROVIDER=Other \
  -e RCLONE_CONFIG_DST_ENDPOINT="$R2_ENDPOINT" -e RCLONE_CONFIG_DST_ACCESS_KEY_ID="$R2_ACCESS_KEY_ID" \
  -e RCLONE_CONFIG_DST_SECRET_ACCESS_KEY="$R2_SECRET_ACCESS_KEY" -e RCLONE_CONFIG_DST_FORCE_PATH_STYLE=true \
  rclone/rclone:1.68 copy /data "dst:$R2_BUCKET"
```

Prosedur ini sudah diuji di stack lokal: jumlah baris di database hasil restore sama dengan aslinya. Ulangi uji restore sesekali di server; backup yang belum pernah dicoba restore belum bisa dianggap backup.

## 3. Monitoring

- **`GET /healthz`** membalas `200 {"ok":true}` kalau server hidup dan database bisa diakses, dan `503` kalau database bermasalah. Pasang di layanan uptime (UptimeRobot, Better Stack, Cloudflare Health Checks) dengan interval 1–5 menit dan notifikasi ke tim.
- Log aplikasi keluar ke stdout container (`docker logs`). Saat start, baris `Replay server listening … (bucket=…)` menandakan konfigurasi storage terbaca.
- Pantau sisa disk di host Postgres dan kuota bucket. Video adalah data yang paling besar.

## 4. Cloudflare

- File rekaman (`/replay-files/*`) dikirim dengan `Cache-Control: private, no-cache`, dan respons share memakai `no-store`, sehingga Cloudflare tidak menyimpannya. Sebagai lapisan tambahan, buat **Cache Rule**: *URI Path starts with `/replay-files/`* → **Bypass cache**. Lakukan hal yang sama untuk `/api/`, `/guide/`, dan `/video/`.
- Setelah perubahan header cache, lakukan **Purge Cache** (Custom Purge dengan awalan `https://<domain>/replay-files/`, atau Purge Everything) untuk membuang salinan lama.
- Worker tidak dijalankan untuk halaman dan file statis, jadi header pengaman (CSP, larangan dibuka dalam bingkai, dan lainnya) untuk file itu ada di `public/_headers`. Isinya harus sama dengan `APP_SECURITY_HEADERS` di `workers/app.ts`; `npm test` gagal bila berbeda.
- Batas percobaan login dan pendaftaran dihitung per IP dari header `cf-connecting-ip`. Pastikan origin hanya bisa diakses lewat Cloudflare (Tunnel atau firewall), supaya header itu tidak bisa dipalsukan.
- **D1 (Cloudflare Worker):** sebelum deploy versi yang menerima `guideImages`, jalankan sekali `npx wrangler d1 execute replay-db --remote -c workers/wrangler.app.toml --file=workers/migrate-2026-12-23b.sql` (kolom `pending_uploads.guide_images`). Tanpa itu `upload/init` gagal. Server Node/Postgres menambah kolom ini sendiri saat start.
- **D1 — katalog skenario (Import skenario):** sebelum deploy versi yang membaca katalog, jalankan sekali `npx wrangler d1 execute replay-db --remote -c workers/wrangler.app.toml --file=workers/migrate-2026-12-23c.sql` (tabel `scenario_catalog`, idempoten). Tanpa itu tab Skema (`/api/replay/report`) dan ekspor gagal. Server Node/Postgres membuat tabel ini sendiri saat start.
- **D1 — tanggal "Pertama tercatat" di Skema:** sebelum deploy versi yang menampilkannya, jalankan sekali `npx wrangler d1 execute replay-db --remote -c workers/wrangler.app.toml --file=workers/migrate-2026-12-30.sql` (tabel `scenario_first_seen`, idempoten; tanggal import yang masih diketahui ikut disalin). Tanpa itu tab Skema (`/api/replay/report`), ekspor, Import skenario, dan hapus folder gagal. Server Node/Postgres membuat tabel ini sendiri saat start. Tanggalnya adalah yang paling awal dari import pertama dan rekaman pertama (rekaman di arsip ikut dihitung, yang di Sampah tidak), bukan tanggal tes ditulis di repo. Untuk skenario yang diimpor sebelum upgrade ini, import pertamanya tidak tersimpan, jadi yang dipakai import terakhir sebelum upgrade bila tidak ada rekaman yang lebih awal. Penerima share per rekaman tidak mendapat tanggal ini. Ikut di ekspor CSV dan Excel sebagai kolom terakhir.
- **D1 — diskusi per langkah:** sebelum deploy versi yang menampilkannya, jalankan sekali `npx wrangler d1 execute replay-db --remote -c workers/wrangler.app.toml --file=workers/migrate-2026-12-31-discussion.sql` (tabel `step_comments` dan `step_comment_mentions`, idempoten). Tanpa itu daftar rekaman (`/api/replay/projects`), diskusi, dan `get_recording` gagal. Server Node/Postgres membuat tabel ini sendiri saat start.
- **Diskusi per langkah:** `/api/replay/comments` (GET, POST, DELETE) hanya menerima sesi login, bukan API key; maks 30 balasan/menit per pengguna, 2000 karakter per balasan, dan 500 balasan per rekaman. Semua yang punya akses baca bisa membalas. Balasan, penulis, dan jumlahnya tidak pernah dikirim ke tautan publik. Kolom **Catatan** di daftar rekaman = jumlah catatan + balasan. Balasan ikut saat rekaman dipindah dan terhapus saat rekaman dihapus permanen; bila akun penulis dihapus, balasannya tetap ada tanpa nama.
- **D1 — hapus otomatis:** sebelum deploy versi yang memakainya, jalankan sekali `npx wrangler d1 execute replay-db --remote -c workers/wrangler.app.toml --file=workers/migrate-2026-12-31-retention.sql` (tabel `project_retention` dan `retention_restarts`, idempoten). Tanpa itu daftar rekaman, unggah, pulihkan, pindah, dan hapus folder gagal. Server Node/Postgres membuat tabel ini sendiri saat start.
- **D1 — sambungan Timebox:** sebelum mengisi `TIMEBOX_TOKEN_KEY`, jalankan sekali `npx wrangler d1 execute replay-db --remote -c workers/wrangler.app.toml --file=workers/migrate-2026-12-31-timebox.sql` (tabel `timebox_clients`, `timebox_oauth_states`, dan `timebox_connections`, idempoten). Tanpa itu menghubungkan Timebox gagal; fitur lain tidak terpengaruh. Server Node/Postgres membuat tabel ini sendiri saat start.
- **D1 — proyek default Timebox per folder:** sebelum deploy versi yang memakainya, jalankan sekali `npx wrangler d1 execute replay-db --remote -c workers/wrangler.app.toml --file=workers/migrate-2026-12-31-timebox-folder.sql` (tabel `folder_timebox`, idempoten). Tanpa itu daftar proyek Timebox gagal dimuat. Server Node/Postgres membuat tabel ini sendiri saat start.
- **D1 — Notifikasi email:** sebelum deploy versi yang punya menu Notifikasi email, jalankan sekali `npx wrangler d1 execute replay-db --remote -c workers/wrangler.app.toml --file=workers/migrate-2026-12-31-email.sql` (tabel `folder_notify` dan `notify_*`, idempoten). Tanpa itu `upload/commit` untuk rekaman yang punya `batchId` gagal. Server Node/Postgres membuat tabel ini sendiri saat start.
- **Notifikasi email:** `sweepBatchEmails` ([workers/lib/notify.ts](../workers/lib/notify.ts)) mengirim satu email per penerima untuk tiap batch yang selesai dan punya tes gagal. Batch dianggap selesai bila 10 menit tidak ada rekaman baru (`BATCH_EMAIL_QUIET_MS`) dan tidak ada sesi unggah yang masih berlaku; sesi unggah yang ditinggal menahan email paling lama 30 menit. Dijalankan cron Worker tiap 5 menit (maks 8 email per putaran, sisanya di putaran berikutnya) dan interval di server Node (5 menit, `BATCH_EMAIL_SWEEP_INTERVAL_MS`; maks 50 email). Batch diklaim di database sebelum dikirim, jadi beberapa server boleh berjalan bersamaan. Email yang ditolak server email dicoba lagi setelah 5 dan 30 menit, lalu dilepas (lihat log `sweepBatchEmails`). Bila proses mati tepat saat mengirim, email itu tidak diulang. Batch yang lebih dari 24 jam belum terkirim tidak dikirim lagi. Tautan di email memakai `SHARE_PUBLIC_URL`; bila kosong, email dikirim tanpa tautan apa pun, termasuk tanpa tautan berhenti berlangganan. Tombol berhenti berlangganan bawaan aplikasi email (`List-Unsubscribe`) butuh `https` dan DKIM.
- **Import skenario:** `POST /api/replay/scenarios/import` (sesi atau API key scope `write`, maks 30 import/menit per pengguna) menyimpan daftar semua skenario repo per folder. Folder dicari seperti `upload/init` (pemilik + `projectPath`, dibuat bila belum ada) atau `projectId` milik sendiri — hanya pemilik folder yang bisa mengimpor (admin dan penerima share folder mendapat 403). `replace` dengan daftar kosong ditolak (400) agar daftar tes yang rusak tidak menghapus katalog. Skenario katalog tanpa rekaman tampil di Skema sebagai **Belum dijalankan** (tidak dihitung di tingkat keberhasilan) dan ikut ekspor; hanya pemilik, admin, dan penerima share folder yang melihatnya (share per rekaman tidak). Hapus folder ikut menghapus katalognya.
- **Unggah presigned:** URL PUT presigned (video dan gambar Panduan) menandatangani `Content-Type` (video/webm|video/mp4, image/webp|image/jpeg sesuai ekstensi), dan juga `Content-Length` bila klien mengirim `videoBytes` / `guideImageBytes` saat `upload/init`. Tipe atau ukuran lain ditolak R2/S3 dengan 403. Ukuran yang dikirim juga dicek di awal (gambar ≤ 1 MB; video + semua gambar ≤ 500 MB dan tidak melewati `R2_MAX_BYTES`). Tanpa ukuran, PUT tetap jalan seperti sebelumnya, dan `upload/commit` memeriksa ulang: video yang kosong, lebih dari 500 MB, atau bukan WebM/MP4 (magic bytes) dihapus dan commit gagal (400/413; token tetap berlaku sampai kedaluwarsa, jadi bisa PUT ulang). Pengecualian: pada unggah ulang run yang sama, kalau objek itu masih video aktif run tersebut (PUT baru tidak sampai), objeknya tidak dihapus dan commit gagal dengan pesan "Video baru belum diterima". Gambar Panduan yang tidak valid dihapus dan langkahnya disimpan tanpa gambar.
- **Sesi unggah kedaluwarsa:** `sweepExpiredUploads` menghapus baris `pending_uploads` yang kedaluwarsa lebih dari 5 menit (maks 50 per putaran), beserta objek yang di-PUT ke URL-nya tapi tidak pernah di-commit. Sapuan ini dijalankan cron Worker (`7,37 * * * *` di `workers/wrangler.app.toml`), interval di server Node (30 menit, bisa diubah lewat `UPLOAD_SWEEP_INTERVAL_MS`), dan juga saat `upload/init` (hanya 5 baris per init, dan kegagalannya tidak menggagalkan init). Untuk unggah ulang run yang sudah ada, file yang dipakai run itu (video aktif, gambar yang dirujuk `guide.json`) tidak dihapus; yang dihapus hanya baris sesi dan objek yang tidak dipakai. Bila `guide.json` run itu ada tetapi gagal dibaca, baris dibiarkan untuk sapuan berikutnya. Sapuan juga dilewati selama masih ada sesi lain untuk run yang sama yang masih bisa di-commit.
- **Hapus otomatis:** `sweepRetention` (`workers/lib/retention.ts`) berjalan di cron dan interval yang sama dengan sapuan di atas. (1) Rekaman yang melewati batas umur foldernya (diatur pemilik, bawaannya mati) dipindahkan ke Tempat sampah, maks 25 per putaran. Umur dihitung sejak rekaman diterima Replay dan mulai lagi bila rekaman dipulihkan, dikeluarkan dari arsip, dipindahkan, atau diunggah ulang. Rekaman di Arsip dan rekaman yang sedang diunggah ulang dilewati. (2) Rekaman yang sudah 30 hari di Tempat sampah dihapus permanen, file dan barisnya, maks 50 per putaran. Isi Tempat sampah dari sebelum versi ini mendapat 30 hari penuh sejak sapuan pertama; waktunya disimpan di `app_settings` (`trash_purge_start`), jangan dihapus atau dimundurkan. Selama penghapusan berjalan `deleted_at` baris itu bernilai `1970-01-01T00:00:00.000Z` dan rekamannya tidak bisa dipulihkan lagi. Bila file gagal dihapus, barisnya tetap ada dan dicoba lagi di putaran berikutnya. Log: `sweepRetention: N ke Tempat sampah, N dihapus permanen`.

## 5. Checklist konfigurasi

- Email: isi `RESEND_API_KEY` (atau `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`) dan `MAIL_FROM`. Tanpa email, aktivasi, lupa kata sandi, dan undangan tidak tersedia; admin tetap bisa membuat pengguna dengan kata sandi awal. Domain `MAIL_FROM` perlu SPF/DKIM yang mengizinkan pengirimnya, supaya tidak masuk spam.
- `SHARE_PUBLIC_URL` diisi dengan URL publik (mis. `https://replay.example.com`), supaya tautan di email, link share, dan redirect Google benar.
- Opsional: `APP_NAME` / `APP_ORG` untuk branding, `GOOGLE_CLIENT_ID` + `GOOGLE_CLIENT_SECRET` untuk login Google. Detailnya di [deploy-cloudflare.md](deploy-cloudflare.md#mode-pendaftaran-email-resend-login-google--branding).
- Opsional: **Timebox** (tombol *Buat tugas Timebox* di rekaman gagal). Mati secara bawaan: tanpa `TIMEBOX_TOKEN_KEY`, tombol, menu, bagian di Pengaturan, dan penjelasan di Panduan tidak ditampilkan. Untuk menyalakannya, isi `TIMEBOX_TOKEN_KEY` dengan hasil `openssl rand -base64 32`; di Cloudflare lewat `npx wrangler secret put TIMEBOX_TOKEN_KEY -c workers/wrangler.app.toml`. `SHARE_PUBLIC_URL` wajib terisi URL https, karena alamat kembali dari Timebox (`<SHARE_PUBLIC_URL>/api/replay/timebox/callback`) dibentuk dari situ. Replay mendaftarkan dirinya sendiri ke Timebox saat pertama dipakai. Pengguna juga bisa memakai API key Timebox miliknya sendiri (Pengaturan → Timebox → **Pakai API key**, akses `create` dan `read`); key itu disimpan terenkripsi dengan kunci yang sama dan dipakai lewat REST API Timebox, bukan MCP. Simpan kuncinya: bila diganti, semua pengguna harus menghubungkan Timebox lagi. `TIMEBOX_BASE_URL` hanya untuk pengujian (bawaan `https://api.timebox.id`).
- Mode pendaftaran (Pengguna & akses → Pendaftaran): **Private** kalau akun hanya lewat undangan admin, atau **Public** (sebaiknya dengan allowlist domain) kalau siapa pun boleh mendaftar.
- Skema database dibuat atau diperbarui otomatis saat aplikasi start (`CREATE TABLE IF NOT EXISTS`), jadi tidak ada langkah migrasi manual.

## 6. E2E lokal

Tes Playwright di `e2e/` berjalan ke stack multi-user (server Node, bukan `npm run dev`). Prasyarat: Docker (OrbStack) menyala, Postgres lokal di `:5432` bisa diakses user `postgres` tanpa sandi, `psql` ada di PATH, dan browser sudah terpasang (`npx playwright install chromium`, sekali saja).

```sh
npm run e2e                                  # semua spec; stack dibuat otomatis
npx playwright test e2e/smoke.spec.ts        # satu spec
REPLAY_RECORD=1 npm run e2e                  # rekam video 1280x720 + trace (konvensi SKILL.md)
npm run e2e:down                             # matikan container MinIO + Mailpit
```

Setiap run, `webServer` di `playwright.config.ts` menjalankan `scripts/e2e-server.sh`. Script itu menyalakan `docker-compose.e2e.yml`, mengosongkan bucket dan inbox, men-drop lalu membuat ulang database `replay_e2e`, menjalankan build jika `dist/` belum ada atau sudah usang (paksa dengan `E2E_BUILD=1`), lalu menyalakan server. Setelah itu `e2e/global-setup.ts` mendaftarkan admin lewat `/api/auth/register`; karena ia pengguna pertama, akunnya otomatis menjadi admin.

| Layanan | Alamat |
| --- | --- |
| Server Replay | `http://127.0.0.1:3100` (`E2E_PORT`) |
| Postgres | `postgres://postgres@127.0.0.1:5432/replay_e2e` (`E2E_PG_ADMIN_URL`, `E2E_DB`) |
| MinIO (S3) | API `127.0.0.1:9100`, console `127.0.0.1:9101`, bucket `replay-e2e`, kredensial `replaye2e` / `replaye2e-secret` |
| Mailpit | SMTP `127.0.0.1:1025`, UI/API `http://127.0.0.1:8025` |
| Timebox tiruan | `http://127.0.0.1:3101` (`E2E_PORT` + 1), dinyalakan oleh `e2e/timebox.spec.ts` |
| Admin seed | `admin@e2e.test` / `e2e-Admin-pass-123` |

Helper ada di `e2e/fixtures.ts`: `login(page, email, pw)`, `apiSession()`, `adminApi()` (sesi admin bersama per worker; batas login 10/menit/IP berlaku untuk seluruh suite), `createApiKey()`, `uploadRecording({ projectName, title, status, startedAt, duration, events, batchId, videoPath, guide })` (lewat `upload/init` → PUT video + gambar Panduan ke `guideUploadUrls` → `upload/commit` yang asli), dan `mailpit.latestEmailTo(addr)` / `mailpit.firstLink(msg)`.

Report JSON ditulis ke `test-results/report.json`, di folder yang sama dengan video dan trace, sehingga bisa langsung diproses (`REPLAY_URL`/`REPLAY_API_KEY` kosong → disimpan lokal di `recordings/`):

```sh
REPLAY_RECORD=1 npm run e2e
python3 scripts/collect.py test-results/report.json "$PWD" "E2E lokal"
```

`collect.py` hanya membaca video/trace yang berada di bawah folder `report.json`. Jika report ditaruh di tempat lain, arahkan `E2E_OUTPUT_DIR` ke subfolder dari tempat itu.

## 7. Merilis versi

Nomor versi ada di `package.json` dan tampil di sidebar. Isi halaman Changelog diambil dari `CHANGELOG.md`.

1. Pilih nomornya: fitur baru menaikkan angka tengah (1.9.0 → 1.10.0), perbaikan menaikkan angka terakhir (1.9.0 → 1.9.1), dan perubahan yang butuh tindakan pengguna menaikkan angka pertama.
2. Tulis bagian baru di atas `CHANGELOG.md`: `## 1.10.0 (2026-12-31): Judul`, lalu poin-poinnya. Bila kit berubah, tambahkan baris ``Kit `<versi>` `` dengan nilai dari `shared/kitVersion.ts`.
3. Naikkan nomornya, commit, lalu beri tag di commit itu:

```sh
npm version 1.10.0 --no-git-tag-version
git commit -am "release: 1.10.0"
git tag -a v1.10.0 -m "Replay 1.10.0"
git push origin main v1.10.0
```

`npm test` gagal bila nomor di `package.json`, `package-lock.json`, dan bagian teratas `CHANGELOG.md` berbeda.
