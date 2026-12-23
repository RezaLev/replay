import { request, type Page } from '@playwright/test';
import { adminApi, BASE_URL, expect, mailpit, test, uploadRecording } from './fixtures.ts';

// Batas login 10/menit/IP dipakai bersama semua spec: admin memakai sesi bersama (adminApi), dan pemilik
// mendapat sesinya lewat undangan admin (accept-invite), bukan lewat login.

/** Admin: set mode pendaftaran, lalu undang pemilik folder biasa (bukan admin); pemilik menerima undangan
 *  dari Mailpit. Cookie sesi pemilik dipasang di browser; dikembalikan API key pemilik untuk unggah. */
async function ownerSetup(page: Page, mode: 'public' | 'private', ownerEmail: string): Promise<string> {
  const admin = await adminApi();
  const settings = await admin.patch('/api/admin/settings', { data: { registrationMode: mode } });
  expect(settings.ok(), await settings.text()).toBeTruthy();
  const created = await admin.post('/api/admin/users', { data: { email: ownerEmail, invite: true } });
  expect(created.ok(), await created.text()).toBeTruthy();
  const link = mailpit.firstLink(await mailpit.latestEmailTo(ownerEmail), '/login?mode=invite');
  const token = new URL(link!).searchParams.get('token');
  const ctx = await request.newContext({ baseURL: BASE_URL });
  try {
    const accepted = await ctx.post('/api/auth/accept-invite', { data: { token, password: 'e2e-Owner-pass-123' } });
    expect(accepted.ok(), await accepted.text()).toBeTruthy();
    const res = await ctx.post('/api/auth/keys', { data: { name: 'e2e-invite', scopes: ['read', 'write', 'share'] } });
    const body = await res.json();
    expect(res.ok(), JSON.stringify(body)).toBeTruthy();
    await page.context().addCookies((await ctx.storageState()).cookies);
    return body.key as string;
  } finally {
    await ctx.dispose();
  }
}

/** Menu ⋯ folder di sidebar baru tampil saat baris di-hover. */
async function openShareDialog(page: Page, projectName: string): Promise<void> {
  const item = page.getByRole('menuitem', { name: 'Bagikan folder' });
  const dialog = page.getByRole('dialog', { name: 'Bagikan folder' });
  // Sidebar bisa render ulang saat data folder selesai dimuat dan menutup menu: ulangi sampai dialog terbuka.
  await expect(async () => {
    if (!(await item.isVisible())) {
      await page.getByRole('button', { name: `${projectName} 1`, exact: true }).hover();
      await page.getByRole('button', { name: `Kelola folder ${projectName}` }).click({ timeout: 2000 });
    }
    await item.click({ timeout: 2000 });
    await expect(dialog).toBeVisible({ timeout: 1000 });
  }).toPass();
}

test('undangan: pemilik folder membagikan ke email baru → email registrasi → folder muncul setelah mendaftar', async ({ page }) => {
  const suffix = Date.now().toString(36);
  const owner = `pemilik-${suffix}@e2e.test`;
  const invitee = `tamu-${suffix}@e2e.test`;
  const projectName = `Folder undangan ${suffix}`;
  const title = 'Bayar dengan kartu';

  try {
    const rec = await test.step('Mode pendaftaran publik; admin mengundang pemilik (bukan admin) yang lalu mengunggah rekaman', async () => {
      const apiKey = await ownerSetup(page, 'public', owner);
      return uploadRecording({ projectName, title, status: 'passed', duration: 3000, apiKey });
    });

    await test.step('Pemilik membuka dialog Bagikan folder dari sidebar', async () => {
      await page.goto('/');
      await openShareDialog(page, projectName);
    });

    const dialog = page.getByRole('dialog', { name: 'Bagikan folder' });

    await test.step('Undang email yang belum terdaftar → pesan undangan + badge "Menunggu registrasi"', async () => {
      await dialog.getByLabel('Email penerima akses private').fill(invitee);
      await dialog.getByRole('button', { name: 'Bagikan' }).click();
      await expect(dialog.getByRole('status')).toHaveText(
        `Undangan registrasi dikirim ke ${invitee}. Folder akan muncul setelah mereka mendaftar.`,
      );
      const row = dialog.locator('.private-share-row', { hasText: invitee });
      await expect(row.getByText('Menunggu registrasi')).toBeVisible();
      await expect(row.getByRole('button', { name: 'Batalkan' })).toBeVisible();
    });

    await test.step('Kirim ulang undangan dari daftar penerima', async () => {
      await dialog.locator('.private-share-row', { hasText: invitee }).getByRole('button', { name: 'Kirim ulang' }).click();
      await expect(dialog.getByRole('status')).toHaveText(`Undangan registrasi dikirim ulang ke ${invitee}.`);
    });

    const link = await test.step('Ambil email undangan dari Mailpit: menyebut folder dan pengundang', async () => {
      const msg = await mailpit.latestEmailTo(invitee);
      expect(msg.subject).toContain(`membagikan folder "${projectName}"`);
      expect(msg.text).toContain(`${owner} membagikan folder "${projectName}" kepada Anda`);
      const link = mailpit.firstLink(msg, '/login?mode=invite');
      expect(link).toBeTruthy();
      return link!;
    });

    // Semua langkah memakai `page` yang sama agar video rekaman (Replay) memuat seluruh alur: sesi pemilik
    // disimpan, cookie dihapus untuk alur tamu, lalu sesi pemilik dipasang kembali (tanpa login ulang).
    const ownerCookies = await page.context().cookies();
    await page.context().clearCookies();

    await test.step('Buka tautan undangan, buat kata sandi → langsung masuk', async () => {
      await page.goto(link);
      await expect(page.getByRole('heading', { name: 'Terima undangan' })).toBeVisible();
      await page.locator('#auth-password').fill('e2e-Tamu-pass-123');
      await page.locator('#auth-confirm').fill('e2e-Tamu-pass-123');
      await page.getByRole('button', { name: 'Buat akun & masuk' }).click();
      await page.waitForURL((url) => !url.pathname.startsWith('/login'));
    });

    await test.step('Folder yang dibagikan ada di sidebar "Dibagikan ke saya" dan rekamannya bisa dibuka', async () => {
      await expect(page.getByText('Dibagikan ke saya')).toBeVisible();
      await page.getByRole('button', { name: `${projectName} 1`, exact: true }).click();
      await expect(page).toHaveURL(new RegExp(`/folders/${rec.projectId}$`));
      await page.getByRole('tab', { name: /^Rekaman/ }).click();
      await page.getByText(title).first().click();
      await expect(page).toHaveURL(new RegExp(`/recordings/${rec.projectId}/${rec.runId}$`));
      await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
    });

    await page.context().clearCookies();
    await page.context().addCookies(ownerCookies);

    await test.step('Di dialog pemilik, penerima kini aktif (tanpa badge)', async () => {
      await page.goto('/');
      await openShareDialog(page, projectName);
      const row = dialog.locator('.private-share-row', { hasText: invitee });
      await expect(row.getByRole('button', { name: 'Cabut' })).toBeVisible();
      await expect(row.getByText('Menunggu registrasi')).toHaveCount(0);
    });
  } finally {
    await (await adminApi()).patch('/api/admin/settings', { data: { registrationMode: 'private' } });
  }
});

test('undangan: mode private, pemilik bukan admin tidak bisa mengundang email yang belum terdaftar', async ({ page }) => {
  const suffix = Date.now().toString(36);
  const owner = `pemilik-priv-${suffix}@e2e.test`;
  const projectName = `Folder private ${suffix}`;

  await test.step('Mode pendaftaran private; admin mengundang pemilik (bukan admin) yang lalu mengunggah rekaman', async () => {
    const apiKey = await ownerSetup(page, 'private', owner);
    await uploadRecording({ projectName, title: 'Login', status: 'passed', duration: 3000, apiKey });
  });

  await test.step('Undang email baru → ditolak dengan pesan 403 dan tidak ada penerima baru', async () => {
    await page.goto('/');
    await openShareDialog(page, projectName);
    const dialog = page.getByRole('dialog', { name: 'Bagikan folder' });
    await dialog.getByLabel('Email penerima akses private').fill(`asing-${suffix}@e2e.test`);
    await dialog.getByRole('button', { name: 'Bagikan' }).click();
    await expect(dialog.getByRole('alert')).toContainText('pendaftaran hanya lewat undangan administrator');
    await expect(dialog.getByText('Belum dibagikan ke pengguna lain.')).toBeVisible();
  });
});
