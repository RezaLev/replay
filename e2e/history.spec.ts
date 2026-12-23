import { expect, login, test, uploadRecording } from './fixtures.ts';

test('riwayat pengujian: percobaan skenario yang sama dalam satu folder', async ({ page }) => {
  const suffix = Date.now().toString(36);
  const projectName = `Folder uji ${suffix}`;
  const title = 'history.spec.ts › Login berhasil';

  const [first, failed, latest] = await test.step('Unggah 3 percobaan dengan judul sama di satu folder', async () => {
    const runs = [];
    for (const [status, startedAt] of [
      ['passed', '2026-12-20T01:00:00.000Z'],
      ['failed', '2026-12-21T02:00:00.000Z'],
      ['passed', '2026-12-22T03:00:00.000Z'],
    ] as const) {
      runs.push(await uploadRecording({ projectName, title, status, startedAt, duration: 4200 }));
    }
    return runs;
  });

  await test.step('Unggah judul yang sama di folder lain (tidak boleh ikut terhitung)', async () => {
    const other = await uploadRecording({ projectName: `Folder lain ${suffix}`, title, status: 'failed', startedAt: '2026-12-23T04:00:00.000Z' });
    expect(other.projectId).not.toBe(latest.projectId);
    expect(new Set([first.projectId, failed.projectId, latest.projectId]).size).toBe(1);
  });

  await test.step('Login lalu buka percobaan terbaru di Player', async () => {
    await login(page);
    await page.goto(`/recordings/${latest.projectId}/${latest.runId}`);
    await expect(page.getByRole('heading', { level: 1, name: 'Login berhasil' })).toBeVisible();
  });

  const dialog = page.getByRole('dialog', { name: 'Riwayat pengujian' });
  const rows = dialog.getByRole('list', { name: 'Daftar percobaan' }).getByRole('button');

  await test.step('Buka Riwayat dari header Player', async () => {
    const button = page.getByRole('button', { name: 'Riwayat pengujian', exact: true });
    await expect(button).toHaveText(/Riwayat\s*3/);
    await button.click();
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('heading', { name: 'Login berhasil' })).toBeVisible();
  });

  await test.step('Ringkasan dan 3 baris, terbaru di atas, run aktif ditandai', async () => {
    await expect(dialog.getByTestId('history-summary')).toHaveText('Dites 3 kali · Berhasil 2 · Gagal 1');
    await expect(rows).toHaveCount(3);
    await expect(rows.nth(0)).toContainText('Berhasil');
    await expect(rows.nth(0)).toContainText('22 Des 2026 · 10:00:00 WIB');
    await expect(rows.nth(1)).toContainText('Gagal');
    await expect(rows.nth(1)).toContainText('21 Des 2026 · 09:00:00 WIB');
    await expect(rows.nth(2)).toContainText('20 Des 2026 · 08:00:00 WIB');
    await expect(rows.nth(0)).toHaveAttribute('aria-current', 'true');
    await expect(rows.nth(0)).toContainText('Sedang dibuka');
    await expect(rows.nth(1)).not.toHaveAttribute('aria-current', 'true');
    await expect(rows.nth(0)).toContainText('0:04');
  });

  await test.step('Klik percobaan yang gagal → Player membuka run itu', async () => {
    await rows.nth(1).click();
    await expect(dialog).toBeHidden();
    await expect(page).toHaveURL(new RegExp(`/recordings/${failed.projectId}/${failed.runId}$`));
    await expect(page.locator('.page-head').getByText('Gagal', { exact: true })).toBeVisible();
  });

  await test.step('Riwayat dibuka lagi: run yang gagal kini ditandai aktif', async () => {
    await page.getByRole('button', { name: 'Riwayat pengujian', exact: true }).click();
    await expect(rows).toHaveCount(3);
    await expect(rows.nth(1)).toHaveAttribute('aria-current', 'true');
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  });
});
