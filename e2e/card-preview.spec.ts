import { expect, login, test, uploadRecording } from './fixtures.ts';

// Kartu rekaman: video pratinjau diputar (tanpa suara) setelah kursor diam sebentar di kartu, seperti YouTube.
test('kartu rekaman: hover sebentar memutar pratinjau video, keluar menghentikannya', async ({ page }) => {
  const suffix = Date.now().toString(36);
  const projectName = `Pratinjau kartu ${suffix}`;
  const rec = await test.step('Unggah rekaman dengan video', () =>
    uploadRecording({ projectName, title: 'checkout.spec.ts › Bayar pesanan', status: 'passed', duration: 14000, videoPath: 'public/assets/demo.webm' }));

  await test.step('Login, buka folder, pilih tab Rekaman', async () => {
    await login(page);
    await page.goto(`/folders/${rec.projectId}`);
    await page.getByRole('tab', { name: 'Rekaman', exact: true }).click();
  });

  const card = page.locator('article.lib-card').filter({ hasText: 'Bayar pesanan' });
  const thumb = card.getByTestId('card-thumb');
  const video = thumb.locator('video');
  const paused = () => video.evaluate((v: HTMLVideoElement) => v.paused);

  await test.step('Sebelum hover: video diam, tanpa garis progres', async () => {
    await expect(card).toBeVisible();
    expect(await paused()).toBe(true);
    await expect(thumb.locator('.lib-card-progress')).toHaveCount(0);
  });

  await test.step('Arahkan kursor ke kartu: belum diputar seketika', async () => {
    await card.hover();
    await page.waitForTimeout(250);
    expect(await paused()).toBe(true);
  });

  await test.step('Setelah jeda: video berputar tanpa suara, garis progres dan sisa waktu tampil', async () => {
    await expect.poll(paused, { timeout: 10_000 }).toBe(false);
    expect(await video.evaluate((v: HTMLVideoElement) => v.muted)).toBe(true);
    await expect(thumb).toHaveClass(/is-previewing/);
    await expect(thumb.locator('.lib-card-progress')).toBeVisible();
  });

  await test.step('Kursor keluar dari kartu: video berhenti dan kembali ke gambar diam', async () => {
    await page.mouse.move(2, 2);
    await expect.poll(paused).toBe(true);
    await expect(thumb).not.toHaveClass(/is-previewing/);
    await expect(thumb.locator('.lib-card-progress')).toHaveCount(0);
    await expect(thumb.locator('.lib-card-dur')).toHaveText('0:14');
  });

  await test.step('Klik kartu tetap membuka Player', async () => {
    await card.hover();
    await card.getByRole('button', { name: /^Buka rekaman/ }).click();
    await expect(page).toHaveURL(new RegExp(`/recordings/${rec.projectId}/${rec.runId}`));
  });
});
