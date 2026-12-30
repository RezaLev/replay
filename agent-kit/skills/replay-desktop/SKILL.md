---
name: replay-desktop
description: Jalankan dan rekam pengujian aplikasi desktop ke Replay, yaitu aplikasi Electron dengan Playwright, atau aplikasi macOS asli dengan Appium. Pakai saat pengguna minta menguji, merekam, atau membuat tes untuk aplikasi desktop atau Mac.
---

# Replay Desktop — Pengujian Aplikasi Desktop

Hasilnya sama dengan tes web: video, Timeline, Skema, dan Panduan bergambar, di folder repo yang sama. Skill ini memakai script di skill **`replay`** yang harus terpasang di sebelahnya; `<replay-dir>` di bawah adalah folder skill itu. Verifikasi unggahan, MCP, dan debugging ada di `SKILL.md` skill `replay`.

## 1. Tentukan jenis aplikasinya

| Jenis | Cara mengenali | Status |
| --- | --- | --- |
| **Electron** | Ada `electron` di `package.json` | Sudah diuji di macOS 15 (bagian 2) |
| **macOS asli** (Swift, AppKit, SwiftUI, Catalyst, …) | Proyek Xcode, tanpa `electron` | Appium + driver Mac2 (bagian 3) |
| Windows asli (WPF, WinForms, Win32) dan Tauri | | Belum bisa direkam. Katakan apa adanya |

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
- **Kolom rahasia** diblur di video dan gambar sebelum ada yang direkam, dan nilainya menjadi `••••`. Bila sebuah jendela tidak bisa ditutup, jendela itu tidak direkam dan runner mengatakannya. Rahasia yang tampil sebagai teks biasa tidak dikenali: pakai data dummy.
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
- Node.js 22.22.2+, 24.15+, atau 26+ (syarat driver), dan Python 3.9+.
- Di folder tes (mis. `e2e/`): `npm i -D appium@4 appium-mac2-driver webdriverio`.
- Izin di Pengaturan Sistem > Privasi & Keamanan, diberikan oleh **pengguna sendiri**:
  - **Aksesibilitas** untuk `WebDriverAgentRunner-Runner`. `npx appium driver run mac2 setup-accessibility` membangunnya, lalu membuka Finder dan halaman izinnya; pengguna tinggal menyeretnya ke daftar.
  - **Perekaman Layar & Audio Sistem** untuk aplikasi tempat perintah ini berjalan (terminal atau editor).
- Dialog yang bisa muncul saat tes mulai, dan harus dijawab **pengguna**: sandi Mac untuk "Automation Mode", dan izin merekam layar yang ditanyakan ulang macOS dari waktu ke waktu ("bypass the system private window picker"). Dialog ini mengambil fokus, jadi ketikan tes bisa hilang; ulangi tesnya setelah dijawab.
- `npx appium driver doctor mac2` memeriksa sebagian besar syarat ini.

### Jalankan

```sh
node "<replay-dir>/scripts/run_appium_replay.mjs" --mac --allow-screen --title "Uji aplikasi kas" --project-root "$PWD" -- npm test
```

Klien Appium **harus** memakai `APPIUM_URL`, dengan kapabilitas `platformName: 'mac'`, `appium:automationName: 'Mac2'`, dan `appium:bundleId` (atau `appium:appPath`). Tanpa `bundleId` atau `appPath`, Replay tidak tahu aplikasi mana yang boleh direkam dan tidak menyimpan video atau gambar. Laporkan judul, langkah, dan hasil dengan `replay: start|step|expect|end`, seperti tes Android:

```js
const lapor = (perintah, isi) => process.env.REPLAY_RECORD === '1' ? driver.execute(`replay: ${perintah}`, isi) : null;
await lapor('start', { title: 'Mencatat transaksi', file: 'kas.test.mjs' });
await lapor('step', { title: 'Isi transaksi' });
await lapor('expect', { text: "Teks 'Tersimpan' terlihat" });
await lapor('end', { status: 'passed' });                       // atau { status: 'failed', error: e.message }
```

Kirim `end` juga saat tes gagal (`try/catch`).

### Batasan
- Jendela harus berada di layar utama. Bilah menu, dialog buka/simpan file, dan dialog izin milik macOS tidak ada di video maupun gambar Panduan.
- Video menampilkan tempat jendela berada saat tes mulai. Langkah di jendela lain, atau setelah jendela dipindah, tetap punya gambar sendiri di Panduan.
- Tombol tutup/kecilkan jendela tampak sebagai ikon berbagi layar, karena macOS menggantinya selama direkam.
- Request network dan log aplikasi tidak terekam, dan katalog skenario tidak dibuat otomatis.
- Sudah diuji di macOS 15 (Apple silicon, satu layar Retina) dengan aplikasi SwiftUI. Dua monitor, layar non-Retina, dan Mac Intel belum diuji.
- Tes berjalan di data asli aplikasi di Mac itu, dan sesi Appium menutup aplikasinya saat selesai. Pakai versi uji dengan bundle ID lain bila tes mengubah data.

Sumber: [memulai](https://appium.github.io/appium-mac2-driver/latest/getting-started/), [perintah `macos:`](https://appium.github.io/appium-mac2-driver/latest/reference/execute-methods/), [endpoint](https://appium.github.io/appium-mac2-driver/latest/reference/endpoints/).
