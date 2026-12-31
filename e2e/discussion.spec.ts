import type { Browser, Page } from '@playwright/test';
import { adminApi, apiSession, BASE_URL, expect, test, uploadRecording } from './fixtures.ts';

// Diskusi per langkah: catatan pemilik di atas, balasan dari semua yang punya akses di bawahnya.
// Tangkapan layar untuk cek tampilan hanya ditulis bila DISCUSSION_SHOTS_DIR diisi.
const SHOTS = process.env.DISCUSSION_SHOTS_DIR;
const PASSWORD = 'e2e-Diskusi-pass-123';

async function shot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    await page.screenshot({ path: `${SHOTS}/discussion-${name}-${scheme}.png` });
  }
}

/** Akun baru (dibuat admin) dengan sesi API dan halaman browser yang sudah login. */
async function member(browser: Browser, email: string, phone = false) {
  const created = await (await adminApi()).post('/api/admin/users', { data: { email, password: PASSWORD } });
  expect(created.ok(), await created.text()).toBeTruthy();
  const api = await apiSession(email, PASSWORD);
  const context = await browser.newContext({ baseURL: BASE_URL, viewport: phone ? { width: 390, height: 800 } : { width: 1280, height: 900 }, hasTouch: phone, isMobile: phone, locale: 'id-ID', timezoneId: 'Asia/Jakarta', storageState: await api.storageState() });
  return { email, api, page: await context.newPage(), close: async () => { await context.close(); await api.dispose(); } };
}

const step = (page: Page, n: number) => page.locator('.rp-step-item').nth(n - 1);
const toggle = (page: Page, n: number) => step(page, n).getByRole('button', { name: new RegExp(`^Diskusi langkah ${n}`) });
const field = (page: Page, n: number) => page.getByRole('textbox', { name: `Balasan untuk langkah ${n}` });

test('diskusi langkah: dua pengguna saling membalas, sebut orang, catatan lama tetap tampil', async ({ browser }) => {
  test.setTimeout(120_000);
  const id = Date.now().toString(36);
  const owner = await member(browser, `pemilik-${id}@e2e.test`);
  const guest = await member(browser, `tamu-${id}@e2e.test`, true);
  const third = await member(browser, `lain-${id}@e2e.test`);
  const NOTE = 'Catatan lama: tombol ada di kanan atas.';
  try {
    const rec = await test.step('Pemilik mengunggah rekaman, menulis catatan, lalu membagikannya ke dua orang', async () => {
      const r = await uploadRecording({ projectName: `Diskusi ${id}`, title: 'checkout.spec.ts › Bayar pesanan', duration: 14000, videoPath: 'public/assets/demo.webm', as: { email: owner.email, password: PASSWORD } });
      const noted = await owner.api.post('/api/replay/recordings/action', { data: { action: 'annotate', projectId: r.projectId, runId: r.runId, index: 1, note: NOTE } });
      expect(noted.ok(), await noted.text()).toBeTruthy();
      // Belum dibagikan ke siapa pun: @ menjelaskan kenapa tidak ada pilihan.
      const page = owner.page;
      await page.goto(r.url);
      await step(page, 1).hover();
      await toggle(page, 1).click();
      await field(page, 1).pressSequentially('Hai @');
      await expect(step(page, 1).getByRole('status')).toContainText('Belum ada orang lain yang bisa disebut');
      await expect(step(page, 1).getByRole('button', { name: 'Kirim' })).toBeInViewport({ ratio: 0.95 });
      await shot(page, '1280-tanpa-orang');
      await field(page, 1).press('Escape'); // menutup keterangan, bukan diskusinya
      await expect(step(page, 1).getByRole('status')).toBeEmpty();
      await field(page, 1).fill('');
      for (const email of [guest.email, third.email]) {
        const shared = await owner.api.post('/api/replay/shares', { data: { projectId: r.projectId, runId: r.runId, email } });
        expect(shared.ok(), await shared.text()).toBeTruthy();
      }
      return r;
    });

    await test.step('Tamu di ponsel: langkah tanpa catatan tetap ringkas, satu ketuk membuka catatan dan kolom balasan', async () => {
      const page = guest.page;
      await page.goto(rec.url);
      await expect(step(page, 2)).toContainText(NOTE);
      await expect(toggle(page, 1)).toHaveCSS('opacity', '1'); // layar sentuh tidak punya hover
      expect((await step(page, 1).boundingBox())!.height).toBeLessThanOrEqual(48);
      await shot(page, '390-tertutup');
      await toggle(page, 2).tap();
      await expect(toggle(page, 2)).toHaveAttribute('aria-expanded', 'true');
      await expect(step(page, 2).locator('.st-note')).toContainText(NOTE);
      await expect(step(page, 2).getByRole('button', { name: 'Edit catatan' })).toHaveCount(0); // hanya pemilik
      await expect(field(page, 2)).not.toBeFocused(); // membaca tidak memunculkan keyboard ponsel
    });

    await test.step('Mengetik tidak menjalankan pintasan pemutar', async () => {
      const page = guest.page;
      const video = page.locator('video').first();
      await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThan(0);
      const state = () => video.evaluate((v: HTMLVideoElement) => [v.paused, v.currentTime, v.playbackRate, !!document.fullscreenElement, location.hash]);
      const before = await state();
      await field(page, 2).tap();
      await page.keyboard.type('kfh ,.<>[] KFH');
      for (const key of ['ArrowLeft', 'ArrowRight', 'Space']) await page.keyboard.press(key);
      expect(await state()).toEqual(before);
      await expect(page.locator('.vp-full')).toHaveCount(0);
      await field(page, 2).fill('');
    });

    await test.step('Tamu hanya ditawari pemilik, bukan penerima lain, lalu mengirim balasan', async () => {
      const page = guest.page;
      await field(page, 2).pressSequentially('Halo @');
      const people = page.getByRole('listbox', { name: 'Sebut orang' });
      await expect(people.getByRole('option')).toHaveText([new RegExp(owner.email)]);
      await expect(people).toBeInViewport({ ratio: 0.95 });
      await shot(page, '390-sebut');
      await people.getByRole('option').tap();
      await expect(field(page, 2)).toHaveValue(`Halo @${owner.email} `);
      await field(page, 2).pressSequentially('kenapa <b>gagal</b>?');
      await step(page, 2).getByRole('button', { name: 'Kirim' }).tap();
      const reply = step(page, 2).locator('.st-reply');
      await expect(reply).toHaveCount(1);
      await expect(reply.locator('strong')).toHaveText(guest.email);
      await expect(reply.locator('time')).toContainText('Hari ini');
      await expect(reply.locator('mark')).toHaveText(`@${owner.email}`);
      await expect(reply.locator('.st-text')).toHaveText(`Halo @${owner.email} kenapa <b>gagal</b>?`); // teks, bukan HTML
      await expect(field(page, 2)).toHaveValue('');
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
      await shot(page, '390-terbuka');
    });

    await test.step('Pemilik, hanya dengan keyboard: membaca, menyebut orang, dan membalas', async () => {
      const page = owner.page;
      await page.goto(rec.url);
      await expect(toggle(page, 2)).toHaveAccessibleName('Diskusi langkah 2, ada catatan, 1 balasan');
      await shot(page, '1280-tertutup');
      await toggle(page, 2).focus();
      await page.keyboard.press('Enter');
      await expect(step(page, 2).locator('.st-note')).toContainText(NOTE);
      await expect(step(page, 2).locator('.st-reply')).toContainText('kenapa');
      for (let i = 0; i < 6 && !(await field(page, 2).evaluate((el) => el === document.activeElement)); i++) await page.keyboard.press('Tab');
      await expect(field(page, 2)).toBeFocused();
      await page.keyboard.type('@');
      const people = page.getByRole('listbox', { name: 'Sebut orang' });
      await expect(people.getByRole('option')).toHaveText([new RegExp(third.email), new RegExp(guest.email)]); // pemilik melihat semua
      await expect(people).toBeInViewport({ ratio: 0.95 });
      await shot(page, '1280-sebut');
      await page.keyboard.press('Escape'); // menutup daftar, bukan diskusinya
      await expect(people).toHaveCount(0);
      await expect(field(page, 2)).toBeFocused();
      await page.keyboard.press('Backspace');
      await page.keyboard.type('@zzz');
      await expect(step(page, 2).getByRole('status')).toHaveText('Tidak ada orang yang cocok dengan “zzz”.');
      for (let i = 0; i < 4; i++) await page.keyboard.press('Backspace');
      await expect(step(page, 2).getByRole('status')).toBeEmpty();
      await page.keyboard.type('@ta');
      await expect(people.getByRole('option')).toHaveCount(1);
      await page.keyboard.press('Enter');
      await page.keyboard.type('sudah diperbaiki.');
      await page.keyboard.press('ControlOrMeta+Enter');
      await expect(step(page, 2).locator('.st-reply')).toHaveCount(2);
      await expect(step(page, 2).locator('.st-reply').last().locator('mark')).toHaveText(`@${guest.email}`);
      await expect(step(page, 2).locator('.st-reply').getByRole('button', { name: /^Hapus balasan/ })).toHaveCount(2);
      await expect(step(page, 2).getByRole('button', { name: 'Kirim' })).toBeInViewport({ ratio: 0.95 });
      const button = (await toggle(page, 2).boundingBox())!;
      expect(button.height, 'jumlah balasan di samping ikon').toBeLessThanOrEqual(28);
      expect(button.width).toBeGreaterThan(28);
      await shot(page, '1280-terbuka');
    });

    await test.step('Pemilik mengubah catatan dari diskusi; langkah tanpa catatan bisa langsung dibalas', async () => {
      const page = owner.page;
      await step(page, 2).getByRole('button', { name: 'Edit catatan' }).click();
      await page.getByRole('textbox', { name: 'Catatan langkah' }).fill(`${NOTE} (baru)`);
      await shot(page, '1280-edit-catatan');
      await step(page, 2).getByRole('button', { name: 'Simpan' }).click();
      await expect(step(page, 2).locator('.st-note')).toContainText('(baru)');
      await expect(step(page, 2).locator('.st-reply')).toHaveCount(2);
      await step(page, 1).hover();
      await toggle(page, 1).click();
      await expect(field(page, 1)).toBeFocused();
      await page.keyboard.type('Draf yang belum dikirim');
      await toggle(page, 1).click();
      await toggle(page, 1).click();
      await expect(field(page, 1)).toHaveValue('Draf yang belum dikirim');
      await step(page, 1).getByRole('button', { name: 'Kirim' }).click();
      await expect(step(page, 1).locator('.st-reply')).toHaveCount(1);
    });

    await test.step('Tamu membuka lagi: balasan pemilik muncul, dan ia hanya bisa menghapus balasannya sendiri', async () => {
      const page = guest.page;
      await toggle(page, 2).tap();
      await toggle(page, 2).tap();
      const replies = step(page, 2).locator('.st-reply');
      await expect(replies).toHaveCount(2);
      await expect(step(page, 2).locator('.st-note')).toContainText(NOTE);
      await expect(replies.last().getByRole('button', { name: /^Hapus balasan/ })).toHaveCount(0);
      await replies.first().getByRole('button', { name: /^Hapus balasan/ }).tap();
      await shot(page, '390-hapus');
      await replies.first().getByRole('button', { name: 'Hapus', exact: true }).tap();
      await expect(replies).toHaveCount(1);
      await expect(replies).toContainText('sudah diperbaiki.');
    });

    await test.step('Daftar rekaman menghitung catatan + balasan', async () => {
      const projects = (await (await owner.api.get('/api/replay/projects')).json()) as { runs: { id: string; noteCount: number }[] }[];
      expect(projects.flatMap((p) => p.runs).find((r) => r.id === rec.runId)?.noteCount).toBe(3);
    });

    await test.step('Tautan publik: catatan tampil, balasan dan email tidak', async () => {
      const share = await owner.api.post('/api/replay/recordings/action', { data: { action: 'share-public', projectId: rec.projectId, runId: rec.runId, expiresIn: '1d' } });
      const token = String((await share.json()).link).split('/').pop();
      const context = await browser.newContext({ baseURL: BASE_URL });
      const page = await context.newPage();
      const requested: string[] = [];
      page.on('request', (r) => requested.push(r.url()));
      await page.goto(`/s/${token}`);
      await expect(step(page, 2)).toContainText('(baru)');
      await expect(page.getByRole('button', { name: /Diskusi langkah/ })).toHaveCount(0);
      const html = await page.content();
      for (const secret of ['sudah diperbaiki', 'Draf yang belum', owner.email, guest.email]) expect(html).not.toContain(secret);
      expect(requested.filter((u) => u.includes('/api/replay/'))).toEqual([]);
      await context.close();
    });
  } finally {
    for (const who of [owner, guest, third]) await who.close();
  }
});
