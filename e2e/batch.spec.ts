import { expect, login, test, uploadRecording } from './fixtures.ts';

test('batch: rekaman dikelompokkan per pemanggilan tes di tab Batch folder', async ({ page }) => {
  const suffix = Date.now().toString(36);
  const projectName = `Folder batch ${suffix}`;

  const { a1, a2 } = await test.step('Unggah batch A (berhasil + gagal), batch B (2 berhasil), batch C (satu tanpa durasi), dan 1 rekaman tanpa batch', async () => {
    const batchA = { batchId: `a-${suffix}`, batchLabel: 'Regresi pagi' };
    const batchB = { batchId: `b-${suffix}`, batchLabel: 'Regresi sore' };
    const batchC = { batchId: `c-${suffix}`, batchLabel: 'Regresi kemarin' };
    const a1 = await uploadRecording({ projectName, title: 'login.spec.ts › Login berhasil', status: 'passed', startedAt: '2026-12-22T01:00:00.000Z', duration: 4000, ...batchA });
    const a2 = await uploadRecording({ projectName, title: 'login.spec.ts › Password salah', status: 'failed', startedAt: '2026-12-22T01:00:10.000Z', duration: 6000, ...batchA });
    await uploadRecording({ projectName, title: 'cart.spec.ts › Tambah barang', status: 'passed', startedAt: '2026-12-22T16:58:30.000Z', duration: 185_000, ...batchB });
    await uploadRecording({ projectName, title: 'cart.spec.ts › Hapus barang', status: 'passed', startedAt: '2026-12-22T16:59:00.000Z', duration: 6000, ...batchB });
    await uploadRecording({ projectName, title: 'bayar.spec.ts › QRIS', status: 'passed', startedAt: '2026-12-21T08:00:00.000Z', duration: 4000, ...batchC });
    await uploadRecording({ projectName, title: 'bayar.spec.ts › Transfer', status: 'passed', startedAt: '2026-12-21T08:00:01.000Z', duration: null, ...batchC });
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

  await test.step('Buka tab Batch: 4 grup, yang ada gagalnya di atas, lalu terbaru, "Tanpa batch" terakhir', async () => {
    const tab = page.getByRole('tab', { name: 'Batch', exact: true });
    await expect(tab).toHaveText(/Batch\s*3/);
    await tab.click();
    await expect(tab).toHaveAttribute('aria-selected', 'true');
    await expect(rows).toHaveCount(4);
    await expect(rows.nth(1)).toContainText('Regresi sore');
    await expect(rows.nth(1)).toContainText('22 Des 2026 · 23:58:30 WIB');
    await expect(rows.nth(0)).toContainText('Regresi pagi');
    await expect(rows.nth(0)).toContainText('22 Des 2026 · 08:00:00 WIB');
    await expect(rows.nth(2)).toContainText('Regresi kemarin');
    await expect(rows.nth(3)).toContainText('Tanpa batch');
  });

  await test.step('Kolom Selesai: akhir rekaman yang paling lama berjalan, termasuk lewat tengah malam', async () => {
    await expect(page.getByRole('columnheader', { name: 'Selesai', exact: true })).toBeVisible();
    const end = (i: number) => rows.nth(i).getByTestId('batch-end');
    await expect(end(1)).toContainText('23 Des 2026 · 00:01:35 WIB'); // rekaman pertama selesai paling akhir
    await expect(end(1)).not.toContainText('Setelah');
    await expect(end(0)).toContainText('22 Des 2026 · 08:00:16 WIB');
    // satu rekaman tanpa durasi: bukan waktu pasti
    await expect(end(2)).toContainText('Setelah 21 Des 2026 · 15:00:04 WIB');
    await expect(end(2)).toContainText('1 rekaman tanpa waktu selesai');
    await expect(end(3)).toContainText('—');
    await expect(end(3)).not.toContainText('WIB');
  });

  await test.step('Hitungan berhasil/gagal/total per batch benar', async () => {
    await expect(rows.nth(1).getByTestId('batch-counts')).toHaveText(/Berhasil 2\s*Gagal 0\s*Total 2/);
    await expect(rows.nth(1)).toContainText('100%');
    await expect(rows.nth(0).getByTestId('batch-counts')).toHaveText(/Berhasil 1\s*Gagal 1\s*Total 2/);
    await expect(rows.nth(0)).toContainText('50%');
    await expect(rows.nth(3).getByTestId('batch-counts')).toHaveText(/Berhasil 1\s*Gagal 0\s*Total 1/);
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

  await test.step('Layar ponsel: Mulai dan Selesai tetap berlabel dan muat di layar', async () => {
    const desktop = page.viewportSize()!;
    await page.setViewportSize({ width: 390, height: 844 });
    for (const [id, label] of [['batch-start', 'Mulai'], ['batch-end', 'Selesai']]) {
      const cell = rows.nth(0).getByTestId(id);
      await expect(cell.getByText(label, { exact: true })).toBeVisible();
      const box = (await cell.boundingBox())!;
      expect(box.x + box.width).toBeLessThanOrEqual(390);
    }
    await page.setViewportSize(desktop);
  });

  await test.step('Lebar tablet dan laptop kecil: tabel tidak melebihi halaman', async () => {
    const desktop = page.viewportSize()!;
    const wide: string[] = [];
    for (const width of [901, 960, 1040, 1041, 1100, 1101, 1240, 1241, 1320, 1321, 1559, 1560]) {
      await page.setViewportSize({ width, height: 800 });
      const over = await page.locator('.batch-table').evaluate((el) => Math.ceil(el.getBoundingClientRect().width - el.parentElement!.clientWidth));
      if (over > 0) wide.push(`${width}px: +${over}`);
    }
    expect(wide, 'tabel Batch lebih lebar dari bagiannya').toEqual([]);
    await page.setViewportSize(desktop);
  });

  await test.step('Klik skenario yang gagal → Player membuka run itu', async () => {
    await scenarios.nth(1).click();
    await expect(page).toHaveURL(new RegExp(`/recordings/${a2.projectId}/${a2.runId}\\?daftar=batch$`));
    await expect(page.getByRole('heading', { level: 1, name: 'Password salah' })).toBeVisible();
  });
});
