---
name: replay
description: Rekam, unggah, cari, dan analisa rekaman pengujian Playwright (video, timeline langkah, network request, console log) di server Replay melalui MCP atau helper script.
---

# Replay — Skill Pengujian & Debugging

Gunakan skill ini saat pengguna meminta menjalankan pengujian Playwright untuk direkam ke Replay, mengunggah hasil tes UI, atau menganalisa kegagalan pengujian dari Replay.

## 1. Menjalankan Playwright & mengunggah otomatis

Gunakan wrapper Node di sebelah skill ini (membutuhkan `REPLAY_URL` dan `REPLAY_API_KEY` di environment untuk unggah ke server remote/hosted):

```sh
node "<skill-dir>/scripts/run_playwright_replay.mjs" --title "Hasil pengujian pembayaran" -- tests/checkout.spec.ts --project=chromium
```

Opsi tambahan sebelum pemisah `--`:
- `--project-root /abs/path/ke/repo`: tentukan folder root proyek (wajib jika perintah dijalankan dari subdirektori/direktori sementara agar folder di Replay tidak tercecer).
- `--runner "pnpm exec playwright"`: ganti command Playwright bila memakai `pnpm`, `yarn`, atau path binary tertentu.

Wrapper ini menyetel `REPLAY_RECORD=1` dan `--trace=on`, sehingga disarankan `playwright.config.*` proyek mengaktifkan perekaman saat `REPLAY_RECORD` diset:

```ts
expect: { timeout: 10_000 },
use: {
  actionTimeout: 10_000,      // klik/isi gagal setelah 10 detik
  navigationTimeout: 20_000,
  viewport: { width: 1280, height: 720 },
  // ukuran video = viewport; tanpa ini Playwright mengecilkan video agar muat 800x800 (blur)
  video: process.env.REPLAY_RECORD
    ? { mode: 'on', size: { width: 1280, height: 720 } }
    : 'retain-on-failure',
  trace: process.env.REPLAY_RECORD ? 'on' : 'on-first-retry',
}
```

Tanpa `actionTimeout`, klik/isi ke elemen yang tidak muncul menunggu sampai seluruh `timeout` tes habis, sehingga tes gagal baru tercatat setelah beberapa menit dan videonya berisi layar diam. Dengan batas per aksi, tes langsung gagal di langkah yang bermasalah.

### Wajib untuk Timeline skenario
- Bungkus setiap tahap alur pada tes Playwright dengan **`await test.step('Nama langkah', async () => { ... })`** (atau lampirkan attachment JSON `Replay timeline` berisi array `{ langkah, waktu }`).
- `trace_capture.py` memiliki fallback membaca aksi browser utama (`goto`/`click`/`fill`/`expect`) dari `trace.zip`, tetapi `test.step(...)` tetap wajib agar judul langkah deskriptif dalam bahasa pengguna.
- Setelah mengunggah, pastikan rekaman memiliki langkah (`langkah`) dan video/log sesuai hasil aktual (bisa dicek via `get_recording`).

Jika hanya ingin memproses file `report.json` Playwright yang sudah ada:

```sh
python3 "<skill-dir>/scripts/collect.py" /path/ke/report.json /path/ke/repo "Judul pengujian"
```

## 2. Mengunggah langsung lewat MCP (tanpa `collect.py`)

Saat memakai alur MCP (berlaku dengan R2 Presigned PUT URL — nol traffic video melewati Worker):
1. Panggil **`request_upload`** (`write` scope) dengan:
   - `title`: judul skenario (maks 200 karakter)
   - `projectName` & `projectPath`: nama dan absolute path root repo (konsisten per proyek)
   - `status`: `'passed' | 'failed' | 'skipped' | 'unknown'`
   - `videoExt`: `'webm'` atau `'mp4'` (`hasVideo: false` jika tanpa video)
   - `batchId` & `batchLabel` (opsional, disarankan): satu `batchId` yang **sama** untuk semua rekaman dari satu kali menjalankan tes (maks 64 karakter `A-Z a-z 0-9 . _ : -`, mis. uuid hex atau `gh-<GITHUB_RUN_ID>-<GITHUB_RUN_ATTEMPT>`), dan `batchLabel` = judul pemanggilan (maks 200). Rekaman lalu dikelompokkan di tab **Batch** folder; tanpa `batchId` masuk grup "Tanpa batch". `collect.py` mengisi keduanya otomatis.
2. Unggah file video biner (`<= 250 MB`) dengan HTTP **`PUT`** ke `uploadUrl`.
   - **Penting:** jangan sertakan header `Authorization: Bearer rk_...` ke `uploadUrl` presigned R2.
3. Panggil **`commit_recording`** (`write` scope) dengan `uploadToken`, `videoStart` (ISO string saat video mulai atau `null`), `approximate` (`boolean`), dan `events` (array).

### Skema `events` yang dibaca Player Replay

Setiap elemen dalam `events` wajib punya timestamp ISO pada field `waktu` (atau `timestamp`/`time`). Gunakan field tepat berikut agar panel Timeline, Network, dan Console terisi:

- **Langkah (Timeline):**
  `{ "langkah": "Login admin", "waktu": "2026-12-17T07:00:01.000Z", "perkiraan": false }`
- **Request Network:**
  `{ "metode": "POST", "url": "https://app.test/api/login", "status": 200, "waktu": "2026-12-17T07:00:02.150Z", "payload": {...}, "response": {...} }`
- **Console Log:**
  `{ "type": "console", "level": "error", "message": "Uncaught TypeError: ...", "waktu": "2026-12-17T07:00:02.500Z" }`

### Batas ukuran & keamanan
- Maksimal **2.000 event**, body JSON commit `< 8 MB`, dan video `<= 250 MB`.
- **Jangan pernah** memasukkan HTML penuh, gambar base64, password, token, authorization header, secret, atau cookie ke `events` ataupun ke dalam video.
- Sebelum upload massal, cek **`get_storage_stats`** agar pemakaian R2 tetap aman di bawah batas gratis (10 GB; server otomatis menolak upload di 9.5 GB).

## 3. Debugging & pengelolaan via MCP

- **`get_failure_summary`**: ambil ringkasan langkah, request HTTP `4xx`/`5xx`, dan console error/warning untuk rekaman gagal tanpa membebani context window.
- **`list_projects`** / **`list_recordings`**: cari proyek atau run berdasarkan filter `projectId`, `status`, dan `query`.
- **`get_recording`**: baca detail rekaman (`includeEvents: false` untuk metadata & catatan saja). Bila ada Panduan, hasilnya memuat `panduan`: daftar `{ index, text, note? }` per langkah.
- **`add_annotation`**: pasang catatan review pada indeks langkah (`index`, `note`). Dengan `target: "panduan"`, isinya menjadi deskripsi langkah di tab Panduan; ambil `index`-nya dari daftar `panduan` di `get_recording`. Kosongkan `note` untuk menghapus.
- **`get_share_link`**: buat tautan publik `replay-share` hanya jika diminta pengguna dan rekaman aman dibagikan.
- **`manage_recording`** / **`manage_folder`**: rename, move, archive/unarchive, delete permanen, atau kelola folder proyek.
