# Catatan update

## 25 Desember 2026: kontrol pemutar video (tanpa kit baru)

- Tombol panah di samping putar/jeda sekarang membuka **video sebelumnya/berikutnya** di daftar putar. Tombol ini hanya tampil bila rekaman dibuka dari tab Batch atau Skema.
- **Tombol ← →** di keyboard pindah ke langkah sebelumnya/berikutnya (dulu mundur/maju 5 detik).
- Tombol maju/mundur 1 frame dihapus dari pemutar; pintasan `,` dan `.` tetap ada.
- Di layar penuh ada tombol **Daftar putar** untuk memilih video lain tanpa keluar dari layar penuh, dan judul rekaman tampil di kiri atas.
- Tampilan **Panduan** punya tombol rekaman sebelumnya/berikutnya dan daftar putar; rekaman yang dipilih langsung terbuka di Panduan.

## 25 Desember 2026: outline digambar Playwright (kit `2af99aa5584f`)

- **Outline elemen sekarang ada di dalam videonya**, digambar Playwright saat merekam selama 0,4 detik sebelum tiap aksi. Karena itu outline ikut di video yang diunduh dan tidak bisa dimatikan penonton. Tombol **Sorotan** di pemutar hanya mengatur label langkahnya.
- Posisi bawaan Playwright dikoreksi untuk kolom di dalam iframe (mis. form kartu) dan kolom di luar layar.
- Butuh **Playwright 1.64 ke atas**. Di versi lebih lama tidak ada jeda, dan outline digambar pemutar Replay seperti sebelumnya.
- Memperbaiki kit `27311303cf09`: di Playwright 1.59 sampai 1.63, judul aksi bawaan Playwright bisa muncul di video dan memuat nilai yang diketik.
- `--pause 0` mematikan outline sekaligus jedanya.
- Rekaman lama tetap memakai sorotan dari pemutar.
- Kit `6709d4ab1bfc` memperbaiki logo/gambar yang tampil rusak di foto Panduan bila belum selesai dimuat saat aksi terjadi.
- Kit `43e73dd5869d`: data kartu di tab Request (nomor, CVV, bulan dan tahun masa berlaku) disamarkan berdasarkan nama kolomnya, di kit dan di server. Digit awal/akhir kartu dari respons penyedia pembayaran (`masked_card`) tetap terlihat.
- Popup Midtrans asli sudah direkam ulang: nomor kartu dan masa berlaku blur, outline pas, popup tampil di Panduan.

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
| Playwright | 1.64 ke atas supaya outline dan jeda aktif (lihat update di atas); di bawah itu blur dirancang tetap jalan, tanpa jeda |
| Browser | Chromium |

Untuk menonton rekaman cukup browser modern di OS apa pun.

Yang sudah diuji: macOS 15, Python 3.9 (pengolahan rekaman) dan 3.14, Playwright 1.66.1, Chromium. Windows, WSL, Linux, Firefox, dan WebKit belum diuji. Syarat versi OS perlu dicek di dokumentasi Playwright untuk versi yang dipakai.

### Batasan
- Jeda ikut dihitung dalam `timeout` tes di `playwright.config` proyek (bawaan Playwright 30 detik per tes): 40 aksi menambah sekitar 16 detik.
- Rahasia yang tampil sebagai teks biasa di luar kolom isian perlu diberi atribut `data-replay-mask`.
- Di Firefox blur mungkin tidak berfungsi sepenuhnya; rekam alur berisi data kartu di Chromium.
