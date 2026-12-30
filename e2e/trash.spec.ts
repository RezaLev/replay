import { expect, login, test, uploadRecording } from './fixtures.ts';

// Tangkapan layar untuk cek tampilan hanya ditulis bila TRASH_SHOTS_DIR diisi.
const SHOTS = process.env.TRASH_SHOTS_DIR;

test('tempat sampah: hapus, pulihkan satu atau semua, lalu hapus permanen satu atau semua', async ({ page }) => {
  const id = Date.now().toString(36);
  const projectName = `Sampah ${id}`;
  const title = (n: number) => `sampah.spec.ts › Tes ${id}-${n}`;
  let folder = '';
  await test.step('Unggah tiga rekaman', async () => {
    for (const n of [1, 2, 3]) folder = (await uploadRecording({ projectName, title: title(n) })).projectId;
  });
  await login(page);

  const card = (n: number) => page.locator('.lib-card, .lib-row').filter({ hasText: `Tes ${id}-${n}` });
  const dialog = page.getByRole('dialog');
  const openTrash = async () => {
    await page.goto('/trash');
    await expect(page.getByRole('heading', { level: 1, name: 'Tempat sampah' })).toBeVisible();
  };
  const openFolder = async () => {
    await page.goto(`/folders/${folder}`);
    await page.getByRole('tab', { name: 'Rekaman' }).click();
  };
  const remove = async (n: number) => {
    await card(n).hover();
    await card(n).getByRole('button', { name: 'Kelola rekaman' }).click();
    await page.getByRole('menuitem', { name: 'Hapus rekaman' }).click();
    await expect(dialog).toContainText('masih bisa dipulihkan');
    await dialog.getByRole('button', { name: 'Hapus', exact: true }).click();
    await expect(page.getByText('Rekaman dipindahkan ke Tempat sampah.')).toBeVisible();
    await expect(card(n)).toHaveCount(0);
  };

  await test.step('Hapus rekaman memindahkannya ke Tempat sampah', async () => {
    await openFolder();
    for (const n of [1, 2, 3]) await remove(n);
    await openTrash();
    for (const n of [1, 2, 3]) await expect(card(n)).toBeVisible();
    await expect(page.getByRole('dialog', { name: 'Mulai di sini' })).toHaveCount(0); // bukan pengguna baru
  });

  await test.step('Tombol tiap rekaman dan tombol semua muat di semua lebar layar, kartu dan daftar', async () => {
    for (const view of ['kartu', 'daftar']) {
      for (const width of [1440, 1160, 1000, 768, 390, 320]) {
        await page.setViewportSize({ width, height: 900 });
        for (const button of [page.getByRole('button', { name: 'Pulihkan semua' }), page.getByRole('button', { name: 'Hapus semua' }), card(1).getByRole('button', { name: 'Pulihkan' }), card(1).getByRole('button', { name: 'Hapus permanen' })]) {
          await expect(button).toBeVisible();
          const box = (await button.boundingBox())!;
          expect(box.x, `${view} ${width}px`).toBeGreaterThanOrEqual(0);
          expect(box.x + box.width, `${view} ${width}px`).toBeLessThanOrEqual(width);
        }
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        expect(overflow, `lebar halaman, ${view} ${width}px`).toBeLessThanOrEqual(0);
        if (SHOTS) await page.screenshot({ path: `${SHOTS}/trash-${view}-${width}.png` });
      }
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.getByRole('button', { name: /^Tampilan:/ }).click();
    }
  });

  await test.step('Pulihkan satu', async () => {
    await card(1).getByRole('button', { name: 'Pulihkan' }).click();
    await expect(page.getByText('Rekaman dipulihkan.')).toBeVisible();
    await expect(card(1)).toHaveCount(0);
  });

  await test.step('Hapus permanen satu', async () => {
    await card(2).getByRole('button', { name: 'Hapus permanen' }).click();
    await expect(dialog).toContainText('tidak dapat dipulihkan');
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/trash-dialog-purge.png` });
    await dialog.getByRole('button', { name: 'Hapus permanen' }).click();
    await expect(card(2)).toHaveCount(0);
  });

  await test.step('Pulihkan semua', async () => {
    await page.getByRole('button', { name: 'Pulihkan semua' }).click();
    await dialog.getByRole('button', { name: 'Pulihkan semua' }).click();
    await expect(page.getByText('Semua rekaman dipulihkan.')).toBeVisible();
    await expect(page.getByText('Tempat sampah kosong')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Pulihkan semua' })).toHaveCount(0);
    await openFolder();
    await expect(card(1)).toBeVisible();
    await expect(card(3)).toBeVisible();
    await expect(card(2)).toHaveCount(0);
  });

  await test.step('Hapus semua, dengan peringatan di dialog hapus folder', async () => {
    await remove(1);
    // Menu ⋯ folder baru tampil saat disorot, dan sidebar bisa render ulang: ulangi sampai dialog terbuka.
    await expect(async () => {
      await page.getByRole('button', { name: projectName, exact: true }).hover();
      await page.getByRole('button', { name: `Kelola folder ${projectName}` }).click({ timeout: 2000 });
      await page.getByRole('menuitem', { name: 'Hapus folder' }).click({ timeout: 2000 });
      await expect(dialog).toBeVisible({ timeout: 1000 });
    }).toPass();
    await expect(dialog).toContainText('1 rekaman folder ini di Tempat sampah ikut dihapus permanen');
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/trash-dialog-folder.png` });
    await dialog.getByRole('button', { name: 'Batal' }).click();
    await openTrash();
    await page.getByRole('button', { name: 'Hapus semua' }).click();
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/trash-dialog-all.png` });
    await dialog.getByRole('button', { name: 'Hapus semua' }).click();
    await expect(page.getByText('Tempat sampah dikosongkan.')).toBeVisible();
    await expect(page.getByText('Tempat sampah kosong')).toBeVisible();
    await openFolder();
    await expect(card(3)).toBeVisible();
    await expect(card(1)).toHaveCount(0);
  });
});
