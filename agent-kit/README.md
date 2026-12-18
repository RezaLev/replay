# Replay Agent Starter Kit

Isi paket ini:

- `skills/replay/SKILL.md`: instruksi skill lengkap (capture Playwright, upload MCP Presigned R2, skema `events`, debugging).
- `skills/replay/scripts/collect.py` & `trace_capture.py`: pengumpul report & trace Playwright + uploader REST ke `REPLAY_URL`.
- `skills/replay/scripts/run_playwright_replay.mjs`: runner Playwright lintas proyek (`REPLAY_RECORD=1` + `--trace=on` + JSON report + panggil `collect.py`).
- `mcp/mcp-config.example.json`: contoh konfigurasi MCP HTTP server.
- `ci/github-actions-replay.yml`: contoh workflow GitHub Actions untuk upload rekaman CI/CD (tanpa AI agent).
- `rules/AGENTS-replay-snippet.md`: snippet opsional untuk `AGENTS.md` / `CLAUDE.md`.

Dokumentasi integrasi Playwright CI/CD lengkap (GitHub Actions, GitLab CI, troubleshooting, keamanan) ada di [`docs/playwright-cicd.md`](../docs/playwright-cicd.md) dan versi interaktif di halaman **Panduan** (`/panduan`) pada aplikasi web.
