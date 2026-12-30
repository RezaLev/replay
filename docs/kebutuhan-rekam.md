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
| Desktop macOS asli | macOS 14 ke atas, Xcode lengkap, ffmpeg, Appium 4, `appium-mac2-driver`, Node.js 22.22.2+ / 24.15+ / 26+, izin Aksesibilitas dan Rekaman Layar |
| Mobile Android | ffmpeg, Android SDK, Appium, driver UiAutomator2 |

Untuk menonton rekaman cukup browser modern di OS apa pun.

Yang sudah diuji: Windows 10 Pro (Node 24.20, Python 3.13), macOS 15, Python 3.9 (pengolahan rekaman) dan 3.14, Playwright 1.66.1, Chromium. Aplikasi Electron: Electron 45.8 di macOS 15 dan Windows 10. Aplikasi macOS asli: macOS 15 di Apple silicon, Xcode 26.3, `appium-mac2-driver` 5.7.1. WSL, Linux, Firefox, dan WebKit belum diuji. Syarat versi OS perlu dicek di dokumentasi Playwright untuk versi yang dipakai.
