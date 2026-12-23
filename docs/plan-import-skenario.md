# Rencana: Import skenario

## Tujuan
Agent (lewat skill/MCP) mengunggah **daftar semua skenario** di spec Playwright ke folder Replay, tanpa harus
menjalankan semuanya. Klien yang menerima folder itu melihat di tab **Skema** seluruh cakupan pengujian:
mana yang **Berhasil**, **Gagal**, dan mana yang **Belum dijalankan / belum dites**.

## Kondisi sekarang
- Skema (`GET /api/replay/report`, `shared/report/build.ts`) hanya dibangun dari **runs** (rekaman) + tabel
  `scenarios` (langkah/ekspektasi per run). Skenario yang belum pernah dijalankan tidak ada sama sekali.
- Judul skenario = `file › describe › nama tes` (`walk()` di `scripts/collect.py`); Skema mengelompokkan run
  berdasarkan judul itu, status = run terbaru (+flaky).
- Folder ditentukan oleh `(owner, projectPath)` — collect.py memakai path absolut repo.
- Belum ada kode import apa pun.

## Desain
**Katalog skenario per folder** — tabel baru, bukan run palsu (run palsu akan mengotori tab Rekaman, Riwayat,
Batch, dan kuota penyimpanan).

```
scenario_catalog(project_id, title, file, line, langkah JSON, tags JSON, imported_at, PRIMARY KEY(project_id, title))
```

1. **Mengambil daftar tes** — `npx playwright test --list --reporter=json` (tidak menjalankan tes). Strukturnya
   sama dengan report biasa, jadi `walk()` menghasilkan judul yang **persis sama** dengan judul run → cocok otomatis.
   Langkah rencana diambil statis dari judul `test.step('…')` di sumber tes (opsional).
2. **Kit**: `scripts/import_scenarios.py` (masuk zip kit) + opsi `--import` di `run_playwright_replay.mjs`.
   Pakai `REPLAY_URL`/`REPLAY_API_KEY` yang sama dengan collect.py.
3. **API**: `POST /api/replay/scenarios/import` `{projectName, projectPath, scenarios:[{title,file,line,langkah,tags}], mode:'replace'|'merge'}`
   → folder dibuat/ditemukan seperti `upload/init`; `replace` = katalog folder diganti (tes yang dihapus dari kode
   hilang dari katalog). Batas: 2000 skenario, judul ≤ 500 karakter (disimpan 200 karakter pertama, sama dengan judul rekaman), hanya
   **pemilik folder** (Replay belum punya peran editor; admin dan penerima share folder hanya bisa membaca, jadi
   import ke `projectId` milik orang lain → 403). `replace` dengan daftar kosong ditolak (400) agar `--list` yang
   rusak tidak menghapus katalog; `merge` kosong = tidak ada perubahan.
4. **MCP**: tool `import_scenarios` (args sama), di Worker + `scripts/mcp.ts` (dev). `list_recordings`/report MCP
   ikut menampilkan skenario belum dites.
5. **Skema**: `buildReport` menggabungkan katalog + run. Skenario katalog tanpa run → **Belum dijalankan**
   (tidak memengaruhi tingkat keberhasilan; kartu filter ihsan langsung bisa dipakai). Detail baris menampilkan
   langkah rencana + catatan "Belum pernah dijalankan". Ekspor PDF/Excel/CSV/MD ikut.
   Hak akses: hanya pembaca penuh folder (pemilik, admin, share folder); share per-rekaman tidak melihat katalog.
6. **Skill & dokumen**: SKILL.md, AGENTS-replay-snippet.md, agent-kit/README.md, agent-setup.txt — alur:
   *import katalog → jalankan tes → collect* agar folder untuk klien selalu lengkap.
7. **Schema**: `workers/schema.sql`, `POSTGRES_SCHEMA_SQL`, file migrasi D1 baru (prod zlv dijalankan manual;
   venturo otomatis saat boot).

## Pengujian
Unit (Python: parse `--list`, judul cocok dengan `walk()`, ekstraksi `test.step`; Node: merge katalog di
`buildReport`), e2e Playwright (import → Skema menampilkan 3 status + filter + akses klien via share folder),
lalu rekaman diunggah ke Replay seperti biasa.

## Keputusan (dikonfirmasi 2026-12-23)
1. Skenario belum pernah dijalankan → status **Belum dijalankan** (sama dengan test.skip), tidak memengaruhi tingkat keberhasilan.
2. Import ulang mengganti katalog; tes yang dihapus dari kode tapi punya rekaman lama **tetap tampil dari rekaman**.
3. Runner kit meng-import katalog **otomatis tiap run** (`--list` semua tes, tanpa filter argumen) + bisa manual
   (script `import_scenarios.py` / MCP `import_scenarios`).
