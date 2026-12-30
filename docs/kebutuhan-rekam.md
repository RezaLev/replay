# Kebutuhan untuk merekam

| Kebutuhan | Versi |
|---|---|
| macOS | Mengikuti Playwright; versi terbarunya umumnya butuh macOS 14 ke atas |
| Linux | Mengikuti Playwright; umumnya Ubuntu 22.04/24.04 atau Debian 12 ke atas |
| Windows | Didukung langsung sejak kit `7543cde0942c` (Replay 1.4.0) |
| Node.js | 20 ke atas (syarat Playwright 1.66) |
| Python | 3.9 ke atas |
| Playwright | 1.64 ke atas supaya outline dan jeda aktif (Replay 1.2.0); di bawah itu blur dirancang tetap jalan, tanpa jeda |
| Browser | Chromium |

Tambahan untuk jenis aplikasi lain:

| Jenis | Kebutuhan tambahan |
|---|---|
| Desktop Electron | Playwright 1.64 ke atas dan `npx playwright install chromium`. Tidak butuh ffmpeg sendiri atau izin Rekaman Layar |
| Desktop macOS asli | macOS 14 ke atas, Xcode lengkap, ffmpeg, Appium 4, `appium-mac2-driver`, Node.js 22.23.4+ / 24.22.1+ / 26.12.1+, izin Aksesibilitas dan Rekaman Layar |
| Desktop Windows asli | Windows 10 ke atas, ffmpeg, Appium 3, `appium-novawindows-driver`, Node.js 22.23.4+ / 24.22.1+ / 26.12.1+, dijalankan dari desktop yang sedang masuk |
| Mobile Android | ffmpeg, Android SDK, Appium 4, driver UiAutomator2, Node.js 22.23.4+ / 24.22.1+ / 26.12.1+ |

Untuk menonton rekaman cukup browser modern di OS apa pun.

Yang sudah diuji: Windows 10 Pro (Node 24.20, Python 3.13), macOS 15, Python 3.9 (pengolahan rekaman) dan 3.14, Playwright 1.66.1, Chromium. Aplikasi Electron: Electron 45.8 di macOS 15 dan Windows 10. Aplikasi macOS asli: macOS 15 di Apple silicon, Xcode 26.3, `appium-mac2-driver` 5.7.1. Aplikasi Windows asli: WinForms, WPF, dan Win32 di Windows 10 Pro (satu monitor, skala 100%), Appium 3.9.1, `appium-novawindows-driver` 1.5.0. Android dari Windows 10: HP Android 14 lewat USB, Appium 4.2.0, driver UiAutomator2 10.13.3. WSL, Linux, Firefox, dan WebKit belum diuji. Syarat versi OS perlu dicek di dokumentasi Playwright untuk versi yang dipakai.
