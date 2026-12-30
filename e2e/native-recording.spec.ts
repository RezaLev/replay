import { adminApi, expect, login, test, uploadRecording } from './fixtures.ts';

// Rekaman aplikasi native (Appium) selalu .mp4: perintah `npx playwright test` tidak berlaku, dan tidak ada panel
// Network/Console. Daftar Langkah menempati kolom kanan. Rekaman web (.webm) tidak berubah.
const SHOTS = process.env.PLAYER_SHOTS_DIR;
const T0 = '2026-12-22T01:00:00.000Z';
const at = (sec: number) => new Date(Date.parse(T0) + sec * 1000).toISOString();

test('rekaman native: tanpa perintah Playwright dan tanpa panel Network/Console, juga di link publik', async ({ page }) => {
  const suffix = Date.now().toString(36);
  const projectName = `Native ${suffix}`;
  const title = 'login.e2e.ts › Password salah';
  const events = [
    ...['Buka aplikasi', 'Isi email', 'Isi password dengan kata sandi yang salah', 'Ketuk tombol Masuk lalu tunggu pesan kesalahan'].map((langkah, i) => ({ langkah, waktu: at(i), perkiraan: false })),
    { type: 'console', level: 'error', message: 'TypeError: x is undefined', waktu: at(3.5) },
  ];
  const shot = async (name: string) => { if (SHOTS) { await page.waitForTimeout(500); await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true }); } };

  const { native, web } = await test.step('Unggah batch native (gagal) dan batch campuran (native + web gagal)', async () => {
    const common = { projectName, status: 'failed' as const, startedAt: T0, duration: 6000, events };
    const mp4 = { ...common, videoPath: 'e2e/assets/android.mp4' };
    const native = await uploadRecording({ ...mp4, title, batchId: `n-${suffix}`, batchLabel: 'Android' });
    await uploadRecording({ ...mp4, title: 'keranjang.e2e.ts › Tambah barang', batchId: `m-${suffix}`, batchLabel: 'Campuran' });
    const web = await uploadRecording({ ...common, title: 'bayar.spec.ts › QRIS', videoPath: 'public/assets/demo.webm', batchId: `m-${suffix}`, batchLabel: 'Campuran' });
    return { native, web };
  });

  const rerun = page.getByRole('button', { name: /^Salin perintah: ulang yang gagal/ });
  const row = (label: string) => page.getByTestId('batch-row').filter({ hasText: label });
  const checkFolder = async () => {
    await page.getByRole('tab', { name: 'Batch', exact: true }).click();
    await expect(row('Android')).toBeVisible();
    await expect(row('Android').getByRole('button', { name: /Salin perintah/ })).toHaveCount(0);
    await expect(row('Campuran').getByRole('button', { name: /Salin perintah/ })).toHaveAccessibleName(/\(1 tes gagal\)/);
    await page.getByRole('tab', { name: 'Skema', exact: true }).click();
    await expect(rerun).toHaveAccessibleName(/\(1 tes gagal\)/);
    await expect(rerun).toHaveAttribute('title', /bayar\.spec\.ts/);
    await expect(rerun).not.toHaveAttribute('title', /e2e\.ts/);
  };
  const steps = page.getByRole('region', { name: 'Langkah' });
  const inspector = page.getByRole('complementary', { name: 'Inspektur' });
  const checkNativePlayer = async () => {
    await expect(steps.locator('.rp-step')).toHaveCount(4);
    await expect(steps.getByRole('list', { name: 'Pintasan keyboard' })).toBeVisible();
    await expect(inspector).toHaveCount(0);
    await expect(page.getByRole('group', { name: 'Penanda di timeline' }).getByRole('button', { name: 'Request' })).toHaveCount(0);
    // nama langkah panjang turun baris, tidak terpotong
    expect(await steps.locator('.rp-step-name').evaluateAll(els => els.filter(el => el.scrollWidth > el.clientWidth).length)).toBe(0);
    await expect(page.getByRole('tab', { name: /Network|Console/ })).toHaveCount(0);
  };

  await login(page);
  await test.step('Folder: hanya tes web yang masuk ke perintah ulang', async () => {
    await page.goto(`/folders/${native.projectId}`);
    await checkFolder();
  });

  await test.step('Player native: Langkah di kanan video, klik langkah tetap memindahkan video', async () => {
    await page.goto(`/recordings/${native.projectId}/${native.runId}`);
    await checkNativePlayer();
    const [v, s] = [await page.locator('.rp-video').boundingBox(), await steps.boundingBox()];
    expect(s!.x).toBeGreaterThanOrEqual(v!.x + v!.width);
    await steps.locator('.rp-step').nth(2).click();
    await expect.poll(() => page.locator('.rp-video video').evaluate((el: HTMLVideoElement) => el.currentTime)).toBeCloseTo(2, 1);
    await shot('native-desktop');
  });

  await test.step('Menu ⋯: "Salin perintah jalankan" hanya untuk rekaman web', async () => {
    const more = page.getByRole('button', { name: /^Kelola rekaman/ });
    await more.click();
    await expect(page.getByRole('menuitem', { name: 'Ubah nama' })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: 'Salin perintah jalankan' })).toHaveCount(0);
    await page.goto(`/recordings/${web.projectId}/${web.runId}`);
    await expect(inspector).toBeVisible();
    await expect(steps.getByRole('list', { name: 'Pintasan keyboard' })).toHaveCount(0);
    await shot('web-desktop');
    await more.click();
    await expect(page.getByRole('menuitem', { name: 'Salin perintah jalankan' })).toBeVisible();
  });

  await test.step('Dengan daftar putar, dan di ponsel: tidak ada yang melebar keluar layar', async () => {
    await page.goto(`/recordings/${native.projectId}/${native.runId}?daftar=skema`);
    await expect(page.locator('.rp-side > .rp-steps')).toBeVisible();
    await checkNativePlayer();
    await shot('native-playlist');
    for (const width of [1100, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await checkNativePlayer();
      const [v, s] = [await page.locator('.rp-video').boundingBox(), await steps.boundingBox()];
      expect(s!.y).toBeGreaterThanOrEqual(v!.y + v!.height);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
      await shot(`native-${width}`);
    }
    await page.setViewportSize({ width: 1280, height: 720 });
  });

  await test.step('Link publik folder dan rekaman: sama', async () => {
    const admin = await adminApi();
    const link = async (kind: 'projects' | 'recordings') => {
      const res = await admin.post(`/api/replay/${kind}/action`, { data: { action: 'share-public', projectId: native.projectId, ...(kind === 'recordings' ? { runId: native.runId } : {}), expiresIn: '1d' } });
      expect(res.ok()).toBe(true);
      return (await res.json()).link as string;
    };
    const [folder, recording] = [await link('projects'), await link('recordings')];
    await page.goto(folder);
    // Pengunjung folder publik tidak punya repo-nya: tanpa perintah ulang sama sekali.
    for (const tab of ['Skema', 'Batch']) {
      await page.getByRole('tab', { name: tab }).click();
      await expect(tab === 'Batch' ? row('Campuran') : page.locator('.report-table')).toBeVisible();
      await expect(page.getByRole('button', { name: /Salin perintah/ })).toHaveCount(0);
    }
    await page.goto(`${folder}/r/${native.runId}`);
    await checkNativePlayer();
    await page.goto(recording);
    await checkNativePlayer();
  });
});
