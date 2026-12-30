import { BASE_URL, expect, login, test } from './fixtures.ts';

// Screenshots for visual review are written only when PANDUAN_SHOTS_DIR is set.
const SHOTS = process.env.PANDUAN_SHOTS_DIR;

const SECTION_HEADINGS = [
  'Mulai cepat',
  'API key',
  'Dengan AI agent (paling mudah)',
  'Menjalankan Playwright secara manual',
  'Membaca hasil',
  'Berbagi & hak akses',
  'Aplikasi mobile (Android)',
  'Aplikasi desktop',
  'Import skenario',
  'Otomatis dari CI/CD (tanpa AI agent)',
  'MCP & REST API',
  'Tips & pemecahan masalah',
];

test('panduan: isi lengkap, daftar isi, salin kode, FAQ, dan tampilan ponsel', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE_URL });

  await test.step('Login sebagai admin', async () => {
    await login(page);
  });

  await test.step('Buka halaman Panduan dari sidebar', async () => {
    await page.getByRole('navigation', { name: 'Bantuan dan pengaturan' }).getByRole('button', { name: 'Panduan' }).click();
    await expect(page).toHaveURL(/\/panduan$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Panduan' })).toBeVisible();
  });

  await test.step('Semua bagian panduan tersedia sebagai judul h2', async () => {
    for (const [i, name] of SECTION_HEADINGS.entries()) {
      await expect(page.getByRole('heading', { level: 2, name: `${i + 1}. ${name}` })).toBeAttached();
    }
    await expect(page.getByRole('heading', { level: 3, name: 'Konsep dasar' })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Scope API key' }).getByRole('cell', { name: 'Kelola' })).toBeAttached();
    await page.locator('details.doc-faq', { hasText: 'Daftar tool MCP' }).locator('summary').click();
    await expect(page.getByRole('region', { name: 'Tool MCP' }).getByRole('rowheader', { name: 'import_scenarios' })).toBeAttached();
  });

  await test.step('Panduan mobile memuat perbandingan dan cara menyiapkan perangkat', async () => {
    const devices = page.getByRole('region', { name: 'Perbandingan perangkat mobile' });
    for (const name of ['Emulator', 'HP wireless', 'HP kabel']) await expect(devices.getByRole('rowheader', { name })).toBeAttached();
    for (const name of ['Siapkan emulator', 'Siapkan HP']) await expect(page.getByRole('heading', { level: 3, name })).toBeAttached();
    await expect(page.locator('details.doc-faq', { hasText: 'Mobile: HP tidak terdeteksi' })).toBeAttached();
  });

  const toc = page.getByRole('navigation', { name: 'Di halaman ini' });

  await test.step('Kartu Menonton & berbagi membuka Membaca hasil', async () => {
    await page.getByRole('button', { name: 'Menonton & berbagi' }).click();
    await expect(page.getByRole('heading', { level: 2, name: '5. Membaca hasil' })).toBeInViewport();
    await expect(page).toHaveURL(/\/panduan#guide-results$/);
    await toc.getByRole('button', { name: 'Ke atas' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Panduan' })).toBeInViewport();
    await expect(page).toHaveURL(/\/panduan$/);
  });

  await test.step('Daftar isi menggulir ke bagian Berbagi & hak akses', async () => {
    await toc.getByRole('button', { name: 'Berbagi & hak akses' }).click();
    await expect(page.getByRole('heading', { level: 2, name: '6. Berbagi & hak akses' })).toBeInViewport();
    await expect(toc.getByRole('button', { name: 'Berbagi & hak akses' })).toHaveAttribute('aria-current', 'location');
  });

  await test.step('Daftar isi menggulir ke bagian terakhir dan tetap menandainya', async () => {
    const last = toc.getByRole('button', { name: 'Tips & pemecahan masalah' });
    await last.click();
    await expect(page.getByRole('heading', { level: 2, name: '12. Tips & pemecahan masalah' })).toBeInViewport();
    await page.waitForTimeout(1200); // after the smooth scroll settles the observer must not move the highlight away
    await expect(last).toHaveAttribute('aria-current', 'location');
  });

  await test.step('Daftar isi kembali ke Mulai cepat', async () => {
    await toc.getByRole('button', { name: 'Mulai cepat' }).click();
    await expect(page.getByRole('heading', { level: 2, name: '1. Mulai cepat' })).toBeInViewport();
  });

  await test.step('Salin contoh playwright.config.ts', async () => {
    await page.getByRole('button', { name: 'Salin kode playwright.config.ts' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Kode disalin.' })).toBeVisible();
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    expect(copied).toContain("trace: process.env.REPLAY_RECORD ? 'on' : 'on-first-retry'");
  });

  await test.step('Buka pertanyaan FAQ tentang video blur', async () => {
    const faq = page.locator('details.doc-faq', { hasText: 'Video terlihat blur atau kecil' });
    await expect(faq).not.toHaveAttribute('open');
    await faq.locator('summary').click();
    await expect(faq).toHaveAttribute('open', '');
    await expect(faq.getByText('Playwright mengecilkan video agar muat 800×800')).toBeVisible();
  });

  if (SHOTS) {
    await test.step('Ambil screenshot halaman penuh 1280px', async () => {
      // On desktop .app-main is the scroll container; let the document grow so the full page fits in one image.
      await page.addStyleTag({ content: '.app-main{height:auto!important;overflow:visible!important}' });
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({ path: `${SHOTS}/panduan-1280-full.png`, fullPage: true });
    });
  }

  await test.step('Tampilan ponsel 390px tanpa scroll horizontal', async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByRole('status').filter({ hasText: 'Kode disalin.' })).toBeHidden();
    await page.waitForTimeout(600); // the sidebar turns into a drawer and slides out when the viewport shrinks
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect(page.getByRole('heading', { level: 1, name: 'Panduan' })).toBeVisible();
    const overflow = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, inner: window.innerWidth }));
    expect(overflow.scroll).toBeLessThanOrEqual(overflow.inner);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/panduan-390-top.png` });
  });

  await test.step('Di ponsel, tabel menjadi kartu: semua kolom terbaca tanpa digeser', async () => {
    const table = page.getByRole('region', { name: 'Scope API key' });
    await table.scrollIntoViewIfNeeded();
    const box = await table.evaluate(el => ({ client: el.clientWidth, scroll: el.scrollWidth, right: el.getBoundingClientRect().right }));
    expect(box.right).toBeLessThanOrEqual(390);
    expect(box.scroll).toBeLessThanOrEqual(box.client);
    await expect(table.getByRole('cell', { name: /Membuat atau mencabut tautan publik/ })).toBeVisible();
    // No table on the page needs sideways scrolling, including those inside closed blocks.
    await page.evaluate(() => document.querySelectorAll<HTMLDetailsElement>('details.doc-faq').forEach(d => { d.open = true; }));
    const wide = await page.evaluate(() => [...document.querySelectorAll('.doc-table-wrap')].filter(el => el.scrollWidth > el.clientWidth).map(el => el.getAttribute('aria-label')));
    expect(wide).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  });

  await test.step('Di ponsel, daftar isi melayang di bawah dan membuka bagian lain', async () => {
    const menu = toc.locator('summary');
    await expect(menu).toBeInViewport({ ratio: 1 });
    expect((await menu.boundingBox())!.y).toBeGreaterThan(844 / 2);
    await menu.click();
    await expect(toc.getByRole('button', { name: 'Mulai cepat' })).toBeInViewport({ ratio: 1 }); // opens upwards, all of it on screen
    await toc.getByRole('button', { name: 'Berbagi & hak akses' }).click();
    await expect(toc.getByRole('button', { name: 'Mulai cepat' })).toBeHidden(); // the list closes
    await expect(menu).toContainText('Berbagi & hak akses');
    const heading = page.getByRole('heading', { level: 2, name: '6. Berbagi & hak akses' });
    await expect(heading).toBeInViewport({ ratio: 1 });
    await expect.poll(async () => (await heading.boundingBox())!.y).toBeGreaterThan(56); // not under the app's top bar
    await menu.click();
    await page.keyboard.press('Escape');
    await expect(toc.getByRole('button', { name: 'Mulai cepat' })).toBeHidden();
    await toc.getByRole('button', { name: 'Ke atas' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Panduan' })).toBeInViewport({ ratio: 1 });
    await page.getByRole('button', { name: 'Salin kode playwright.config.ts' }).click();
    const toast = page.getByRole('status').filter({ hasText: 'Kode disalin.' });
    await expect(toast).toBeVisible();
    await expect.poll(async () => { const [t, m] = [(await toast.boundingBox())!, (await menu.boundingBox())!]; return t.y + t.height <= m.y; }).toBe(true); // the message does not cover the menu
    await toc.getByRole('button', { name: 'Ke atas' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Panduan' })).toBeInViewport({ ratio: 1 });
    await expect(toc.getByRole('button', { name: 'Ke atas' })).toBeHidden(); // nothing to go back to
    await expect(menu).toBeInViewport({ ratio: 1 });
  });
});

test('panduan: tautan ke satu bagian terbuka di bagian itu, tanpa panel Mulai di sini menutupinya', async ({ page }) => {
  await login(page);
  await page.evaluate(() => localStorage.setItem('replay.gs.mode', 'open'));
  await page.goto(`${BASE_URL}/panduan#guide-share`);
  await expect(page.getByRole('heading', { level: 2, name: '6. Berbagi & hak akses' })).toBeInViewport();
  await expect(page.getByRole('navigation', { name: 'Di halaman ini' }).getByRole('button', { name: 'Berbagi & hak akses' })).toHaveAttribute('aria-current', 'location');

  const panel = page.getByRole('dialog', { name: 'Mulai di sini' });
  const opener = page.getByRole('button', { name: /^Mulai di sini, \d dari 6 selesai$/ });
  await expect(opener).toBeVisible();
  await expect(panel).toBeHidden();

  // Left open on another page, it steps aside when Panduan is opened from the sidebar.
  await page.getByRole('button', { name: 'Pengaturan', exact: true }).click();
  await expect(panel).toBeVisible();
  await page.getByRole('navigation', { name: 'Bantuan dan pengaturan' }).getByRole('button', { name: 'Panduan' }).click();
  await expect(panel).toBeHidden();

  // Opening it by hand still works here, and its link moves this page to the matching section.
  await opener.click();
  await panel.getByRole('button', { name: /Hubungkan CI/ }).click();
  await panel.getByRole('button', { name: 'Baca panduan' }).click();
  await expect(panel).toBeHidden();
  await expect(page).toHaveURL(/\/panduan#guide-ci$/);
  await expect(page.getByRole('heading', { level: 2, name: '10. Otomatis dari CI/CD (tanpa AI agent)' })).toBeInViewport();
});
