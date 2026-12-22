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
- Batas percobaan login dan pendaftaran dihitung per IP dari header `cf-connecting-ip`. Pastikan origin hanya bisa diakses lewat Cloudflare (Tunnel atau firewall), supaya header itu tidak bisa dipalsukan.

## 5. Checklist konfigurasi

- Email: isi `RESEND_API_KEY` (atau `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`) dan `MAIL_FROM`. Tanpa email, aktivasi, lupa kata sandi, dan undangan tidak tersedia; admin tetap bisa membuat pengguna dengan kata sandi awal. Domain `MAIL_FROM` perlu SPF/DKIM yang mengizinkan pengirimnya, supaya tidak masuk spam.
- `SHARE_PUBLIC_URL` diisi dengan URL publik (mis. `https://replay.example.com`), supaya tautan di email, link share, dan redirect Google benar.
- Opsional: `APP_NAME` / `APP_ORG` untuk branding, `GOOGLE_CLIENT_ID` + `GOOGLE_CLIENT_SECRET` untuk login Google. Detailnya di [deploy-cloudflare.md](deploy-cloudflare.md#mode-pendaftaran-email-resend-login-google--branding).
- Mode pendaftaran (Pengguna & akses → Pendaftaran): **Private** kalau akun hanya lewat undangan admin, atau **Public** (sebaiknya dengan allowlist domain) kalau siapa pun boleh mendaftar.
- Skema database dibuat atau diperbarui otomatis saat aplikasi start (`CREATE TABLE IF NOT EXISTS`), jadi tidak ada langkah migrasi manual.
