---
name: replay-mobile
description: Jalankan dan rekam pengujian aplikasi mobile Android (native, Flutter, React Native/Expo) dengan Appium ke Replay, di emulator, HP wireless, atau HP lewat kabel. Pakai saat pengguna minta menguji, merekam, atau membuat tes untuk aplikasi HP.
---

# Replay Mobile — Pengujian Aplikasi Android

Hasilnya sama dengan tes web: video, Timeline, Skema, dan Panduan bergambar, di folder repo yang sama. Skill ini memakai script di skill **`replay`** yang harus terpasang di sebelahnya; `<replay-dir>` di bawah adalah folder skill itu. Verifikasi unggahan, MCP, dan debugging ada di `SKILL.md` skill `replay`. Setelah tes gagal terunggah, tawarkan ke pengguna untuk menganalisis penyebabnya (bagian 3b di sana).

## 1. Tanyakan perangkatnya setiap kali akan menguji (wajib)

Sebelum menjalankan tes, lihat yang tersedia dan pilihan yang tersimpan:

```sh
node "<replay-dir>/scripts/run_appium_replay.mjs" --devices --project-root "<root repo>"
```

- **Ada pilihan tersimpan untuk proyek ini:** pakai itu tanpa bertanya, dan sebutkan ke pengguna perangkat mana yang dipakai.
- **Pengguna sudah menyebut perangkatnya di permintaan ini:** pakai itu.
- **Selain itu, tanyakan** (pakai alat tanya-jawab bila ada), sertakan perangkat yang sedang tersambung:

| Pilihan | Opsi | Yang perlu diketahui pengguna |
| --- | --- | --- |
| Emulator | `--device emulator` | Data aman karena semua perubahan dibuang. Butuh sekitar 8,5 GB disk dan 6-7 GB RAM; perlu dipasang bila belum ada |
| HP wireless | `--device wireless` | Ringan dan tanpa kabel. HP dan komputer harus satu Wi-Fi; tes gagal bila sambungan putus |
| HP kabel | `--device usb` | Ringan dan paling stabil untuk HP |

**Jangan menebak dan jangan menyimpan pilihan atas inisiatif sendiri.** Hanya bila pengguna minta pilihannya diingat ("selalu pakai emulator", "simpan pilihan ini"), tambahkan `--save-device`. Pilihan disimpan per proyek di komputer ini (`~/.replay/preferences.json`), bukan di repo. `--forget-device` melupakannya, dan opsi perangkat yang ditulis langsung selalu menang atas yang tersimpan. Runner berhenti dengan pesan "perangkat untuk tes mobile belum dipilih" bila tidak ada keduanya; itu tanda untuk bertanya, bukan untuk memilih sendiri.

## 2. Jalankan

```sh
node "<replay-dir>/scripts/run_appium_replay.mjs" --title "Uji catat proyek" --project-root "$PWD" --device usb -- npm test
```

Jalankan dari root repo. Bila tesnya ada di folder `e2e/`, ganti `npm test` dengan `npm --prefix e2e test` dan biarkan `--project-root` tetap root repo; bila diisi folder `e2e/`, rekamannya masuk ke folder lain di Replay. `"$PWD"` berlaku di bash, zsh, dan PowerShell; di `cmd.exe` pakai `"%CD%"`.

Butuh Node.js 22.23.4+, 24.22.1+, atau 26.12.1+ (bukan 23 atau 25; syarat WebdriverIO dan Appium 4), Python 3.9+, **ffmpeg** (dengan ffprobe), Android SDK (`adb`), serta Appium 4 + driver UiAutomator2 di folder `e2e/` atau `node_modules` proyek. Appium global juga bisa, asalkan drivernya dipasang dengan `appium driver install uiautomator2`. `REPLAY_URL` dan `REPLAY_API_KEY` dari environment; tanpa keduanya hasil hanya disimpan lokal. Setelah unggahan terbukti lengkap, salinan lokalnya dihapus otomatis (`REPLAY_KEEP_LOCAL=1` untuk menyimpannya).

Opsi lain sebelum `--` (lengkapnya `--help`):
- `--avd <nama>`: emulator tertentu, bila ada lebih dari satu. Emulator dinyalakan khusus untuk tes, **read-only**, jadi data di dalamnya tidak berubah; emulator itu tidak boleh sedang terbuka. `--offline` memutus internetnya, `--show` menampilkan jendelanya.
- `--udid <id>`: perangkat tertentu, bila ada lebih dari satu.
- `--appium-url <url>`: pakai server Appium yang sudah berjalan.
- `--pause <ms>`: lama outline elemen tampil sebelum tiap aksi (bawaan 400). `--no-mask`: jangan tutup kolom rahasia.
- `--keep-helpers`: Appium memasang 3 aplikasi pembantu di HP (Appium Settings, UiAutomator2 Server, dan paket tesnya), cukup sekali berapa pun jumlah tesnya. Setelah tes, runner menghapus yang dipasang sesi itu dan membiarkan yang sudah ada sebelumnya. Opsi ini membiarkan semuanya.
- `--appium-log <file>`: simpan log Appium ke file, untuk mencari sebab sesi gagal dibuat. Log itu berisi nilai yang diketik tes; jangan dibagikan.

## 3. Keamanan data di HP (wajib sebelum tes di HP)

Tes di HP berjalan di data asli. Sebelum menjalankannya:
1. Periksa apakah tes memasang ulang aplikasi atau mengosongkan datanya (`appium:app`, `fullReset`, sesi tanpa `noReset`). Hampir semua tes Appium begitu.
2. Bila ya dan aplikasinya sudah terpasang di HP, **jangan jalankan**. Tawarkan versi uji dengan `applicationId` lain (mis. akhiran `.uji`), yang terpasang berdampingan dengan data sendiri, atau minta pengguna memastikan datanya boleh hilang.
3. Minta pengguna menyalakan **Jangan Ganggu**, supaya notifikasi pribadi tidak ikut terekam.
4. Bila tesnya mengisi kata sandi, minta pengguna mematikan layanan **isi otomatis** (autofill, mis. Google Password Manager) di Setelan HP selama tes. Bila menyala, setelah login muncul dialog "Simpan sandi" yang menampilkan **alamat Gmail pengguna** di video, dan dialog itu menutupi layar sampai ditutup, juga di tes berikutnya. Bila tetap menyala, dialognya harus ditutup oleh tes, dan rekamannya jangan dibagikan sebelum diperiksa. Tombol tolaknya (`id=android:id/autofill_save_no`) berbunyi "Not now", tetapi setelah pernah ditolak menjadi "Never": menekannya membuat HP tidak lagi menawarkan simpan sandi untuk aplikasi itu, jadi minta izin dulu.

Tes di emulator yang dinyalakan runner (`--device emulator` atau `--avd`) menerima `REPLAY_DISPOSABLE=1`: tanda bahwa data aplikasi boleh dihapus. Sebaiknya helper tes menolak menghapus data tanpa tanda itu.

## 4. Menyiapkan perangkat

**Emulator.** Bila `--devices` menulis "belum ada", minta izin pengguna dulu (sekitar 8,5 GB), lalu pakai Android command-line tools (butuh Java 17). Bila `sdkmanager` tidak dikenal, ada di `<Android SDK>/cmdline-tools/latest/bin/`. Lisensinya disetujui **pengguna** lewat `sdkmanager --licenses`; tanpa itu pemasangan berhenti menunggu jawaban. Di komputer Intel/AMD ganti `arm64-v8a` dengan `x86_64` di kedua perintah.

```sh
sdkmanager "platform-tools" "emulator" "system-images;android-35;google_apis;arm64-v8a"
avdmanager create avd -n replay -k "system-images;android-35;google_apis;arm64-v8a" -d pixel_7
```

**HP wireless** (Android 11+): aktifkan Opsi pengembang > Wireless debugging, pilih **Pair device with pairing code**, minta kode 6 angka yang tampil, lalu `adb pair <ip:port pairing> <kode>` dan `adb connect <ip:port utama>`. Tanpa kode, `adb pair` menunggu ketikan. Bila `adb` tidak dikenal, ada di `<Android SDK>/platform-tools/`. Port utama ada di halaman utama Wireless debugging, berbeda dari port pairing, dan bisa berubah setiap kali fitur itu dinyalakan ulang. Tes tidak boleh mematikan Wi-Fi HP.

**HP kabel:** aktifkan USB debugging, sambungkan dengan kabel data, dan setujui permintaan di layar HP.

**Xiaomi/Redmi/POCO** (kabel maupun wireless): aktifkan juga **Instal via USB** dan **USB debugging (Setelan keamanan)**.

## 5. Menulis tes

Bila belum ada tes Appium, tawarkan folder `e2e/` dengan `package.json` sendiri, supaya dependensi aplikasinya tidak berubah. Di folder itu: `npm i -D appium@4 appium-uiautomator2-driver webdriverio`.

Tes menerima `APPIUM_URL` (juga `APPIUM_HOST`, `APPIUM_PORT`) dan `REPLAY_RECORD=1`; klien Appium **harus** tersambung ke alamat itu:

```js
import { remote } from 'webdriverio';
const url = new URL(process.env.APPIUM_URL);
const driver = await remote({ hostname: url.hostname, port: +url.port, path: '/',
  capabilities: { platformName: 'Android', 'appium:automationName': 'UiAutomator2', 'appium:appPackage': 'id.contoh.app.uji', 'appium:appActivity': '.MainActivity' } });
```

**Laporkan judul, langkah, dan hasil** dengan perintah `execute` berikut (dijawab proxy, hanya ada saat `REPLAY_RECORD=1`):

```js
const lapor = (perintah, isi) => process.env.REPLAY_RECORD === '1' ? driver.execute(`replay: ${perintah}`, isi) : null;
await lapor('start', { title: 'Mencatat proyek baru', file: 'proyek.test.mjs' });
await lapor('step', { title: 'Isi data proyek' });              // sebelum tiap tahap
await lapor('expect', { text: "Teks 'Rumah Budi' terlihat" });  // setelah tiap pemeriksaan
await lapor('end', { status: 'passed' });                       // atau { status: 'failed', error: e.message }
```

Letakkan di helper/fixture tes, bukan di tiap tes, dan kirim `end` juga saat tes gagal (`try/catch`). Tutup sesinya di `finally` dengan `await driver.deleteSession()`, setelah `end`. Tanpa itu rekaman yang belum di-`end` baru ditutup saat seluruh perintah tes selesai, sehingga durasinya salah. Tanpa perintah ini satu sesi Appium menjadi satu rekaman, langkahnya dari ketukan dan ketikan saja, dan statusnya dari kode keluar perintah tes: berhasil bila 0; bila gagal, tercatat gagal hanya jika rekamannya satu, selain itu statusnya tidak diketahui.

Di WebdriverIO 10, `$()` menolak selector yang cocok dengan lebih dari satu elemen. Pakai selector yang lebih tepat, atau `$(selector, { strict: false })` untuk mengambil yang pertama.

**Kolom rahasia** ditutup kotak abu-abu di video dan gambar, dan nilainya menjadi `••••`. Dikenali dari kolom bertipe password atau dari id, label, dan contoh isinya (kata sandi, PIN, OTP, CVV, token, …). Yang ditutup hanya kolom yang **diisi tes** lewat `setValue`, `addValue`, atau `mobile: type`. **Tidak** ditutup: ketikan lewat `driver.keys` atau `mobile: pressKey`, tombol angka yang diketuk satu per satu, kolom yang sudah terisi oleh aplikasi, dan rahasia yang tampil sebagai teks biasa. Untuk itu pakai data dummy.

**Data kosong tiap tes tanpa pasang ulang:** kapabilitas `appium:app` membuat Appium memasang ulang aplikasi di setiap sesi. Isi `appium:app` di sesi pertama saja; sesi berikutnya cukup `appium:appPackage` + `appium:appActivity`, dan Appium hanya mengosongkan datanya.

## 6. Batasan

Sudah diuji di emulator Android 15 dan HP Android 14 (USB dan wireless) dari macOS, dan di HP Android 14 lewat USB dari Windows 10; iOS belum diuji. Request network tidak terekam. Katalog skenario tidak dibuat otomatis untuk tes Appium. Pada tes lebih dari 3 menit posisi langkah di video hanya perkiraan.
