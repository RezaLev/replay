# Catatan update

## 25 Desember 2026: kit `27311303cf09` (commit `29a5915`)

### Yang berubah
- **Kolom rahasia diblur otomatis saat merekam** (nomor kartu, masa berlaku, CVV, OTP, PIN, token) di video dan gambar Panduan, termasuk di dalam iframe. Nilainya juga disamarkan di teks langkah. Yang diblur adalah kotak pengganti, bukan karakter aslinya. Kolom kata sandi tetap bertitik seperti tampilan browser.
- **Jeda 0,4 detik sebelum tiap aksi** supaya sorotan elemen sempat terlihat. Ubah dengan `--pause 200`, matikan dengan `--pause 0` (ditulis sebelum `--`).
- **Posisi sorotan diperbaiki** untuk elemen di dalam iframe dan elemen yang baru terlihat setelah halaman digulir.

Hanya berlaku untuk rekaman baru lewat runner `run_playwright_replay.mjs` dengan kit versi ini. Rekaman lama tidak berubah; komputer lain dan CI yang memakai kit lama perlu memperbarui kitnya.

### Kebutuhan untuk merekam

| Kebutuhan | Versi |
|---|---|
| macOS | Mengikuti Playwright; versi terbarunya umumnya butuh macOS 14 ke atas |
| Linux | Mengikuti Playwright; umumnya Ubuntu 22.04/24.04 atau Debian 12 ke atas |
| Windows | Lewat WSL. Runner kemungkinan besar belum jalan langsung di Windows |
| Node.js | 20 ke atas (syarat Playwright 1.66) |
| Python | 3.9 ke atas |
| Playwright | 1.59 ke atas supaya jeda aktif; di bawah itu blur dirancang tetap jalan, tanpa jeda |
| Browser | Chromium |

Untuk menonton rekaman cukup browser modern di OS apa pun.

Yang sudah diuji: macOS 15, Python 3.9 (pengolahan rekaman) dan 3.14, Playwright 1.66.1, Chromium. Windows, WSL, Linux, Firefox, dan WebKit belum diuji. Syarat versi OS perlu dicek di dokumentasi Playwright untuk versi yang dipakai.

### Batasan
- Jeda ikut dihitung dalam `timeout` tes di `playwright.config` proyek (bawaan Playwright 30 detik per tes): 40 aksi menambah sekitar 16 detik.
- Rahasia yang tampil sebagai teks biasa di luar kolom isian perlu diberi atribut `data-replay-mask`.
- Di Firefox blur mungkin tidak berfungsi sepenuhnya; rekam alur berisi data kartu di Chromium.
- Popup Midtrans asli belum direkam ulang dengan versi ini.
