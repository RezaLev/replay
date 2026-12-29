# Catatan update

## 29 Desember 2026: Panduan mobile dilengkapi (tanpa kit baru)

- Bagian **Aplikasi mobile** di halaman Panduan sekarang memuat perbandingan emulator, HP wireless, dan HP kabel, serta langkah menyiapkan masing-masing.
- Ada 5 tanya jawab mobile baru: HP tidak terdeteksi, ffmpeg tidak ditemukan, aplikasi pembantu Appium, aplikasi dipasang ulang, dan rekaman yang tidak muncul.
- `README.md` menjelaskan cara merekam aplikasi Android.

## 29 Desember 2026: salinan lokal dihapus setelah terunggah (kit `4771a13a91c2`)

- **Rekaman yang sudah lengkap di server tidak lagi menumpuk di komputer.** Kit menghapus salinan lokalnya setelah jawaban server cocok dengan yang dikirim: video, jumlah log, skema, serta langkah dan gambar Panduan.
- Salinan tetap disimpan bila unggahan gagal, belum terbukti lengkap (sebabnya dicetak), atau rekaman punya catatan lokal. `REPLAY_KEEP_LOCAL=1` mematikan penghapusan.
- Rekaman lama dari unggahan sebelumnya tidak ikut dihapus. Rekaman di `recordings/` milik repo Replay sendiri juga tidak disentuh.
- Batas di tool MCP `request_upload` disamakan dengan server: 500 MB per rekaman, 300 gambar, 1 MB per gambar.
- Tidak ada migrasi database.

## 29 Desember 2026: rekaman aplikasi mobile Android (kit `dcadbd4b2562`)

- **Tes Appium sekarang bisa direkam** dengan `run_appium_replay.mjs`: video layar HP, Timeline, Skema, dan Panduan bergambar, sama seperti tes web. Berlaku untuk aplikasi native, Flutter, dan React Native/Expo, dengan klien Appium bahasa apa pun.
- **Setup menanyakan jenis pengujian dulu** (Web, Mobile, atau Desktop, boleh lebih dari satu) dan hanya memasang yang dipilih. Petunjuk mobile ada di skill terpisah `replay-mobile`. Perekam Desktop belum tersedia.
- **Perangkat dipilih setiap kali menguji:** `--device emulator`, `wireless`, atau `usb`. Pilihan hanya diingat bila diminta (`--save-device`), per proyek di komputer itu.
- Emulator dijalankan read-only, sehingga datanya tidak berubah. Di HP, aplikasi pembantu Appium yang dipasang sesi itu dihapus lagi setelah tes (`--keep-helpers` untuk membiarkannya).
- Kolom rahasia ditutup di video dan gambar sebelum disimpan atau diunggah. Karena itu **ffmpeg wajib ada**; tanpa ffmpeg runner berhenti di awal.
- Pemutar, thumbnail, dan Panduan menampilkan rekaman potret dengan utuh.
- Rekaman web tidak berubah. Tidak ada migrasi database.

Diuji di macOS dengan aplikasi Expo sungguhan, di emulator Android 15 dan HP Xiaomi Android 14 (USB dan wireless). Belum diuji: iOS, runner di Windows dan Linux, dan tes lebih dari 3 menit.

## 29 Desember 2026: batas unggah dinaikkan (kit `c79d6fef1415`)

- **Satu rekaman boleh sampai 500 MB**, yaitu video dan gambar Panduan digabung (dulu video 250 MB dan semua gambar 6 MB). Tiap gambar boleh sampai 1 MB (dulu 512 KB), dan satu rekaman boleh punya 300 gambar (dulu 200).
- Gambar Panduan diunggah 6 sekaligus, dan sesi unggah berlaku 30 menit (dulu 10 menit).
- Gambar Panduan sekarang ikut dihitung dalam batas penyimpanan 9,5 GB. Rekaman lama masih tercatat ukuran videonya saja.
- Perlu kit terbaru: kit lama masih berhenti di 6 MB. Tidak ada migrasi database.

## 29 Desember 2026: ekspektasi `expect.soft(...)` menyebut elemennya (kit `e09b8530440c`)

- Pemeriksaan yang ditulis dengan `expect.soft(...)` dulu tampil sebagai "Elemen terlihat di layar" tanpa nama elemen. Sekarang elemennya disebut, misalnya `expect.soft(page.locator('input[name="username"]')).toBeVisible()` menjadi "Kolom **username** terlihat di layar".
- Hanya berlaku untuk rekaman baru; rekaman lama perlu direkam ulang.

## 28 Desember 2026: judul langkah dari regex terbaca wajar (kit `2685b5d579ec`)

- Nama elemen yang ditulis sebagai regex di tes tidak lagi tampil sebagai potongan pola: `/RBIA( \d+)?/` dulu menjadi "RBIA( d+)?", sekarang **RBIA**. Bagian yang berubah-ubah tampil sebagai "…", misalnya "Halaman … dari …".
- Regex yang berisi koma atau kurung tidak lagi terpotong (`/Halo, Budi/` dulu menjadi "/Halo").
- Hanya berlaku untuk rekaman baru; judul langkah di rekaman lama tidak berubah.

## 28 Desember 2026: import skenario dari file .ts (tanpa kit baru)

- Tab Skema punya tombol **Import skenario** untuk pemilik folder: pilih file tes Playwright (`.ts`/`.js`) atau folder tesnya, lihat pratinjaunya, lalu simpan. Skenario yang belum punya rekaman tampil sebagai **Belum dijalankan**.
- File dibaca di browser: tesnya tidak dijalankan dan kodenya tidak diunggah. Judul yang baru diketahui saat tes berjalan dilewati dan disebutkan barisnya.
- Memakai API dan tabel yang sudah ada; tidak ada migrasi database.

## 28 Desember 2026: pembaruan kit tidak menghapus rekaman lokal (kit `a52bc974740d`)

- Petunjuk pembaruan kit dulu menghapus seluruh folder skill, termasuk `recordings/` yang berisi rekaman lokal. Sekarang kit baru disalin menimpa berkas lama tanpa menghapus apa pun (SKILL.md, agent-setup.txt, halaman Panduan, dan pesan "kit sudah usang").

## 28 Desember 2026: Windows didukung (kit `7543cde0942c`)

- **Merekam langsung di Windows sekarang bisa**, tanpa WSL. Runner menjalankan `npx`, `pnpm`, dan `yarn` dengan benar, termasuk untuk folder berspasi dan argumen seperti `--grep "a|b"`.
- **Python dicari otomatis** (`python`, `py -3`, atau `python3`), juga untuk `npm run build` dan `npm test`. Bila Python 3.9+ tidak ada, runner berhenti di awal dengan petunjuk pemasangan (berlaku di semua OS; dulu tes tetap jalan tetapi hasilnya tidak tersimpan).
- **Bila penyimpanan rekaman gagal dijalankan, runner keluar dengan kode galat** walau tesnya lulus.
- **Memindahkan rekaman bergambar Panduan** di server lokal tidak gagal lagi (`EPERM`).
- Petunjuk pasang dan perbarui kit punya versi PowerShell (SKILL.md, agent-setup.txt, halaman Panduan, dan pesan "kit sudah usang").

Diuji di Windows 10 Pro, Node 24.20, Python 3.13, Playwright 1.66.1, Chromium: semua tes repo (92 Python, 70 Node), build, dan alur lengkap dari pasang kit sampai putar video. Belum diuji: Windows 11, WSL, serta E2E repo (butuh bash, Docker, dan psql).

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
| Windows | Didukung langsung sejak kit `7543cde0942c` (lihat update 28 Desember 2026) |
| Node.js | 20 ke atas (syarat Playwright 1.66) |
| Python | 3.9 ke atas |
| Playwright | 1.64 ke atas supaya outline dan jeda aktif (lihat update di atas); di bawah itu blur dirancang tetap jalan, tanpa jeda |
| Browser | Chromium |

Untuk menonton rekaman cukup browser modern di OS apa pun.

Yang sudah diuji: Windows 10 Pro (Node 24.20, Python 3.13), macOS 15, Python 3.9 (pengolahan rekaman) dan 3.14, Playwright 1.66.1, Chromium. WSL, Linux, Firefox, dan WebKit belum diuji. Syarat versi OS perlu dicek di dokumentasi Playwright untuk versi yang dipakai.

### Batasan
- Jeda ikut dihitung dalam `timeout` tes di `playwright.config` proyek (bawaan Playwright 30 detik per tes): 40 aksi menambah sekitar 16 detik.
- Rahasia yang tampil sebagai teks biasa di luar kolom isian perlu diberi atribut `data-replay-mask`.
- Di Firefox blur mungkin tidak berfungsi sepenuhnya; rekam alur berisi data kartu di Chromium.

## Rencana: rekaman mobile dan desktop (dicatat 28 Desember 2026; Android selesai 29 Desember 2026)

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
