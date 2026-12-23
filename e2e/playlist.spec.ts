import { request, type Page } from '@playwright/test';
import { BASE_URL, adminApi, apiSession, expect, login, test, uploadRecording } from './fixtures.ts';

// Daftar putar di Player: dari tab Batch → playlist batch, dari tab Skema → daftar skenario, dari tab Rekaman → tanpa
// daftar. Hanya untuk akses tingkat folder (pemilik/admin, share folder, link publik folder).
// Screenshot untuk review visual hanya ditulis bila PLAYLIST_SHOTS_DIR diset.
const SHOTS = process.env.PLAYLIST_SHOTS_DIR;
const VIDEO = 'public/assets/demo.webm';

const panel = (page: Page) => page.getByTestId('playlist');
const batchList = (page: Page) => page.getByRole('list', { name: 'Playlist batch' });
const skemaList = (page: Page) => page.getByRole('list', { name: 'Daftar skenario' });
const position = (page: Page) => page.getByTestId('playlist-position');
const heading = (page: Page, name: string) => page.getByRole('heading', { level: 1, name });
const endVideo = (page: Page) => page.locator('.rp-video video').dispatchEvent('ended');

async function uploadBatch(projectName: string, suffix: string, opts: { as?: { email: string; password: string } } = {}) {
  const batch = { batchId: `pl-${suffix}`, batchLabel: `Regresi ${suffix}` };
  const a = await uploadRecording({ projectName, title: 'login.spec.ts › Login berhasil', status: 'passed', startedAt: '2026-12-22T01:00:00.000Z', duration: 4000, videoPath: VIDEO, ...batch, ...opts });
  const b = await uploadRecording({ projectName, title: 'login.spec.ts › Password salah', status: 'failed', startedAt: '2026-12-22T01:00:10.000Z', duration: 6000, videoPath: VIDEO, ...batch, ...opts });
  const c = await uploadRecording({ projectName, title: 'cart.spec.ts › Tambah barang', status: 'passed', startedAt: '2026-12-22T01:00:20.000Z', duration: 5000, videoPath: VIDEO, ...batch, ...opts });
  return { a, b, c, label: batch.batchLabel };
}

test('playlist batch: dibuka dari tab Batch, pindah baris, putar otomatis, Ulangi, Hanya gagal', async ({ page }) => {
  const suffix = Date.now().toString(36);
  const projectName = `Folder playlist ${suffix}`;

  const { a, b, c, label, solo } = await test.step('Unggah batch 3 rekaman (berhasil, gagal, berhasil) + 1 rekaman tanpa batch', async () => {
    const batch = await uploadBatch(projectName, suffix);
    const solo = await uploadRecording({ projectName, title: 'lama.spec.ts › Tanpa batch', status: 'passed', startedAt: '2026-12-23T01:00:00.000Z', videoPath: VIDEO });
    return { ...batch, solo };
  });

  await test.step('Login, buka tab Batch, lalu skenario pertama', async () => {
    await login(page);
    await page.goto(`/folders/${a.projectId}`);
    await page.getByRole('tab', { name: 'Batch', exact: true }).click();
    await page.getByRole('button', { name: `Buka batch ${label}` }).click();
    await page.getByRole('list', { name: `Skenario ${label}` }).getByRole('button').first().click();
    await expect(page).toHaveURL(new RegExp(`/recordings/${a.projectId}/${a.runId}\\?daftar=batch$`));
    await expect(heading(page, 'Login berhasil')).toBeVisible();
  });

  const rows = batchList(page).getByRole('link');

  await test.step('Panel playlist: judul batch, posisi 1 / 3, ringkasan, 3 baris, baris pertama sedang diputar', async () => {
    await expect(panel(page)).toBeVisible();
    await expect(page.getByTestId('playlist-title')).toHaveText(label);
    await expect(position(page)).toHaveText('1 / 3');
    await expect(page.getByTestId('playlist-summary')).toHaveText('Berhasil 2 · Gagal 1');
    await expect(rows).toHaveCount(3);
    await expect(rows.nth(0)).toHaveAttribute('aria-current', 'true');
    await expect(rows.nth(0)).toContainText('Login berhasil');
    await expect(rows.nth(0)).toContainText('login.spec.ts');
    await expect(rows.nth(1)).toContainText('Gagal');
    await expect(rows.nth(1)).toContainText('0:06');
    await expect(page.getByRole('switch', { name: 'Putar otomatis' })).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByTestId('playlist-next')).toHaveText('Berikutnya: Password salah');
    // Panel berada tepat di atas kartu Inspektur.
    const pBox = (await panel(page).boundingBox())!;
    const iBox = (await page.getByRole('complementary', { name: 'Inspektur' }).boundingBox())!;
    expect(pBox.y + pBox.height).toBeLessThanOrEqual(iBox.y);
    expect(Math.abs(pBox.x - iBox.x)).toBeLessThan(2);
  });

  if (SHOTS) {
    await test.step('Screenshot 1280', async () => {
      await page.waitForTimeout(800);
      await page.screenshot({ path: `${SHOTS}/playlist-1280.png` });
    });
  }

  await test.step('Klik baris 2 → URL dan judul berganti, parameter daftar tetap', async () => {
    await rows.nth(1).click();
    await expect(page).toHaveURL(new RegExp(`/recordings/${b.projectId}/${b.runId}\\?daftar=batch$`));
    await expect(heading(page, 'Password salah')).toBeVisible();
    await expect(position(page)).toHaveText('2 / 3');
    await expect(rows.nth(1)).toHaveAttribute('aria-current', 'true');
  });

  await test.step('Muat ulang halaman → daftar tetap tampil', async () => {
    await page.reload();
    await expect(heading(page, 'Password salah')).toBeVisible();
    await expect(position(page)).toHaveText('2 / 3');
  });

  await test.step('Video selesai → putar otomatis membuka rekaman berikutnya dan mulai memutar', async () => {
    await expect(page.locator('.rp-video video')).toHaveJSProperty('readyState', 4, { timeout: 15_000 }).catch(() => {});
    await endVideo(page);
    await expect(page).toHaveURL(new RegExp(`/recordings/${c.projectId}/${c.runId}\\?daftar=batch$`));
    await expect(heading(page, 'Tambah barang')).toBeVisible();
    await expect(position(page)).toHaveText('3 / 3');
    await expect.poll(() => page.locator('.rp-video video').evaluate((v: HTMLVideoElement) => !v.paused || v.ended), { timeout: 10_000 }).toBe(true);
  });

  await test.step('Rekaman terakhir tanpa Ulangi → tidak ada berikutnya; video selesai tidak berpindah', async () => {
    await page.locator('.rp-video video').evaluate((v: HTMLVideoElement) => v.pause());
    await expect(page.getByTestId('playlist-next')).toHaveCount(0);
    await endVideo(page);
    await page.waitForTimeout(300);
    await expect(page).toHaveURL(new RegExp(`/recordings/${c.projectId}/${c.runId}\\?daftar=batch$`));
  });

  await test.step('Ulangi aktif → dari terakhir kembali ke pertama', async () => {
    const loop = page.getByRole('button', { name: 'Ulangi' });
    await loop.click();
    await expect(loop).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('playlist-next')).toHaveText('Berikutnya: Login berhasil');
    await endVideo(page);
    await expect(page).toHaveURL(new RegExp(`/recordings/${a.projectId}/${a.runId}\\?daftar=batch$`));
    await expect(position(page)).toHaveText('1 / 3');
    await page.getByRole('button', { name: 'Ulangi' }).click();
    await expect(page.getByRole('button', { name: 'Ulangi' })).toHaveAttribute('aria-pressed', 'false');
  });

  await test.step('Hanya gagal → hanya baris gagal (dan yang sedang diputar); berikutnya = yang gagal', async () => {
    await page.locator('.rp-video video').evaluate((v: HTMLVideoElement) => v.pause());
    const chip = page.getByRole('button', { name: 'Hanya gagal' });
    await chip.click();
    await expect(chip).toHaveAttribute('aria-pressed', 'true');
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(1)).toContainText('Password salah');
    await expect(position(page)).toHaveText('1 / 3');
    await endVideo(page);
    await expect(page).toHaveURL(new RegExp(`/recordings/${b.projectId}/${b.runId}\\?daftar=batch$`));
    await expect(page.getByTestId('playlist-next')).toHaveCount(0);
    await page.locator('.rp-video video').evaluate((v: HTMLVideoElement) => v.pause());
    await page.getByRole('button', { name: 'Hanya gagal' }).click();
    await expect(rows).toHaveCount(3);
  });

  await test.step('Putar otomatis mati → video selesai tidak berpindah', async () => {
    const sw = page.getByRole('switch', { name: 'Putar otomatis' });
    await sw.click();
    await expect(sw).toHaveAttribute('aria-checked', 'false');
    await endVideo(page);
    await page.waitForTimeout(300);
    await expect(page).toHaveURL(new RegExp(`/recordings/${b.projectId}/${b.runId}\\?daftar=batch$`));
    await sw.click();
    await expect(sw).toHaveAttribute('aria-checked', 'true');
  });

  await test.step('Tutup/buka daftar', async () => {
    const toggle = panel(page).locator('.pl-toggle');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(batchList(page)).toBeHidden();
    await toggle.click();
    await expect(batchList(page)).toBeVisible();
  });

  await test.step('Dibuka dari tab Rekaman → tanpa daftar', async () => {
    await page.goto(`/folders/${a.projectId}`);
    await page.getByRole('tab', { name: 'Rekaman', exact: true }).click();
    await page.getByRole('button', { name: 'Buka rekaman login.spec.ts › Login berhasil' }).click();
    await expect(page).toHaveURL(new RegExp(`/recordings/${a.projectId}/${a.runId}$`));
    await expect(heading(page, 'Login berhasil')).toBeVisible();
    await expect(page.getByRole('complementary', { name: 'Inspektur' })).toBeVisible();
    await expect(panel(page)).toHaveCount(0);
  });

  await test.step('Rekaman tanpa batch, walau dengan ?daftar=batch → tanpa daftar', async () => {
    await page.goto(`/recordings/${solo.projectId}/${solo.runId}?daftar=batch`);
    await expect(heading(page, 'Tanpa batch')).toBeVisible();
    await expect(page.getByRole('complementary', { name: 'Inspektur' })).toBeVisible();
    await expect(panel(page)).toHaveCount(0);
  });

  if (SHOTS) {
    await test.step('Screenshot 390 (tertutup lalu dibuka)', async () => {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(`/recordings/${b.projectId}/${b.runId}?daftar=batch`);
      await expect(position(page)).toHaveText('2 / 3');
      await page.waitForTimeout(500);
      await page.screenshot({ path: `${SHOTS}/playlist-390-collapsed.png`, fullPage: true });
      await panel(page).locator('.pl-toggle').click();
      await page.waitForTimeout(800);
      await panel(page).scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${SHOTS}/playlist-390.png` });
    });
  }
});

test('playlist skema: dibuka dari tab Skema, skenario belum dijalankan dinonaktifkan dan dilewati', async ({ page }) => {
  const suffix = Date.now().toString(36);
  const projectName = `Skema playlist ${suffix}`;
  const projectPath = `/e2e/${projectName}`;
  const A = 'skema.spec.ts › A masuk gagal';
  const B = 'skema.spec.ts › B belum jalan';
  const C = 'skema.spec.ts › C keluar';

  const { a, c } = await test.step('Import katalog 3 skenario, unggah rekaman A (gagal) dan C (berhasil); B belum dijalankan', async () => {
    const keyRes = await (await adminApi()).post('/api/auth/keys', { data: { name: `pl-${suffix}`, scopes: ['read', 'write'] } });
    const apiKey = (await keyRes.json()).key as string;
    const ctx = await request.newContext({ baseURL: BASE_URL, extraHTTPHeaders: { Authorization: `Bearer ${apiKey}` } });
    const scenario = (title: string) => ({ title, file: 'skema.spec.ts', line: 3, langkah: [], tags: [] });
    const res = await ctx.post('/api/replay/scenarios/import', { data: { projectName, projectPath, scenarios: [scenario(A), scenario(B), scenario(C)] } });
    expect(res.ok(), await res.text()).toBeTruthy();
    await ctx.dispose();
    const a = await uploadRecording({ projectName, projectPath, title: A, status: 'failed', startedAt: '2026-12-22T01:00:00.000Z', duration: 4000, videoPath: VIDEO });
    const c = await uploadRecording({ projectName, projectPath, title: C, status: 'passed', startedAt: '2026-12-22T01:01:00.000Z', duration: 3000, videoPath: VIDEO });
    return { a, c };
  });

  await test.step('Login, tab Skema → Buka replay skenario A', async () => {
    await login(page);
    await page.goto(`/folders/${a.projectId}`);
    await page.getByRole('tab', { name: 'Skema' }).click();
    const report = page.getByRole('region', { name: 'Skema pengujian' });
    await report.locator('tbody tr.report-row').filter({ hasText: 'A masuk gagal' }).getByRole('button', { name: 'Buka replay' }).click();
    await expect(page).toHaveURL(new RegExp(`/recordings/${a.projectId}/${a.runId}\\?daftar=skema$`));
    await expect(heading(page, 'A masuk gagal')).toBeVisible();
  });

  await test.step('Daftar skenario: urutan Skema, posisi 1 / 3, B nonaktif', async () => {
    await expect(page.getByTestId('playlist-title')).toHaveText(`Skema · ${projectName}`);
    await expect(position(page)).toHaveText('1 / 3');
    await expect(page.getByTestId('playlist-summary')).toHaveText('Berhasil 1 · Gagal 1 · Belum dijalankan 1');
    const items = skemaList(page).getByRole('listitem');
    await expect(items).toHaveCount(3);
    await expect(items.nth(0)).toContainText('A masuk gagal');
    await expect(items.nth(1)).toContainText('B belum jalan');
    await expect(items.nth(1)).toContainText('Belum dijalankan');
    await expect(items.nth(1).getByRole('link')).toHaveCount(0);
    await expect(items.nth(1).locator('[aria-disabled="true"]')).toBeVisible();
    await expect(items.nth(2)).toContainText('C keluar');
    await expect(skemaList(page).getByRole('link')).toHaveCount(2);
    await expect(page.getByTestId('playlist-next')).toHaveText('Berikutnya: C keluar');
    await expect(batchList(page)).toHaveCount(0);
  });

  if (SHOTS) {
    await test.step('Screenshot daftar skenario 1280', async () => {
      await page.waitForTimeout(800);
      await page.screenshot({ path: `${SHOTS}/playlist-skema-1280.png` });
    });
  }

  await test.step('Video selesai → melewati B, membuka C', async () => {
    await endVideo(page);
    await expect(page).toHaveURL(new RegExp(`/recordings/${c.projectId}/${c.runId}\\?daftar=skema$`));
    await expect(heading(page, 'C keluar')).toBeVisible();
    await expect(position(page)).toHaveText('3 / 3');
  });
});

test('playlist akses: penerima share folder melihat daftar, penerima share rekaman tidak', async ({ page }) => {
  const suffix = Date.now().toString(36);
  const projectName = `Akses playlist ${suffix}`;
  const folderUser = { email: `pl-folder-${suffix}@e2e.test`, password: 'e2e-Folder-pass-123' };
  const recUser = { email: `pl-rec-${suffix}@e2e.test`, password: 'e2e-Rekaman-pass-123' };

  const { a, b } = await test.step('Unggah batch, buat 2 user, bagikan folder ke satu dan 2 rekaman batch ke yang lain', async () => {
    const batch = await uploadBatch(projectName, suffix);
    const admin = await apiSession();
    for (const u of [folderUser, recUser]) {
      const res = await admin.post('/api/admin/users', { data: u });
      expect(res.ok(), await res.text()).toBeTruthy();
    }
    const share = async (data: Record<string, string>) => {
      const res = await admin.post('/api/replay/shares', { data });
      expect(res.ok(), await res.text()).toBeTruthy();
    };
    await share({ projectId: batch.a.projectId, email: folderUser.email });
    await share({ projectId: batch.a.projectId, runId: batch.a.runId, email: recUser.email });
    await share({ projectId: batch.b.projectId, runId: batch.b.runId, email: recUser.email });
    await admin.dispose();
    return batch;
  });

  await test.step('Penerima share folder: dibuka dengan ?daftar=batch → playlist 3 rekaman', async () => {
    await login(page, folderUser.email, folderUser.password);
    await page.goto(`/recordings/${a.projectId}/${a.runId}?daftar=batch`);
    await expect(heading(page, 'Login berhasil')).toBeVisible();
    await expect(position(page)).toHaveText('1 / 3');
    await expect(batchList(page).getByRole('link')).toHaveCount(3);
  });

  await test.step('Penerima share rekaman (2 rekaman batch yang sama): ?daftar=batch tetap tanpa daftar', async () => {
    await page.context().clearCookies();
    await login(page, recUser.email, recUser.password);
    for (const run of [a, b]) {
      await page.goto(`/recordings/${run.projectId}/${run.runId}?daftar=batch`);
      await expect(page.getByRole('complementary', { name: 'Inspektur' })).toBeVisible();
      await expect(panel(page)).toHaveCount(0);
    }
    const projects = (await (await page.request.get('/api/replay/projects')).json()) as { id: string; recordingsOnly?: boolean; runs: { id: string }[] }[];
    const folder = projects.find(p => p.id === a.projectId)!;
    expect(folder.recordingsOnly).toBe(true);
    expect(folder.runs.map(r => r.id).sort()).toEqual([a.runId, b.runId].sort());
  });
});

test('playlist publik: link publik folder menampilkan daftar dari tab Batch, link publik rekaman tidak', async ({ page }) => {
  const suffix = Date.now().toString(36);
  const projectName = `Publik playlist ${suffix}`;

  const { a, b, label, folderLink, runLink } = await test.step('Unggah batch, buat link publik folder dan link publik satu rekaman', async () => {
    const batch = await uploadBatch(projectName, suffix);
    const admin = await adminApi();
    const f = await admin.post('/api/replay/projects/action', { data: { action: 'share-public', projectId: batch.a.projectId, expiresIn: '1d' } });
    expect(f.ok(), await f.text()).toBeTruthy();
    const r = await admin.post('/api/replay/recordings/action', { data: { action: 'share-public', projectId: batch.a.projectId, runId: batch.a.runId, expiresIn: '1d' } });
    expect(r.ok(), await r.text()).toBeTruthy();
    return { ...batch, folderLink: (await f.json()).link as string, runLink: (await r.json()).link as string };
  });

  await test.step('Link publik folder → tab Batch → skenario pertama → playlist', async () => {
    await page.goto(folderLink);
    await page.getByRole('tab', { name: /^Batch/ }).click();
    await page.getByRole('button', { name: `Buka batch ${label}` }).click();
    await page.getByRole('list', { name: `Skenario ${label}` }).getByRole('button').first().click();
    await expect(page).toHaveURL(new RegExp(`/r/${a.runId}\\?daftar=batch$`));
    await expect(position(page)).toHaveText('1 / 3');
    await expect(batchList(page).getByRole('link')).toHaveCount(3);
  });

  await test.step('Klik baris 2 dan putar otomatis di viewer publik', async () => {
    await batchList(page).getByRole('link').nth(1).click();
    await expect(page).toHaveURL(new RegExp(`/r/${b.runId}\\?daftar=batch$`));
    await expect(position(page)).toHaveText('2 / 3');
    await endVideo(page);
    await expect(position(page)).toHaveText('3 / 3');
  });

  await test.step('Link publik folder → tab Rekaman → tanpa daftar', async () => {
    await page.goto(folderLink);
    await page.getByRole('tab', { name: /^Rekaman/ }).click();
    await page.getByRole('button', { name: 'Buka rekaman login.spec.ts › Login berhasil' }).click();
    await expect(page).toHaveURL(new RegExp(`/r/${a.runId}$`));
    await expect(page.getByRole('complementary', { name: 'Inspektur' })).toBeVisible();
    await expect(panel(page)).toHaveCount(0);
  });

  await test.step('Link publik satu rekaman (+?daftar=batch) → tanpa daftar', async () => {
    await page.goto(`${runLink}?daftar=batch`);
    await expect(page.getByRole('complementary', { name: 'Inspektur' })).toBeVisible();
    await expect(panel(page)).toHaveCount(0);
  });
});

test('tab Batch: tombol Putar semua membuka rekaman pertama, memutarnya, lalu lanjut ke rekaman berikutnya', async ({ page }) => {
  const suffix = Date.now().toString(36);
  const projectName = `Folder putar semua ${suffix}`;
  const { a, b, label } = await test.step('Unggah batch 3 rekaman', () => uploadBatch(projectName, suffix));

  await test.step('Login lalu matikan Putar otomatis dan nyalakan Hanya gagal di playlist', async () => {
    await login(page);
    await page.goto(`/recordings/${a.projectId}/${a.runId}?daftar=batch`);
    const sw = page.getByRole('switch', { name: 'Putar otomatis' });
    await sw.click();
    await expect(sw).toHaveAttribute('aria-checked', 'false');
    await page.getByRole('button', { name: 'Hanya gagal' }).click();
  });

  await test.step('Buka folder → tab Batch → klik Putar semua', async () => {
    await page.goto(`/folders/${a.projectId}`);
    await page.getByRole('tab', { name: 'Batch', exact: true }).click();
    await page.getByRole('button', { name: `Putar semua rekaman ${label}` }).click();
  });

  await test.step('Rekaman pertama batch terbuka dengan playlist, Putar otomatis aktif lagi, semua baris tampil', async () => {
    await expect(page).toHaveURL(new RegExp(`/recordings/${a.projectId}/${a.runId}\\?daftar=batch$`));
    await expect(heading(page, 'Login berhasil')).toBeVisible();
    await expect(position(page)).toHaveText('1 / 3');
    await expect(batchList(page).getByRole('link')).toHaveCount(3);
    await expect(page.getByRole('switch', { name: 'Putar otomatis' })).toHaveAttribute('aria-checked', 'true');
  });

  await test.step('Video mulai diputar', async () => {
    await expect.poll(() => page.locator('.rp-video video').evaluate((v: HTMLVideoElement) => !v.paused), { timeout: 10_000 }).toBe(true);
  });

  await test.step('Video selesai → lanjut ke rekaman 2', async () => {
    await endVideo(page);
    await expect(page).toHaveURL(new RegExp(`/recordings/${b.projectId}/${b.runId}\\?daftar=batch$`));
    await expect(position(page)).toHaveText('2 / 3');
  });
});
