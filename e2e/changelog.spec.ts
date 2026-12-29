import { readFileSync } from 'node:fs';
import { expect, login, test } from './fixtures.ts';

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };

test('changelog: versi tampil di sidebar dan membuka daftar perubahan', async ({ page }) => {
  await login(page);
  const link = page.getByRole('button', { name: `Changelog, versi ${version}` });

  await test.step('Sidebar menampilkan nomor versi', async () => {
    await expect(link).toContainText(`v${version}`);
  });

  await test.step('Halaman Changelog menandai versi yang berjalan', async () => {
    await link.click();
    await expect(page).toHaveURL(/\/changelog$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Changelog' })).toBeVisible();
    await expect(page.locator('.log-meta', { has: page.getByText('Versi ini', { exact: true }) })).toContainText(`v${version}`);
    await expect(page.locator('.log-version', { hasText: 'v1.0.0' })).toBeAttached();
  });

  await test.step('Alamatnya bisa dibuka langsung, juga di ponsel tanpa gulir ke samping', async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await expect(page.getByRole('heading', { level: 1, name: 'Changelog' })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  });
});
