# Replay

Aplikasi web untuk memutar dan membagikan rekaman pengujian Playwright (video + timeline langkah + detail request network + console log), dilengkapi autentikasi in-app, API key ter-scope, endpoint **MCP HTTP**, serta dukungan deployment penuh gratis di **Cloudflare (Workers + D1 + R2)**.

- **Panduan deploy gratis ke Cloudflare:** [docs/deploy-cloudflare.md](docs/deploy-cloudflare.md)
- **Prompt setup AI Agent (Skill & MCP):** [public/agent-setup.txt](public/agent-setup.txt) (atau via GitHub: [agent-setup.txt](https://github.com/reza-venturo/test-replay/blob/main/public/agent-setup.txt) · Raw: [raw](https://raw.githubusercontent.com/reza-venturo/test-replay/main/public/agent-setup.txt))
- **Arsitektur & roadmap:** [docs/plan.md](docs/plan.md)

---

## Fitur utama

- **Library lintas folder:** melihat seluruh rekaman terbaru atau filter per folder proyek di sidebar, pencarian instan, arsip, serta hapus permanen (beserta rename/pindah/hapus folder).
- **Player sinkron:** memutar video `.webm`/`.mp4` (mendukung HTTP `Range` 206), melompat langsung ke timestamp tiap langkah, inspeksi payload/respons network dan log console, serta catatan langkah (annotations).
- **Auth & API key:** pendaftaran akun admin pertama di `/login.html`, sesi cookie `httpOnly` (PBKDF2 SHA-256), manajemen API key `rk_…` dengan scope granular (`read`, `write`, `share`), serta monitor kuota penyimpanan.
- **MCP HTTP endpoint (`/mcp`):** JSON-RPC 2.0 langsung tanpa dependency eksternal (`list_projects`, `list_recordings`, `get_recording`, `get_failure_summary`, `get_storage_stats`, `get_share_link`, `add_annotation`, `manage_recording`, `manage_folder`, `request_upload`, `commit_recording`).
- **Upload aman hemat bandwidth:** di Cloudflare, `request_upload` / `POST /api/replay/upload/init` menerbitkan **R2 Presigned PUT URL** sekali pakai (10 menit) sehingga file video diunggah langsung ke R2 tanpa membebani CPU/limit body Worker.
- **Share publik terisolasi:** tautan `/s/<token>` memakai token 256-bit yang di-hash di DB, masa berlaku (`1d`/`7d`/`30d`/`never`), pencabutan instan, CSP ketat, dan penyaringan field sensitif (`password`, `authorization`, `token`, `cookie`, `secret`, `api_key`).

---

## Quick Start (Lokal)

```sh
git clone https://github.com/reza-venturo/test-replay.git
cd test-replay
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

## Setup AI Agent (Skill & MCP)

Cara termudah memberi tahu AI coding agent (Claude Code, Codex, Cursor, Antigravity, dsb.) cara memakai Replay di proyek apa pun:

1. Buat API key di **Profil & pengaturan → API keys**.
2. Berikan tautan prompt ini ke agent Anda (bersama URL Replay dan API key Anda):
   - **GitHub:** `https://github.com/reza-venturo/test-replay/blob/main/public/agent-setup.txt`
   - **Raw / langsung dibaca agent:** `https://raw.githubusercontent.com/reza-venturo/test-replay/main/public/agent-setup.txt`
   - **Atau dari instance web Anda sendiri:** `<REPLAY_URL>/agent-setup.txt` (juga tersedia tombol salin di halaman **Pengaturan**).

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

---

## Deploy Gratis ke Cloudflare (Ringkasan)

Replay dirancang agar bisa dijalankan penuh **$0/bulan** di atas **Cloudflare Workers + D1 + R2** (dengan batas aman upload built-in **`9.5 GB`** agar tetap berada di bawah kuota gratis 10 GB R2).

Ikuti langkah lengkap serta tips menjaga penggunaan tetap gratis (Budget Alert `$0.01`, Lifecycle Rule 90 hari, Presigned PUT URL, dan Cloudflare Access) di:

👉 **[docs/deploy-cloudflare.md](docs/deploy-cloudflare.md)**

---

## Keamanan & Penyaringan Data

- Data event hasil tes dan tampilan share publik menyaring kunci properti sensitif (`password`, `authorization`, `token`, `cookie`, `secret`, `api_key`) serta pola `Bearer <token>` / parameter query URL rahasia pada tautan share publik.
- Penyaringan berbasis pola tidak menjamin semua data privat pada isi halaman/video tersensor; selalu periksa rekaman sebelum membuat link publik.
