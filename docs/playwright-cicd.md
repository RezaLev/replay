# Integrasi Playwright dengan CI/CD (Replay)

Panduan ini menjelaskan cara menjalankan pengujian Playwright di pipeline CI/CD (GitHub Actions, GitLab CI, dll.) dan mengunggah rekaman hasilnya ke **Replay** — lengkap dengan video, timeline langkah, request network, dan console log — tanpa perlu AI agent.

> Versi ringkas interaktif tersedia di halaman **Panduan** pada aplikasi web Replay (`/panduan`).

## Cara kerja

```
CI runner ──▶ npx playwright test (REPLAY_RECORD=1, --trace=on)
   │
   ├─ report.json + trace.zip + video.webm/mp4
   │
   └─ scripts/run_playwright_replay.mjs
        ├─ scripts/import_scenarios.py      (sebelum tes: playwright test --list → semua skenario)
        │    └─ POST /api/replay/scenarios/import
        └─ scripts/collect.py
             ├─ POST /api/replay/upload/init   (Authorization: Bearer rk_…)
             ├─ PUT  <presigned R2 URL>        (video, tanpa auth header)
             ├─ PUT  <guideUploadUrls[nama]>   (gambar Panduan, tanpa auth header)
             └─ POST /api/replay/upload/commit (events + skema + langkah Panduan + token)
```

Video dan gambar Panduan diunggah **langsung ke R2** lewat presigned PUT URL, jadi tidak membebani Worker. API key hanya dikirim ke `REPLAY_URL`, tidak pernah ke URL R2.

## Prasyarat

1. **API key Replay** — buat di web Replay: **Profil & pengaturan → API keys**. Scope minimal `read,write` (`share` hanya jika CI perlu membuat link publik). Simpan key (`rk_…`) — hanya ditampilkan sekali.
2. **Helper script** — ada dua opsi:
   - Unduh `replay-agent-kit.zip` dari `https://<REPLAY_URL>/replay-agent-kit.zip` (atau dari `public/replay-agent-kit.zip` di repo ini), atau
   - Copy langsung dari folder `agent-kit/skills/replay/` di repository ini.
3. **Environment variabel** yang dibutuhkan script:

   | Variabel | Isi |
   |---|---|
   | `REPLAY_URL` | URL server Replay, mis. `https://replay-app.<subdomain>.workers.dev` |
   | `REPLAY_API_KEY` | API key `rk_…` |

   Jangan pernah commit kedua nilai ini ke Git — gunakan secrets CI/CD atau `.env` lokal yang di-gitignore.

## 1. Konfigurasi Playwright

Agar video dan trace terekam untuk tes **lulus maupun gagal** saat `REPLAY_RECORD` aktif, atur `playwright.config.ts`:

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

## 2. GitHub Actions

Salin workflow contoh dari `agent-kit/ci/github-actions-replay.yml` ke `.github/workflows/replay-e2e.yml`, lalu isi **GitHub Secrets** repository:

- `REPLAY_URL` — URL server Replay
- `REPLAY_API_KEY` — API key `rk_…`

Isi workflow (contoh):

```yaml
name: E2E with Replay
on:
  pull_request:
  push:
    branches: [main]

jobs:
  e2e:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
          cache: npm
      - run: npm ci
      - run: npx playwright install --with-deps chromium

      - name: Unduh helper Replay
        run: |
          mkdir -p .replay-kit
          curl -fsSL "${{ secrets.REPLAY_URL }}/replay-agent-kit.zip" -o /tmp/replay-agent-kit.zip
          unzip -oq /tmp/replay-agent-kit.zip -d .replay-kit

      - name: Jalankan tes Playwright & unggah ke Replay
        if: always()
        env:
          REPLAY_URL: ${{ secrets.REPLAY_URL }}
          REPLAY_API_KEY: ${{ secrets.REPLAY_API_KEY }}
        run: |
          node .replay-kit/skills/replay/scripts/run_playwright_replay.mjs \
            --title "CI ${{ github.ref_name }} (${{ github.sha }})" \
            --project-root "${{ github.workspace }}" \
            -- tests/ --project=chromium
```

Catatan:

- `if: always()` memastikan rekaman terunggah **bahkan saat tes gagal** — justru saat itulah replay paling dibutuhkan.
- `--project-root` wajib diisi dengan absolute path repo agar nama folder proyek di Replay konsisten.
- Argumen setelah `--` diteruskan apa adanya ke `playwright test` (filter spec, `--project`, `--grep`, dll.).
- Untuk repo private yang tidak ingin mengunduh kit saat CI, copy folder `agent-kit/skills/replay/` langsung ke repo (mis. `scripts/replay/`) dan panggil script dari sana.
- Sebelum tes, runner mengimpor **katalog semua skenario** (`playwright test --list`, tanpa filter; hanya `-c/--config` dan `--project` yang ikut) sehingga tab **Skema** juga menampilkan skenario yang **Belum dijalankan** — klien melihat cakupan lengkap walau CI hanya menjalankan sebagian tes. Gagal import hanya memberi peringatan. Matikan dengan `--no-import` sebelum `--`.
- PR dari fork tidak menerima GitHub Secrets — `collect.py` otomatis skip upload dan tes tetap berjalan normal.

## 3. GitLab CI (contoh)

```yaml
e2e:
  image: mcr.microsoft.com/playwright:v1.49.0-noble
  variables:
    REPLAY_URL: $REPLAY_URL
    REPLAY_API_KEY: $REPLAY_API_KEY
  script:
    - npm ci
    - node scripts/replay/run_playwright_replay.mjs --title "GitLab CI $CI_PIPELINE_ID" -- tests/
  artifacts:
    when: always
    paths: [playwright-report/]
```

Simpan `REPLAY_URL` dan `REPLAY_API_KEY` di **Settings → CI/CD → Variables** (protected + masked untuk key).

## 4. Menjalankan manual / dari laptop

```sh
export REPLAY_URL="https://replay-app.<subdomain>.workers.dev"
export REPLAY_API_KEY="rk_…"

node scripts/replay/run_playwright_replay.mjs \
  --title "Uji checkout lokal" \
  --project-root "$PWD" \
  -- tests/checkout.spec.ts --project=chromium
```

Tanpa `REPLAY_URL`/`REPLAY_API_KEY`, script tetap menyimpan rekaman **lokal** di folder `recordings/` dan bisa dibuka lewat `npm run dev`.

Bila script dijalankan dari kit yang terpasang (folder skill dengan file `VERSION`), salinan lokal dihapus otomatis setelah server terbukti menyimpan rekamannya lengkap. Set `REPLAY_KEEP_LOCAL=1` untuk tetap menyimpannya.

## 5. Memproses report.json yang sudah ada

```sh
python3 scripts/replay/collect.py /path/ke/report.json /path/ke/repo "Judul pengujian"
```

Katalog skenario tanpa runner (import dulu, lalu jalankan tes dan `collect.py`):

```sh
python3 scripts/replay/import_scenarios.py --run /path/ke/repo   # atau: import_scenarios.py list.json /path/ke/repo [--merge]
```

## Keamanan

- `REPLAY_API_KEY` hanya dikirim ke endpoint `REPLAY_URL` (`/api/replay/upload/*`). Upload video ke R2 memakai presigned PUT **tanpa** header Authorization.
- `trace_capture.py` menyensor field/teks yang cocok pola `password|authorization|token|cookie|secret|api_key|session`, query param URL, dan pola `Bearer …` sebelum data masuk events.
- **Video merekam layar apa adanya** — jalankan replay di environment staging dengan data dummy, jangan di production dengan data sensitif.
- Server menolak upload baru saat storage > 9,5 GB (kuota gratis R2 10 GB), jadi volume CI tidak akan menimbulkan biaya tak terduga.

## Pemecahan masalah

| Gejala | Kemungkinan penyebab |
|---|---|
| `Replay: gagal unggah … tersimpan lokal` | `REPLAY_URL`/`REPLAY_API_KEY` salah atau kosong; periksa secrets CI |
| `401`/`403` dari `/api/replay/upload/init` | API key dicabut, salah scope (butuh `write`), atau belum aktif |
| Rekaman ada tapi tanpa video | `use.video` tidak `on` saat `REPLAY_RECORD` — cek `playwright.config.*` |
| Nama folder proyek tercecer | `--project-root` tidak diisi atau beda antar job — selalu pakai `${{ github.workspace }}` |
