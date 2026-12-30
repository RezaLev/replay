# Rencana: rekaman mobile dan desktop (dicatat 28 Desember 2026; Android selesai 29 Desember 2026; Electron, macOS, dan Windows asli selesai 30 Desember 2026)

Server dan player tidak terikat ke web: API upload hanya menerima video (webm/mp4), `events` berwaktu, dan `guide` (gambar + kotak elemen). Yang khusus Playwright hanya kit perekamnya, jadi yang ditambah adalah adapter perekam.

| Target | Alat | Catatan |
|---|---|---|
| Desktop Electron | Playwright `_electron` | **Selesai**, diuji di macOS 15 dan Windows 10. Tes tidak perlu diubah. |
| Android dan iOS (native, Flutter, React Native) | Appium | Video dari perekam layar Appium, kotak dari posisi elemen. |
| Desktop Windows (WPF, WinForms, Win32) | Appium + driver NovaWindows | **Sudah jalan.** Video dan gambar diambil langsung dari jendela aplikasi, bukan dari driver. |
| Desktop macOS | Appium + driver Mac2 | **Sudah jalan** (butuh Xcode). Video dan gambar diambil langsung dari jendela aplikasi, bukan dari driver. |
| Android dan iOS, tes sederhana | Maestro | Perlu dicek apakah `commands.json` memuat posisi elemen. |

**Yang dipakai untuk Android:** proxy HTTP kecil di antara tes dan server Appium (`appium_proxy.mjs`), bukan plugin Appium. Proxy tidak perlu dipasang ke Appium dan tidak punya dependensi. Judul, langkah, dan status tes dilaporkan lewat perintah `replay: start|step|expect|end`.

**Yang dipakai untuk Electron:** `record_electron.cjs`, dipanggil `record_hook.cjs` saat tes memanggil `_electron.launch()`. Pengaturan `use.video` dan `use.trace` Playwright tidak menjangkau aplikasi Electron, jadi trace dan video dipasang di sini. `recordVideo` bawaan tidak dipakai karena mulai sebelum kolom rahasia ditutup dan ukurannya tidak mengikuti jendela; sebagai gantinya tiap jendela direkam dengan `page.screencast` setelah penutup terpasang. Bagian ini memakai beberapa API internal Playwright (diuji di 1.66.1), jadi uji ulang saat Playwright naik versi.

**Yang dipakai untuk macOS:** proxy yang sama dengan Android (`run_appium_replay.mjs --mac`), ditambah kamera sendiri (`mac_camera.swift`, dikompilasi di Mac pengguna saat tes mulai).
- Video dan screenshot dari driver tidak dipakai. Keduanya menampilkan seluruh layar, dan videonya tertutup lapisan gelap "Automation Running" yang ditampilkan macOS selama Mac tidak disentuh. Lapisan itu tidak bisa dimatikan.
- Kamera memakai ScreenCaptureKit dengan saringan "hanya jendela aplikasi ini", jadi lapisan itu, notifikasi, dan aplikasi lain tidak pernah terekam. Aplikasi yang ditutup lalu dibuka lagi tetap diikuti.
- Waktu frame pertama dicatat kamera, jadi posisi langkah di video tepat.
- Diuji 30 Desember 2026 di macOS 15.8 (Apple silicon, satu layar Retina), Xcode 26.3, driver 5.7.1, dengan aplikasi SwiftUI: masuk dengan sandi dan OTP, dua jendela, aplikasi dibuka ulang, tes gagal, dan jendela asing yang menutupi aplikasi.
- Tiap aksi menambah sekitar 1,5 detik, karena driver ditanya tentang elemennya satu per satu.

**Yang dipakai untuk Windows:** proxy yang sama (`run_appium_replay.mjs --windows`), ditambah kamera sendiri (`win_camera.cs`, dikompilasi dengan `csc.exe` bawaan Windows saat tes mulai).
- Perekam bawaan driver (ffmpeg `gdigrab`) mengambil seluruh desktop, jadi tidak dipakai. Kamera meminta tiap jendela aplikasi menggambar dirinya sendiri (`PrintWindow`), sehingga jendela lain tidak pernah ikut, walau menutupinya.
- Yang direkam adalah satu monitor dengan hanya jendela aplikasi di atasnya. Setelah tes selesai, video dipotong ke bagian yang dipakai jendela-jendela itu. Karena itu jendela masuk yang terpisah, dialog, dan jendela yang dipindah tetap ada di video. Posisi langkahnya dikirim sebagai `videoBox` + `videoViewport`.
- WinForms tetap melaporkan posisi kolom yang disembunyikan, jadi penutup kolom rahasia juga melihat `IsOffscreen`. Aplikasi yang menyebut kolom "tersembunyi" padahal sedang diketik tidak dipercaya.
- Diuji 30 Desember 2026 di Windows 10 Pro, driver 1.5.0, Appium 3.9.1, dengan aplikasi contoh WinForms, WPF, dan Win32: masuk dengan sandi dan OTP, daftar pilihan, jendela kedua, jendela masuk terpisah, jendela penuh, kotak pesan, jendela dipindah, aplikasi dibuka ulang, tes gagal, dan jendela asing yang menutupi aplikasi.

**Belum dikerjakan:**
- iOS: jalurnya sama, tetapi belum diuji dan butuh Mac, termasuk di CI.
- Info perangkat (platform, nama, versi OS, versi aplikasi) beserta filternya di aplikasi web.
- Katalog skenario untuk tes Appium.
- Request network: perlu proxy (mis. mitmproxy) dan sertifikat di perangkat, dan gagal pada certificate pinning. Jadikan opsional.
- Uji Electron di Linux.
- macOS asli: uji dengan dua monitor, layar non-Retina, Mac Intel, dan kolom rahasia di jendela yang digulir.
- Windows asli: uji dengan Windows 11, skala tampilan selain 100%, dua monitor, dan aplikasi Microsoft Store.
- Maestro bila perlu.
