import { expect, login, test, uploadRecording } from './fixtures.ts';

test('batch: rekaman dikelompokkan per pemanggilan tes di tab Batch folder', async ({ page }) => {
  const suffix = Date.now().toString(36);
  const projectName = `Folder batch ${suffix}`;

  const { a1, a2 } = await test.step('Unggah batch A (berhasil + gagal), batch B (2 berhasil), dan 1 rekaman tanpa batch', async () => {
    const batchA = { batchId: `a-${suffix}`, batchLabel: 'Regresi pagi' };
    const batchB = { batchId: `b-${suffix}`, batchLabel: 'Regresi sore' };
    const a1 = await uploadRecording({ projectName, title: 'login.spec.ts › Login berhasil', status: 'passed', startedAt: '2026-12-22T01:00:00.000Z', duration: 4000, ...batchA });
    const a2 = await uploadRecording({ projectName, title: 'login.spec.ts › Password salah', status: 'failed', startedAt: '2026-12-22T01:00:10.000Z', duration: 6000, ...batchA });
    await uploadRecording({ projectName, title: 'cart.spec.ts › Tambah barang', status: 'passed', startedAt: '2026-12-22T08:00:00.000Z', ...batchB });
    await uploadRecording({ projectName, title: 'cart.spec.ts › Hapus barang', status: 'passed', startedAt: '2026-12-22T08:00:05.000Z', ...batchB });
    await uploadRecording({ projectName, title: 'lama.spec.ts › Tanpa batch', status: 'passed', startedAt: '2026-12-23T02:00:00.000Z' });
    expect(new Set([a1.projectId, a2.projectId]).size).toBe(1);
    return { a1, a2 };
  });

  await test.step('Login lalu buka folder', async () => {
    await login(page);
    await page.goto(`/folders/${a1.projectId}`);
    await expect(page.getByRole('heading', { level: 1, name: projectName })).toBeVisible();
  });

  const rows = page.getByTestId('batch-row');

  await test.step('Buka tab Batch: 3 grup, terbaru di atas, "Tanpa batch" terakhir', async () => {
    const tab = page.getByRole('tab', { name: 'Batch', exact: true });
    await expect(tab).toHaveText(/Batch\s*2/);
    await tab.click();
    await expect(tab).toHaveAttribute('aria-selected', 'true');
    await expect(rows).toHaveCount(3);
    await expect(rows.nth(0)).toContainText('Regresi sore');
    await expect(rows.nth(0)).toContainText('22 Des 2026 · 15:00:00 WIB');
    await expect(rows.nth(1)).toContainText('Regresi pagi');
    await expect(rows.nth(1)).toContainText('22 Des 2026 · 08:00:00 WIB');
    await expect(rows.nth(2)).toContainText('Tanpa batch');
  });

  await test.step('Hitungan berhasil/gagal/total per batch benar', async () => {
    await expect(rows.nth(0).getByTestId('batch-counts')).toHaveText(/Berhasil 2\s*Gagal 0\s*Total 2/);
    await expect(rows.nth(0)).toContainText('100%');
    await expect(rows.nth(1).getByTestId('batch-counts')).toHaveText(/Berhasil 1\s*Gagal 1\s*Total 2/);
    await expect(rows.nth(1)).toContainText('50%');
    await expect(rows.nth(2).getByTestId('batch-counts')).toHaveText(/Berhasil 1\s*Gagal 0\s*Total 1/);
  });

  const scenarios = page.getByRole('list', { name: 'Skenario Regresi pagi' }).getByRole('button');

  await test.step('Buka batch A: 2 skenario sesuai urutan jalan', async () => {
    await page.getByRole('button', { name: 'Buka batch Regresi pagi' }).click();
    await expect(scenarios).toHaveCount(2);
    await expect(scenarios.nth(0)).toContainText('Login berhasil');
    await expect(scenarios.nth(0)).toContainText('Berhasil');
    await expect(scenarios.nth(0)).toContainText('22 Des 2026 · 08:00:00 WIB');
    await expect(scenarios.nth(0)).toContainText('0:04');
    await expect(scenarios.nth(1)).toContainText('Password salah');
    await expect(scenarios.nth(1)).toContainText('Gagal');
  });

  await test.step('Klik skenario yang gagal → Player membuka run itu', async () => {
    await scenarios.nth(1).click();
    await expect(page).toHaveURL(new RegExp(`/recordings/${a2.projectId}/${a2.runId}\\?daftar=batch$`));
    await expect(page.getByRole('heading', { level: 1, name: 'Password salah' })).toBeVisible();
  });
});
