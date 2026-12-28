import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { adminApi, expect, login, test, uploadRecording } from './fixtures.ts';

// Import skenario dari file tes Playwright (.ts) lewat tombol di tab Skema.
const LOGIN = `import { test } from '@playwright/test';
test.describe('Login', () => {
  test('email benar', async ({ page }) => { await test.step('Buka halaman login', async () => {}); });
  for (const kasus of ['kosong', 'salah']) test(\`sandi \${kasus}\`, async () => {});
});
for (const u of process.env.USERS!.split(',')) test(\`user \${u}\`, async () => {});
`;
const CART = `import { test } from '@playwright/test';
test('Hapus barang', async () => { await test.step('Klik Hapus', async () => {}); });
`;

test('import skenario dari file .ts: file, folder, judul cocok dengan rekaman, tambah atau ganti katalog', async ({ page }) => {
  const suffix = Date.now().toString(36);
  const folder = { projectName: `File TS ${suffix}`, projectPath: `/e2e/file-ts-${suffix}` };
  const { projectId } = await uploadRecording({ ...folder, title: 'auth/login.spec.ts › Login › email benar', status: 'passed', startedAt: '2026-12-28T01:00:00.000Z' });
  const repo = await mkdtemp(path.join(tmpdir(), 'replay-spec-'));

  const report = page.getByRole('region', { name: 'Skema pengujian' });
  const rows = report.locator('tbody tr.report-row');
  const row = (name: string) => rows.filter({ hasText: name });
  const dialog = page.getByRole('dialog', { name: 'Import skenario' });
  const open = () => report.getByRole('button', { name: 'Import skenario' }).click();
  // Pratinjau dikelompokkan per file; baris berisi judul tanpa nama file.
  const preview = (file: string, name: string) => dialog.locator('.import-group').filter({ hasText: file }).getByText(name, { exact: true });

  try {
    await login(page);
    await page.goto(`/folders/${projectId}`);

    await test.step('File bukan tes ditolak', async () => {
      await open();
      await dialog.getByLabel('File tes', { exact: true }).setInputFiles({ name: 'util.ts', mimeType: 'text/plain', buffer: Buffer.from('export const a = 1;') });
      await expect(dialog.getByRole('alert')).toContainText('Tidak ada tes Playwright');
      await expect(dialog.getByRole('button', { name: 'Import', exact: true })).toBeDisabled();
    });

    await test.step('Satu file: judul memakai path rekaman, tes berjudul dinamis disebutkan', async () => {
      await dialog.getByLabel('File tes', { exact: true }).setInputFiles({ name: 'login.spec.ts', mimeType: 'text/plain', buffer: Buffer.from(LOGIN) });
      await expect(dialog.getByText('3 skenario ditemukan')).toBeVisible();
      await expect(preview('auth/login.spec.ts', 'Login › sandi kosong')).toBeVisible();
      await expect(dialog.getByText('auth/login.spec.ts:6')).toBeVisible();
      await dialog.getByRole('button', { name: 'Import 3 skenario' }).click();
      await expect(dialog).toBeHidden();
      await expect(rows).toHaveCount(3);
      await expect(row('email benar')).toContainText('Berhasil');
      await expect(row('sandi salah')).toContainText('Belum dijalankan');
    });

    await test.step('Folder repo: testDir dari playwright.config dipakai, katalog lama tetap ada', async () => {
      await mkdir(path.join(repo, 'e2e', 'toko'), { recursive: true });
      await writeFile(path.join(repo, 'playwright.config.ts'), "export default { testDir: './e2e' };");
      await writeFile(path.join(repo, 'e2e', 'toko', 'cart.spec.ts'), CART);
      await open();
      await dialog.getByLabel('Folder tes', { exact: true }).setInputFiles(repo);
      await expect(preview('toko/cart.spec.ts', 'Hapus barang')).toBeVisible();
      await dialog.getByRole('button', { name: 'Import 1 skenario' }).click();
      await expect(rows).toHaveCount(4);
      await row('Hapus barang').getByRole('button', { name: /^Buka detail/ }).click();
      await expect(report.getByText('Klik Hapus')).toBeVisible();
    });

    await test.step('Ganti seluruh katalog: skenario lain hilang, yang punya rekaman tetap', async () => {
      await open();
      await dialog.getByLabel('File tes', { exact: true }).setInputFiles({ name: 'baru.spec.ts', mimeType: 'text/plain', buffer: Buffer.from("test('Tes baru', async () => {});") });
      await dialog.getByText('Ganti seluruh katalog').click();
      await dialog.getByRole('button', { name: 'Import 1 skenario' }).click();
      await expect(rows).toHaveCount(2);
      await expect(row('Tes baru')).toBeVisible();
      await expect(row('email benar')).toBeVisible();
    });

    await test.step('Folder kosong juga punya tombol import', async () => {
      const res = await (await adminApi()).post('/api/replay/projects/action', { data: { action: 'create', name: `Kosong ${suffix}`, path: `/e2e/kosong-${suffix}` } });
      await page.goto(`/folders/${(await res.json()).project.id}`);
      await page.getByRole('button', { name: 'Import skenario' }).click();
      await dialog.getByLabel('File tes', { exact: true }).setInputFiles({ name: 'cart.spec.ts', mimeType: 'text/plain', buffer: Buffer.from(CART) });
      await dialog.getByRole('button', { name: 'Import 1 skenario' }).click();
      await expect(row('Hapus barang')).toBeVisible();
    });
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});
