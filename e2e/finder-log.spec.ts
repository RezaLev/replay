import { apiSession, expect, login, test, uploadRecording } from './fixtures.ts';

test('finder: opsi Log membuka riwayat pengujian dari tab Skema dan menu ⋯ rekaman', async ({ page }) => {
  const suffix = Date.now().toString(36);
  const projectName = `Folder log ${suffix}`;
  const titleA = 'login.spec.ts › Login berhasil';
  const titleB = 'cart.spec.ts › Tambah barang';

  const { b } = await test.step('Unggah 3 percobaan skenario A (berhasil, gagal, berhasil) dan 1 skenario B di satu folder', async () => {
    const a = [];
    for (const [status, startedAt] of [
      ['passed', '2026-12-20T01:00:00.000Z'],
      ['failed', '2026-12-21T02:00:00.000Z'],
      ['passed', '2026-12-22T03:00:00.000Z'],
    ] as const) {
      a.push(await uploadRecording({ projectName, title: titleA, status, startedAt, duration: 4200 }));
    }
    const b = await uploadRecording({ projectName, title: titleB, status: 'passed', startedAt: '2026-12-22T05:00:00.000Z', duration: 3000 });
    expect(new Set([...a.map(x => x.projectId), b.projectId]).size).toBe(1);
    return { b };
  });

  await test.step('Login lalu buka folder', async () => {
    await login(page);
    await page.goto(`/folders/${b.projectId}`);
    await expect(page.getByRole('heading', { level: 1, name: projectName })).toBeVisible();
  });

  const dialog = page.getByRole('dialog', { name: 'Riwayat pengujian' });
  const rows = dialog.getByRole('list', { name: 'Daftar percobaan' }).getByRole('button');

  await test.step('Tab Skema → Log pada skenario A → "Dites 3 kali" dengan 3 baris', async () => {
    const tab = page.getByRole('tab', { name: 'Skema' });
    await tab.click();
    await expect(tab).toHaveAttribute('aria-selected', 'true');
    await page.getByRole('button', { name: 'Log pengujian Login berhasil', exact: true }).click();
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('heading', { name: 'Login berhasil' })).toBeVisible();
    await expect(dialog.getByTestId('history-summary')).toHaveText('Dites 3 kali · Berhasil 2 · Gagal 1');
    await expect(rows).toHaveCount(3);
    await expect(rows.nth(0)).not.toContainText('Sedang dibuka');
  });

  await test.step('Tutup modal; folder tetap terbuka', async () => {
    await dialog.getByRole('button', { name: 'Tutup' }).first().click();
    await expect(dialog).toBeHidden();
    await expect(page).toHaveURL(new RegExp(`/folders/${b.projectId}$`));
  });

  await test.step('Tab Rekaman → menu ⋯ kartu B → Log → "Dites 1 kali"', async () => {
    await page.getByRole('tab', { name: 'Rekaman', exact: true }).click();
    await page.getByRole('button', { name: `Kelola rekaman ${titleB}`, exact: true }).click();
    await page.getByRole('menuitem', { name: `Log pengujian ${titleB}`, exact: true }).click();
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId('history-summary')).toHaveText('Dites 1 kali · Berhasil 1 · Gagal 0');
    await expect(rows).toHaveCount(1);
  });

  await test.step('Klik baris → Player membuka rekaman B', async () => {
    await rows.nth(0).click();
    await expect(dialog).toBeHidden();
    await expect(page).toHaveURL(new RegExp(`/recordings/${b.projectId}/${b.runId}$`));
    await expect(page.getByRole('heading', { level: 1, name: 'Tambah barang' })).toBeVisible();
  });
});

test('finder: pengguna dengan akses baca juga bisa membuka Log (tanpa menu ⋯)', async ({ page }) => {
  const suffix = Date.now().toString(36);
  const projectName = `Folder baca ${suffix}`;
  const viewer = { email: `viewer-${suffix}@e2e.test`, password: 'e2e-Viewer-pass-123' };

  const rec = await test.step('Unggah 2 percobaan skenario yang sama, buat user baru, bagikan folder ke user itu', async () => {
    await uploadRecording({ projectName, title: 'Checkout', status: 'failed', startedAt: '2026-12-21T02:00:00.000Z', duration: 3000 });
    const rec = await uploadRecording({ projectName, title: 'Checkout', status: 'passed', startedAt: '2026-12-22T02:00:00.000Z', duration: 3000 });
    const admin = await apiSession();
    const created = await admin.post('/api/admin/users', { data: { email: viewer.email, password: viewer.password } });
    expect(created.ok(), await created.text()).toBeTruthy();
    const shared = await admin.post('/api/replay/shares', { data: { projectId: rec.projectId, email: viewer.email } });
    expect(shared.ok(), await shared.text()).toBeTruthy();
    await admin.dispose();
    return rec;
  });

  await test.step('Login sebagai user baru dan buka tab Rekaman folder yang dibagikan', async () => {
    await login(page, viewer.email, viewer.password);
    await page.goto(`/folders/${rec.projectId}`);
    await page.getByRole('tab', { name: 'Rekaman', exact: true }).click();
  });

  await test.step('Tombol Log tersedia walau tanpa menu ⋯ dan membuka riwayat', async () => {
    const btn = page.getByRole('button', { name: 'Log pengujian Checkout' }).first();
    await expect(btn).toBeVisible();
    await btn.click();
    const dialog = page.getByRole('dialog', { name: 'Riwayat pengujian' });
    await expect(dialog).toContainText('Dites 2 kali');
  });
});
