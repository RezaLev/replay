import type { GuideData, GuideStep } from '../shared/guide.ts';

// Demo guide for /demo: no backend images, so each "screenshot" is a small inline SVG mock-up.
const VP = { w: 1280, h: 720 };
const mk = (n: number, text: string, action: GuideStep['action'], waktu: string, url: string, pageTitle: string, box: GuideStep['box'], point: GuideStep['point']): GuideStep =>
  ({ n, text, action, waktu, url, pageTitle, image: `${String(n).padStart(3, '0')}.jpg`, viewport: VP, box, point });

export const demoGuide: GuideData = {
  v: 1,
  steps: [
    mk(1, 'Klik tombol Masuk', 'click', '2026-12-16T03:49:02.397Z', 'https://contoh.app/login', 'Masuk', { x: 440, y: 440, w: 400, h: 52 }, { x: 640, y: 466 }),
    mk(2, 'Klik tombol Tambah pengguna', 'click', '2026-12-16T03:49:06.027Z', 'https://contoh.app/pengguna', 'Pengguna', { x: 1040, y: 96, w: 176, h: 44 }, { x: 1128, y: 118 }),
    mk(3, 'Isi kolom Nama dengan "Pengguna uji"', 'fill', '2026-12-16T03:49:07.608Z', 'https://contoh.app/pengguna/baru', 'Pengguna baru', { x: 360, y: 220, w: 560, h: 48 }, null),
    mk(4, 'Klik tombol Simpan', 'click', '2026-12-16T03:49:07.816Z', 'https://contoh.app/pengguna/baru', 'Pengguna baru', { x: 760, y: 420, w: 160, h: 48 }, { x: 840, y: 444 }),
    mk(5, 'Klik ikon Hapus pada baris Pengguna uji', 'click', '2026-12-16T03:49:09.388Z', 'https://contoh.app/pengguna', 'Pengguna', { x: 1120, y: 300, w: 64, h: 44 }, { x: 1152, y: 322 }),
    mk(6, 'Klik menu Keluar', 'click', '2026-12-16T03:49:14.969Z', 'https://contoh.app/pengguna', 'Pengguna', { x: 24, y: 640, w: 200, h: 44 }, { x: 70, y: 662 }),
  ],
};

export function demoGuideImage(image: string): string {
  const step = demoGuide.steps[Number.parseInt(image, 10) - 1];
  const rows = [0, 1, 2, 3, 4].map(i => `<rect x="272" y="${180 + i * 72}" width="960" height="1" fill="#e8e6ea"/><rect x="296" y="${204 + i * 72}" width="${180 + (i * 37) % 120}" height="14" rx="7" fill="#d9d6de"/><rect x="760" y="${204 + i * 72}" width="140" height="14" rx="7" fill="#ebe9ee"/>`).join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${VP.w}" height="${VP.h}" viewBox="0 0 ${VP.w} ${VP.h}"><rect width="1280" height="720" fill="#fff"/><rect width="248" height="720" fill="#f6f5f8"/><rect x="24" y="28" width="120" height="20" rx="10" fill="#6f26d0"/>${[0, 1, 2, 3].map(i => `<rect x="24" y="${100 + i * 52}" width="${150 + (i % 2) * 30}" height="14" rx="7" fill="#d9d6de"/>`).join('')}<rect x="272" y="40" width="300" height="28" rx="8" fill="#251f2d" opacity=".85"/><rect x="272" y="84" width="420" height="14" rx="7" fill="#d9d6de"/>${rows}<text x="272" y="700" font-family="sans-serif" font-size="14" fill="#7a7482">Contoh tampilan · ${step?.pageTitle ?? ''}</text></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}
