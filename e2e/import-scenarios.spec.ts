import { request } from '@playwright/test';
import { BASE_URL, adminApi, expect, login, test, uploadRecording } from './fixtures.ts';

// Import skenario: katalog semua tes di folder → tab Skema menampilkan Berhasil / Gagal / Belum dijalankan,
// juga untuk penerima share folder.

const A = 'login.spec.ts › Masuk › Login berhasil';
const B = 'cart.spec.ts › Tambah barang';
const C = 'cart.spec.ts › Hapus barang';
const D = 'profil.spec.ts › Ubah foto profil';
const scenario = (title: string, langkah: string[] = []) => ({ title, file: title.split(' › ')[0], line: 3, langkah, tags: [] });

test('import skenario: skenario yang belum dijalankan tampil di Skema untuk pemilik dan penerima share folder', async ({ page }) => {
  const suffix = Date.now().toString(36);
  const projectName = `Katalog ${suffix}`;
  const projectPath = `/e2e/${projectName}`;
  const viewer = { email: `klien-${suffix}@e2e.test`, password: 'e2e-Klien-pass-123' };

  // API key admin lewat sesi admin bersama (login dibatasi 10/menit per IP).
  const keyRes = await (await adminApi()).post('/api/auth/keys', { data: { name: `import-${suffix}`, scopes: ['read', 'write'] } });
  const apiKey = (await keyRes.json()).key as string;
  const importScenarios = async (scenarios: ReturnType<typeof scenario>[]) => {
    const ctx = await request.newContext({ baseURL: BASE_URL, extraHTTPHeaders: { Authorization: `Bearer ${apiKey}` } });
    try {
      const res = await ctx.post('/api/replay/scenarios/import', { data: { projectName, projectPath, scenarios } });
      const body = await res.json();
      expect(res.ok(), JSON.stringify(body)).toBeTruthy();
      return body as { projectId: string; url: string; imported: number; removed: number };
    } finally {
      await ctx.dispose();
    }
  };

  const imported = await test.step('Import 4 skenario lewat API key (tanpa menjalankan tes)', async () => {
    const res = await importScenarios([scenario(A), scenario(B), scenario(C, ['Buka halaman keranjang', 'Klik tombol Hapus']), scenario(D)]);
    expect(res).toMatchObject({ imported: 4, removed: 0, url: `/folders/${res.projectId}` });
    return res;
  });

  await test.step('Unggah rekaman 2 skenario ke folder yang sama: satu berhasil, satu gagal', async () => {
    const passed = await uploadRecording({ projectName, projectPath, title: A, status: 'passed', startedAt: '2026-12-22T01:00:00.000Z' });
    const failed = await uploadRecording({ projectName, projectPath, title: B, status: 'failed', startedAt: '2026-12-22T02:00:00.000Z' });
    expect([passed.projectId, failed.projectId]).toEqual([imported.projectId, imported.projectId]);
  });

  const report = page.getByRole('region', { name: 'Skema pengujian' });
  const card = (label: string) => report.locator('.report-summary').getByRole('button', { name: new RegExp(`^${label}`) });
  const rows = report.locator('tbody tr.report-row');
  const row = (name: string) => rows.filter({ hasText: name });
  const openSkema = async () => {
    await page.goto(`/folders/${imported.projectId}`);
    await expect(page.getByRole('heading', { level: 1, name: projectName })).toBeVisible();
    await page.getByRole('tab', { name: 'Skema' }).click();
    await expect(report).toBeVisible();
  };

  await test.step('Login lalu buka tab Skema folder', async () => {
    await login(page);
    await openSkema();
  });

  await test.step('Kartu: Berhasil 1, Gagal 1, Belum dijalankan 2, tingkat keberhasilan 50,0%', async () => {
    await expect(card('Total pengecekan')).toContainText('4');
    await expect(card('Berhasil')).toContainText('1');
    await expect(card('Gagal')).toContainText('1');
    await expect(card('Belum dijalankan')).toContainText('2');
    await expect(card('Tingkat keberhasilan')).toContainText('50,0%');
    await expect(rows).toHaveCount(4);
    await expect(row('Hapus barang')).toContainText('Belum dijalankan');
    await expect(row('Ubah foto profil')).toContainText('Belum dijalankan');
  });

  const seen = (name: string) => row(name).locator('.report-seen');
  const today = new Intl.DateTimeFormat('id-ID', { timeZone: 'Asia/Jakarta', day: 'numeric', month: 'short', year: 'numeric' }).format(new Date());
  await test.step('Pertama tercatat: rekaman pertama bila lebih awal dari import, selain itu tanggal import', async () => {
    await expect(seen('Login berhasil')).toHaveText('Pertama tercatat 22 Des 2026');
    await expect(seen('Hapus barang')).toHaveText(`Pertama tercatat ${today}`);
  });

  await test.step('Skenario yang belum dijalankan tidak punya tombol Log dan Buka replay', async () => {
    await expect(row('Hapus barang').getByRole('button', { name: /Log pengujian|Buka replay/ })).toHaveCount(0);
    await expect(report.getByRole('button', { name: 'Log pengujian Login berhasil', exact: true })).toBeVisible();
    await expect(row('Login berhasil').getByRole('button', { name: 'Buka replay' })).toBeVisible();
  });

  await test.step('Buka detail "Hapus barang" → "Belum pernah dijalankan." dan langkah rencana', async () => {
    await report.getByRole('button', { name: 'Buka detail Hapus barang' }).click();
    const detail = report.locator('.report-detail');
    await expect(detail.getByText('Belum pernah dijalankan.')).toBeVisible();
    await expect(detail.getByText('Skema belum tersedia')).toHaveCount(0);
    await expect(detail.getByRole('listitem')).toHaveText(['Buka halaman keranjang', 'Klik tombol Hapus']);
    await expect(report.getByLabel('Pratinjau video Hapus barang')).toHaveCount(0);
  });

  await test.step('Kartu Belum dijalankan memfilter 2 skenario; pencarian tetap jalan', async () => {
    await card('Belum dijalankan').click();
    await expect(rows).toHaveCount(2);
    await report.getByRole('searchbox', { name: 'Cari skenario' }).fill('profil');
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('Ubah foto profil');
  });

  await test.step('Tampilan ponsel 390px: baris belum dijalankan tetap terbaca', async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openSkema();
    await expect(row('Hapus barang')).toBeVisible();
    await expect(row('Hapus barang').getByText('Belum dijalankan')).toBeVisible();
    await expect(seen('Hapus barang')).toHaveText(`Pertama tercatat ${today}`);
    await page.setViewportSize({ width: 1280, height: 720 });
  });

  await test.step('Import ulang (replace) tanpa "Ubah foto profil" dan "Login berhasil"', async () => {
    const res = await importScenarios([scenario(B), scenario(C, ['Buka halaman keranjang', 'Klik tombol Hapus'])]);
    expect(res).toMatchObject({ projectId: imported.projectId, imported: 2, removed: 2 });
  });

  await test.step('Skenario katalog yang dihapus hilang; skenario yang punya rekaman tetap tampil', async () => {
    await openSkema();
    await expect(card('Total pengecekan')).toContainText('3');
    await expect(row('Ubah foto profil')).toHaveCount(0);
    await expect(row('Login berhasil')).toContainText('Berhasil');
    await expect(card('Belum dijalankan')).toContainText('1');
  });

  await test.step('Bagikan folder ke klien (user baru)', async () => {
    const admin = await adminApi();
    const created = await admin.post('/api/admin/users', { data: { email: viewer.email, password: viewer.password } });
    expect(created.ok(), await created.text()).toBeTruthy();
    const shared = await admin.post('/api/replay/shares', { data: { projectId: imported.projectId, email: viewer.email } });
    expect(shared.ok(), await shared.text()).toBeTruthy();
  });

  await test.step('Klien login dan melihat skenario yang belum dijalankan di Skema', async () => {
    await page.context().clearCookies();
    await login(page, viewer.email, viewer.password);
    await openSkema();
    await expect(card('Total pengecekan')).toContainText('3');
    await expect(card('Belum dijalankan')).toContainText('1');
    await expect(row('Hapus barang')).toContainText('Belum dijalankan');
    await report.getByRole('button', { name: 'Buka detail Hapus barang' }).click();
    await expect(report.locator('.report-detail').getByText('Belum pernah dijalankan.')).toBeVisible();
  });

  await test.step('Klien tidak bisa mengimpor ke folder milik orang lain', async () => {
    // page.request memakai cookie sesi klien di browser ini.
    const res = await page.request.post('/api/replay/scenarios/import', { data: { projectId: imported.projectId, scenarios: [scenario(D)] } });
    expect(res.status()).toBe(403);
    expect((await res.json()).error).toContain('milik sendiri');
  });
});

test('import skenario: 2000 skenario sekali import (Postgres), daftar kosong tidak menghapus katalog, folder hanya katalog → "—"', async ({ page }) => {
  const suffix = Date.now().toString(36);
  const projectName = `Katalog besar ${suffix}`;
  const projectPath = `/e2e/${projectName}`;
  const keyRes = await (await adminApi()).post('/api/auth/keys', { data: { name: `import-besar-${suffix}`, scopes: ['read', 'write'] } });
  const ctx = await request.newContext({ baseURL: BASE_URL, extraHTTPHeaders: { Authorization: `Bearer ${(await keyRes.json()).key}` } });
  try {
    const projectId = await test.step('Import 2000 skenario dalam satu permintaan', async () => {
      const scenarios = Array.from({ length: 2000 }, (_, i) => scenario(`suite${i % 9}.spec.ts › Skenario ${i} 'kutip' ?`, [`Langkah ${i}`]));
      const res = await ctx.post('/api/replay/scenarios/import', { data: { projectName, projectPath, scenarios } });
      const body = await res.json();
      expect(res.ok(), JSON.stringify(body)).toBeTruthy();
      expect(body.imported).toBe(2000);
      return body.projectId as string;
    });

    await test.step('Import replace dengan daftar kosong ditolak; katalog tetap 2000', async () => {
      const res = await ctx.post('/api/replay/scenarios/import', { data: { projectId, scenarios: [] } });
      expect(res.status()).toBe(400);
      expect((await res.json()).error).toContain('katalog tidak diganti');
      const report = await (await adminApi()).get(`/api/replay/report?projectId=${projectId}`);
      expect((await report.json()).summary).toMatchObject({ total: 2000, skipped: 2000, judged: 0 });
    });

    await test.step('Skema folder yang hanya punya katalog: tingkat keberhasilan "—"', async () => {
      await login(page);
      await page.goto(`/folders/${projectId}`);
      await page.getByRole('tab', { name: 'Skema' }).click();
      const summary = page.getByRole('region', { name: 'Skema pengujian' }).locator('.report-summary');
      await expect(summary.getByRole('button', { name: /^Tingkat keberhasilan/ })).toContainText('—');
      await expect(summary.getByRole('button', { name: /^Belum dijalankan/ })).toContainText('2000');
    });
  } finally {
    await ctx.dispose();
  }
});
