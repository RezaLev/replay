import type { Page } from '@playwright/test';
import { expect, login, test, uploadRecording } from './fixtures.ts';

// Pemutar video buatan sendiri (src/VideoPlayer.tsx): satu timeline (cari posisi + penanda), satu baris kontrol di atas
// video seperti YouTube, sorotan terintegrasi, dan layar penuh yang tetap menampilkan sorotan + timeline.
// Screenshot untuk review visual hanya ditulis bila PLAYER_SHOTS_DIR diset.
const SHOTS = process.env.PLAYER_SHOTS_DIR;
const VIDEO = 'public/assets/demo.webm'; // 14,04 detik, 800x450
const T0 = Date.parse('2026-12-23T01:00:00.000Z');
const iso = (sec: number) => new Date(T0 + sec * 1000).toISOString();

const video = (page: Page) => page.locator('.rp-video video');
const player = (page: Page) => page.getByRole('region', { name: 'Pemutar video' });
const slider = (page: Page) => page.getByRole('slider', { name: 'Timeline rekaman' });
const btn = (page: Page, name: string) => player(page).getByRole('button', { name, exact: true });
const time = (page: Page) => video(page).evaluate((v: HTMLVideoElement) => v.currentTime);
const paused = (page: Page) => video(page).evaluate((v: HTMLVideoElement) => v.paused);
const shot = async (page: Page, name: string) => { if (SHOTS) { await page.waitForTimeout(500); await page.screenshot({ path: `${SHOTS}/${name}.png` }); } };

const events = [
  { langkah: 'Buka halaman login', waktu: iso(1), perkiraan: false },
  { metode: 'GET', url: 'https://app.test/api/session', status: 200, waktu: iso(2.5) },
  { langkah: 'Isi email dan kata sandi', waktu: iso(4), perkiraan: false },
  { metode: 'POST', url: 'https://app.test/api/login', status: 500, waktu: iso(7) },
  { langkah: 'Klik tombol Masuk', waktu: iso(9), perkiraan: false },
];
const guideStep = (n: number, text: string, sec: number, box: { x: number; y: number; w: number; h: number }) => ({
  n, text, action: 'click', waktu: iso(sec), url: 'https://app.test/login', pageTitle: 'Login', image: null,
  viewport: { w: 800, h: 450 }, box, point: { x: box.x + box.w / 2, y: box.y + box.h / 2 },
});
const guide = { steps: [guideStep(1, 'Klik Email', 4, { x: 200, y: 150, w: 200, h: 40 }), guideStep(2, 'Klik Masuk', 9, { x: 300, y: 260, w: 160, h: 50 })], images: {} };

const upload = (suffix: string, title: string, extra: object = {}) =>
  uploadRecording({ projectName: `Pemutar ${suffix}`, title, status: 'passed', startedAt: iso(0), duration: 14040, events, videoPath: VIDEO, guide, ...extra });

async function open(page: Page, url: string) {
  await page.goto(url);
  await expect.poll(() => video(page).evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThanOrEqual(1);
}
/** Titik di timeline untuk detik tertentu. */
async function pointAt(page: Page, sec: number) {
  const b = (await slider(page).boundingBox())!;
  return { x: b.x + (sec / 14.04) * b.width, y: b.y + b.height / 2 };
}

test('pemutar video: putar, timeline, langkah, filter penanda, kecepatan, sorotan, pintasan', async ({ page }) => {
  const rec = await test.step('Unggah rekaman dengan langkah, request, error, dan panduan', () => upload(Date.now().toString(36), 'login.spec.ts › Login'));
  await test.step('Login dan buka rekaman: kontrol bawaan browser tidak dipakai', async () => {
    await login(page);
    await open(page, `/recordings/${rec.projectId}/${rec.runId}`);
    await expect(video(page)).not.toHaveAttribute('controls');
    await expect(player(page).locator('.vp-time')).toContainText('14');
    await expect(btn(page, 'Putar')).toBeInViewport({ ratio: 1 });
    await shot(page, 'player-1280');
  });

  await test.step('Tombol putar, klik video, dan Spasi: putar/jeda', async () => {
    await btn(page, 'Putar').click();
    await expect.poll(() => paused(page)).toBe(false);
    await expect(btn(page, 'Jeda')).toBeVisible();
    await page.keyboard.press('Space');
    await expect.poll(() => paused(page)).toBe(true);
    await video(page).click();
    await expect.poll(() => paused(page)).toBe(false);
    await video(page).click();
    await expect.poll(() => paused(page)).toBe(true);
  });

  await test.step('Kontrol berada di atas video: tampil saat dijeda, hilang saat diputar, muncul lagi saat kursor bergerak', async () => {
    const bar = player(page).locator('.vp-bar');
    const v = (await video(page).boundingBox())!, c = (await bar.boundingBox())!;
    expect(c.y).toBeGreaterThan(v.y);
    expect(c.y + c.height).toBeLessThanOrEqual(v.y + v.height + 1);
    await expect(bar).toHaveCSS('opacity', '1');
    await video(page).click();
    await expect.poll(() => paused(page)).toBe(false);
    await page.mouse.move(5, 5);
    await expect(bar).toHaveCSS('opacity', '0');
    await shot(page, 'player-playing');
    await page.mouse.move(v.x + 100, v.y + 100);
    await expect(bar).toHaveCSS('opacity', '1');
    await video(page).click();
    await expect.poll(() => paused(page)).toBe(true);
    await page.mouse.move(5, 5);
    await page.waitForTimeout(400);
    await expect(bar).toHaveCSS('opacity', '1');
  });

  await test.step('Klik timeline: pindah waktu; klik tepat di penanda langkah: ke langkah itu', async () => {
    const p = await pointAt(page, 12);
    await page.mouse.click(p.x, p.y);
    await expect.poll(() => time(page)).toBeGreaterThan(11.8);
    expect(await time(page)).toBeLessThan(12.2);
    const s = await pointAt(page, 4);
    await page.mouse.click(s.x + 3, s.y);
    await expect.poll(() => time(page)).toBeCloseTo(4, 2);
    await expect(page).toHaveURL(/#step=2$/);
    await expect(player(page).locator('.vp-caption')).toHaveText('Langkah 2 dari 3 · Isi email dan kata sandi');
  });

  await test.step('Geser timeline saat diputar: jeda selama digeser, lanjut setelah dilepas', async () => {
    await btn(page, 'Putar').click();
    await expect.poll(() => paused(page)).toBe(false);
    const a = await pointAt(page, 5), b = await pointAt(page, 10.5);
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.mouse.move(b.x, b.y, { steps: 8 });
    expect(await paused(page)).toBe(true);
    await expect.poll(() => time(page)).toBeGreaterThan(10.3);
    await page.mouse.up();
    await expect.poll(() => paused(page)).toBe(false);
    expect(await time(page)).toBeGreaterThan(10.3);
    await btn(page, 'Jeda').click();
  });

  const tip = player(page).locator('.vp-tip');
  await test.step('Arahkan kursor ke penanda: waktu dan nama error tampil', async () => {
    const p = await pointAt(page, 7);
    await page.mouse.move(p.x, p.y);
    await expect(tip).toContainText('500 POST /api/login');
    await expect(tip).toContainText('07.000');
    await shot(page, 'player-tooltip');
    await page.mouse.move(5, 5);
    await expect(tip).toHaveCount(0);
  });

  await test.step('Panah keyboard: langkah sebelumnya / berikutnya, berhenti di langkah terakhir', async () => {
    await page.keyboard.press('ArrowLeft');
    await expect.poll(() => time(page)).toBeCloseTo(4, 2);
    await page.keyboard.press('ArrowRight');
    await expect.poll(() => time(page)).toBeCloseTo(9, 2);
    await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(200);
    expect(await time(page)).toBeCloseTo(9, 2);
  });

  await test.step('Tanpa daftar putar: tidak ada tombol video sebelumnya/berikutnya; tombol frame sudah tidak ada', async () => {
    for (const name of ['Video sebelumnya', 'Video berikutnya', 'Daftar putar', 'Mundur 1 frame', 'Maju 1 frame']) await expect(btn(page, name)).toHaveCount(0);
  });

  await test.step('Filter penanda: sembunyikan Request, tetap tersembunyi setelah muat ulang', async () => {
    await expect(player(page).locator('.vp-mark-net')).toHaveCount(1);
    await btn(page, 'Request').click();
    await expect(btn(page, 'Request')).toHaveAttribute('aria-pressed', 'false');
    await expect(player(page).locator('.vp-mark-net')).toHaveCount(0);
    await expect(player(page).locator('.vp-mark-step')).toHaveCount(3);
    await expect(player(page).locator('.vp-mark-err')).toHaveCount(1);
    await page.reload();
    await expect(btn(page, 'Request')).toHaveAttribute('aria-pressed', 'false');
    await btn(page, 'Request').click();
    await expect(player(page).locator('.vp-mark-net')).toHaveCount(1);
  });

  await test.step('Kecepatan putar', async () => {
    await page.getByLabel('Kecepatan putar').selectOption('2');
    await expect(video(page)).toHaveJSProperty('playbackRate', 2);
    await page.getByLabel('Kecepatan putar').selectOption('1');
    await expect(video(page)).toHaveJSProperty('playbackRate', 1);
  });

  await test.step('Sorotan: tombol di pemutar dan pintasan H', async () => {
    const s = await pointAt(page, 9);
    await page.mouse.click(s.x, s.y);
    const layer = page.locator('.vh-layer.on');
    await expect(layer).toBeVisible();
    await shot(page, 'player-sorotan');
    await btn(page, 'Sorotan').click();
    await expect(btn(page, 'Sorotan')).toHaveAttribute('aria-pressed', 'false');
    await expect(page.locator('.vh-layer')).toHaveCount(0);
    await page.keyboard.press('h');
    await expect(layer).toBeVisible();
  });

  await test.step('Keyboard di timeline: Home ke awal, panah ke langkah pertama', async () => {
    await slider(page).focus();
    await page.keyboard.press('Home');
    await expect.poll(() => time(page)).toBeLessThan(0.1);
    await page.keyboard.press('ArrowRight');
    await expect.poll(() => time(page)).toBeCloseTo(1, 1);
  });
});

test('pemutar video: layar penuh menampilkan sorotan dan timeline, berlanjut ke rekaman berikutnya', async ({ page }) => {
  const suffix = Date.now().toString(36);
  const batch = { batchId: `vp-${suffix}`, batchLabel: `Batch ${suffix}` };
  const a = await upload(suffix, 'a.spec.ts › Pertama', batch);
  const b = await upload(suffix, 'b.spec.ts › Kedua', { ...batch, startedAt: new Date(T0 + 60_000).toISOString(), events: [], guide: undefined });
  await login(page);
  await open(page, `/recordings/${a.projectId}/${a.runId}?daftar=batch#step=3`);
  const isFull = () => page.evaluate(() => !!document.fullscreenElement);

  await test.step('F: layar penuh; video memenuhi layar, sorotan dan timeline tetap ada', async () => {
    await page.keyboard.press('f');
    await expect(player(page)).toHaveClass(/is-full/);
    await expect.poll(isFull).toBe(true);
    const box = (await player(page).boundingBox())!;
    const win = await page.evaluate(() => ({ w: innerWidth, h: innerHeight }));
    expect(Math.round(box.width)).toBe(win.w);
    expect(Math.round(box.height)).toBe(win.h);
    await expect(page.locator('.vh-layer.on')).toBeVisible();
    await expect(slider(page)).toBeVisible();
    await expect(player(page).locator('.vp-title')).toHaveText('Pertama');
    // Tidak ada elemen halaman lain yang menutupi pemutar.
    expect(await page.evaluate(() => [[5, 5], [innerWidth - 5, 5], [innerWidth / 2, 5], [5, innerHeight / 2]].every(([x, y]) => !!document.elementFromPoint(x, y)?.closest('.vp')))).toBe(true);
    await shot(page, 'player-full');
  });

  await test.step('Kontrol hilang saat diputar dan kursor diam, muncul lagi saat kursor bergerak', async () => {
    await page.keyboard.press('Home');
    await video(page).evaluate((v: HTMLVideoElement) => { v.currentTime = 0; });
    await page.mouse.move(400, 200);
    await page.keyboard.press('Space');
    await expect(player(page)).toHaveClass(/is-idle/, { timeout: 6000 });
    await expect(player(page).locator('.vp-title')).toHaveCSS('opacity', '0');
    await page.mouse.move(420, 220);
    await expect(player(page)).not.toHaveClass(/is-idle/);
  });

  await test.step('Video selesai: rekaman berikutnya dibuka dan tetap layar penuh', async () => {
    await video(page).dispatchEvent('ended');
    await expect(page).toHaveURL(new RegExp(`/recordings/${b.projectId}/${b.runId}\\?daftar=batch`));
    await expect(player(page)).toHaveClass(/is-full/);
    expect(await isFull()).toBe(true);
    await expect.poll(() => video(page).evaluate((v: HTMLVideoElement) => !v.paused && v.currentTime > 0)).toBe(true);
  });

  const openList = player(page).getByTestId('playlist');
  const playing = (r: { projectId: string; runId: string }) => async () => {
    await expect(page).toHaveURL(new RegExp(`/recordings/${r.projectId}/${r.runId}\\?daftar=batch`));
    await expect(player(page)).toHaveClass(/is-full/);
    expect(await isFull()).toBe(true);
    await expect.poll(() => video(page).evaluate((v: HTMLVideoElement) => !v.paused && v.currentTime > 0)).toBe(true);
  };
  await test.step('Tombol video sebelumnya: diputar, tetap layar penuh', async () => {
    await page.mouse.move(600, 300);
    await expect(btn(page, 'Video berikutnya')).toBeDisabled();
    await btn(page, 'Video sebelumnya').click();
    await playing(a)();
    await expect(btn(page, 'Video sebelumnya')).toBeDisabled();
  });

  await test.step('Daftar putar di layar penuh: buka, tutup dengan klik video, pilih baris', async () => {
    await page.mouse.move(610, 310);
    await btn(page, 'Daftar putar').click();
    await expect(openList).toBeVisible();
    await expect(openList.getByRole('link')).toHaveCount(2);
    await shot(page, 'player-full-list');
    // Kontrol tetap tampil selama daftar terbuka, walau video diputar.
    await page.waitForTimeout(3000);
    await expect(player(page)).not.toHaveClass(/is-idle/);
    await video(page).click({ position: { x: 100, y: 200 } });
    await expect(openList).toHaveCount(0);
    expect(await paused(page)).toBe(false);
    await btn(page, 'Daftar putar').click();
    await openList.getByRole('link').nth(1).click();
    await playing(b)();
    await expect(openList).toHaveCount(0);
  });

  await test.step('Tombol keluar: kembali ke halaman biasa, tidak ada tombol Sorotan tanpa panduan', async () => {
    await expect(btn(page, 'Sorotan')).toHaveCount(0);
    await page.mouse.move(600, 300);
    await btn(page, 'Keluar dari layar penuh').click();
    await expect.poll(isFull).toBe(false);
    await expect(player(page)).not.toHaveClass(/is-full/);
    await expect(player(page).locator('.vp-title')).toHaveCount(0);
    await expect(page.locator('html')).not.toHaveClass(/vp-lock/);
  });

  await test.step('Meninggalkan rekaman saat layar penuh: layar penuh ditutup', async () => {
    await page.keyboard.press('f');
    await expect.poll(isFull).toBe(true);
    await page.goBack();
    await expect.poll(isFull).toBe(false);
    await expect(page.locator('html')).not.toHaveClass(/vp-lock/);
  });
});

test('Panduan: tombol rekaman sebelumnya/berikutnya dan daftar putar, tetap di Panduan', async ({ page }) => {
  const suffix = Date.now().toString(36);
  const batch = { batchId: `pn-${suffix}`, batchLabel: `Batch halaman publik ${suffix}` };
  const a = await upload(suffix, 'g.spec.ts › Awal', batch);
  const b = await upload(suffix, 'h.spec.ts › Akhir', { ...batch, startedAt: new Date(T0 + 60_000).toISOString() });
  await login(page);
  const nav = page.getByRole('group', { name: 'Pindah rekaman' });
  const at = async (r: { projectId: string; runId: string }) => {
    await expect(page).toHaveURL(new RegExp(`/recordings/${r.projectId}/${r.runId}\\?daftar=batch`));
    await expect(page.getByRole('radio', { name: /Panduan/ })).toBeChecked();
  };
  await page.goto(`/recordings/${a.projectId}/${a.runId}?daftar=batch#panduan`);
  await at(a);
  await expect(nav.getByRole('button', { name: 'Rekaman sebelumnya' })).toBeDisabled();
  await nav.getByRole('button', { name: 'Rekaman berikutnya' }).click();
  await at(b);
  await expect(nav.getByRole('button', { name: 'Rekaman berikutnya' })).toBeDisabled();
  const list = nav.getByTestId('playlist');
  const toggle = nav.getByRole('button', { name: /^Daftar putar/ });
  await toggle.click();
  await expect(list).toBeVisible();
  await shot(page, 'guide-nav-1280');
  await page.keyboard.press('Escape');
  await expect(list).toHaveCount(0);
  await toggle.click();
  await list.getByRole('link').first().click();
  await at(a);
  await expect(list).toHaveCount(0);

  await test.step('Ponsel: tombol dan daftar muat di layar', async () => {
    await page.setViewportSize({ width: 390, height: 780 });
    await toggle.click();
    await shot(page, 'guide-nav-390');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    for (const el of [nav, list]) {
      const r = (await el.boundingBox())!;
      expect(r.x).toBeGreaterThanOrEqual(0);
      expect(r.x + r.width).toBeLessThanOrEqual(390);
    }
  });

  await test.step('Tampilan Video dan rekaman tanpa daftar: tombol tidak tampil', async () => {
    await page.getByRole('radio', { name: 'Video' }).click();
    await expect(nav).toHaveCount(0);
    await page.goto(`/recordings/${a.projectId}/${a.runId}#panduan`);
    await expect(page.getByRole('radio', { name: /Panduan/ })).toBeChecked();
    await expect(nav).toHaveCount(0);
  });
});

test('Panduan: pratinjau gambar bisa pindah ke rekaman sebelumnya/berikutnya dan tetap terbuka', async ({ page }) => {
  const suffix = Date.now().toString(36);
  const batch = { batchId: `pz-${suffix}`, batchLabel: `Batch pratinjau ${suffix}` };
  await page.setViewportSize({ width: 800, height: 450 });
  await page.goto('/login');
  const image = await page.screenshot({ type: 'jpeg' });
  await page.setViewportSize({ width: 1280, height: 720 });
  const withImages = { steps: guide.steps.map((s, i) => ({ ...s, image: `00${i + 1}.jpg` })), images: { '001.jpg': image, '002.jpg': image } };
  const at = (n: number) => ({ ...batch, startedAt: new Date(T0 + n * 60_000).toISOString() });
  const a = await upload(suffix, 'g.spec.ts › Awal', { ...at(0), guide: withImages });
  const b = await upload(suffix, 'h.spec.ts › Tengah', { ...at(1), guide: withImages });
  const c = await upload(suffix, 'i.spec.ts › Tanpa gambar', at(2));
  const preview = page.getByRole('dialog', { name: /^Langkah / });
  const button = (name: string) => preview.getByRole('button', { name, exact: true });
  const url = (r: { runId: string }) => new RegExp(`/${r.runId}\\?daftar=batch`);
  await login(page);
  await page.goto(`/recordings/${a.projectId}/${a.runId}?daftar=batch#panduan`);

  await test.step('Rekaman berikutnya: pratinjau terbuka lagi di langkah pertama, fokus tetap di tombolnya', async () => {
    await page.getByRole('button', { name: 'Lihat gambar penuh langkah 2' }).click();
    await expect(preview.getByText('Rekaman 1 / 3')).toBeVisible();
    await expect(button('Rekaman sebelumnya')).toBeDisabled();
    await button('Rekaman berikutnya').click();
    await expect(page).toHaveURL(url(b));
    await expect(preview.getByText('Rekaman 2 / 3')).toBeVisible();
    await expect(preview.getByText('Tengah')).toBeVisible();
    await expect(preview.getByText('Langkah 1 / 2')).toBeVisible();
    await expect(button('Rekaman berikutnya')).toBeFocused();
    await shot(page, 'guide-preview-1280');
  });

  await test.step('Panah tetap pindah langkah; kembali ke rekaman sebelumnya; tutup tidak membuka ulang', async () => {
    await page.keyboard.press('ArrowRight');
    await expect(preview.getByText('Langkah 2 / 2')).toBeVisible();
    await button('Rekaman sebelumnya').click();
    await expect(page).toHaveURL(url(a));
    await expect(preview.getByText('Rekaman 1 / 3')).toBeVisible();
    await button('Tutup').click();
    await expect(preview).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Lihat gambar penuh langkah 1' })).toBeFocused();
    await page.getByRole('radio', { name: 'Video' }).click();
    await page.getByRole('radio', { name: /Panduan/ }).click();
    await expect(preview).toHaveCount(0);
  });

  await test.step('Rekaman tanpa gambar: halaman Panduan terbuka tanpa pratinjau', async () => {
    await page.goto(`/recordings/${b.projectId}/${b.runId}?daftar=batch#panduan`);
    await page.getByRole('button', { name: 'Lihat gambar penuh langkah 1' }).click();
    await button('Rekaman berikutnya').click();
    await expect(page).toHaveURL(url(c));
    await expect(page.getByRole('radio', { name: /Panduan/ })).toBeChecked();
    await expect(preview).toHaveCount(0);
  });

  await test.step('Ponsel: semua tombol muat; tanpa daftar tombol rekaman tidak tampil', async () => {
    await page.setViewportSize({ width: 390, height: 780 });
    await page.goto(`/recordings/${b.projectId}/${b.runId}?daftar=batch#panduan`);
    await page.getByRole('button', { name: 'Lihat gambar penuh langkah 1' }).click();
    for (const name of ['Rekaman sebelumnya', 'Rekaman berikutnya', 'Langkah berikutnya', 'Tutup']) {
      const r = (await button(name).boundingBox())!;
      expect(r.x).toBeGreaterThanOrEqual(0);
      expect(r.x + r.width).toBeLessThanOrEqual(390);
    }
    await shot(page, 'guide-preview-390');
    await page.goto(`/recordings/${b.projectId}/${b.runId}#panduan`);
    await page.getByRole('button', { name: 'Lihat gambar penuh langkah 1' }).click();
    await expect(button('Langkah berikutnya')).toBeVisible();
    await expect(button('Rekaman berikutnya')).toHaveCount(0);
  });
});

test('pemutar video: video gagal dimuat bisa dicoba lagi', async ({ page }) => {
  const rec = await upload(Date.now().toString(36), 'c.spec.ts › Gagal muat');
  await login(page);
  let block = true;
  await page.route(/\.webm|\/video/, r => (block && r.request().resourceType() === 'media' ? r.abort() : r.fallback()));
  await page.goto(`/recordings/${rec.projectId}/${rec.runId}`);
  await expect(player(page).getByRole('alert')).toContainText('Video gagal dimuat');
  block = false;
  await btn(page, 'Coba lagi').click();
  await expect(player(page).getByRole('alert')).toHaveCount(0);
  await expect.poll(() => video(page).evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThanOrEqual(1);
});

test.describe('ponsel 390px tanpa Fullscreen API (seperti iPhone)', () => {
  test.use({ viewport: { width: 390, height: 780 }, hasTouch: true });
  test('kontrol muat di layar, layar penuh memenuhi jendela, Esc menutup', async ({ page }) => {
    const rec = await upload(Date.now().toString(36), 'd.spec.ts › Ponsel');
    await page.addInitScript(() => { delete (Element.prototype as { requestFullscreen?: unknown }).requestFullscreen; });
    await login(page);
    await open(page, `/recordings/${rec.projectId}/${rec.runId}#step=3`);
    await shot(page, 'player-390');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await expect(btn(page, 'Sorotan').locator('.icon')).toBeVisible();
    const card = (await player(page).boundingBox())!;
    for (const b of await player(page).getByRole('button').all()) {
      const r = await b.boundingBox(); if (!r) continue;
      expect(r.x).toBeGreaterThanOrEqual(card.x - 1);
      expect(r.x + r.width).toBeLessThanOrEqual(card.x + card.width + 1);
    }
    // Dijeda dan kontrol menutupi kotak sorotan → kontrol menyingkir; ketukan pertama hanya memunculkannya lagi.
    const bar = player(page).locator('.vp-bar');
    await expect(bar).toHaveCSS('opacity', '0');
    await expect(page.locator('.vh-layer.on')).toBeVisible();
    await video(page).tap({ position: { x: 40, y: 40 } });
    await expect(bar).toHaveCSS('opacity', '1');
    expect(await paused(page)).toBe(true);
    const s = await pointAt(page, 12);
    await page.touchscreen.tap(s.x, s.y);
    await expect.poll(() => time(page)).toBeGreaterThan(11.5);
    await btn(page, 'Layar penuh').tap();
    await expect(player(page)).toHaveClass(/is-full/);
    const box = (await player(page).boundingBox())!;
    expect([Math.round(box.x), Math.round(box.y), Math.round(box.width), Math.round(box.height)]).toEqual([0, 0, 390, 780]);
    await shot(page, 'player-390-full');
    await page.keyboard.press('Escape');
    await expect(player(page)).not.toHaveClass(/is-full/);
  });

  test('daftar putar di layar penuh: semua tombol muat, Esc menutup daftar dulu', async ({ page }) => {
    const suffix = Date.now().toString(36);
    const batch = { batchId: `vpm-${suffix}`, batchLabel: `Batch ${suffix}` };
    const a = await upload(suffix, 'e.spec.ts › Satu', batch);
    await upload(suffix, 'f.spec.ts › Dua', { ...batch, startedAt: new Date(T0 + 60_000).toISOString() });
    await page.addInitScript(() => { delete (Element.prototype as { requestFullscreen?: unknown }).requestFullscreen; });
    await login(page);
    await open(page, `/recordings/${a.projectId}/${a.runId}?daftar=batch`);
    await shot(page, 'player-390-batch');
    await btn(page, 'Layar penuh').tap();
    await btn(page, 'Daftar putar').tap();
    const list = player(page).getByTestId('playlist');
    await expect(list).toBeVisible();
    await shot(page, 'player-390-list');
    const box = (await list.boundingBox())!;
    const bar = (await slider(page).boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThanOrEqual(bar.y);
    const play = (await btn(page, 'Putar').boundingBox())!;
    for (const name of ['Video sebelumnya', 'Video berikutnya', 'Sorotan', 'Daftar putar', 'Keluar dari layar penuh']) {
      const r = (await btn(page, name).boundingBox())!;
      expect(Math.abs(r.y - play.y), name).toBeLessThan(2);
      expect(r.x + r.width, name).toBeLessThanOrEqual(390);
    }
    await page.keyboard.press('Escape');
    await expect(list).toHaveCount(0);
    await expect(player(page)).toHaveClass(/is-full/);
    await page.keyboard.press('Escape');
    await expect(player(page)).not.toHaveClass(/is-full/);
  });
});
