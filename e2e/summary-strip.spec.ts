import { expect, login, test, uploadRecording } from './fixtures.ts';

// Screenshots for visual review are written only when STRIP_SHOTS_DIR is set.
const SHOTS = process.env.STRIP_SHOTS_DIR;

test('ringkasan rekaman: titik hasil tes tidak keluar dari kolomnya di berbagai lebar layar', async ({ page }) => {
  await test.step('Unggah 10 rekaman yang lulus (100,0%)', async () => {
    const projectName = `Ringkasan ${Date.now().toString(36)}`;
    for (let i = 0; i < 10; i++) await uploadRecording({ projectName, title: `Tes ${i}`, status: 'passed', duration: 3000 });
  });
  await login(page);
  const strip = page.getByRole('region', { name: 'Ringkasan' });
  await expect(strip.locator('.lib-spark i')).toHaveCount(10);

  for (const width of [1920, 1440, 1280, 1160, 1101, 1000, 901, 768, 390, 340]) {
    await test.step(`Lebar ${width}px`, async () => {
      await page.setViewportSize({ width, height: 800 });
      await page.waitForTimeout(350); // sidebar and grid settle
      const room = await strip.evaluate((el) => [...el.children].map((cell) => {
        const right = cell.getBoundingClientRect().right - parseFloat(getComputedStyle(cell).paddingRight);
        return Math.min(...[...cell.querySelectorAll('strong, .lib-spark i')].map((x) => right - x.getBoundingClientRect().right));
      }));
      expect(Math.min(...room), `sisa ruang per kolom: ${room.map(Math.round).join(', ')}`).toBeGreaterThanOrEqual(-0.5);
      if (SHOTS) await strip.screenshot({ path: `${SHOTS}/strip-${width}.png` });
    });
  }
});
