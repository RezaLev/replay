# Rencana: rekaman mobile dan desktop (dicatat 28 Desember 2026; Android selesai 29 Desember 2026)

Server dan player tidak terikat ke web: API upload hanya menerima video (webm/mp4), `events` berwaktu, dan `guide` (gambar + kotak elemen). Yang khusus Playwright hanya kit perekamnya, jadi yang ditambah adalah adapter perekam.

| Target | Alat | Catatan |
|---|---|---|
| Desktop Electron | Playwright `_electron` | Paling murah. `recordVideo` ada di Playwright 1.66.1; `trace_capture.py` seharusnya bisa dipakai lagi (belum diuji). `record_hook.cjs` belum menangani Electron. |
| Android dan iOS (native, Flutter, React Native) | Appium | Video dari perekam layar Appium, kotak dari posisi elemen. |
| Desktop Windows (WPF, WinForms, Win32) | Appium + driver NovaWindows | Driver punya perekam layar. |
| Desktop macOS | Appium + driver Mac2 | Dukungan rekam layar belum dipastikan. |
| Android dan iOS, tes sederhana | Maestro | Perlu dicek apakah `commands.json` memuat posisi elemen. |

**Yang dipakai untuk Android:** proxy HTTP kecil di antara tes dan server Appium (`appium_proxy.mjs`), bukan plugin Appium. Proxy tidak perlu dipasang ke Appium dan tidak punya dependensi. Judul, langkah, dan status tes dilaporkan lewat perintah `replay: start|step|expect|end`.

**Belum dikerjakan:**
- iOS: jalurnya sama, tetapi belum diuji dan butuh Mac, termasuk di CI.
- Info perangkat (platform, nama, versi OS, versi aplikasi) beserta filternya di aplikasi web.
- Katalog skenario untuk tes Appium.
- Request network: perlu proxy (mis. mitmproxy) dan sertifikat di perangkat, dan gagal pada certificate pinning. Jadikan opsional.
- Electron, aplikasi desktop Windows, lalu Maestro bila perlu.
