# Rencana: rekaman mobile dan desktop (dicatat 28 Desember 2026; Android selesai 29 Desember 2026; Electron selesai dan macOS menunggu uji 30 Desember 2026)

Server dan player tidak terikat ke web: API upload hanya menerima video (webm/mp4), `events` berwaktu, dan `guide` (gambar + kotak elemen). Yang khusus Playwright hanya kit perekamnya, jadi yang ditambah adalah adapter perekam.

| Target | Alat | Catatan |
|---|---|---|
| Desktop Electron | Playwright `_electron` | **Selesai**, diuji di macOS 15. Tes tidak perlu diubah. |
| Android dan iOS (native, Flutter, React Native) | Appium | Video dari perekam layar Appium, kotak dari posisi elemen. |
| Desktop Windows (WPF, WinForms, Win32) | Appium + driver NovaWindows | Driver punya perekam layar. |
| Desktop macOS | Appium + driver Mac2 | **Sudah ditulis, belum diuji di aplikasi sungguhan** (butuh Xcode). Driver merekam seluruh layar utama; hasilnya dipotong ke jendela aplikasi. |
| Android dan iOS, tes sederhana | Maestro | Perlu dicek apakah `commands.json` memuat posisi elemen. |

**Yang dipakai untuk Android:** proxy HTTP kecil di antara tes dan server Appium (`appium_proxy.mjs`), bukan plugin Appium. Proxy tidak perlu dipasang ke Appium dan tidak punya dependensi. Judul, langkah, dan status tes dilaporkan lewat perintah `replay: start|step|expect|end`.

**Yang dipakai untuk Electron:** `record_electron.cjs`, dipanggil `record_hook.cjs` saat tes memanggil `_electron.launch()`. Pengaturan `use.video` dan `use.trace` Playwright tidak menjangkau aplikasi Electron, jadi trace dan video dipasang di sini. `recordVideo` bawaan tidak dipakai karena mulai sebelum kolom rahasia ditutup dan ukurannya tidak mengikuti jendela; sebagai gantinya tiap jendela direkam dengan `page.screencast` setelah penutup terpasang. Bagian ini memakai beberapa API internal Playwright (diuji di 1.66.1), jadi uji ulang saat Playwright naik versi.

**Yang dipakai untuk macOS:** proxy yang sama dengan Android (`run_appium_replay.mjs --mac`). Ditulis dari dokumentasi dan kode sumber `appium-mac2-driver` 5.7.1, dan diuji hanya dengan server Appium tiruan.
- Video dan screenshot dari driver selalu seluruh layar utama. Video dipotong oleh `videoFilter` ffmpeg saat merekam, dan screenshot dipotong di memori, sehingga layar penuh tidak pernah ditulis Replay ke disk.
- Selama jendela dipindah, ditutup, atau aplikasi lain di depan, video ditutup penuh dan tidak ada gambar. Notifikasi dan jendela yang menutupi jendela aplikasi tidak bisa disaring, jadi `--allow-screen` wajib.

Yang masih harus dicek di Mac dengan Xcode:
1. Sesi Mac2 dengan aplikasi sungguhan terekam sampai terunggah, termasuk izin Aksesibilitas dan Rekaman Layar.
2. Nomor layar dari ffmpeg (`Capture screen 0`) memang layar utama, juga dengan dua monitor.
3. Potongan video dan kotak elemen tepat di layar Retina dan non-Retina.
4. Selisih waktu langkah terhadap video, karena waktu frame pertama hanya diperkirakan.
5. Kolom rahasia tertutup saat jendela digulir, dan lama tiap aksi masih wajar (tiap aksi menambah beberapa perintah ke driver).

**Belum dikerjakan:**
- iOS: jalurnya sama, tetapi belum diuji dan butuh Mac, termasuk di CI.
- Info perangkat (platform, nama, versi OS, versi aplikasi) beserta filternya di aplikasi web.
- Katalog skenario untuk tes Appium.
- Request network: perlu proxy (mis. mitmproxy) dan sertifikat di perangkat, dan gagal pada certificate pinning. Jadikan opsional.
- Uji Electron di Windows dan Linux.
- Aplikasi desktop Windows, lalu Maestro bila perlu.
