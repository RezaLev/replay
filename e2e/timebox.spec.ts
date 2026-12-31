import { adminApi, BASE_URL, expect, login, pickOption, test, uploadRecording, type UploadedRecording } from './fixtures.ts';
import { startTimeboxMock, type TimeboxMock } from './timebox-mock.ts';

// The server runs with TIMEBOX_BASE_URL pointing at this local stand-in (scripts/e2e-server.sh).
// Screenshots for a visual check are only written when TIMEBOX_SHOTS_DIR is set.
const SHOTS = process.env.TIMEBOX_SHOTS_DIR;
let mock: TimeboxMock;
let run: UploadedRecording;
const folderName = `Timebox ${Date.now().toString(36)}`;

test.beforeAll(async () => {
  mock = await startTimeboxMock(Number(process.env.E2E_PORT || 3100) + 1);
  run = await uploadRecording({
    projectName: folderName,
    title: 'checkout.spec.ts › Checkout › bayar dengan kartu',
    status: 'failed',
    events: [
      { langkah: 'Buka keranjang', waktu: '2026-12-31T01:00:00Z' },
      { langkah: 'Klik Bayar', waktu: '2026-12-31T01:00:02Z' },
      { metode: 'POST', url: 'https://toko.test/api/pay?token=rahasia-url', status: 502, waktu: '2026-12-31T01:00:03Z' },
    ],
    skema: { langkah: ['Klik Bayar'], ekspektasi: ['Pembayaran berhasil'], bukti: 'Tombol "Selesai" tidak ditemukan, token=rahasia-error' },
  });
});
test.afterAll(async () => {
  await (await adminApi()).post('/api/replay/timebox/disconnect', { data: {} });
  await mock.close();
});

test('hubungkan Timebox, buat tugas dari rekaman gagal, lalu putuskan', async ({ page, context }) => {
  test.setTimeout(120_000); // one long journey, close to the usual minute on a busy machine
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE_URL });
  await login(page);
  const dialog = page.getByRole('dialog', { name: 'Buat tugas Timebox' });
  const shot = async (name: string) => {
    if (!SHOTS) return;
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 844 });
      if (name === 'settings') await page.getByRole('region', { name: 'Timebox' }).scrollIntoViewIfNeeded();
      await page.waitForTimeout(250);
      await page.screenshot({ path: `${SHOTS}/timebox-${name}-${width}.png` });
    }
    await page.setViewportSize({ width: 1280, height: 720 });
  };

  await test.step('Belum terhubung: teks sudah terisi tanpa rahasia dan bisa disalin', async () => {
    await page.goto(run.url);
    await expect(page.getByRole('button', { name: 'Buat tugas Timebox' })).toBeVisible();
    await shot('player');
    await page.getByRole('button', { name: 'Buat tugas Timebox' }).click();
    await expect(dialog.getByLabel('Judul')).toHaveValue('Tes gagal: bayar dengan kartu');
    const text = await dialog.getByLabel('Deskripsi').inputValue();
    for (const part of ['1. Buka keranjang', '2. Klik Bayar', 'Tombol "Selesai" tidak ditemukan', 'POST https://toko.test/api/pay → 502', `${BASE_URL}${run.url}`]) expect(text).toContain(part);
    expect(text).not.toContain('rahasia');
    await dialog.getByRole('button', { name: 'Salin untuk Timebox' }).click();
    await expect(dialog.getByRole('button', { name: 'Tersalin' })).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(`Tes gagal: bayar dengan kartu\n\n${text}\n`);
    await shot('dialog');
  });

  await test.step('Hubungkan lewat halaman izin; suntingan tetap ada saat kembali', async () => {
    await dialog.getByLabel('Judul').fill('Bayar kartu gagal');
    await dialog.getByRole('button', { name: 'Hubungkan Timebox' }).click();
    await page.getByRole('link', { name: 'Tolak' }).click();
    await expect(dialog.getByRole('alert')).toContainText('izin ditolak');
    await expect(dialog.getByLabel('Judul')).toHaveValue('Bayar kartu gagal');
    await dialog.getByRole('button', { name: 'Hubungkan Timebox' }).click();
    await page.getByRole('link', { name: 'Izinkan' }).click();
    await expect(dialog.getByRole('combobox', { name: 'Proyek Timebox' })).toHaveText('Inbox');
    expect(new URL(page.url()).search).toBe('');
    await expect(dialog.getByLabel('Judul')).toHaveValue('Bayar kartu gagal');
  });

  await test.step('Tugas dibuat di proyek pilihan, dengan tautan ke tugasnya', async () => {
    await expect(dialog.getByLabel('Ditugaskan ke')).toBeDisabled(); // Inbox: nobody to choose
    await pickOption(dialog, 'Proyek Timebox', 'Tim QA · Web');
    await dialog.getByRole('combobox', { name: 'Ditugaskan ke' }).click();
    await expect(dialog.getByRole('option')).toHaveText(['Belum ditugaskan', 'Adi', 'Reza (Anda)']);
    await shot('people');
    await page.keyboard.press('Escape'); // closes the list, not the dialog
    await expect(dialog.getByRole('option')).toHaveCount(0);
    await pickOption(dialog, 'Ditugaskan ke', 'Adi');
    const access = dialog.getByRole('group', { name: 'Akses penerima tugas' });
    await expect(access).toContainText('Adi (adi@timebox.test) belum punya akses');
    await expect(access.getByRole('button', { name: 'Bagikan folder' })).toBeInViewport({ ratio: 1 }); // the form scrolls to it
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/timebox-access-1280.png` });
    const due = dialog.getByRole('button', { name: /^Tenggat/ });
    const calendar = dialog.getByRole('dialog', { name: 'Pilih tanggal' });
    await due.click();
    await page.keyboard.press('Escape');
    await expect(calendar).toHaveCount(0);
    await expect(due).toBeFocused();
    for (const [field, popup] of [[due, calendar], [dialog.getByRole('combobox', { name: 'Ditugaskan ke' }), dialog.getByRole('listbox')]]) {
      await field.click();
      await expect(popup).toBeVisible();
      await field.click(); // a second click closes it
      await expect(popup).toHaveCount(0);
    }
    await due.press('Enter');
    await calendar.getByRole('button', { name: 'Hari ini' }).click();
    const now = new Date();
    await expect(due).toContainText(String(now.getFullYear()));
    await due.click();
    for (let i = (2027 - now.getFullYear()) * 12 - now.getMonth(); i !== 0; i += i > 0 ? -1 : 1) {
      await calendar.getByRole('button', { name: i > 0 ? 'Bulan berikutnya' : 'Bulan sebelumnya' }).click();
    }
    await expect(calendar).toContainText('Januari 2027');
    await calendar.getByRole('button', { name: 'Selasa, 5 Januari 2027' }).click();
    await expect(due).toContainText('5 Jan 2027');
    await due.click(); // by keyboard: a week on, a month on, and back
    for (const key of ['ArrowDown', 'PageDown']) await page.keyboard.press(key);
    await expect(calendar.getByRole('button', { name: 'Jumat, 12 Februari 2027' })).toBeFocused();
    for (const key of ['PageUp', 'ArrowUp']) await page.keyboard.press(key);
    await shot('calendar');
    await page.keyboard.press('Enter');
    await expect(calendar).toHaveCount(0);
    await dialog.getByLabel('Poin (jam)').fill('1.5');
    await shot('connected');
    await pickOption(dialog, 'Ditugaskan ke', 'Reza (Anda)'); // no warning about yourself
    await expect(access).toHaveCount(0);
    await pickOption(dialog, 'Ditugaskan ke', 'Adi');
    await access.getByRole('button', { name: 'Rekaman ini saja' }).click(); // no account yet: an invitation
    await expect(dialog.getByRole('status')).toContainText('Undangan registrasi dikirim ke adi@timebox.test');
    await expect(access).toHaveCount(0);
    await shot('shared');
    const shares = await (await page.request.get(`/api/replay/shares?projectId=${run.projectId}&runId=${run.runId}`)).json() as { items: { email: string }[] };
    expect(shares.items.map((i) => i.email)).toEqual(['adi@timebox.test']);
    mock.expireAccess(); // the server renews the token by itself
    await dialog.getByRole('button', { name: 'Buat tugas', exact: true }).click();
    await expect(dialog.getByRole('status').first()).toContainText('Tugas dibuat di Web');
    await expect(dialog.getByRole('link', { name: 'Buka tugas di Timebox' })).toHaveAttribute('href', `${mock.base}/app/task/t-1`);
    expect(mock.tasks).toHaveLength(1);
    expect(mock.tasks[0]).toMatchObject({ content: 'Bayar kartu gagal', project_id: 'p-web', assignee_id: 'u-adi', due_date: '2027-01-05', point: 1.5 });
    await shot('created');
    await dialog.getByRole('button', { name: 'Selesai' }).click();
  });

  await test.step('Menu folder: proyek default langsung terpilih, sebelum proyek terakhir', async () => {
    const folder = page.getByRole('dialog', { name: 'Proyek Timebox' });
    const open = () => expect(async () => {
      await page.getByRole('button', { name: folderName, exact: true }).hover();
      await page.getByRole('button', { name: `Kelola folder ${folderName}` }).click({ timeout: 2000 });
      if (SHOTS) { await page.waitForTimeout(300); await page.screenshot({ path: `${SHOTS}/timebox-menu-1280.png` }); }
      await page.getByRole('menuitem', { name: 'Proyek Timebox' }).click({ timeout: 2000 });
      await expect(folder).toBeVisible({ timeout: 1000 });
    }).toPass();
    await page.goto(`/folders/${run.projectId}`);
    await open();
    const choice = folder.getByRole('combobox', { name: 'Proyek default' });
    await choice.click();
    await expect(folder.getByRole('option')).toHaveText(['Tidak ada', 'Inbox', 'Tim QA · Web']);
    await page.keyboard.press('t'); // typing jumps on: "Tidak ada" is active, so to "Tim QA"
    await page.keyboard.press('Enter');
    await expect(choice).toHaveText('Tim QA · Web');
    for (const key of ['Enter', 'Home', 'Enter']) await page.keyboard.press(key);
    await expect(choice).toHaveText('Tidak ada');
    await expect(folder.getByRole('button', { name: 'Simpan' })).toBeDisabled();
    await pickOption(folder, 'Proyek default', 'Inbox');
    await shot('folder');
    await folder.getByRole('button', { name: 'Simpan' }).click();
    await expect(page.getByText('Tugas dari folder ini masuk ke Inbox.')).toBeVisible();

    await page.goto(run.url); // the last used project is Web
    await page.getByRole('button', { name: 'Buat tugas Timebox' }).click();
    await expect(dialog.getByRole('combobox', { name: 'Proyek Timebox' })).toHaveText('Inbox');
    await expect(dialog).toContainText('Proyek default folder ini.');
    await shot('folder-default');

    await page.goto(`/folders/${run.projectId}`);
    await open();
    await expect(folder.getByRole('combobox', { name: 'Proyek default' })).toHaveText('Inbox');
    await pickOption(folder, 'Proyek default', 'Tidak ada');
    await folder.getByRole('button', { name: 'Simpan' }).click();
    await expect(folder).toHaveCount(0);
  });

  await test.step('Dari menu rekaman: proyek terakhir diingat; gagal membuat tetap bisa menyalin', async () => {
    await page.goto(`/folders/${run.projectId}`);
    await page.getByRole('tab', { name: 'Rekaman' }).click();
    await page.getByRole('button', { name: 'Kelola rekaman' }).click();
    await page.getByRole('menuitem', { name: 'Buat tugas Timebox' }).click();
    await expect(dialog.getByRole('combobox', { name: 'Proyek Timebox' })).toHaveText('Tim QA · Web');
    mock.failNext = 'entry';
    await dialog.getByRole('button', { name: 'Buat tugas', exact: true }).click();
    await expect(dialog.getByRole('alert')).toContainText('project is read-only');
    await shot('error');
    await expect(dialog.getByRole('button', { name: 'Salin untuk Timebox' })).toBeEnabled();
    mock.revokeAll();
    await dialog.getByRole('button', { name: 'Buat tugas', exact: true }).click();
    await expect(dialog.getByRole('alert')).toContainText('Hubungkan lagi');
    await expect(dialog.getByRole('button', { name: 'Hubungkan Timebox' })).toBeVisible();
    await dialog.getByRole('button', { name: 'Tutup' }).click();
  });

  await test.step('Pengaturan: hubungkan dan putuskan', async () => {
    await page.goto('/settings');
    const section = page.getByRole('region', { name: 'Timebox' });
    await expect(section).toContainText('Belum terhubung');
    await section.getByRole('button', { name: 'Hubungkan Timebox' }).click();
    await page.getByRole('link', { name: 'Izinkan' }).click();
    await expect(page).toHaveURL(`${BASE_URL}/settings`);
    await expect(page.getByText('Timebox terhubung.')).toBeVisible();
    await expect(section.getByText('Terhubung', { exact: true })).toBeVisible();
    await section.scrollIntoViewIfNeeded();
    await shot('settings');
    await section.getByRole('button', { name: 'Putuskan' }).click();
    await section.getByRole('button', { name: 'Ya, putuskan' }).click();
    await expect(section).toContainText('Belum terhubung');
    expect(mock.aliveGrants()).toBe(0);
    await expect(async () => { // not connected: the folder menu has no Timebox item
      await page.getByRole('button', { name: folderName, exact: true }).hover();
      await page.getByRole('button', { name: `Kelola folder ${folderName}` }).click({ timeout: 2000 });
      await expect(page.getByRole('menuitem', { name: 'Ubah nama' })).toBeVisible({ timeout: 1000 });
    }).toPass();
    await expect(page.getByRole('menuitem', { name: 'Proyek Timebox' })).toHaveCount(0);
    await page.keyboard.press('Escape');
  });

  await test.step('API key: yang salah ditolak, yang benar bisa membuat tugas', async () => {
    const key = `tbx_test_k3j9x2ma_${'9f86d081'.repeat(8)}`;
    await page.goto(run.url);
    await page.getByRole('button', { name: 'Buat tugas Timebox' }).click();
    await dialog.getByRole('button', { name: 'Pakai API key' }).click();
    await dialog.getByLabel('API key Timebox').fill(key);
    await dialog.getByLabel('API key Timebox').press('Enter');
    await expect(dialog.getByRole('alert')).toContainText('menolak API key');
    await shot('key-dialog');
    mock.keys.set(key, ['create', 'read']);
    await dialog.getByRole('button', { name: 'Simpan key' }).click();
    await pickOption(dialog, 'Proyek Timebox', 'Tim QA · Web');
    const access = dialog.getByRole('group', { name: 'Akses penerima tugas' });
    await pickOption(dialog, 'Ditugaskan ke', 'Adi'); // invited to this recording before
    await expect(dialog.getByRole('button', { name: 'Buat tugas', exact: true })).toBeEnabled();
    await expect(access).toHaveCount(0);
    const list = `/api/replay/shares?projectId=${run.projectId}&runId=${run.runId}`;
    const [{ id }] = (await (await page.request.get(list)).json() as { items: { id: string }[] }).items;
    expect((await page.request.delete(`/api/replay/shares?id=${id}`, { headers: { Origin: BASE_URL } })).ok()).toBe(true);
    await pickOption(dialog, 'Proyek Timebox', 'Inbox');
    await pickOption(dialog, 'Proyek Timebox', 'Tim QA · Web');
    await pickOption(dialog, 'Ditugaskan ke', 'Adi');
    await expect(access).toBeVisible();
    const before = mock.tasks.length;
    await dialog.getByRole('button', { name: 'Buat tugas', exact: true }).click();
    await expect(dialog.getByRole('link', { name: 'Buka tugas di Timebox' })).toHaveAttribute('href', new RegExp(`^${mock.base}/task/[a-f0-9-]{36}$`));
    expect(mock.tasks).toHaveLength(before + 1);
    await shot('created-no-access'); // the task exists, sharing is still possible
    await access.getByRole('button', { name: 'Bagikan folder' }).click();
    await expect(access).toHaveCount(0);
    await expect(dialog).toContainText(/adi@timebox\.test/);
    const folderShares = await (await page.request.get(`/api/replay/shares?projectId=${run.projectId}`)).json() as { items: { email: string }[] };
    expect(folderShares.items.map((i) => i.email)).toEqual(['adi@timebox.test']);

    await page.goto('/settings');
    const section = page.getByRole('region', { name: 'Timebox' });
    await expect(section).toContainText('dengan API key');
    await section.getByRole('button', { name: 'Putuskan' }).click();
    await section.getByRole('button', { name: 'Ya, putuskan' }).click();
    await expect(page.getByText('API key dihapus dari Replay.')).toBeVisible();
    await section.getByRole('button', { name: 'Pakai API key' }).click();
    await shot('settings');
    await section.getByLabel('API key Timebox').fill(key);
    await section.getByRole('button', { name: 'Simpan key' }).click();
    await expect(section).toContainText('dengan API key');
  });
});

test('integrasi mati di server: Timebox tidak terlihat di mana pun; rekaman berhasil tidak punya tombol tugas', async ({ page }) => {
  let enabled = false;
  await page.route('**/api/replay/timebox/status', (r) => r.fulfill({ json: { enabled, connected: false, since: null } }));
  await login(page);
  /** Opens a page and waits until it knows whether Timebox is on. */
  const open = async (path: string) => {
    const known = page.waitForResponse('**/api/replay/timebox/status');
    await page.goto(path);
    await known;
  };
  const taskItem = page.getByRole('menuitem', { name: 'Buat tugas Timebox' });
  const openCardMenu = async () => {
    await page.getByRole('button', { name: /^Kelola rekaman/ }).first().click();
    await expect(page.getByRole('menuitem', { name: /^Log pengujian/ })).toBeVisible();
  };
  const places: [string, () => Promise<void>][] = [
    [run.url, () => expect(page.getByRole('button', { name: 'Riwayat pengujian' })).toBeVisible()],
    [`/folders/${run.projectId}?tab=rekaman`, openCardMenu],
    ['/settings', () => expect(page.getByRole('heading', { name: 'Penyimpanan' })).toBeVisible()],
    ['/panduan', () => expect(page.getByRole('heading', { name: 'Mengelola rekaman' })).toBeVisible()],
  ];
  for (const [path, ready] of places) {
    await test.step(`Mati: ${path}`, async () => {
      await open(path);
      await ready();
      await expect(page.locator('body')).not.toContainText(/tugas Timebox|di Timebox|akun Timebox/);
      await expect(taskItem).toHaveCount(0);
      if (path === '/settings') await expect(page.getByRole('heading', { name: 'Timebox' })).toHaveCount(0);
    });
  }

  enabled = true; // the same places with the integration on
  await open(run.url);
  await expect(page.getByRole('button', { name: 'Buat tugas Timebox' })).toBeVisible();
  await open(`/folders/${run.projectId}?tab=rekaman`);
  await openCardMenu();
  await expect(taskItem).toBeVisible();
  await open('/panduan');
  await expect(page.getByRole('heading', { name: 'Buat tugas di Timebox' })).toBeVisible();

  const passed = await uploadRecording({ projectName: `Timebox ok ${Date.now().toString(36)}`, title: 'a.spec.ts › lulus' });
  await open(passed.url);
  await expect(page.getByRole('button', { name: 'Riwayat pengujian' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Buat tugas Timebox' })).toHaveCount(0);
});

test('tanpa akses ke rekaman: tidak ada teks tugas dan tidak ada tugas', async ({ request }) => {
  const res = await request.get(`/api/replay/timebox/draft?projectId=${run.projectId}&runId=${run.runId}`);
  expect(res.status()).toBe(401);
});
