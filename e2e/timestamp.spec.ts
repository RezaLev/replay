import { expect, login, test, uploadRecording } from './fixtures.ts';

/** Jam:menit WIB untuk ekspektasi (dihitung terpisah dari helper aplikasi). */
const wibHm = (iso: string) =>
  new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jakarta', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso));
const wibHms = (iso: string) =>
  new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jakarta', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(new Date(iso));

test('timestamp running: waktu mulai tampil di Library dan header Player (WIB)', async ({ page }) => {
  const projectName = `Waktu ${Date.now().toString(36)}`;
  // Hari ini: dibulatkan ke menit agar HH:MM stabil; selalu jatuh pada hari WIB yang sama dengan "sekarang".
  const todayAt = new Date(Math.floor(Date.now() / 60_000) * 60_000).toISOString();
  const pastAt = '2026-11-02T01:05:00.000Z'; // 2 Nov 2026 · 08:05:00 WIB

  const [today, past] = await test.step('Unggah rekaman hari ini dan rekaman lama dengan startedAt tertentu', async () => [
    await uploadRecording({ projectName, title: 'Rekaman hari ini', startedAt: todayAt }),
    await uploadRecording({ projectName, title: 'Rekaman lama', startedAt: pastAt }),
  ]);

  await test.step('Login lalu buka tab Rekaman di folder', async () => {
    await login(page);
    await page.goto(`/folders/${today.projectId}`);
    await page.getByRole('tab', { name: 'Rekaman', exact: true }).click();
  });

  const card = (title: string) => page.locator('.lib-card').filter({ has: page.getByRole('button', { name: `Buka rekaman ${title}` }) });
  const row = (title: string) => page.locator('tr.lib-row').filter({ has: page.getByRole('button', { name: `Buka rekaman ${title}` }) });

  await test.step('Kartu menampilkan hari relatif + jam mulai', async () => {
    await expect(card('Rekaman hari ini').locator('.lib-card-date')).toHaveText(`Hari ini · ${wibHm(todayAt)}`);
    await expect(card('Rekaman lama').locator('.lib-card-date')).toHaveText('2 Nov 2026 · 08:05');
    await expect(card('Rekaman lama').locator('.lib-card-date')).toHaveAttribute('title', '2 Nov 2026 · 08:05:00 WIB');
  });

  await test.step('Tampilan daftar menampilkan hari relatif + jam mulai', async () => {
    await page.getByRole('button', { name: /^Tampilan: Kartu/ }).click();
    await expect(row('Rekaman hari ini').locator('.lib-col-time')).toHaveText(`Hari ini · ${wibHm(todayAt)}`);
    await expect(row('Rekaman lama').locator('.lib-col-time')).toHaveText('2 Nov 2026 · 08:05');
  });

  await test.step('Header Player rekaman lama: tanggal + jam mulai WIB', async () => {
    await page.goto(`/recordings/${past.projectId}/${past.runId}`);
    await expect(page.getByRole('heading', { level: 1, name: 'Rekaman lama' })).toBeVisible();
    await expect(page.locator('.page-head .page-sub-meta')).toHaveText('Mulai 2 Nov 2026 · 08:05:00 WIB');
  });

  await test.step('Header Player rekaman hari ini: jam mulai WIB', async () => {
    await page.goto(`/recordings/${today.projectId}/${today.runId}`);
    await expect(page.getByRole('heading', { level: 1, name: 'Rekaman hari ini' })).toBeVisible();
    await expect(page.locator('.page-head .page-sub-meta')).toHaveText(new RegExp(`^Mulai \\d{1,2} \\S+ \\d{4} · ${wibHms(todayAt)} WIB$`));
  });
});
