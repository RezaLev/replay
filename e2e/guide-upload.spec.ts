import { expect, login, test, uploadRecording } from './fixtures.ts';

// 1x1 WebP (lossless) — cukup untuk memastikan gambar dari MinIO benar-benar ter-decode di browser.
const WEBP_1PX = Buffer.from('UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==', 'base64');

test('Panduan: gambar diunggah lewat guideUploadUrls (presigned MinIO) tampil di tab Panduan', async ({ page }) => {
  const projectName = `Panduan ${Date.now().toString(36)}`;
  const startedAt = new Date().toISOString();

  const rec = await test.step('Unggah rekaman dengan 2 gambar Panduan via URL presigned', async () => {
    await page.setViewportSize({ width: 640, height: 360 });
    const jpeg = await page.screenshot({ type: 'jpeg', quality: 60 }); // JPEG asli dari browser
    const step = (n: number, text: string, image: string) => ({
      n, text, action: 'click', waktu: new Date(Date.parse(startedAt) + n * 1000).toISOString(), url: 'https://app.example/login',
      pageTitle: 'Masuk', image, viewport: { w: 640, h: 360 }, box: { x: 10, y: 10, w: 100, h: 40 }, point: { x: 60, y: 30 },
    });
    return uploadRecording({
      projectName,
      title: 'Masuk dengan email',
      startedAt,
      guide: {
        steps: [step(1, 'Klik kolom Email', '001.webp'), step(2, 'Klik tombol Masuk', '002.jpg')],
        images: { '001.webp': WEBP_1PX, '002.jpg': jpeg },
      },
    });
  });

  await test.step('Hasil commit melaporkan Panduan tersimpan lengkap', async () => {
    expect([rec.guideSteps, rec.guideImages, rec.guideMissingImages]).toEqual([2, 2, undefined]);
  });

  await test.step('Tab Panduan di Player menampilkan langkah dan gambarnya termuat', async () => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await login(page);
    await page.goto(`/recordings/${rec.projectId}/${rec.runId}`);
    await page.getByRole('radio', { name: /Panduan/ }).click();
    const doc = page.getByRole('article', { name: 'Panduan langkah' });
    await expect(doc.getByText('2 langkah')).toBeVisible();
    for (const text of ['Klik kolom Email', 'Klik tombol Masuk']) {
      const img = doc.getByRole('img', { name: text }).first();
      await img.scrollIntoViewIfNeeded();
      await expect(img).toBeVisible();
      await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0)).toBe(true);
    }
  });
});
