# Changelog

Perubahan Replay per versi, terbaru di atas. Isi file ini tampil di halaman Changelog; cara merilis ada di docs/operations.md.

## 1.21.0 (2026-12-31): Peringatan akses untuk penerima tugas Timebox

- **Dialog Buat tugas Timebox memberi tahu kalau orang yang Anda pilih belum bisa membuka rekamannya.** Pemilik folder bisa langsung membagikannya dari sana: **Bagikan folder** atau **Rekaman ini saja**. Orang yang belum punya akun Replay dikirimi undangan registrasi.

## 1.20.3 (2026-12-31): Header pengaman di Cloudflare

- **Server Replay di Cloudflare kini mengirim header pengaman di semua halaman**, sama seperti server Node: hanya skrip dan file dari Replay sendiri yang dimuat, dan halamannya tidak bisa ditampilkan di dalam situs lain.

## 1.20.2 (2026-12-31): Timebox hanya muncul bila diaktifkan

- **Server yang tidak mengaktifkan Timebox tidak lagi menampilkannya**: tombol di rekaman gagal, pilihan di menu, bagian di Pengaturan, dan penjelasan di Panduan ikut hilang. Admin server menyalakannya dengan mengisi `TIMEBOX_TOKEN_KEY`.

## 1.20.1 (2026-12-31): Dropdown dan kalender yang seragam

- **Semua dropdown di formulir dan kolom Tenggat memakai tampilan Replay sendiri**, bukan bawaan browser, jadi bentuknya sama di Chrome, Safari, Firefox, dan ponsel. Semuanya bisa dipakai lewat keyboard, dan kalender punya tombol Hari ini, Besok, dan Hapus.
- **Berpindah halaman dengan cepat di Safari dan Firefox tidak lagi melempar Anda ke halaman login** padahal masih login. Koneksi yang terputus sebentar juga dicoba lagi dulu.

## 1.20.0 (2026-12-31): Penerima tugas, tenggat, dan poin Timebox

- **Dialog Buat tugas Timebox punya tiga kolom baru:** Ditugaskan ke, Tenggat, dan Poin (perkiraan jam). Semuanya boleh dikosongkan. Pilihan orangnya mengikuti anggota proyek Timebox yang dipilih.

## 1.19.0 (2026-12-31): Proyek Timebox per folder

- **Tiap folder bisa punya proyek Timebox default**, lewat menu ⋯ folder → **Proyek Timebox**. Proyek itu langsung terpilih saat membuat tugas dari rekaman gagal di folder tersebut, juga untuk orang yang Anda beri akses. Menunya muncul setelah Timebox terhubung.

## 1.18.0 (2026-12-31): Timebox bisa dengan API key

- **Timebox bisa dihubungkan dengan API key**, selain lewat halaman izin. Buat key di Timebox (Settings → API keys, akses create dan read), lalu tempel lewat **Pakai API key** di Pengaturan atau di dialog Buat tugas Timebox. Key disimpan terenkripsi.
- **Setelah tugas dibuat, muncul tautan langsung ke tugasnya di Timebox.**
- Petunjuk di kolom penerima Notifikasi email tidak lagi terpotong di layar ponsel.

## 1.17.0 (2026-12-31): Cari penerima email dan analisis yang ditawarkan dulu

Kit `a44016e883cf`

- **Kolom penerima di Notifikasi email sekarang bisa mencari.** Pilihannya orang yang sudah punya akses dan email yang pernah Anda pakai di folder lain. Pengguna yang belum punya akses ke folder ikut tampil dengan keterangannya.
- **Mengetik `@` di diskusi memberi tahu bila belum ada orang yang bisa disebut**, atau bila tidak ada yang cocok.
- **Agent menawarkan analisis setelah merekam tes yang gagal.** Sebelumnya agent langsung menganalisis tanpa bertanya. Perbarui kit untuk mendapatkannya.

## 1.16.1 (2026-12-31): Tab folder lebih rapi

- **Tab Skema sekarang paling kiri**, karena memang terbuka pertama. Urutannya: Skema, Rekaman, Batch, Tren. Di folder publik urutannya tetap.
- **Tab yang terbuka tersimpan di alamat halaman.** Muat ulang tidak lagi kembali ke Skema, dan alamat tab Tren atau Batch bisa dikirim ke orang yang punya akses ke folder.
- **Tingkat keberhasilan ditulis sama di semua tempat**, misalnya 91,7%, termasuk di laporan PDF dan Markdown.

## 1.16.0 (2026-12-31): Tren, diskusi, dugaan AI, dan hapus otomatis

Kit `185dfb5b3101`

- **Tempat sampah sekarang dikosongkan otomatis: rekaman terhapus permanen setelah 30 hari di sana.** Rekaman yang sudah ada di Tempat sampah mendapat 30 hari penuh sejak versi ini.
- **Hapus otomatis per folder** lewat menu ⋯ folder: rekaman yang lebih lama dari 30, 60, 90, 180, atau 365 hari pindah ke Tempat sampah. Bawaannya mati, dan rekaman yang diarsipkan tidak ikut.
- **Tab Tren di folder**: tingkat keberhasilan per minggu, tes yang paling sering gagal, dan tes yang makin lambat.
- **Diskusi di langkah rekaman**: balas catatan dan sebut orang dengan `@`. Diskusi tidak tampil di tautan publik.
- **Dugaan AI untuk rekaman gagal.** Tombol **Salin prompt analisis** memberi agent Anda bahan untuk mencari penyebabnya. Hasilnya tampil di halaman rekaman, dan tiap buktinya bisa diklik ke detik terkait.
- **Email saat ada tes gagal**: satu email per batch, diatur di menu ⋯ folder → **Notifikasi email**. Bawaannya mati, dan penerimanya boleh orang yang tidak punya akun Replay.
- **Buat tugas Timebox dari rekaman gagal**, bila server mengaktifkannya. Di server lain ada tombol **Salin untuk Timebox**.
- **Status Tidak stabil hanya melihat 5 percobaan terakhir**, jadi tes yang sudah diperbaiki tidak terus ditandai.
- Di ponsel, judul rekaman tampil sampai dua baris dan tidak lagi cepat terpotong.
- Server Node tidak lagi mati saat koneksi ke Postgres terputus, misalnya ketika Postgres di-restart.
- Perbarui kit agar agent Anda bisa menyimpan dugaan penyebab. Cara merekam tidak berubah.

## 1.15.0 (2026-12-30): Rekaman yang dihapus bisa dipulihkan

Kit `fd390793c036`

- **Hapus rekaman sekarang memindahkannya ke Tempat sampah.** Sebelumnya rekaman langsung hilang permanen. Berlaku juga untuk agent yang menghapus lewat MCP.
- **Di Tempat sampah, tiap rekaman punya tombol Pulihkan dan Hapus permanen**, dan di atas halaman ada **Pulihkan semua** serta **Hapus semua**. Yang ikut hanya rekaman di folder milik Anda.
- **Tautan publik rekaman langsung mati saat dihapus** dan tidak aktif lagi setelah dipulihkan. Akses pengguna yang pernah diberi tetap ada setelah dipulihkan.
- Rekaman di Tempat sampah masih memakai kuota penyimpanan sampai dihapus permanen.
- Menghapus folder juga menghapus permanen rekamannya yang ada di Tempat sampah. Dialognya sekarang memberi tahu jumlahnya.
- **PDF laporan dan PDF Panduan lebih rapi**, dengan logo Replay dan judul yang lebih jelas. Di PDF laporan, langkah bernomor sekarang tampil per baris.
- Di folder publik, tombol salin perintah disembunyikan dan halaman rekaman mengikuti lebar halaman folder.
- Kit hanya berubah di petunjuknya, jadi memperbaruinya tidak mendesak.

## 1.14.0 (2026-12-30): Halaman Panduan lebih mudah diikuti

Kit `7ac104ef964d`

- **Daftar isi Panduan sekarang ada di ponsel dan tablet**, melayang di bawah layar bersama tombol **Ke atas**.
- **Jalur baru untuk penonton**: kartu **Menonton & berbagi**. Bagian Membaca hasil dan Berbagi pindah ke depan, sebelum Mobile, Desktop, dan CI.
- **Playwright manual ditulis ulang dari nol**: unduh kit, siapkan config, jalankan, lalu periksa hasilnya. Mulai cepat menjelaskan tanda bahwa rekaman berhasil terkirim.
- **Penjelasan baru**: mengulang tes yang gagal, mengarsipkan dan menghapus rekaman, arti Kit, Wrapper, MCP, dan Flaky, serta satu daftar **Batas dan kuota**.
- **Tiap bagian Panduan punya tautan sendiri**, misalnya `/panduan#guide-share`, jadi bisa dikirim ke orang lain.
- Di ponsel, tabel Panduan tampil sebagai kartu sehingga semua kolom terbaca tanpa digeser.
- Panel Mulai di sini tidak lagi menutupi halaman Panduan. Buka dari sidebar bila diperlukan.
- Kit hanya berubah di petunjuknya; cara merekam tetap sama, jadi memperbaruinya tidak mendesak.

## 1.13.4 (2026-12-30): Link publik folder bisa dibuka lagi

- **Link publik folder di versi Cloudflare sekarang terbuka tanpa login.** Sebelumnya pengunjung malah diarahkan ke halaman masuk. Link publik satu rekaman tidak terkena masalah ini.

## 1.13.3 (2026-12-30): Rekaman aplikasi native lebih ringkas

- **Tombol salin perintah tidak lagi muncul untuk rekaman Android, Mac, dan Windows native**, karena perintahnya hanya berlaku untuk tes Playwright. Di tab Batch dan Skema, perintah ulang hanya berisi tes web dan Electron.
- **Panel Network dan Console disembunyikan di rekaman native.** Daftar Langkah menempati kolom kanan, dan nama langkah yang panjang tampil utuh. Penanda error tetap ada di timeline dan langkah.
- Berlaku juga di link publik dan untuk rekaman lama. Rekaman web dan Electron tidak berubah.

## 1.13.2 (2026-12-30): Mulai di sini pindah ke sidebar

- **Tombol Mulai di sini sekarang ada di sidebar**, di atas Panduan, lengkap dengan hitungan langkahnya. Di ponsel, tombolnya ada di menu ☰. Tombol yang melayang di atas halaman dihapus.
- Panelnya sekarang terang seperti halaman lain, dan videonya langsung menampilkan isi tanpa layar putih di awal.
- **Tampilkan lagi** di Pengaturan tidak lagi menghapus centang langkah yang sudah selesai.
- Di ponsel, langkah yang sedang dibuka selalu terlihat utuh.
- **Rekaman yang gagal tampil lebih dulu** di daftar rekaman, lalu yang terbaru. Di tab Batch, batch yang punya tes gagal juga ada di atas.
- **Tabel Batch tidak lagi melebar melewati halaman** di layar kecil. Tombol salin perintah di tiap batch sekarang berupa ikon dan jumlah tes yang gagal.
- **Halaman 404** untuk alamat, folder, atau rekaman yang tidak ada. Sebelumnya Replay diam-diam menampilkan Semua rekaman.

## 1.13.1 (2026-12-30): Gabungan 1.12.1 dan 1.13.0

Kit `b3f1ea7f763c`

- Berisi petunjuk Mobile dan Desktop yang dibetulkan di 1.12.1, serta panel **Mulai di sini** dan tombol salin perintah dari 1.13.0.
- Untuk mendapatkan petunjuk yang baru, perbarui kit agen di proyek Anda.

## 1.13.0 (2026-12-30): Mulai di sini dan salin perintah ulang

- **Panel Mulai di sini** di kiri bawah: 6 langkah awal (API key, rekaman pertama, putar rekaman, Skema, CI, bagikan hasil) dengan tombol langsung ke tiap langkah. Langkah yang sudah dikerjakan tercentang otomatis.
- Panel bisa diperkecil menjadi tombol **Mulai di sini** dan muncul otomatis selama belum ada rekaman. Menutupnya sebelum selesai meminta konfirmasi; tampilkan lagi dari **Pengaturan**. Setelah semua langkah selesai, panel menampilkan layar **Langkah awal selesai** sekali, lalu hilang setelah **Mengerti** atau ✕.
- **Salin perintah: ulang yang gagal** di kanan tab Skema dan di tiap batch: menyalin perintah `npx playwright test` yang hanya menjalankan ulang tes yang gagal. Arahkan kursor ke tombol untuk melihat perintahnya.
- **Salin perintah jalankan** di menu ⋯ tiap rekaman: menyalin perintah untuk menjalankan skenario itu saja, apa pun hasilnya. Cocok untuk diberikan ke AI agent.

## 1.12.1 (2026-12-30): Petunjuk Mobile dan Desktop dibetulkan

Kit `b3f1ea7f763c`

- **Versi Node.js untuk tes lewat Appium dibetulkan** (Android, macOS asli, Windows asli): 22.23.4+, 24.22.1+, atau 26.12.1+. Sebelumnya tertulis Node.js 20, yang tidak didukung WebdriverIO dan Appium terbaru. Tes web dan Electron tetap cukup dengan Node.js 20.
- **Petunjuk untuk tes di folder `e2e/`** ditambahkan, supaya rekamannya tidak masuk ke folder lain di Replay.
- **Batas penutupan kolom rahasia ditulis jelas:** yang ditutup hanya kolom yang diisi tes. Di Android, ketikan lewat `driver.keys` dan tombol angka tetap terlihat, jadi pakai data dummy.
- Contoh kode Android, macOS, dan Windows sekarang lengkap, dari menyambung ke `APPIUM_URL` sampai menutup sesi.
- Langkah menyiapkan emulator, HP wireless, dan driver Mac dilengkapi supaya agen tidak berhenti menunggu jawaban.
- Perintah pemasangan ffmpeg di Windows sekarang menunjuk ke satu paket yang pasti.
- Untuk mendapatkannya, perbarui kit agen di proyek Anda.

## 1.12.0 (2026-12-30): Rekam aplikasi Windows

Kit `54fed35b0a82`

- **Aplikasi Windows asli bisa direkam:** WinForms, WPF, dan Win32, lewat Appium dengan `--windows --allow-screen`. Hasilnya sama dengan tes lain: video, langkah, Skema, dan Panduan bergambar.
- **Hanya jendela aplikasi yang dites yang direkam**, walau tertutup jendela lain. Dialog, daftar pilihan, jendela kedua, dan jendela masuk yang terpisah ikut di video.
- Kolom sandi, OTP, PIN, dan token ditutup di video dan gambar, seperti di Android dan Mac.
- Selain driver Appium dan ffmpeg, tidak ada yang perlu dipasang. Sudah diuji di Windows 10; Windows 11 dan aplikasi Microsoft Store belum.
- **Tes Android dari komputer Windows sudah diuji** di HP lewat USB.
- **Server Appium tidak lagi tertinggal di Windows.** Dulu tiap tes Appium menyisakan satu proses `node` yang terus berjalan. Bila pernah merekam tes Android di Windows, restart komputer sekali untuk membersihkannya.
- **Panduan agen mengingatkan soal isi otomatis di HP:** dialog "Simpan sandi" dari Google bisa memperlihatkan alamat Gmail Anda di video dan menghalangi tes berikutnya.
- **Video aplikasi Mac lebih tajam:** lebarnya sekarang sampai 1280 piksel, dulu 720.
- Untuk mendapatkannya, perbarui kit agen di proyek Anda.

## 1.11.1 (2026-12-30): Rekaman aplikasi Mac diperbaiki

Kit `cfd90dccdd05`

- **Rekaman aplikasi macOS asli sudah diuji di aplikasi sungguhan**, dan hasilnya diperbaiki. Dulu videonya tertutup lapisan gelap "Automation Running" dari macOS.
- **Hanya jendela aplikasi yang dites yang direkam.** Notifikasi dan aplikasi lain tidak lagi ikut terlihat, juga di gambar Panduan. Karena itu butuh macOS 14 ke atas, dan opsi `--screen-device` dihapus.
- **Tes aplikasi Mac lebih cepat:** setelah kolom sandi hilang dari layar, tiap pengisian kolom tidak lagi tertahan sekitar 9 detik.
- Aplikasi Mac yang ditutup lalu dibuka lagi di tengah tes tetap terekam, dan posisi langkah di videonya sekarang tepat.
- **Electron sudah diuji di Windows.** Strip abu-abu yang kadang muncul di bawah videonya sudah hilang.
- Untuk mendapatkannya, perbarui kit agen di proyek Anda.

## 1.11.0 (2026-12-30): Rekam aplikasi desktop

Kit `838f7a014311`

- **Rekam aplikasi desktop Electron:** tes Playwright yang memakai `_electron.launch()` langsung bisa direkam tanpa diubah, lengkap dengan video jendela, langkah, Skema, dan Panduan. Kolom rahasia ditutup sebelum rekaman mulai. Butuh Playwright 1.64 ke atas; baru diuji di macOS.
- **Aplikasi macOS asli (belum diuji di aplikasi sungguhan):** direkam lewat Appium dengan `--mac --allow-screen`. Yang disimpan hanya bagian jendela aplikasi, tetapi notifikasi yang menutupinya ikut terlihat.
- **Setup menanyakan Web, Mobile, atau Desktop:** skill `replay-desktop` dipasang hanya bila Anda memilih Desktop.
- **Tab Batch menampilkan waktu Selesai** di samping Mulai, dihitung dari rekaman yang berakhir paling akhir. Bila ada rekaman tanpa waktu selesai, tertulis "Setelah …".
- **Tab Skema menampilkan kapan tiap skenario pertama tercatat** di Replay (import atau rekaman pertama). Tanggalnya tidak berubah saat skenario diimpor ulang, dan ikut di ekspor CSV dan Excel.
- **Sisi kanan tidak lagi kosong:** di ponsel, tombol di header folder turun ke baris baru sehingga halaman tidak bergeser ke samping. Di layar lebar, halaman Changelog, Panduan, Pengaturan, dan Pengguna & akses sekarang berada di tengah.
- Server Cloudflare perlu migrasi database `workers/migrate-2026-12-30.sql` sebelum deploy. Server Node/Postgres menyesuaikan sendiri.

## 1.10.0 (2026-12-29): Logo baru

- **Replay punya logo baru:** huruf R yang lubangnya tombol putar. Logo ini tampil di sidebar, halaman masuk, halaman publik, dan ikon tab browser.
- Ikon tab browser sekarang memakai ungu yang sama dengan aplikasinya.
- Ikon tombol pemutar dan ikon tab browser sekarang muncul juga di server share terpisah, yang dulu tidak menyajikan file ikon.

## 1.9.1 (2026-12-29): Ringkasan rekaman tidak lagi bertabrakan

- Titik hasil 10 tes terakhir di kartu **Tingkat keberhasilan** dulu melewati garis pembatas kolom, misalnya saat angkanya 100,0%. Sekarang titiknya selalu berada di dalam kolomnya, dan pindah ke bawah angka bila ruangnya sempit.

## 1.9.0 (2026-12-29): Changelog dan nomor versi

- **Nomor versi Replay tampil di sidebar**, di menu **Changelog**. Klik untuk membaca perubahan tiap versi.
- Versi sebelumnya diberi nomor mulai dari 1.0.0 dan ditandai di Git (`v1.0.0`, `v1.1.0`, dan seterusnya).
- Nomor versi Replay terpisah dari versi kit. Kit hanya perlu diperbarui bila kode kitnya berubah.

## 1.8.1 (2026-12-29): Panduan mobile dilengkapi

- Bagian **Aplikasi mobile** di halaman Panduan sekarang memuat perbandingan emulator, HP wireless, dan HP kabel, serta langkah menyiapkan masing-masing.
- Ada 5 tanya jawab mobile baru: HP tidak terdeteksi, ffmpeg tidak ditemukan, aplikasi pembantu Appium, aplikasi dipasang ulang, dan rekaman yang tidak muncul.
- `README.md` menjelaskan cara merekam aplikasi Android.

## 1.8.0 (2026-12-29): Salinan lokal dihapus setelah terunggah

Kit `4771a13a91c2`

- **Rekaman yang sudah lengkap di server tidak lagi menumpuk di komputer.** Kit menghapus salinan lokalnya setelah jawaban server cocok dengan yang dikirim: video, jumlah log, skema, serta langkah dan gambar Panduan.
- Salinan tetap disimpan bila unggahan gagal, belum terbukti lengkap (sebabnya dicetak), atau rekaman punya catatan lokal. `REPLAY_KEEP_LOCAL=1` mematikan penghapusan.
- Rekaman lama dari unggahan sebelumnya tidak ikut dihapus. Rekaman di `recordings/` milik repo Replay sendiri juga tidak disentuh.
- Batas di tool MCP `request_upload` disamakan dengan server: 500 MB per rekaman, 300 gambar, 1 MB per gambar.
- Tidak ada migrasi database.

## 1.7.0 (2026-12-29): Rekaman aplikasi mobile Android

Kit `dcadbd4b2562`

- **Tes Appium sekarang bisa direkam** dengan `run_appium_replay.mjs`: video layar HP, Timeline, Skema, dan Panduan bergambar, sama seperti tes web. Berlaku untuk aplikasi native, Flutter, dan React Native/Expo, dengan klien Appium bahasa apa pun.
- **Setup menanyakan jenis pengujian dulu** (Web, Mobile, atau Desktop, boleh lebih dari satu) dan hanya memasang yang dipilih. Petunjuk mobile ada di skill terpisah `replay-mobile`. Perekam Desktop belum tersedia.
- **Perangkat dipilih setiap kali menguji:** `--device emulator`, `wireless`, atau `usb`. Pilihan hanya diingat bila diminta (`--save-device`), per proyek di komputer itu.
- Emulator dijalankan read-only, sehingga datanya tidak berubah. Di HP, aplikasi pembantu Appium yang dipasang sesi itu dihapus lagi setelah tes (`--keep-helpers` untuk membiarkannya).
- Kolom rahasia ditutup di video dan gambar sebelum disimpan atau diunggah. Karena itu **ffmpeg wajib ada**; tanpa ffmpeg runner berhenti di awal.
- Pemutar, thumbnail, dan Panduan menampilkan rekaman potret dengan utuh.
- Rekaman web tidak berubah. Tidak ada migrasi database.

Diuji di macOS dengan aplikasi Expo sungguhan, di emulator Android 15 dan HP Xiaomi Android 14 (USB dan wireless). Belum diuji: iOS, runner di Windows dan Linux, dan tes lebih dari 3 menit.

## 1.6.0 (2026-12-29): Batas unggah dinaikkan

Kit `a3f4803ddc60`

- **Satu rekaman boleh sampai 500 MB**, yaitu video dan gambar Panduan digabung (dulu video 250 MB dan semua gambar 6 MB). Tiap gambar boleh sampai 1 MB (dulu 512 KB), dan satu rekaman boleh punya 300 gambar (dulu 200).
- Gambar Panduan diunggah 6 sekaligus, dan sesi unggah berlaku 30 menit (dulu 10 menit).
- Gambar Panduan sekarang ikut dihitung dalam batas penyimpanan 9,5 GB. Rekaman lama masih tercatat ukuran videonya saja.
- Perlu kit terbaru: kit lama masih berhenti di 6 MB. Tidak ada migrasi database.

## 1.5.2 (2026-12-29): Ekspektasi `expect.soft(...)` menyebut elemennya

Kit `e09b8530440c`

- Pemeriksaan yang ditulis dengan `expect.soft(...)` dulu tampil sebagai "Elemen terlihat di layar" tanpa nama elemen. Sekarang elemennya disebut, misalnya `expect.soft(page.locator('input[name="username"]')).toBeVisible()` menjadi "Kolom **username** terlihat di layar".
- Hanya berlaku untuk rekaman baru; rekaman lama perlu direkam ulang.

## 1.5.1 (2026-12-28): Judul langkah dari regex terbaca wajar

Kit `2685b5d579ec`

- Nama elemen yang ditulis sebagai regex di tes tidak lagi tampil sebagai potongan pola: `/RBIA( \d+)?/` dulu menjadi "RBIA( d+)?", sekarang **RBIA**. Bagian yang berubah-ubah tampil sebagai "…", misalnya "Halaman … dari …".
- Regex yang berisi koma atau kurung tidak lagi terpotong (`/Halo, Budi/` dulu menjadi "/Halo").
- Hanya berlaku untuk rekaman baru; judul langkah di rekaman lama tidak berubah.

## 1.5.0 (2026-12-28): Import skenario dari file .ts

- Tab Skema punya tombol **Import skenario** untuk pemilik folder: pilih file tes Playwright (`.ts`/`.js`) atau folder tesnya, lihat pratinjaunya, lalu simpan. Skenario yang belum punya rekaman tampil sebagai **Belum dijalankan**.
- File dibaca di browser: tesnya tidak dijalankan dan kodenya tidak diunggah. Judul yang baru diketahui saat tes berjalan dilewati dan disebutkan barisnya.
- Pratinjau gambar di Panduan punya tombol untuk membuka rekaman sebelumnya atau berikutnya.
- Memakai API dan tabel yang sudah ada; tidak ada migrasi database.

## 1.4.1 (2026-12-28): Pembaruan kit tidak menghapus rekaman lokal

Kit `a52bc974740d`

- Petunjuk pembaruan kit dulu menghapus seluruh folder skill, termasuk `recordings/` yang berisi rekaman lokal. Sekarang kit baru disalin menimpa berkas lama tanpa menghapus apa pun (SKILL.md, agent-setup.txt, halaman Panduan, dan pesan "kit sudah usang").

## 1.4.0 (2026-12-28): Windows didukung

Kit `7543cde0942c`

- **Merekam langsung di Windows sekarang bisa**, tanpa WSL. Runner menjalankan `npx`, `pnpm`, dan `yarn` dengan benar, termasuk untuk folder berspasi dan argumen seperti `--grep "a|b"`.
- **Python dicari otomatis** (`python`, `py -3`, atau `python3`), juga untuk `npm run build` dan `npm test`. Bila Python 3.9+ tidak ada, runner berhenti di awal dengan petunjuk pemasangan (berlaku di semua OS; dulu tes tetap jalan tetapi hasilnya tidak tersimpan).
- **Bila penyimpanan rekaman gagal dijalankan, runner keluar dengan kode galat** walau tesnya lulus.
- **Memindahkan rekaman bergambar Panduan** di server lokal tidak gagal lagi (`EPERM`).
- Petunjuk pasang dan perbarui kit punya versi PowerShell (SKILL.md, agent-setup.txt, halaman Panduan, dan pesan "kit sudah usang").

Diuji di Windows 10 Pro, Node 24.20, Python 3.13, Playwright 1.66.1, Chromium: semua tes repo (92 Python, 70 Node), build, dan alur lengkap dari pasang kit sampai putar video. Belum diuji: Windows 11, WSL, serta E2E repo (butuh bash, Docker, dan psql).

## 1.3.0 (2026-12-25): Kontrol pemutar video

- Tombol panah di samping putar/jeda sekarang membuka **video sebelumnya/berikutnya** di daftar putar. Tombol ini hanya tampil bila rekaman dibuka dari tab Batch atau Skema.
- **Tombol ← →** di keyboard pindah ke langkah sebelumnya/berikutnya (dulu mundur/maju 5 detik).
- Tombol maju/mundur 1 frame dihapus dari pemutar; pintasan `,` dan `.` tetap ada.
- Di layar penuh ada tombol **Daftar putar** untuk memilih video lain tanpa keluar dari layar penuh, dan judul rekaman tampil di kiri atas.
- Tampilan **Panduan** punya tombol rekaman sebelumnya/berikutnya dan daftar putar; rekaman yang dipilih langsung terbuka di Panduan.

## 1.2.0 (2026-12-25): Outline digambar Playwright

Kit `43e73dd5869d`

- **Outline elemen sekarang ada di dalam videonya**, digambar Playwright saat merekam selama 0,4 detik sebelum tiap aksi. Karena itu outline ikut di video yang diunduh dan tidak bisa dimatikan penonton. Tombol **Sorotan** di pemutar hanya mengatur label langkahnya.
- Posisi bawaan Playwright dikoreksi untuk kolom di dalam iframe (mis. form kartu) dan kolom di luar layar.
- Butuh **Playwright 1.64 ke atas**. Di versi lebih lama tidak ada jeda, dan outline digambar pemutar Replay seperti sebelumnya.
- Memperbaiki kit `27311303cf09`: di Playwright 1.59 sampai 1.63, judul aksi bawaan Playwright bisa muncul di video dan memuat nilai yang diketik.
- `--pause 0` mematikan outline sekaligus jedanya.
- Rekaman lama tetap memakai sorotan dari pemutar.
- Kit `6709d4ab1bfc` memperbaiki logo/gambar yang tampil rusak di foto Panduan bila belum selesai dimuat saat aksi terjadi.
- Kit `43e73dd5869d`: data kartu di tab Request (nomor, CVV, bulan dan tahun masa berlaku) disamarkan berdasarkan nama kolomnya, di kit dan di server. Digit awal/akhir kartu dari respons penyedia pembayaran (`masked_card`) tetap terlihat.

## 1.1.0 (2026-12-25): Kolom rahasia diblur saat merekam

Kit `27311303cf09`

- **Kolom rahasia diblur otomatis saat merekam** (nomor kartu, masa berlaku, CVV, OTP, PIN, token) di video dan gambar Panduan, termasuk di dalam iframe. Nilainya juga disamarkan di teks langkah. Yang diblur adalah kotak pengganti, bukan karakter aslinya. Kolom kata sandi tetap bertitik seperti tampilan browser.
- **Jeda 0,4 detik sebelum tiap aksi** supaya sorotan elemen sempat terlihat. Ubah dengan `--pause 200`, matikan dengan `--pause 0` (ditulis sebelum `--`).
- **Posisi sorotan diperbaiki** untuk elemen di dalam iframe dan elemen yang baru terlihat setelah halaman digulir.

Hanya berlaku untuk rekaman baru lewat runner `run_playwright_replay.mjs` dengan kit versi ini. Rekaman lama tidak berubah; komputer lain dan CI yang memakai kit lama perlu memperbarui kitnya.

Batasan:

- Jeda ikut dihitung dalam `timeout` tes di `playwright.config` proyek (bawaan Playwright 30 detik per tes): 40 aksi menambah sekitar 16 detik.
- Rahasia yang tampil sebagai teks biasa di luar kolom isian perlu diberi atribut `data-replay-mask`.
- Di Firefox blur mungkin tidak berfungsi sepenuhnya; rekam alur berisi data kartu di Chromium.

## 1.0.0 (2026-12-23): Versi pertama yang diberi nomor

- **Pemutar rekaman:** video, langkah, request network, dan console log yang sinkron, dengan sorotan elemen.
- **Panduan** bergambar per langkah, dibuat otomatis dari trace Playwright.
- **Folder** dengan tab Rekaman, Skema, dan Batch, termasuk riwayat tiap skenario dan ekspor laporan.
- **Berbagi** rekaman atau folder ke pengguna lain, lewat undangan email, atau lewat link publik.
- **Kit agen**, MCP, dan contoh CI/CD untuk merekam serta mengunggah otomatis.
