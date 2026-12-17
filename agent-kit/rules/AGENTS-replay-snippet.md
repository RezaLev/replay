## Replay (E2E Recording & Failure Debugging)

- Jika `replay` MCP tersedia dan tes UI/E2E gagal, panggil `get_failure_summary` lebih dulu untuk memeriksa langkah gagal, request HTTP 4xx/5xx, serta console error sebelum membaca log mentah panjang.
- Saat diminta bukti rekaman UI/E2E, jalankan via skill `replay` (`run_playwright_replay.mjs` atau `request_upload` → `PUT` video → `commit_recording`) dengan `projectPath` mengarah ke root workspace ini.
- Jangan pernah menyertakan token, password, cookie, atau HTML mentah dalam `events`, serta jangan membuat link publik (`get_share_link`) tanpa konfirmasi pengguna.
