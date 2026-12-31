import { expect, login, test, uploadRecording } from './fixtures.ts';

// Fitur PR #2 (ihsan): 3 status, kartu status sebagai filter, cari skenario (debounce), pratinjau video di Skema,
// dan pencarian Rekaman yang di-debounce.

test('skema: 3 status, kartu status memfilter tabel, dan pencarian skenario', async ({ page }) => {
  const suffix = Date.now().toString(36);
  const projectName = `Skema filter ${suffix}`;

  const rec = await test.step('Unggah 3 skenario: Berhasil, Gagal, Belum dijalankan', async () => {
    const rec = await uploadRecording({ projectName, title: 'login.spec.ts › Login berhasil', status: 'passed', startedAt: '2026-12-22T01:00:00.000Z' });
    await uploadRecording({ projectName, title: 'cart.spec.ts › Tambah barang', status: 'failed', startedAt: '2026-12-22T02:00:00.000Z' });
    await uploadRecording({ projectName, title: 'cart.spec.ts › Hapus barang', status: 'skipped', startedAt: '2026-12-22T03:00:00.000Z' });
    return rec;
  });

  await test.step('Login, buka folder, pilih tab Skema', async () => {
    await login(page);
    await page.goto(`/folders/${rec.projectId}`);
    await expect(page.getByRole('heading', { level: 1, name: projectName })).toBeVisible();
    await page.getByRole('tab', { name: 'Skema' }).click();
  });

  const report = page.getByRole('region', { name: 'Skema pengujian' });
  const card = (label: string) => report.locator('.report-summary').getByRole('button', { name: new RegExp(`^${label}`) });
  const rows = report.locator('tbody tr.report-row');

  await test.step('Kartu ringkasan menampilkan 3 status dan tingkat keberhasilan', async () => {
    await expect(card('Total pengecekan')).toContainText('3');
    await expect(card('Berhasil')).toContainText('1');
    await expect(card('Gagal')).toContainText('1');
    await expect(card('Belum dijalankan')).toContainText('1');
    await expect(card('Tingkat keberhasilan')).toContainText('50.0%');
    await expect(rows).toHaveCount(3);
    await expect(report.getByText('Belum dijalankan', { exact: true }).last()).toBeVisible();
  });

  await test.step('Klik kartu Gagal → hanya skenario gagal', async () => {
    await card('Gagal').click();
    await expect(card('Gagal')).toHaveAttribute('aria-pressed', 'true');
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('Tambah barang');
  });

  await test.step('Klik kartu Belum dijalankan → hanya skenario yang dilewati', async () => {
    await card('Belum dijalankan').click();
    await expect(card('Gagal')).toHaveAttribute('aria-pressed', 'false');
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('Hapus barang');
  });

  await test.step('Klik kartu yang sama lagi → filter dilepas', async () => {
    await card('Belum dijalankan').click();
    await expect(rows).toHaveCount(3);
  });

  await test.step('Klik Berhasil lalu Total pengecekan → filter direset', async () => {
    await card('Berhasil').click();
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('Login berhasil');
    await card('Total pengecekan').click();
    await expect(rows).toHaveCount(3);
  });

  const search = report.getByRole('searchbox', { name: 'Cari skenario' });

  await test.step('Cari "barang" → 2 skenario dari cart.spec.ts', async () => {
    await search.fill('barang');
    await expect(rows).toHaveCount(2);
    await expect(rows.filter({ hasText: 'Login berhasil' })).toHaveCount(0);
  });

  await test.step('Pencarian digabung dengan filter kartu Gagal → 1 skenario', async () => {
    await card('Gagal').click();
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('Tambah barang');
    await card('Gagal').click();
  });

  await test.step('Cari nama file "login.spec" → 1 skenario', async () => {
    await search.fill('login.spec');
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('Login berhasil');
  });

  await test.step('Kata yang tidak ada → pesan "Tidak ada skenario yang cocok."', async () => {
    await search.fill('zzz-tidak-ada');
    await expect(rows).toHaveCount(0);
    await expect(report.getByText('Tidak ada skenario yang cocok.')).toBeVisible();
    await search.fill('');
    await expect(rows).toHaveCount(3);
  });
});

test('skema: gagal di luar 5 percobaan terakhir tidak lagi membuat skenario Tidak stabil', async ({ page }) => {
  const projectName = `Skema flaky ${Date.now().toString(36)}`;
  const upload = (title: string, status: 'passed' | 'failed' | 'skipped', hour: number) =>
    uploadRecording({ projectName, title: `stabil.spec.ts › ${title}`, status, startedAt: `2026-12-22T0${hour}:00:00.000Z` });

  const rec = await test.step('Unggah: satu gagal di percobaan ke-6, satu di ke-5 (yang dilewati tidak dihitung)', async () => {
    const rec = await upload('Sudah pulih', 'failed', 0);
    await upload('Masih goyah', 'failed', 0);
    await upload('Masih goyah', 'skipped', 1);
    for (const hour of [2, 3, 4, 5]) for (const title of ['Sudah pulih', 'Masih goyah']) await upload(title, 'passed', hour);
    await upload('Sudah pulih', 'passed', 6);
    return rec;
  });

  await login(page);
  await page.goto(`/folders/${rec.projectId}`);
  await page.getByRole('tab', { name: 'Skema' }).click();
  const rows = page.getByRole('region', { name: 'Skema pengujian' }).locator('tbody tr.report-row');

  await test.step('Tabel Skema: yang pulih Berhasil, yang goyah tetap Gagal', async () => {
    await expect(rows).toHaveCount(2);
    await expect(rows.filter({ hasText: 'Sudah pulih' }).locator('.report-status-cell')).toHaveText('Berhasil');
    await expect(rows.filter({ hasText: 'Masih goyah' }).locator('.report-status-cell')).toHaveText('Gagal');
  });

  await test.step('Ekspor memakai aturan yang sama', async () => {
    const csv = await (await page.request.get(`/api/replay/export?projectId=${rec.projectId}&format=csv`)).text();
    expect(csv).toMatch(/"Sudah pulih",.*"Berhasil"/);
    expect(csv).toMatch(/"Masih goyah",.*"Tidak stabil"/);
  });
});

test('skema: buka detail skenario menampilkan langkah, ekspektasi, dan pratinjau video', async ({ page }) => {
  const suffix = Date.now().toString(36);
  const projectName = `Skema preview ${suffix}`;

  const rec = await test.step('Unggah skenario dengan video dan skema langkah/ekspektasi', () =>
    uploadRecording({
      projectName,
      title: 'checkout.spec.ts › Bayar pesanan',
      status: 'passed',
      startedAt: '2026-12-22T04:00:00.000Z',
      duration: 5000,
      videoPath: 'public/assets/demo.webm',
      skema: {
        langkah: ['Buka halaman **Keranjang**', 'Klik tombol **Bayar**'],
        ekspektasi: ['Teks **Pembayaran berhasil** terlihat'],
        bukti: 'Status pesanan menjadi lunas',
      },
    }),
  );

  await test.step('Login, buka folder, pilih tab Skema', async () => {
    await login(page);
    await page.goto(`/folders/${rec.projectId}`);
    await expect(page.getByRole('heading', { level: 1, name: projectName })).toBeVisible();
    await page.getByRole('tab', { name: 'Skema' }).click();
  });

  const report = page.getByRole('region', { name: 'Skema pengujian' });
  const preview = report.getByLabel('Pratinjau video Bayar pesanan');

  await test.step('Sebelum dibuka, pratinjau video belum tampil', async () => {
    await expect(preview).toHaveCount(0);
  });

  await test.step('Buka detail → langkah, ekspektasi, bukti, dan video pratinjau tampil', async () => {
    await report.getByRole('button', { name: 'Buka detail Bayar pesanan' }).click();
    const detail = report.locator('.report-detail');
    await expect(detail.getByRole('heading', { name: 'Langkah' })).toBeVisible();
    await expect(detail.locator('strong', { hasText: 'Keranjang' })).toBeVisible();
    await expect(detail.locator('strong', { hasText: 'Pembayaran berhasil' })).toBeVisible();
    await expect(detail.getByText('Status pesanan menjadi lunas')).toBeVisible();
    await expect(preview).toBeVisible();
    await expect(preview).toHaveAttribute('src', /#t=0\.5$/);
    await expect.poll(() => preview.evaluate((v: HTMLVideoElement) => v.readyState), { timeout: 10_000 }).toBeGreaterThan(0);
  });

  await test.step('Tutup detail → pratinjau hilang', async () => {
    await report.getByRole('button', { name: 'Tutup detail Bayar pesanan' }).click();
    await expect(preview).toHaveCount(0);
  });
});

test('rekaman: pencarian proyek/pengujian memfilter kartu setelah jeda mengetik (debounce)', async ({ page }) => {
  const suffix = Date.now().toString(36);
  const projectName = `Cari rekaman ${suffix}`;

  const rec = await test.step('Unggah 2 rekaman di satu folder', async () => {
    const rec = await uploadRecording({ projectName, title: 'profil.spec.ts › Ubah foto profil', status: 'passed' });
    await uploadRecording({ projectName, title: 'profil.spec.ts › Ganti kata sandi', status: 'failed' });
    return rec;
  });

  await test.step('Login, buka folder, pilih tab Rekaman', async () => {
    await login(page);
    await page.goto(`/folders/${rec.projectId}`);
    await expect(page.getByRole('heading', { level: 1, name: projectName })).toBeVisible();
    await page.getByRole('tab', { name: 'Rekaman', exact: true }).click();
  });

  const search = page.getByRole('searchbox', { name: 'Cari proyek atau pengujian' });
  const foto = page.getByText('Ubah foto profil').first();
  const sandi = page.getByText('Ganti kata sandi').first();

  await test.step('Kedua rekaman tampil', async () => {
    await expect(foto).toBeVisible();
    await expect(sandi).toBeVisible();
  });

  await test.step('Ketik "sandi" → hanya rekaman Ganti kata sandi', async () => {
    await search.pressSequentially('sandi', { delay: 40 });
    await expect(foto).toBeHidden();
    await expect(sandi).toBeVisible();
  });

  await test.step('Hapus pencarian → kedua rekaman tampil lagi', async () => {
    await search.fill('');
    await expect(foto).toBeVisible();
    await expect(sandi).toBeVisible();
  });
});
