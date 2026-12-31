# Replay Agent Starter Kit

Isi paket ini:

- `skills/replay/SKILL.md`: instruksi skill lengkap (jalur default script, unggah manual MCP + checklist field wajib, skema `events`/Panduan, verifikasi setelah unggah, debugging).
- `skills/replay/scripts/run_playwright_replay.mjs`: runner Playwright lintas proyek (import katalog skenario + `REPLAY_RECORD=1` + `--trace=on` + JSON report + panggil `collect.py`). **Jalur default** untuk mengunggah.
- `skills/replay-mobile/SKILL.md`: skill terpisah untuk aplikasi mobile Android; pasang hanya bila dibutuhkan, di sebelah `skills/replay`. Agent bertanya emulator, HP wireless, atau HP kabel setiap kali akan menguji.
- `skills/replay-desktop/SKILL.md`: skill terpisah untuk aplikasi desktop; pasang hanya bila dibutuhkan, di sebelah `skills/replay`. Aplikasi **Electron** direkam dengan `run_playwright_replay.mjs`. Aplikasi **macOS asli** direkam dengan `run_appium_replay.mjs --mac` dan aplikasi **Windows asli** dengan `--windows`; keduanya meminta persetujuan pengguna karena merekam layar (hanya jendela aplikasinya).
- `skills/replay/scripts/run_appium_replay.mjs`, `appium_proxy.mjs`, `device_choice.mjs`, `mac_camera.mjs`, `mac_camera.swift`, `win_camera.mjs`, `win_camera.cs`, `collect_mobile.py`: runner tes Appium untuk **aplikasi mobile Android** serta aplikasi macOS dan Windows asli (butuh ffmpeg). Merekam layar, menutup kolom rahasia, lalu mengunggah seperti tes web.
- `skills/replay/scripts/import_scenarios.py`: import skenario — unggah daftar **semua** tes repo (`playwright test --list`) ke folder agar tab Skema juga menampilkan skenario yang **Belum dijalankan**. Dipanggil otomatis oleh runner; manual: `python3 import_scenarios.py --run <root repo>`.
- `skills/replay/scripts/collect.py`, `trace_capture.py`, `guide_boxes.mjs`, `localize.py`: pengumpul report & trace Playwright (Timeline, skema, Panduan bergambar) + uploader REST ke `REPLAY_URL`.
- `skills/replay/scripts/record_hook.cjs`, `mask_secrets.js`: memblur isi kolom rahasia (nomor kartu, CVV, OTP, token) di video **saat merekam**, dan memberi outline pada elemen sesaat sebelum tiap aksi. Dipasang otomatis oleh runner ke semua tes; proyek tidak perlu diubah.
- `skills/replay/scripts/record_electron.cjs`: dipanggil `record_hook.cjs` untuk aplikasi Electron, supaya video per jendela dan trace-nya ikut terekam.
- `skills/replay/scripts/python.mjs`, `spawn_command.mjs`: dipakai runner untuk menemukan Python dan menjalankan `npx`/`pnpm`/`yarn` di macOS, Linux, dan Windows.
- `mcp/mcp-config.example.json`: contoh konfigurasi MCP HTTP server.
- `ci/github-actions-replay.yml`: contoh workflow GitHub Actions untuk upload rekaman CI/CD (tanpa AI agent).
- `rules/AGENTS-replay-snippet.md`: snippet opsional untuk `AGENTS.md` / `CLAUDE.md`.

Aturan singkat untuk agent:
1. Unggah lewat `run_playwright_replay.mjs` / `collect.py`, atau `run_appium_replay.mjs` untuk aplikasi mobile, macOS asli, dan Windows asli (butuh `REPLAY_URL` + `REPLAY_API_KEY` scope `write`). Hasilnya lengkap: langkah, skema, Panduan dengan screenshot, waktu mulai, durasi, folder, batch.
2. Unggah manual lewat MCP (`request_upload` → PUT video & gambar ke `guideUploadUrls` → `commit_recording`) hanya bila tidak ada trace/script, dan isi semua field di checklist SKILL.md bagian 2 (terutama `startedAt`, `duration`, `projectPath` yang sama per repo, `batchId`, `guideImages`).
3. Alur lengkap untuk klien: import katalog skenario → jalankan tes → unggah (`collect.py`). Runner melakukan ketiganya; tanpa runner pakai `import_scenarios.py` atau MCP `import_scenarios` dengan `projectPath` yang sama.
4. Selalu verifikasi dari hasil `commit_recording` (`eventCount`, `hasVideo`, `guideSteps`/`guideImages`, tanpa `guideMissingImages`, `skema`) lalu `get_recording` (`includeEvents: false`: `startedAt`, `batchId`, `video`, `panduan`), dan laporkan ke pengguna bila ada yang hilang.
5. Bila ada tes gagal yang diunggah, tanya pengguna sekali apakah mau dianalisis sekalian. Bila setuju, panggil MCP `get_failure_summary` untuk tiap rekaman, lalu simpan dugaan penyebab beserta buktinya dengan `save_failure_analysis` (SKILL.md bagian 3b). Tampil di halaman rekaman sebagai dugaan AI.

CI lain (GitLab, Jenkins, dll.): langkahnya sama dengan `ci/github-actions-replay.yml`. Setel `REPLAY_URL` dan `REPLAY_API_KEY` sebagai variabel rahasia, unduh dan ekstrak zip kit, lalu jalankan wrapper dengan `--project-root` berisi root repo. Panduan lengkap ada di halaman **Panduan** (`/panduan`) pada aplikasi web.
