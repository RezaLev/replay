import { ADMIN, expect, login, test, uploadRecording } from './fixtures.ts';

test('smoke: login admin, library, unggah rekaman, tampilan folder', async ({ page }) => {
  const projectName = `Smoke ${Date.now().toString(36)}`;
  const title = 'Checkout berhasil';

  await test.step('Login sebagai admin', async () => {
    await login(page, ADMIN.email, ADMIN.password);
  });

  await test.step('Lihat Library', async () => {
    await expect(page.getByRole('heading', { name: 'Semua rekaman' })).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Navigasi utama' })).toBeVisible();
  });

  const rec = await test.step('Unggah rekaman lewat API (init → commit)', async () =>
    uploadRecording({ projectName, title, status: 'passed', duration: 4200 }),
  );

  await test.step('Buka folder di sidebar', async () => {
    await page.reload();
    await page.getByRole('button', { name: projectName, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/folders/${rec.projectId}$`));
    await expect(page.getByRole('heading', { name: projectName })).toBeVisible();
  });

  await test.step('Folder terbuka di tab Skema (bawaan)', async () => {
    await expect(page.getByRole('tab', { name: 'Skema' })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByText(title).first()).toBeVisible();
  });

  await test.step('Pindah ke tab Rekaman dan lihat rekaman yang diunggah', async () => {
    const rekaman = page.getByRole('tab', { name: 'Rekaman', exact: true });
    await expect(rekaman).toHaveText(/Rekaman\s*1/);
    await rekaman.click();
    await expect(rekaman).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByText(title).first()).toBeVisible();
  });

  await test.step('Tab ada di alamat halaman: tetap setelah muat ulang dan setelah kembali dari rekaman', async () => {
    const tab = (name: string) => page.getByRole('tab', { name, exact: true });
    const folder = `/folders/${rec.projectId}`;
    await expect(page.getByRole('tab')).toHaveText([/^Skema/, /^Rekaman/, /^Batch/, /^Tren/]);
    await expect(page).toHaveURL(new RegExp(`${folder}\\?tab=rekaman$`));
    await page.reload();
    await expect(tab('Rekaman')).toHaveAttribute('aria-selected', 'true');

    await page.goto(rec.url);
    await page.goBack();
    await expect(tab('Rekaman')).toHaveAttribute('aria-selected', 'true');

    await page.goto(`${folder}?tab=tren`);
    await expect(tab('Tren')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('heading', { name: 'Tingkat keberhasilan per minggu' })).toBeVisible();
    await tab('Skema').click();
    await expect(page).toHaveURL(new RegExp(`${folder}$`));

    // Pindah tab tidak menambah riwayat: Kembali langsung ke halaman sebelum folder dibuka.
    await page.goto('/');
    await page.getByRole('button', { name: projectName, exact: true }).click();
    await tab('Batch').click();
    await tab('Tren').click();
    await page.goBack();
    await expect(page).toHaveURL(/\/$/);
  });
});

test('cek login terputus: tetap di halaman yang dibuka; hanya jawaban 401 yang mengirim ke login', async ({ page, context }) => {
  await login(page);
  let calls = 0;
  await page.route('**/api/auth/me', (r) => (++calls === 1 ? r.abort() : r.continue()));
  await page.goto('/panduan');
  await expect(page.getByRole('navigation').first()).toBeVisible();
  expect(calls).toBeGreaterThan(1);
  await expect(page).toHaveURL(/\/panduan$/);
  await context.clearCookies();
  await page.goto('/panduan');
  await expect(page).toHaveURL(/\/login/);
});
