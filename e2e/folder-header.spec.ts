import { expect, login, test, uploadRecording } from './fixtures.ts';

test('header folder: tombol aksi turun ke baris baru di ponsel, halaman tidak bergeser ke samping', async ({ page }) => {
  const projectName = `Header ${Date.now().toString(36)}`;
  const rec = await test.step('Unggah satu rekaman', async () => uploadRecording({ projectName, title: 'login.spec.ts › Login berhasil' }));

  await test.step('Login lalu buka folder', async () => {
    await login(page);
    await page.goto(`/folders/${rec.projectId}`);
    await expect(page.getByRole('heading', { level: 1, name: projectName })).toBeVisible();
  });

  // Skema punya tombol paling banyak (Ekspor, Bagikan, Arsip, Tempat sampah, Folder baru).
  for (const tab of ['Skema', 'Rekaman', 'Batch', 'Tren']) {
    await test.step(`Tab ${tab}: semua tombol header di dalam layar pada lebar 320–414px`, async () => {
      await page.setViewportSize({ width: 1280, height: 720 });
      await page.getByRole('tab', { name: tab }).click();
      if (tab === 'Skema') await expect(page.getByRole('button', { name: 'Ekspor' })).toBeVisible();
      for (const width of [320, 360, 390, 414]) {
        await page.setViewportSize({ width, height: 844 });
        const button = (await page.locator('.page-actions').getByRole('button', { name: 'Folder baru' }).boundingBox())!;
        expect(button.x + button.width, `tombol Folder baru di ${width}px`).toBeLessThanOrEqual(width);
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        expect(overflow, `lebar halaman di ${width}px`).toBeLessThanOrEqual(0);
      }
    });
  }
});
