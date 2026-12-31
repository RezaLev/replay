---
name: replay-desktop
description: Jalankan dan rekam pengujian aplikasi desktop ke Replay, yaitu aplikasi Electron dengan Playwright, atau aplikasi macOS dan Windows asli dengan Appium. Pakai saat pengguna minta menguji, merekam, atau membuat tes untuk aplikasi desktop, Mac, atau Windows.
---

# Replay Desktop — Pengujian Aplikasi Desktop

Hasilnya sama dengan tes web: video, Timeline, Skema, dan Panduan bergambar, di folder repo yang sama. Skill ini memakai script di skill **`replay`** yang harus terpasang di sebelahnya; `<replay-dir>` di bawah adalah folder skill itu. Verifikasi unggahan, MCP, dan debugging ada di `SKILL.md` skill `replay`. Setelah tes gagal terunggah, tawarkan ke pengguna untuk menganalisis penyebabnya (bagian 3b di sana).

## 1. Tentukan jenis aplikasinya

| Jenis | Cara mengenali | Status |
| --- | --- | --- |
| **Electron** | Ada `electron` di `package.json` | Playwright (bagian 2) |
| **macOS asli** (Swift, AppKit, SwiftUI, Catalyst, …) | Proyek Xcode, tanpa `electron` | Appium + driver Mac2 (bagian 3) |
| **Windows asli** (WinForms, WPF, Win32) | `.csproj`/`.sln` dengan `UseWPF` atau `UseWindowsForms`, atau proyek C++/Delphi | Appium + driver NovaWindows (bagian 4) |
| Aplikasi Microsoft Store (UWP, WinUI) dan Tauri | | Belum diuji. Katakan apa adanya |

Bila ragu, tanyakan ke pengguna. Pasang hanya yang dibutuhkan jenis itu, setelah pengguna setuju.

## 2. Aplikasi Electron

### Kebutuhan
- Node.js 20+, Python 3.9+, dan `@playwright/test` **1.64 ke atas** di proyek.
- `npx playwright install chromium`: Playwright mengunduh perekam videonya dari sini, dan gambar Panduan dibuat dengan Chromium itu.
- Tidak perlu `ffmpeg` di komputer, izin Rekaman Layar, atau perubahan di aplikasi.

### Tes
Tes Electron biasa langsung bisa direkam tanpa diubah:

```js
const { test, expect, _electron: electron } = require('@playwright/test');
test('masuk', async () => {
  const app = await electron.launch({ args: ['.'] });   // atau { executablePath: '<aplikasi hasil build>' }
  const window = await app.firstWindow();
  await test.step('Masuk ke aplikasi', async () => {
    await window.getByLabel('Email').fill('sari@contoh.id');
    await window.getByRole('button', { name: 'Masuk' }).click();
    await expect(window.getByText('Selamat datang')).toBeVisible();
  });
  await app.close();
});
```

- Kelompokkan aksi dengan `test.step('Nama langkah', ...)` supaya Timeline terbaca.
- **Jangan** memakai `recordVideo` di `electron.launch()`: video itu mulai sebelum kolom rahasia ditutup. Perekam Replay sudah membuat videonya sendiri.
- Pakai data uji: arahkan aplikasi ke folder data sementara, mis. `args: ['.', '--user-data-dir=<folder sementara>']`, supaya data pengguna di komputer itu tidak dipakai atau terekam.
- Isi `actionTimeout` tidak berlaku untuk Electron. Beri `window.setDefaultTimeout(10_000)` supaya tes yang gagal cepat berhenti.

### Jalankan

```sh
node "<replay-dir>/scripts/run_playwright_replay.mjs" --title "Uji aplikasi kasir" --project-root "$PWD" -- tests/kasir.spec.js
```

Opsinya sama dengan tes web (`--help`, dan `SKILL.md` skill `replay` bagian 1), termasuk import katalog skenario. Yang direkam otomatis:
- **Video tiap jendela** seukuran jendela itu, tanpa layar atau aplikasi lain. Yang tampil di Replay adalah jendela dengan aksi terbanyak; langkah di jendela lain tetap ada di Panduan dengan tanda "di jendela lain".
- **Kolom rahasia** diblur di video dan gambar sebelum ada yang direkam, dan nilainya menjadi `••••`. Bila kolom rahasia di sebuah jendela tidak bisa diblur, jendela itu tidak direkam dan runner mengatakannya. Rahasia yang tampil sebagai teks biasa tidak dikenali: pakai data dummy.
- Request network dan console dari jendela aplikasi (bukan dari proses utama).

### Batasan
- Menu aplikasi, dialog file, dan notifikasi milik sistem operasi tidak ada di video, karena yang direkam adalah isi jendela.
- `context.tracing` yang dipanggil tes sendiri dilewati selama merekam; file hasilnya ada tetapi kosong.
- Gambar Panduan untuk halaman berisi `<webview>` diambil dari video.
- Aplikasi hasil build yang mematikan fuse `EnableNodeCliInspectArguments` tidak bisa dibuka Playwright. Uji build tanpa fuse itu.
- Sudah diuji di macOS 15 dan Windows 10; Linux belum. Di Linux tanpa layar (CI), jalankan lewat `xvfb-run`.

## 3. Aplikasi macOS asli

### Tanyakan setiap kali akan merekam (wajib)
Yang direkam hanya jendela aplikasi yang dites. Notifikasi, aplikasi lain, dan lapisan gelap "Automation Running" dari macOS tidak ikut. Tetap minta persetujuan, karena:
- isi jendela aplikasi itu terekam, termasuk data asli di dalamnya;
- Mac **tidak bisa dipakai** selama tes: tes menggerakkan mouse dan mengetik sendiri, dan ketikan pengguna bisa masuk ke aplikasi yang dites.

Setelah pengguna setuju, baru tambahkan `--allow-screen`. Jangan menambahkannya atas inisiatif sendiri.

### Kebutuhan
- macOS 14 ke atas dengan **Xcode lengkap** (Command Line Tools saja tidak cukup) dan **ffmpeg**.
- Node.js 22.23.4+, 24.22.1+, atau 26.12.1+ (bukan 23 atau 25; syarat WebdriverIO; driver Mac2 sendiri sedikit lebih longgar), dan Python 3.9+.
- Di folder tes (mis. `e2e/`): `npm i -D appium@4 appium-mac2-driver webdriverio`.
- Izin di Pengaturan Sistem > Privasi & Keamanan, diberikan oleh **pengguna sendiri**:
  - **Aksesibilitas** untuk `WebDriverAgentRunner-Runner`. Dari folder tes, `npx appium driver run mac2 setup-accessibility` membangunnya, lalu membuka Finder dan halaman izinnya; pengguna tinggal menyeretnya ke daftar.
  - **Perekaman Layar & Audio Sistem** untuk aplikasi tempat perintah ini berjalan (terminal atau editor).
- Dialog yang bisa muncul saat tes mulai, dan harus dijawab **pengguna**: sandi Mac untuk "Automation Mode", dan izin merekam layar yang ditanyakan ulang macOS dari waktu ke waktu ("bypass the system private window picker"). Dialog ini mengambil fokus, jadi ketikan tes bisa hilang; ulangi tesnya setelah dijawab.
- `npx appium driver doctor mac2`, juga dari folder tes, memeriksa sebagian besar syarat ini.

### Jalankan

```sh
node "<replay-dir>/scripts/run_appium_replay.mjs" --mac --allow-screen --title "Uji aplikasi kas" --project-root "$PWD" -- npm test
```

Jalankan dari root repo. Bila tesnya ada di folder `e2e/`, ganti `npm test` dengan `npm --prefix e2e test` dan biarkan `--project-root` tetap root repo; bila diisi folder `e2e/`, rekamannya masuk ke folder lain di Replay.

Klien Appium **harus** memakai `APPIUM_URL`, dengan kapabilitas `platformName: 'mac'`, `appium:automationName: 'Mac2'`, dan `appium:bundleId` (atau `appium:appPath`). Tanpa `bundleId` atau `appPath`, Replay tidak tahu aplikasi mana yang boleh direkam dan tidak menyimpan video atau gambar. Laporkan judul, langkah, dan hasil dengan `replay: start|step|expect|end`:

```js
import { remote } from 'webdriverio';
const url = new URL(process.env.APPIUM_URL);
const driver = await remote({ hostname: url.hostname, port: +url.port, path: '/',
  capabilities: { platformName: 'mac', 'appium:automationName': 'Mac2', 'appium:bundleId': 'id.contoh.kas.uji' } });
const lapor = (perintah, isi) => process.env.REPLAY_RECORD === '1' ? driver.execute(`replay: ${perintah}`, isi) : null;
await lapor('start', { title: 'Mencatat transaksi', file: 'kas.test.mjs' });
await lapor('step', { title: 'Isi transaksi' });
await lapor('expect', { text: "Teks 'Tersimpan' terlihat" });
await lapor('end', { status: 'passed' });                       // atau { status: 'failed', error: e.message }
```

Kirim `end` juga saat tes gagal (`try/catch`). Tutup sesinya di `finally` dengan `await driver.deleteSession()`, setelah `end`. Tanpa itu rekaman yang belum di-`end` baru ditutup saat seluruh perintah tes selesai, sehingga durasinya salah.

**Kolom rahasia** (kata sandi, PIN, OTP, token, …) yang diisi tes ditutup di video dan gambar, dan nilainya menjadi `••••`. Kolom yang sudah terisi oleh aplikasi dan rahasia yang tampil sebagai teks biasa tidak ditutup: pakai data dummy.

### Batasan
- Jendela harus berada di layar utama. Bilah menu, dialog buka/simpan file, dan dialog izin milik macOS tidak ada di video maupun gambar Panduan.
- Video menampilkan tempat jendela berada saat tes mulai. Langkah di jendela lain, atau setelah jendela dipindah, tetap punya gambar sendiri di Panduan.
- Tombol tutup/kecilkan jendela tampak sebagai ikon berbagi layar, karena macOS menggantinya selama direkam.
- Request network dan log aplikasi tidak terekam, dan katalog skenario tidak dibuat otomatis.
- Sudah diuji di macOS 15 (Apple silicon, satu layar Retina) dengan aplikasi SwiftUI. Dua monitor, layar non-Retina, dan Mac Intel belum diuji.
- Tes berjalan di data asli aplikasi di Mac itu, dan sesi Appium menutup aplikasinya saat selesai. Pakai versi uji dengan bundle ID lain bila tes mengubah data.

Sumber: [memulai](https://appium.github.io/appium-mac2-driver/latest/getting-started/), [perintah `macos:`](https://appium.github.io/appium-mac2-driver/latest/reference/execute-methods/), [endpoint](https://appium.github.io/appium-mac2-driver/latest/reference/endpoints/).

## 4. Aplikasi Windows asli

### Tanyakan setiap kali akan merekam (wajib)
Yang direkam hanya jendela aplikasi yang dites, walau tertutup jendela lain. Notifikasi dan aplikasi lain tidak ikut. Tetap minta persetujuan, karena:
- isi jendela aplikasi itu terekam, termasuk data asli di dalamnya;
- PC **tidak bisa dipakai** selama tes: tes menggerakkan mouse dan mengetik sendiri, dan ketikan pengguna bisa masuk ke aplikasi yang dites.

Setelah pengguna setuju, baru tambahkan `--allow-screen`. Jangan menambahkannya atas inisiatif sendiri.

### Kebutuhan
- Windows 10 ke atas dan **ffmpeg** (`winget install -e --id Gyan.FFmpeg`, lalu buka terminal baru). Perekam layarnya dikompilasi saat tes mulai dengan compiler C# bawaan Windows; tidak ada yang perlu dipasang untuk itu.
- Node.js 22.23.4+, 24.22.1+, atau 26.12.1+ (bukan 23 atau 25; syarat WebdriverIO; Appium 3 sendiri lebih longgar), dan Python 3.9+.
- Di folder tes (mis. `e2e/`): `npm i -D appium@3 appium-novawindows-driver webdriverio`. Driver ini belum mendukung Appium 4. WinAppDriver dan Mode Pengembang tidak dibutuhkan.
- Perintah dijalankan **dari desktop pengguna yang sedang masuk**, dengan layar tidak terkunci. Lewat SSH atau service, runner berhenti dengan pesan "tidak ada layar yang bisa direkam". Dari sana, jalankan lewat Penjadwal Tugas dengan opsi "Run only when user is logged on", atau di CI dengan runner yang berjalan interaktif.

### Jalankan (PowerShell)

```powershell
node "<replay-dir>\scripts\run_appium_replay.mjs" --windows --allow-screen --title "Uji aplikasi kas" --project-root "$PWD" -- npm test
```

Aturan root repo dan folder `e2e/` sama seperti di bagian 3.

Klien Appium **harus** memakai `APPIUM_URL`, dengan kapabilitas `platformName: 'Windows'`, `appium:automationName: 'NovaWindows'`, dan `appium:app` (path lengkap `.exe`) atau `appium:appTopLevelWindow` (handle jendela yang sudah terbuka). Sesi `appium:app: 'Root'` memakai seluruh desktop, jadi tidak direkam. Laporkan judul, langkah, dan hasil dengan `replay: start|step|expect|end`, dan tutup sesinya, seperti di bagian 3. Aturan kolom rahasia juga sama.

```js
import { remote } from 'webdriverio';
const url = new URL(process.env.APPIUM_URL);
const driver = await remote({ hostname: url.hostname, port: +url.port, path: '/',
  capabilities: { platformName: 'Windows', 'appium:automationName': 'NovaWindows', 'appium:app': 'C:\\proyek\\bin\\Kas.exe' } });
await driver.$('~email').setValue('sari@contoh.id');                    // ~ = AutomationId (WinForms: Name kontrol, WPF: AutomationProperties.AutomationId)
await driver.$('//Button[@Name="Masuk"]').click();                       // atau lewat teksnya
await driver.switchToWindow('Kas Utama');                                // jendela lain: judul atau handle
```

### Yang perlu diketahui saat menulis tes
- **Jendela masuk terpisah:** setelah jendela pertama ditutup, panggil `driver.switchToWindow('<judul>')`. Tanpa itu elemen di jendela utama tidak ditemukan. Jendela dan kotak pesan yang dimiliki jendela utama bisa langsung dicari.
- **Isi daftar pilihan WPF** bisa ditemukan dua kali oleh driver. WebdriverIO lalu menolak `$()` dengan "strict mode violation"; ambil yang pertama: `await driver.$('//ListItem[@Name="Perjalanan"]', { strict: false }).click()`.
- Beri `AutomationId` pada kontrol yang belum punya. Tanpa itu, tes bergantung pada teks yang tampil.
- `windows: closeApp` lalu `windows: launchApp` membuka ulang aplikasi; rekamannya berlanjut.

### Batasan
- Bilah tugas, notifikasi, dan dialog izin administrator (UAC) tidak terekam. Aplikasi yang berjalan sebagai administrator hanya bisa dites dari terminal yang juga administrator.
- Video menampilkan semua jendela aplikasi di monitor tempat jendela pertamanya berada; bagian kosong di antaranya hitam. Jendela di monitor lain tetap punya gambar sendiri di Panduan.
- Request network dan log aplikasi tidak terekam, dan katalog skenario tidak dibuat otomatis.
- Sudah diuji di Windows 10 dengan aplikasi WinForms, WPF, dan Win32, satu monitor, skala tampilan 100%. Windows 11, skala lain, dua monitor, dan aplikasi Microsoft Store belum diuji.
- Tes berjalan di data asli aplikasi di PC itu, dan sesi yang membuka aplikasi lewat `appium:app` menutupnya saat selesai. Pakai data uji bila tes mengubah data.

Sumber: [driver NovaWindows](https://github.com/AutomateThePlanet/appium-novawindows-driver).
