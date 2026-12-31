import { request, type Page } from '@playwright/test';
import { adminApi, apiSession, BASE_URL, expect, mailpit, MAILPIT_URL, test, uploadRecording } from './fixtures.ts';

// Server e2e memakai BATCH_EMAIL_QUIET_MS=3000 dan sapuan tiap detik (scripts/e2e-server.sh), bukan 10 dan 5 menit.
// E2E_SHOTS=<awalan path> menyimpan tangkapan layar untuk ditinjau manual.
async function shots(page: Page, name: string): Promise<void> {
  if (!process.env.E2E_SHOTS) return;
  for (const [width, height] of [[1280, 800], [390, 844]]) {
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ colorScheme });
      await page.screenshot({ path: `${process.env.E2E_SHOTS}-${name}-${width}-${colorScheme}.png` });
    }
  }
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.emulateMedia({ colorScheme: 'light' });
}

const countTo = async (addr: string) =>
  ((await (await fetch(`${MAILPIT_URL}/api/v1/search?query=${encodeURIComponent(`to:"${addr}"`)}`)).json()) as { messages_count: number }).messages_count;
/** Cukup lama untuk masa tenang + beberapa sapuan. */
const settle = () => new Promise((r) => setTimeout(r, 6000));

async function openNotify(page: Page, projectName: string) {
  const item = page.getByRole('menuitem', { name: 'Notifikasi email' });
  const dialog = page.getByRole('dialog', { name: 'Notifikasi email' });
  await expect(async () => {
    if (!(await item.isVisible())) {
      await page.getByRole('button', { name: projectName, exact: true }).hover();
      await page.getByRole('button', { name: `Kelola folder ${projectName}` }).click({ timeout: 2000 });
    }
    await item.click({ timeout: 2000 });
    await expect(dialog).toBeVisible({ timeout: 1000 });
  }).toPass();
  return dialog;
}

test('notifikasi email: batch gagal → satu email per penerima, tautan sesuai hak akses, berhenti berlangganan', async ({ page }) => {
  test.setTimeout(120_000);
  const suffix = Date.now().toString(36);
  const projectName = `Checkout ${suffix}`;
  const memberEmail = `anggota-${suffix}@e2e.test`;
  const outsider = `klien-${suffix}@luar.test`;
  const password = 'e2e-Anggota-pass-123';
  const admin = await adminApi();
  const upload = (title: string, status: 'passed' | 'failed', batch: string) => uploadRecording({ projectName, title, status, batchId: `${batch}-${suffix}`, batchLabel: 'Regresi malam' });

  const { projectId } = await test.step('Batch lama yang gagal, sebelum notifikasi dinyalakan', () => upload('lama.spec.ts › Bayar', 'failed', 'lama'));
  await test.step('Anggota dengan akses folder, dan satu pengguna tanpa akses', async () => {
    for (const email of [memberEmail, `tanpa-${suffix}@e2e.test`]) {
      const res = await admin.post('/api/admin/users', { data: { email, password } });
      expect(res.ok(), await res.text()).toBeTruthy();
    }
    expect((await admin.post('/api/replay/shares', { data: { projectId, email: memberEmail } })).ok()).toBeTruthy();
    await page.context().addCookies((await admin.storageState()).cookies);
  });

  const dialog = await test.step('Pemilik menyalakan notifikasi dari menu folder', async () => {
    await page.goto(`/folders/${projectId}`);
    const dialog = await openNotify(page, projectName);
    const toggle = dialog.getByRole('checkbox', { name: /Kirim email bila ada tes gagal/ });
    await expect(toggle).not.toBeChecked();
    await toggle.click();
    await expect(toggle).toBeChecked();
    await expect(dialog.getByRole('status')).toContainText('Belum ada penerima');
    return dialog;
  });
  const field = dialog.getByLabel('Email penerima notifikasi');

  await test.step('Tambah penerima: pengguna, tanpa akses (ditolak), dan orang luar (diberi tahu)', async () => {
    await field.fill(memberEmail);
    await field.press('Enter');
    await expect(dialog.getByRole('listitem').filter({ hasText: memberEmail })).toBeVisible();
    await field.fill(`tanpa-${suffix}@e2e.test`);
    await dialog.getByRole('button', { name: 'Tambah', exact: true }).click();
    await expect(dialog.getByRole('alert')).toContainText('belum punya akses ke folder');
    await field.fill(outsider);
    await field.press('Enter');
    await expect(dialog.getByRole('status')).toContainText('seluruh isi folder ini');
    await expect(dialog.getByRole('status')).toContainText('Tautan publik folder ini sedang mati');
    await expect(dialog.getByRole('listitem').filter({ hasText: outsider })).toContainText('Di luar Replay');
    await shots(page, 'dialog');
  });

  await test.step('Cari email yang sudah ada: klik, keyboard, belum punya akses, dan tidak ditemukan', async () => {
    const list = dialog.getByRole('listbox', { name: 'Email yang sudah ada' });
    const option = (text: string) => list.getByRole('option').filter({ hasText: text });
    await dialog.getByRole('button', { name: `Hapus penerima ${memberEmail}` }).click();
    await expect(dialog.getByRole('listitem').filter({ hasText: memberEmail })).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Tutup' }).focus();
    await page.reload();
    const again = await openNotify(page, projectName);
    await expect(list).toHaveCount(0);
    await field.click();
    await expect(option(memberEmail)).toBeVisible();
    await expect(option(outsider)).toHaveCount(0); // sudah jadi penerima
    await field.fill(suffix.toUpperCase());
    await expect(list.getByRole('option')).toHaveCount(2);
    await expect(option(`tanpa-${suffix}`)).toContainText('Belum punya akses ke folder');
    await expect(option(`tanpa-${suffix}`)).toHaveAttribute('aria-disabled', 'true');
    await shots(page, 'saran');
    await field.press('Escape'); // menutup daftar, bukan dialog
    await expect(list).toHaveCount(0);
    await expect(again).toBeVisible();
    await field.press('ArrowDown');
    await field.press('ArrowDown');
    await field.press('Enter');
    await expect(dialog.getByRole('listitem').filter({ hasText: memberEmail })).toBeVisible();
    await expect(field).toHaveValue('');
    await dialog.getByRole('button', { name: `Hapus penerima ${memberEmail}` }).click();
    await field.fill('anggota-');
    await option(memberEmail).click();
    await expect(dialog.getByRole('listitem').filter({ hasText: memberEmail })).toBeVisible();
    await field.fill('zzz-tidak-ada');
    await expect(dialog.getByText('Tidak ada email yang cocok')).toBeVisible();
    await field.fill('zzz-tidak-ada@luar.test'); // alamat lengkap: tinggal klik Tambah
    await expect(dialog.getByText('Tidak ada email yang cocok')).toHaveCount(0);
    await field.fill('');
  });

  await test.step('Bukan pemilik: tidak ada menu dan API menolak', async () => {
    const member = await apiSession(memberEmail, password);
    expect((await member.get(`/api/replay/notify?projectId=${projectId}`)).status()).toBe(403);
    expect((await member.post('/api/replay/notify', { data: { projectId, action: 'disable' } })).status()).toBe(403);
    await member.dispose();
  });

  await test.step('Batch dengan tes gagal: satu email per penerima, isi dan tautan sesuai', async () => {
    await upload('bayar.spec.ts › Kartu <b>ditolak</b>', 'failed', 'a');
    await upload('bayar.spec.ts › QRIS', 'failed', 'a');
    await upload('masuk.spec.ts › Email benar', 'passed', 'a');
    const mail = await mailpit.latestEmailTo(memberEmail, 20_000);
    expect(mail.subject).toBe(`Replay: 2 tes gagal di folder "${projectName}"`);
    expect(mail.text).toContain('Berhasil 1 · Gagal 2');
    expect(mail.text).toContain('- bayar.spec.ts › QRIS');
    expect(mail.html).toContain('Kartu &lt;b&gt;ditolak&lt;/b&gt;');
    expect(mailpit.firstLink(mail)).toBe(`${BASE_URL}/folders/${projectId}`);
    expect(mail.text).not.toContain('/unsubscribe/');

    const out = await mailpit.latestEmailTo(outsider);
    expect(out.text).not.toMatch(/\/p\/|\/folders\//);
    expect(out.text).toContain('Tautan ke folder ini sedang tidak tersedia');
    const headers = (await (await fetch(`${MAILPIT_URL}/api/v1/message/${out.id}/headers`)).json()) as Record<string, string[]>;
    expect(headers['List-Unsubscribe'][0]).toBe(`<${mailpit.firstLink(out, '/unsubscribe/')}>`);
    expect(headers['List-Unsubscribe-Post'][0]).toBe('List-Unsubscribe=One-Click');

    if (process.env.E2E_SHOTS) {
      const preview = await page.context().newPage();
      await preview.setContent(out.html);
      await preview.screenshot({ path: `${process.env.E2E_SHOTS}-mail.png` });
      await preview.close();
    }
    await upload('terlambat.spec.ts › Datang belakangan', 'failed', 'a');
    await settle();
    expect(await countTo(memberEmail)).toBe(1); // tidak ada email kedua, dan batch lama tidak pernah dikirim
    expect(await countTo(outsider)).toBe(1);
  });

  const unsubscribeUrl = await test.step('Tautan publik aktif: orang luar mendapat tautan itu', async () => {
    const made = await (await admin.post('/api/replay/projects/action', { data: { action: 'share-public', projectId, expiresIn: '1d' } })).json();
    await mailpit.clear();
    await upload('bayar.spec.ts › QRIS', 'failed', 'b');
    const out = await mailpit.latestEmailTo(outsider, 20_000);
    expect(mailpit.firstLink(out, '/p/')).toBe(made.link);
    return mailpit.firstLink(out, '/unsubscribe/')!;
  });

  await test.step('Berhenti berlangganan: membuka tautan tidak mengubah apa pun, tombol yang mengubahnya', async () => {
    const anon = await request.newContext();
    expect((await anon.get(unsubscribeUrl)).status()).toBe(200);
    await anon.dispose();
    const cookies = await page.context().cookies();
    await page.context().clearCookies();
    await page.goto(unsubscribeUrl);
    await expect(page.getByRole('heading', { name: 'Berhenti menerima email?' })).toBeVisible();
    await expect(page.getByText(projectName)).toBeVisible();
    await shots(page, 'unsubscribe');
    await page.getByRole('button', { name: 'Berhenti menerima email' }).click();
    await expect(page.getByRole('heading', { name: 'Anda sudah berhenti berlangganan' })).toBeVisible();
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Anda sudah berhenti berlangganan' })).toBeVisible();
    await page.goto(unsubscribeUrl.slice(0, -4) + 'AAAA');
    await expect(page.getByRole('heading', { name: 'Tautan tidak berlaku' })).toBeVisible();
    await page.context().addCookies(cookies);
  });

  await test.step('Pemilik melihat statusnya; ditambahkan lagi pun tetap berhenti', async () => {
    await page.goto(`/folders/${projectId}`);
    const again = await openNotify(page, projectName);
    const row = again.getByRole('listitem').filter({ hasText: outsider });
    await expect(row).toContainText('Berhenti berlangganan');
    await again.getByRole('button', { name: `Hapus penerima ${outsider}` }).click();
    await expect(row).toHaveCount(0);
    await again.getByLabel('Email penerima notifikasi').fill(outsider);
    await again.getByRole('button', { name: 'Tambah', exact: true }).click();
    await expect(row).toContainText('Berhenti berlangganan');
    await shots(page, 'status');
    await mailpit.clear();
    await upload('bayar.spec.ts › QRIS', 'failed', 'c');
    await mailpit.latestEmailTo(memberEmail, 20_000);
    await settle();
    expect(await countTo(outsider)).toBe(0);
  });
});

test('notifikasi email: server tanpa layanan email mengatakannya, tanpa sakelar', async ({ page }) => {
  const projectName = `Tanpa email ${Date.now().toString(36)}`;
  const { projectId } = await uploadRecording({ projectName, title: 'Login' });
  await page.context().addCookies((await (await adminApi()).storageState()).cookies);
  await page.route('**/api/replay/notify?*', async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, json: { ...(await res.json()), available: false } });
  });
  await page.goto(`/folders/${projectId}`);
  const dialog = await openNotify(page, projectName);
  await expect(dialog.getByText('Email belum tersedia di server ini')).toBeVisible();
  await expect(dialog.getByRole('checkbox')).toHaveCount(0);
});
