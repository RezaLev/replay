import type { Page } from '@playwright/test';
import { createApiKey, expect, login, test, uploadRecording } from './fixtures.ts';

const item = (page: Page) => page.getByRole('button', { name: /^Mulai di sini, \d dari 6 selesai$/ });
const panel = (page: Page) => page.getByRole('dialog', { name: 'Mulai di sini' });
const flags = (page: Page, ids: string[]) => page.evaluate((list) => {
  localStorage.setItem('replay.gs.mode', 'min');
  for (const id of list) localStorage.setItem(`replay.gs.${id}`, '1');
}, ids);

test('mulai di sini: dibuka dari sidebar, ditutup, lalu ditampilkan lagi tanpa kehilangan progres', async ({ page }) => {
  await createApiKey();
  await uploadRecording({ projectName: `Mulai ${Date.now().toString(36)}`, title: 'login.spec.ts › Login berhasil' });
  await login(page);
  await flags(page, ['player', 'skema']);
  await page.reload();

  await test.step('Tombol di sidebar membuka dan menyembunyikan panel', async () => {
    await expect(page.locator('.app-sidebar').getByRole('button', { name: 'Mulai di sini, 4 dari 6 selesai' })).toBeVisible();
    await expect(panel(page)).toBeHidden();
    await item(page).click();
    await expect(panel(page)).toContainText('4 dari 6 selesai');
    await item(page).click();
    await expect(panel(page)).toBeHidden();
  });

  await test.step('Setelah ditutup, tombolnya hilang; Tampilkan lagi menjaga centang', async () => {
    await item(page).click();
    await panel(page).getByRole('button', { name: 'Tutup' }).click();
    await page.getByRole('dialog', { name: 'Tutup panduan awal' }).getByRole('button', { name: 'Tutup' }).click();
    await expect(item(page)).toBeHidden();
    await page.getByRole('button', { name: 'Pengaturan', exact: true }).click();
    await page.getByRole('button', { name: 'Tampilkan lagi' }).click();
    await expect(panel(page)).toContainText('4 dari 6 selesai');
  });

  await test.step('Layar selesai muncul sekali; Tampilkan lagi membuka daftar langkahnya', async () => {
    await flags(page, ['ci', 'share']);
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Langkah awal selesai' })).toBeVisible();
    await page.getByRole('button', { name: 'Mengerti' }).click();
    await expect(item(page)).toBeHidden();
    await page.getByRole('button', { name: 'Tampilkan lagi' }).click();
    await expect(panel(page)).toContainText('6 dari 6 selesai');
    await expect(panel(page).getByRole('button', { name: /Buat API key/ })).toBeVisible();
    await panel(page).getByRole('button', { name: 'Sembunyikan sementara' }).click();
    await page.reload();
    await expect(item(page)).toBeVisible();
    await expect(panel(page)).toBeHidden();
  });
});

test('mulai di sini: di ponsel langkah aktif terlihat utuh dan tidak menyebut video', async ({ page }) => {
  await createApiKey();
  await uploadRecording({ projectName: `Mulai HP ${Date.now().toString(36)}`, title: 'login.spec.ts › Login berhasil' });
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page);
  await flags(page, ['player', 'skema']);
  await page.reload();
  await page.getByRole('button', { name: 'Buka menu' }).click();
  await item(page).click();

  await expect(panel(page).getByText('4 dari 6 selesai')).toBeVisible();
  await expect(panel(page).getByText('video singkat')).toBeHidden();
  await expect(panel(page).locator('video')).toBeHidden();
  const active = panel(page).locator('.gs-step.active');
  await expect(active).toContainText('Hubungkan CI');
  await expect(active).toBeInViewport({ ratio: 1 });
  await panel(page).getByRole('button', { name: /Bagikan hasil/ }).click();
  await expect(active).toContainText('Bagikan hasil');
  await expect(active).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
});
