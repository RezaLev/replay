import type { Page } from '@playwright/test';
import { adminApi, expect, login, test, uploadRecording, type UploadedRecording } from './fixtures.ts';

const SHOTS = process.env.TRENDS_SHOTS_DIR;
/** Kamis 31 Des 2026, 12:00 WIB: minggu berjalan mulai Senin 28 Des. Jam browser dikunci, jadi hasilnya tidak bergantung pada tanggal tes. */
const NOW = '2026-12-31T05:00:00Z';

const weeks = (page: Page) => page.getByTestId('trend-week');
const failing = (page: Page) => page.getByRole('list', { name: 'Paling sering gagal' });
const slower = (page: Page) => page.getByRole('list', { name: 'Makin lambat' });
const openTrends = async (page: Page, projectId: string) => {
  await page.goto(`/folders/${projectId}`);
  const tab = page.getByRole('tab', { name: 'Tren', exact: true });
  await tab.click();
  await expect(tab).toHaveAttribute('aria-selected', 'true');
};

test('tren: tingkat keberhasilan per minggu, tes paling sering gagal, dan tes yang makin lambat', async ({ page }) => {
  test.setTimeout(120_000);
  const suffix = Date.now().toString(36);
  const projectName = `Folder tren ${suffix}`;
  const recUser = { email: `tren-${suffix}@e2e.test`, password: 'e2e-Tren-pass-123' };
  const up = (title: string, startedAt: string, status: 'passed' | 'failed' | 'skipped' = 'passed', duration = 3000) =>
    uploadRecording({ projectName, title, status, startedAt, duration });
  const LOGIN = 'login.spec.ts › Masuk › Password salah ditolak';
  const PAY = 'bayar.spec.ts › Pembayaran › QRIS berhasil';

  const { first, newest, archived, trashed } = await test.step('Unggah rekaman di minggu yang berbeda', async () => {
    const first = await up(LOGIN, '2026-10-13T03:00:00Z', 'failed');
    await up(LOGIN, '2026-11-24T03:00:00Z');
    // batas Senin 00:00 WIB: detik terakhir hari Minggu, lalu Senin dengan offset lain
    await up(LOGIN, '2026-12-27T23:59:59+07:00', 'failed');
    const newest = await up(LOGIN, '2026-12-27T17:00:00Z', 'failed');
    await up('cart.spec.ts › Hapus barang', '2026-12-29T03:00:00Z', 'failed');
    await up('cart.spec.ts › Ubah jumlah', '2026-12-16T03:00:00Z', 'skipped'); // hanya dilewati: minggu kosong
    await up(LOGIN, '2026-09-01T03:00:00Z', 'failed'); // di luar 12 minggu
    for (const [i, ms] of [4000, 4200, 4100, 4000, 4300, 6500, 6800, 7000, 6700, 6900].entries()) {
      await up(PAY, `2026-12-${String(i < 5 ? 8 : 29).padStart(2, '0')}T0${i % 5}:30:00Z`, 'passed', ms);
    }
    const archived = await up('arsip.spec.ts › Diarsipkan', '2026-12-29T04:00:00Z', 'failed');
    const trashed = await up('sampah.spec.ts › Dihapus', '2026-12-29T04:00:00Z', 'failed');
    return { first, newest, archived, trashed };
  });

  await test.step('Arsipkan satu rekaman, hapus satu, bagikan satu ke pengguna lain, dan buat link publik folder', async () => {
    const admin = await adminApi();
    const act = async (run: UploadedRecording, action: string) => {
      const res = await admin.post('/api/replay/recordings/action', { data: { action, projectId: run.projectId, runId: run.runId } });
      expect(res.ok(), await res.text()).toBeTruthy();
    };
    await act(archived, 'archive');
    await act(trashed, 'delete');
    const user = await admin.post('/api/admin/users', { data: recUser });
    expect(user.ok(), await user.text()).toBeTruthy();
    const share = await admin.post('/api/replay/shares', { data: { projectId: first.projectId, runId: first.runId, email: recUser.email } });
    expect(share.ok(), await share.text()).toBeTruthy();
  });

  await test.step('Buka tab Tren', async () => {
    await page.clock.setFixedTime(new Date(NOW));
    await login(page);
    await openTrends(page, first.projectId);
  });

  await test.step('12 minggu: persen dan jumlah rekaman, minggu tanpa hasil bukan 0%, minggu berjalan ditandai', async () => {
    await expect(weeks(page)).toHaveCount(12);
    await expect(weeks(page).nth(0)).toContainText('Minggu 12 Okt – 18 Okt: 0% berhasil, 0 dari 1 rekaman');
    await expect(weeks(page).nth(1)).toContainText('tidak ada hasil');
    await expect(weeks(page).nth(6)).toContainText('100% berhasil, 1 dari 1 rekaman');
    await expect(weeks(page).nth(9)).toContainText('Minggu 14 Des – 20 Des: tidak ada hasil');
    await expect(weeks(page).nth(10)).toContainText('Minggu 21 Des – 27 Des: 0% berhasil, 0 dari 1 rekaman');
    await expect(weeks(page).nth(11)).toContainText('Minggu 28 Des – 3 Jan, belum selesai: 71% berhasil, 5 dari 7 rekaman');
    await expect(weeks(page).getByText('berjalan', { exact: true })).toHaveCount(1);
    await expect(weeks(page).nth(11).getByText('5/7')).toBeVisible();
  });

  await test.step('Paling sering gagal: urut jumlah gagal, tanpa rekaman lama, arsip, dan sampah', async () => {
    const rows = failing(page).getByRole('button');
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0)).toContainText('Password salah ditolak');
    await expect(rows.nth(0)).toContainText('login.spec.ts › Masuk');
    await expect(rows.nth(0)).toContainText('3 dari 4 gagal');
    await expect(rows.nth(0)).toContainText('Terakhir 28 Des 2026');
    await expect(rows.nth(1)).toContainText('Hapus barang');
  });

  await test.step('Makin lambat: median sebelum dan sesudah', async () => {
    await expect(slower(page).getByRole('listitem')).toHaveCount(1);
    await expect(slower(page)).toContainText('QRIS berhasil');
    await expect(slower(page)).toContainText('+66%');
    await expect(slower(page)).toContainText(/4,1 dtk.*6,8 dtk/);
  });

  await test.step('Keempat tab dan isi Tren muat di semua lebar layar', async () => {
    for (const width of [320, 390, 768, 901, 1024, 1280, 1600]) {
      await page.setViewportSize({ width, height: 844 });
      const over = await page.evaluate(() => [document.documentElement, ...document.querySelectorAll('.trends, .trends *:not(.sr-only)')]
        .filter((el) => el.getBoundingClientRect().right > innerWidth + 1 || (el.matches('html, .trend-card') && el.scrollWidth > el.clientWidth))
        .map((el) => el.className || el.tagName));
      expect(over, `melebihi layar pada ${width}px`).toEqual([]);
      const bars = await page.locator('.trend-bar').evaluateAll((els) => new Set(els.map((el) => `${Math.round(el.getBoundingClientRect().width)}x${Math.round(el.getBoundingClientRect().height)}`)).size);
      expect(bars, `semua batang sama panjang pada ${width}px`).toBe(1);
      const tab = (await page.getByRole('tab', { name: 'Tren', exact: true }).boundingBox())!;
      expect(tab.x + tab.width, `tab Tren pada ${width}px`).toBeLessThanOrEqual(width);
    }
    if (SHOTS) {
      for (const width of [1280, 390]) {
        await page.setViewportSize({ width, height: 900 });
        await page.waitForTimeout(500);
        await page.screenshot({ path: `${SHOTS}/trend-${width}.png`, fullPage: true });
      }
    }
    await page.setViewportSize({ width: 1280, height: 720 });
  });

  await test.step('Klik tes yang gagal → Player membuka rekaman gagal terbaru', async () => {
    await failing(page).getByRole('button').first().click();
    await expect(page).toHaveURL(new RegExp(`/recordings/${newest.projectId}/${newest.runId}$`));
    await expect(page.getByRole('heading', { level: 1, name: 'Password salah ditolak' })).toBeVisible();
  });

  await test.step('Penerima satu rekaman: tren hanya dari rekaman itu', async () => {
    await page.context().clearCookies();
    await login(page, recUser.email, recUser.password);
    await openTrends(page, first.projectId);
    await expect(weeks(page).nth(0)).toContainText('0 dari 1 rekaman');
    await expect(weeks(page).filter({ hasText: 'tidak ada hasil' })).toHaveCount(11);
    await expect(failing(page).getByRole('button')).toHaveCount(1);
    await expect(failing(page)).toContainText('1 dari 1 gagal');
    await expect(page.getByText('Data belum cukup.')).toBeVisible();
  });
});

test('tren: folder tanpa hasil dalam 12 minggu, dan link publik folder tanpa tab Tren', async ({ page }) => {
  const projectName = `Folder tren lama ${Date.now().toString(36)}`;
  const run = await test.step('Unggah satu rekaman lama', () => uploadRecording({ projectName, title: 'lama.spec.ts › Lama', startedAt: '2026-08-03T03:00:00Z' }));

  await test.step('Tab Tren menampilkan keadaan kosong', async () => {
    await page.clock.setFixedTime(new Date(NOW));
    await login(page);
    await openTrends(page, run.projectId);
    await expect(page.getByText('Belum ada tren')).toBeVisible();
    await expect(page.getByText('Tidak ada tes yang berhasil atau gagal dalam 12 minggu terakhir.')).toBeVisible();
    await expect(weeks(page)).toHaveCount(0);
  });

  await test.step('Halaman publik folder tetap tiga tab', async () => {
    const res = await (await adminApi()).post('/api/replay/projects/action', { data: { action: 'share-public', projectId: run.projectId, expiresIn: '1d' } });
    expect(res.ok(), await res.text()).toBeTruthy();
    await page.goto((await res.json()).link as string);
    await expect(page.getByRole('tab')).toHaveCount(3);
    await expect(page.getByRole('tab', { name: 'Tren' })).toHaveCount(0);
  });
});
