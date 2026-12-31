# Replay

Aplikasi web untuk memutar dan membagikan rekaman pengujian web dan aplikasi Electron (Playwright) serta aplikasi Android (Appium) (video + timeline langkah + detail request network + console log), dilengkapi autentikasi in-app, API key ter-scope, endpoint **MCP HTTP**, serta dukungan deployment penuh gratis di **Cloudflare (Workers + D1 + R2)**.

- **Panduan deploy gratis ke Cloudflare:** [docs/deploy-cloudflare.md](docs/deploy-cloudflare.md)
- **Prompt setup AI Agent (Skill, MCP, Script, CI):** [public/agent-setup.txt](public/agent-setup.txt) (GitHub: [agent-setup.txt](https://github.com/RezaLev/replay/blob/main/public/agent-setup.txt) · Raw: [raw](https://raw.githubusercontent.com/RezaLev/replay/main/public/agent-setup.txt))
- **Starter Kit Bundle (`.zip`):** [public/replay-agent-kit.zip](public/replay-agent-kit.zip) (atau `<REPLAY_URL>/replay-agent-kit.zip`)
- **Arsitektur & roadmap:** [docs/plan.md](docs/plan.md)
- **Perubahan tiap versi:** [CHANGELOG.md](CHANGELOG.md) · **Kebutuhan untuk merekam:** [docs/kebutuhan-rekam.md](docs/kebutuhan-rekam.md)

---

## Fitur utama

- **Library lintas folder:** melihat seluruh rekaman terbaru atau filter per folder proyek di sidebar, pencarian instan, arsip, serta hapus permanen (beserta rename/pindah/hapus folder).
- **Tab Skema (laporan terbaca):** tiap folder proyek punya tab *Skema* berisi skenario terbaru dengan Langkah, Ekspektasi, Bukti, tombol **Buka replay**, dan menu **Ekspor** (PDF / Excel / CSV / Markdown) via `GET /api/replay/export?projectId=…&format=…`. Langkah dibuat otomatis saat `collect.py` memproses trace (`skema.json` per rekaman; tabel D1 `scenarios` di Cloudflare — jalankan ulang `wrangler d1 execute replay-db --remote --file=workers/schema.sql`). Nilai pada kolom password disamarkan.
- **Player sinkron:** memutar video `.webm`/`.mp4` (mendukung HTTP `Range` 206), melompat langsung ke timestamp tiap langkah, inspeksi payload/respons network dan log console, serta catatan langkah (annotations).
- **Aplikasi mobile Android:** tes Appium (native, Flutter, React Native/Expo) direkam lewat `run_appium_replay.mjs` di emulator, HP wireless, atau HP kabel. Hasilnya sama dengan web, kecuali request network yang tidak terekam. iOS belum diuji. Lihat [Rekam aplikasi mobile](#rekam-aplikasi-mobile-android).
- **Aplikasi desktop:** tes Playwright untuk aplikasi **Electron** direkam lewat runner yang sama dengan web, tanpa mengubah tes. Aplikasi **macOS asli** direkam lewat Appium di Mac dengan Xcode, dan aplikasi **Windows asli** (WinForms, WPF, Win32) lewat Appium di Windows. Lihat [Rekam aplikasi desktop](#rekam-aplikasi-desktop).
- **Auth & API key:** pendaftaran akun admin pertama di `/login.html`, sesi cookie `httpOnly` (PBKDF2 SHA-256), manajemen API key `rk_…` dengan scope granular (`read`, `write`, `share`), serta monitor kuota penyimpanan.
- **MCP HTTP endpoint (`/mcp`):** JSON-RPC 2.0 langsung tanpa dependency eksternal (`list_projects`, `list_recordings`, `get_recording`, `get_failure_summary`, `get_storage_stats`, `get_share_link`, `add_annotation`, `save_failure_analysis`, `manage_recording`, `manage_folder`, `request_upload`, `commit_recording`).
- **Upload aman hemat bandwidth:** di Cloudflare, `request_upload` / `POST /api/replay/upload/init` menerbitkan **R2 Presigned PUT URL** sekali pakai (30 menit) sehingga file video — dan gambar Panduan lewat `guideImages` → `guideUploadUrls` — diunggah langsung ke R2 tanpa membebani CPU/limit body Worker.
- **Share publik terisolasi:** tautan `/s/<token>` memakai token 256-bit yang di-hash di DB, masa berlaku (`1d`/`7d`/`30d`/`never`), pencabutan instan, CSP ketat, dan penyaringan field sensitif (`password`, `authorization`, `token`, `cookie`, `secret`, `api_key`).

---

## Quick Start (Lokal)

```sh
git clone https://github.com/RezaLev/replay.git
cd replay
npm install
npm run dev
```

1. Buka alamat Vite yang tampil (default `http://127.0.0.1:5173`).
2. Buat akun admin pertama melalui halaman `/login.html` (form registrasi otomatis tertutup setelah akun pertama dibuat).
3. Klik kartu profil di kiri bawah sidebar → **Pengaturan** untuk membuat API key `rk_…` dan menyalin URL/konfigurasi MCP.

Perintah pengembangan & verifikasi lain:

```sh
npm run typecheck   # cek TypeScript (frontend, node scripts/tests, workers)
npm run build       # build produksi ke dist/
npm test            # Python unittest (collect/trace_capture) + Cloudflare Workers test suite
npm run share       # jalankan server share lokal + Cloudflare Tunnel (mode lokal saja)
```

---

## Setup AI Agent & CI/CD (Starter Kit `.zip` + Prompt + MCP)

Cara termudah memasang Replay ke proyek lain (baik untuk AI coding agent maupun GitHub Actions CI):

1. Buat API key di **Pengaturan → API keys**.
2. Berikan tautan prompt ini ke AI agent Anda (bersama `REPLAY_URL` dan `REPLAY_API_KEY`) — agent akan otomatis mengunduh `replay-agent-kit.zip`, memasang MCP HTTP, menyalin skill & script capture Playwright, serta menyesuaikan `playwright.config`:
   - **GitHub:** `https://github.com/RezaLev/replay/blob/main/public/agent-setup.txt`
   - **Raw:** `https://raw.githubusercontent.com/RezaLev/replay/main/public/agent-setup.txt`
   - **Dari instance web Anda:** `<REPLAY_URL>/agent-setup.txt` & `<REPLAY_URL>/replay-agent-kit.zip` (juga tersedia di halaman **Pengaturan**).

Isi paket `replay-agent-kit.zip`:
- `skills/replay/SKILL.md` + `scripts/collect.py`, `trace_capture.py`, `guide_boxes.mjs` (mengukur kotak elemen Panduan langkah untuk trace Playwright baru lewat Chromium headless milik proyek; nonaktifkan dengan `REPLAY_GUIDE_BOXES=0`), `localize.py` (teks langkah & pesan error berbahasa Indonesia), `record_hook.cjs` + `mask_secrets.js` (memblur kolom rahasia dan memberi outline pada elemen sebelum tiap aksi saat merekam, dimuat otomatis oleh runner), `run_playwright_replay.mjs` (runner Playwright lintas repo dengan `--trace=on`, `REPLAY_RECORD=1`, dan upload otomatis ke `REPLAY_URL`).
- `skills/replay-mobile/SKILL.md` (petunjuk agent untuk tes aplikasi Android, dipasang hanya bila Anda memilih Mobile) + `run_appium_replay.mjs`, `appium_proxy.mjs`, `device_choice.mjs`, dan `collect_mobile.py` di `skills/replay/scripts/`.
- `skills/replay-desktop/SKILL.md` (petunjuk agent untuk tes aplikasi desktop, dipasang hanya bila Anda memilih Desktop) + `record_electron.cjs` di `skills/replay/scripts/`.
- `mcp/mcp-config.example.json` (template MCP HTTP `/mcp`).
- `ci/github-actions-replay.yml` (template workflow CI/CD tanpa agent — cukup isi GitHub Secrets `REPLAY_URL` & `REPLAY_API_KEY`).
- `rules/AGENTS-replay-snippet.md` (snippet rule opsional untuk `AGENTS.md` / `CLAUDE.md`).

Jika ingin konfigurasi MCP JSON secara manual:

```json
{
  "mcpServers": {
    "replay": {
      "url": "https://replay-app.<subdomain>.workers.dev/mcp",
      "headers": {
        "Authorization": "Bearer rk_..."
      }
    }
  }
}
```

Untuk mengunggah rekaman otomatis setelah tes Playwright menggunakan [scripts/collect.py](scripts/collect.py), set environment berikut (jika tidak diset, rekaman hanya disimpan ke folder lokal `recordings/`):

```sh
export REPLAY_URL="https://replay-app.<subdomain>.workers.dev"
export REPLAY_API_KEY="rk_..."   # minimal scope: write
```

### Rekam aplikasi mobile (Android)

Butuh Node.js 22.23.4+, 24.22.1+, atau 26.12.1+, Python 3.9+, ffmpeg, Android SDK, serta Appium dan driver UiAutomator2 di proyek Anda. Dengan environment yang sama seperti di atas:

```sh
node "<skill-dir>/scripts/run_appium_replay.mjs" --devices --project-root "$PWD"   # lihat perangkat yang siap
node "<skill-dir>/scripts/run_appium_replay.mjs" --title "Uji aplikasi" --project-root "$PWD" --device usb -- npm test
```

| `--device` | Cocok untuk | Yang perlu diperhatikan |
| --- | --- | --- |
| `emulator` | Tes yang mengosongkan data; semua perubahan dibuang | Sekitar 8,5 GB disk dan 6-7 GB RAM |
| `wireless` | HP sungguhan tanpa kabel | Harus satu Wi-Fi; tes gagal bila sambungan putus |
| `usb` | HP sungguhan, paling stabil | Berjalan di data asli HP, sama seperti `wireless` |

Klien Appium di tes harus memakai alamat dari `APPIUM_URL`. Cara menyiapkan perangkat, menghubungkan tes, dan memecahkan masalah ada di halaman **Panduan → Aplikasi mobile** di web Replay.

### Rekam aplikasi desktop

| Aplikasi | Dijalankan di macOS | Dijalankan di Windows | Dijalankan di Linux |
| --- | --- | --- | --- |
| Electron | Sudah diuji | Sudah diuji | Belum diuji |
| macOS asli | Sudah diuji | Tidak bisa | Tidak bisa |
| Windows asli (WinForms, WPF, Win32) | Tidak bisa | Sudah diuji | Tidak bisa |

**Electron.** Butuh Node.js 20+, Python 3.9+, `@playwright/test` 1.64+, dan `npx playwright install chromium`. Tes yang memakai `_electron.launch()` tidak perlu diubah:

```sh
node "<skill-dir>/scripts/run_playwright_replay.mjs" --title "Uji aplikasi kasir" --project-root "$PWD" -- tests/kasir.spec.js
```

Yang direkam hanya isi jendela aplikasi, bukan layar komputer. Sudah diuji di macOS 15 dan Windows 10; Linux belum.

**macOS asli.** Butuh macOS 14 ke atas, Node.js 22.23.4+, 24.22.1+, atau 26.12.1+, Xcode lengkap, ffmpeg, Appium 4, dan driver Mac2:

```sh
node "<skill-dir>/scripts/run_appium_replay.mjs" --mac --allow-screen --title "Uji aplikasi kas" --project-root "$PWD" -- npm test
```

`--allow-screen` berarti Anda setuju layar Mac direkam. Yang direkam hanya jendela aplikasi yang dites; notifikasi dan aplikasi lain tidak ikut. Mac tidak bisa dipakai selama tes.

**Windows asli.** Butuh Windows 10 ke atas, Node.js 22.23.4+, 24.22.1+, atau 26.12.1+, ffmpeg, Appium 3, dan driver NovaWindows. Jalankan dari desktop yang sedang masuk, bukan lewat SSH:

```powershell
node "<skill-dir>\scripts\run_appium_replay.mjs" --windows --allow-screen --title "Uji aplikasi kas" --project-root "$PWD" -- npm test
```

`--allow-screen` artinya sama: hanya jendela aplikasi yang dites yang direkam, dan PC tidak bisa dipakai selama tes. Rinciannya ada di halaman **Panduan → Aplikasi desktop** di web Replay.

---

## Deploy Gratis ke Cloudflare (Ringkasan)

Replay dirancang agar bisa dijalankan penuh **$0/bulan** di atas **Cloudflare Workers + D1 + R2** (dengan batas aman upload built-in **`9.5 GB`** agar tetap berada di bawah kuota gratis 10 GB R2).

Ikuti langkah lengkap serta tips menjaga penggunaan tetap gratis (Budget Alert `$0.01`, Hapus otomatis per folder, Presigned PUT URL, dan Cloudflare Access) di:

👉 **[docs/deploy-cloudflare.md](docs/deploy-cloudflare.md)**

Nama aplikasi, email (Resend/SMTP), login Google, dan mode pendaftaran Public/Private diatur lewat environment variable; lihat [bagian konfigurasinya](docs/deploy-cloudflare.md#mode-pendaftaran-email-resend-login-google--branding).

---

## Keamanan & Penyaringan Data

- Data event hasil tes dan tampilan share publik menyaring kunci properti sensitif (`password`, `authorization`, `token`, `cookie`, `secret`, `api_key`) serta pola `Bearer <token>` / parameter query URL rahasia pada tautan share publik.
- Penyaringan berbasis pola tidak menjamin semua data privat pada isi halaman/video tersensor; selalu periksa rekaman sebelum membuat link publik.
