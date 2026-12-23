# Plan: 5 task Replay (Timebox, 2026-12-23)

Urutan pengerjaan mengikuti Timebox. Setiap task berjalan sebagai satu siklus orkestrasi:

1. **Implement**: subagent implementer mengerjakan satu task (backend + UI + unit test).
2. **Verify**: subagent verifier yang baru (tidak melihat cara implementer bekerja) menjalankan `npm run typecheck`, `npm test`, lalu spec Playwright e2e untuk fitur itu terhadap stack lokal. Hasilnya direkam dan diunggah ke Replay, lalu dicek dengan `get_recording` / `get_failure_summary`.
3. **Fix loop**: jika verifier gagal, temuannya dikirim kembali ke implementer, maksimal 2 putaran. Setelah itu berhenti dan lapor.
4. **Commit** per task di `main` (tanpa trailer AI), lalu komentar di task Timebox berisi ringkasan dan link rekaman Replay.

Aturan bersama:
- Logika hanya di `workers/lib/*`. Perubahan skema masuk ke `workers/schema.sql`, `POSTGRES_SCHEMA_SQL` (`server/postgres.ts`), dan file upgrade D1 `workers/migrate-2026-12-23.sql`.
- UI memakai komponen dan token yang sudah ada.

## Fase 0: Infrastruktur e2e (sekali di awal)

Repo belum punya suite Playwright e2e. Mode `npm run dev` adalah mode single-user lama (tanpa share/invite), jadi tes dijalankan ke stack multi-user (`npm run build && npm start`).

- Postgres lokal (sudah jalan di :5432), database `replay_e2e`.
- Penyimpanan S3: MinIO via OrbStack/Docker (OrbStack saat ini mati dan perlu dinyalakan).
- Email: Mailpit via Docker (SMTP :1025, API :8025), supaya tes bisa membaca email undangan.
- `playwright.config.ts` + `e2e/` + `e2e/fixtures.ts`: seed admin, login, dan upload rekaman contoh lewat API `upload/init` + `commit`.
- Script `npm run e2e`, plus `REPLAY_RECORD` sesuai SKILL.md (video 1280x720, trace on, `test.step` per langkah).
- Unggah ke Replay: `agent-kit/skills/replay/scripts/run_playwright_replay.mjs` dengan `REPLAY_URL` + `REPLAY_API_KEY` (diminta lewat kartu secret saat mulai), project `test-replay`.

## Revisi setelah feedback (berlaku, menggantikan rancangan awal)

- **Task 1 — History testing**: komponen **modal Riwayat** reusable (`src/HistoryModal.tsx`): skenario ini dites berapa kali dan kapan saja (status, waktu mulai, durasi, batch; klik → buka run). Endpoint `GET /api/replay/history?projectId&runId` (run se-folder dengan judul sama). Dipasang di halaman detail (Player).
- **Task 2 — Timestamp running**: tampilkan **waktu mulai saja** (tanggal + jam WIB) di header Player dan Library (kartu + list).
- **Task 3 — Grouping run per batch**: kolom `runs.batch_id`/`batch_label`; `collect.py`/MCP `request_upload`/upload init menerima batch. Di Finder (tampilan folder) tambah tab ketiga **Batch** di samping Rekaman | Skema: daftar batch (label, waktu mulai, lulus/gagal/total), expand → skenario yang dites di batch itu.
- **Task 4 — Finder opsi log**: "log" = riwayat. Pakai ulang modal Riwayat dari Task 1: tambahkan opsi **Log** di Finder (baris tab Skema + menu ⋯ kartu/list rekaman) yang membuka modal itu.
- **Task 5 — Invite user belum terdaftar**: sesuai rancangan di bawah.

Pengujian: Playwright e2e ke stack lokal (Node + Postgres + MinIO + Mailpit via OrbStack). Rekaman tes diproses `scripts/collect.py` (mode lokal) lalu diunggah ke Replay lewat MCP `request_upload` → PUT video → `commit_recording`. Commit per task, tanpa push; Timebox tidak diubah.

## Rancangan awal (sebagian diganti revisi di atas)

## Task 1: History testing (riwayat per tes)

Di Player ada panel **Riwayat** yang berisi semua percobaan tes yang sama (judul sama, folder sama): status, waktu mulai, dan durasi. Klik satu baris untuk membuka run itu.

- Backend: `GET /api/replay/history?projectId&runId` → `runHistory()` di `storage.ts`. Isinya run dengan `project_id` dan `title` yang sama, tidak terhapus, diurutkan `started_at desc`, dengan limit 50. Aksesnya mengikuti cek akses run yang sudah ada. Ditambah index `runs(project_id, title, started_at)`.
- UI: panel/tab "Riwayat" di Player, dengan run aktif ditandai dan strip status kecil (lulus/gagal) di atasnya.
- Unit test di `workers_test.ts`: urutan, isolasi antar project, dan akses user lain ditolak.
- E2E: upload 3 attempt dengan judul sama (lulus, gagal, lulus), buka Player, pastikan Riwayat berisi 3 baris dan klik baris pindah ke run itu.

## Task 2: Timestamp running (jam mulai–selesai)

Jam mulai dan selesai dalam WIB plus durasi tampil di header Player dan di Library, tidak hanya "Hari ini".

- Selesai dihitung dari `started_at + duration`, tanpa kolom baru.
- Header Player: `Mulai 08:12:03 · Selesai 08:12:19 WIB · 0:16`.
- List Library: kolom waktu menjadi `Hari ini 08:12–08:12`. Kartu: tanggal relatif + jam.
- Helper format waktu dibuat sekali di `src/` lalu dipakai bersama, plus unit test untuk helper itu.
- E2E: rekaman dengan `startedAt` dan `duration` yang diketahui → cek teks di Library dan header Player.

## Task 3: Grouping run per batch

Run yang diunggah dari satu invocation (satu `run_playwright_replay` / satu job CI) dikelompokkan sebagai satu batch.

- Skema: kolom `runs.batch_id` dan `runs.batch_label` (+ index), juga di `pending_uploads`.
- Upload: `InitUploadInput` dan MCP `request_upload` menerima `batchId` dan `batchLabel` (opsional, sehingga kompatibel ke belakang). `collect.py` membuat satu `batchId` per pemanggilan, dengan label dari `--title`, dan memakai `GITHUB_RUN_ID` jika ada. Template CI diperbarui.
- UI Library: toggle "Kelompokkan per batch". Header grup berisi label, jam, lulus/gagal/total, dan bisa dilipat. Run tanpa batch masuk grup "Tanpa batch".
- Unit test: batch tersimpan, MCP schema, dan upload lama tanpa batchId tetap jalan.
- E2E: upload 2 batch × 2 run → aktifkan grouping → 2 grup dengan hitungan yang benar, lalu lipat/buka grup.

## Task 4: Finder (tampilan folder) + opsi Log

Di tampilan folder, di samping tab **Rekaman | Skema**, ditambah tab **Log**. Tab ini mengumpulkan console log dan network request dari semua rekaman di folder.

- Isinya tabel log: waktu, rekaman, tipe (console/network), level/status, pesan/URL. Filter: Semua / Error saja (console error + HTTP 4xx/5xx) / Console / Network. Search teks juga tersedia.
- Klik satu baris membuka Player di rekaman itu pada detik log tersebut (pola deep-link yang ada di Player).
- Backend: `GET /api/replay/logs?projectId&level` membaca `run.json` per run dari R2. Ini memakai ulang `summarizeRunFailure`. Batasnya N run terbaru, misalnya 50, supaya tetap ringan.
- Jika tombol **Ekspor** di Skema juga diharapkan menyertakan log, itu ditambah sebagai opsi ekspor "Log (CSV)".
- E2E: upload rekaman dengan console error + request 500 → tab Log menampilkan keduanya, filter Error bekerja, dan klik membuka Player.

> Asumsi: "opsi log" = tab Log di tampilan folder. Koreksi jika maksudnya lain.

## Task 5: Invite user belum terdaftar → email registrasi → masuk folder

Kebijakan: pemilik/editor folder boleh mengundang. Undangan ke email yang belum terdaftar ditolak jika mode registrasi private dan email tidak ada di allowlist, kecuali yang mengundang adalah admin.

- `addUserShare` mendapat cabang untuk email yang belum terdaftar:
  1. Buat user `pending` lewat `insertInvitedUser` yang sudah ada.
  2. Insert `user_shares`.
  3. Kirim email undangan yang menyebut nama folder dan nama pengundang (memperluas `sendInviteEmail`).
- Tanpa mailer → 503. Jika pembuatan gagal, tidak ada data setengah jadi.
- `listResourceShares` menampilkan user pending dengan badge "Menunggu registrasi", plus aksi kirim ulang dan batalkan.
- Saat user menerima undangan (password atau Google), share langsung aktif dan folder tampil di sidebar.
- Unit test: email baru (pending + share + email terkirim), mode private tanpa allowlist → ditolak, admin → boleh, kirim ulang, batal, dan accept → akses folder.
- E2E (dengan Mailpit): pemilik membagikan folder ke email baru → ambil link dari Mailpit → registrasi → login sebagai user baru → folder muncul dan rekaman bisa dibuka.

## Keputusan yang perlu dikonfirmasi

1. Nyalakan OrbStack lalu jalankan MinIO + Mailpit di Docker untuk e2e.
2. API key Replay untuk upload rekaman tes, diminta lewat kartu secret.
3. Setelah tiap task lulus verifikasi: commit di `main` + komentar di Timebox. Task di Timebox **tidak** ditandai selesai otomatis kecuali diminta. Tidak ada push.
