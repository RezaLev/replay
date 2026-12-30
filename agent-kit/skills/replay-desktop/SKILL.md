---
name: replay-desktop
description: Jalankan dan rekam pengujian aplikasi desktop ke Replay, yaitu aplikasi Electron dengan Playwright, atau aplikasi macOS asli dengan Appium (belum diuji di aplikasi sungguhan). Pakai saat pengguna minta menguji, merekam, atau membuat tes untuk aplikasi desktop atau Mac.
---

# Replay Desktop — Pengujian Aplikasi Desktop

Hasilnya sama dengan tes web: video, Timeline, Skema, dan Panduan bergambar, di folder repo yang sama. Skill ini memakai script di skill **`replay`** yang harus terpasang di sebelahnya; `<replay-dir>` di bawah adalah folder skill itu. Verifikasi unggahan, MCP, dan debugging ada di `SKILL.md` skill `replay`.

## 1. Tentukan jenis aplikasinya

| Jenis | Cara mengenali | Status |
| --- | --- | --- |
| **Electron** | Ada `electron` di `package.json` | Sudah diuji di macOS 15 (bagian 2) |
| **macOS asli** (Swift, AppKit, SwiftUI, Catalyst, …) | Proyek Xcode, tanpa `electron` | **Belum diuji di aplikasi sungguhan** (bagian 3) |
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
- Windows dan Linux belum diuji. Di Linux tanpa layar (CI), jalankan lewat `xvfb-run`.

## 3. Aplikasi macOS asli (belum diuji di aplikasi sungguhan)

Perekam ini ditulis dari dokumentasi dan kode sumber `appium-mac2-driver` 5.7.1, dan baru dicoba dengan server Appium tiruan. **Sampaikan ini ke pengguna sebelum memasang apa pun**, dan periksa video hasilnya sebelum dibagikan.

### Tanyakan setiap kali akan merekam (wajib)
Driver ini hanya bisa merekam **seluruh layar utama**. Replay memotongnya ke jendela aplikasi saat merekam, jadi bagian layar lain tidak pernah disimpan, dan menutup video selama jendela itu dipindah atau aplikasi lain di depan. Yang **tidak** bisa dicegah:
- notifikasi atau jendela lain yang menutupi jendela aplikasi ikut terekam;
- posisi jendela hanya diperiksa di antara aksi, jadi perpindahan yang sangat singkat bisa terlewat.

Minta persetujuan pengguna, dan minta mereka menyalakan mode **Fokus / Jangan Ganggu** serta tidak memakai komputer selama tes. Baru setelah itu tambahkan `--allow-screen`. Jangan menambahkannya atas inisiatif sendiri.

### Kebutuhan
- macOS dengan **Xcode lengkap** (Command Line Tools saja tidak cukup) dan **ffmpeg**.
- Node.js 22.22.2+, 24.15+, atau 26+ (syarat driver), dan Python 3.9+.
- Di folder tes (mis. `e2e/`): `npm i -D appium@4 appium-mac2-driver webdriverio`.
- Izin di Pengaturan Sistem > Privasi & Keamanan, diberikan oleh **pengguna sendiri**: **Aksesibilitas** untuk Xcode Helper, dan **Rekaman Layar** untuk terminal yang menjalankan tes.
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

Kirim `end` juga saat tes gagal (`try/catch`). Bila nomor layar tidak ditemukan, lihat daftarnya dengan `ffmpeg -f avfoundation -list_devices true -i ""` lalu isi `--screen-device <n>`.

### Batasan
- Jendela harus berada di layar utama. Menu di bilah menu tidak ada di video.
- Request network dan log aplikasi tidak terekam, dan katalog skenario tidak dibuat otomatis.
- Posisi langkah di video hanya perkiraan.
- Tes berjalan di data asli aplikasi di Mac itu, dan sesi Appium menutup aplikasinya saat selesai. Pakai versi uji dengan bundle ID lain bila tes mengubah data.

Sumber: [memulai](https://appium.github.io/appium-mac2-driver/latest/getting-started/), [perintah `macos:`](https://appium.github.io/appium-mac2-driver/latest/reference/execute-methods/), [endpoint](https://appium.github.io/appium-mac2-driver/latest/reference/endpoints/).
