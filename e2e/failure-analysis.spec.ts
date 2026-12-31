import type { Page } from '@playwright/test';
import { ADMIN, BASE_URL, adminApi, createApiKey, expect, login, test, uploadRecording } from './fixtures.ts';

const at = (s: number) => new Date(Date.UTC(2026, 11, 30, 8, 0, 0) + s * 1000).toISOString();

/** Panggil tool lewat endpoint /mcp asli dengan API key, seperti agent pengguna. */
async function mcp(key: string, name: string, args: Record<string, unknown>) {
  const res = await fetch(`${BASE_URL}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  });
  const { result } = (await res.json()) as { result: { isError?: boolean; content: { text: string }[] } };
  if (result.isError) throw new Error(result.content[0].text);
  return JSON.parse(result.content[0].text);
}

// Sengaja tidak urut waktu: nomor event = posisi di sini, pemutar menampilkannya urut waktu.
const events = [
  { langkah: 'Kirim pembayaran', waktu: at(1.6) },
  { langkah: 'Buka halaman', waktu: at(0) },
  { langkah: 'Isi formulir', waktu: at(0.8) },
  ...Array.from({ length: 30 }, (_, i) => ({ metode: 'GET', url: `https://app.test/api/barang/${i}`, status: 200, waktu: at(0.1 + i / 100) })),
  { type: 'console', level: 'error', message: 'Uncaught Error: <img src=x onerror=alert(1)>', waktu: at(1.9) },
  { metode: 'POST', url: 'https://app.test/api/bayar', status: 500, waktu: at(1.8) },
];

const guide = {
  steps: [{ n: 1, text: 'Klik Kirim', action: 'click', waktu: at(1.6), url: null, pageTitle: null, image: null, viewport: null, box: null, point: null }],
  images: {},
};
const upload = (projectName: string, title: string, status: 'passed' | 'failed' = 'failed') =>
  uploadRecording({ projectName, title, status, startedAt: at(0), events, videoPath: 'public/assets/demo.webm', guide });
const videoTime = (page: Page) => page.locator('video').evaluate((v: HTMLVideoElement) => v.currentTime);

test('dugaan AI: agent menyimpan analisis lewat MCP, bukti melompat ke pemutar, pemilik menghapusnya', async ({ page }) => {
  const project = `Analisis ${Date.now().toString(36)}`;
  const run = await upload(project, 'bayar.spec.ts › Bayar dengan VA');
  const ids = { projectId: run.projectId, runId: run.runId };
  const key = await createApiKey({ scopes: ['read', 'write'] });

  await test.step('Agent membaca ringkasan lalu menyimpan dugaan', async () => {
    const summary = await mcp(key, 'get_failure_summary', ids);
    const step = summary.steps.find((s: { langkah: string }) => s.langkah === 'Kirim pembayaran');
    expect([step.index, step.event]).toEqual([2, 0]);
    await mcp(key, 'save_failure_analysis', {
      ...ids,
      cause: 'Server pembayaran membalas 500 <b>saat</b> tombol Kirim ditekan.',
      evidence: [
        { event: step.event, note: 'Tes berhenti setelah langkah ini.' },
        { event: summary.failedRequests[0].event, note: 'Request bayar gagal.' },
        { event: summary.consoleErrors[0].event, note: 'Error muncul sesudahnya.' },
      ],
      suggestion: 'Periksa log layanan pembayaran.',
      agent: 'Agent Uji',
    });
  });

  await login(page);
  await page.goto(run.url);
  const panel = page.getByRole('region', { name: 'Dugaan penyebab dari AI' });

  await test.step('Halaman rekaman menampilkan dugaan sebagai teks biasa, video tetap di layar pertama', async () => {
    await expect(panel).toContainText('Dugaan AI, bisa keliru');
    await expect(panel).toContainText('membalas 500 <b>saat</b> tombol');
    await expect(panel).toContainText('Periksa log layanan pembayaran.');
    await expect(panel).toContainText('Ditulis Agent Uji');
    await expect(panel.locator('b, img')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Salin prompt analisis' })).toHaveCount(0);
    const box = (await page.locator('.rp-video video').boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual(720);
  });

  await test.step('Bukti langkah: video ke momen langkah itu', async () => {
    await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThan(0);
    await panel.getByRole('button', { name: /Langkah 3.*Kirim pembayaran/ }).click();
    await expect(page.locator('.rp-step[aria-current="step"]')).toContainText('Kirim pembayaran');
    await expect.poll(() => videoTime(page)).toBeCloseTo(1.6, 1);
  });

  await test.step('Bukti request dan log: tab, saringan, dan baris yang benar', async () => {
    await page.getByRole('searchbox', { name: 'Cari aktivitas' }).fill('barang');
    await panel.getByRole('button', { name: /POST 500/ }).click();
    const row = page.locator('.rp-log[aria-current="true"]');
    await expect(row).toContainText('/api/bayar');
    await expect(row).toBeInViewport();
    await expect.poll(() => videoTime(page)).toBeCloseTo(1.8, 1);
    await panel.getByRole('button', { name: /Console error/ }).click();
    await expect(page.getByRole('tab', { name: /Console/ })).toHaveAttribute('aria-selected', 'true');
    await expect(row).toContainText('Uncaught Error: <img');
  });

  await test.step('Dari tampilan Panduan: dugaan ringkas, bukti kembali ke Video', async () => {
    await page.getByRole('radio', { name: /Panduan/ }).click();
    const toggle = panel.getByRole('button', { name: /Dugaan AI/ });
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await toggle.click();
    await panel.getByRole('button', { name: /POST 500/ }).click();
    await expect(page.getByRole('radio', { name: 'Video' })).toBeChecked();
    await expect(page.locator('.rp-log[aria-current="true"]')).toContainText('/api/bayar');
    await expect(page.locator('.rp-log[aria-current="true"]')).toBeInViewport();
  });

  await test.step('Ponsel: ringkas di bawah video, tidak melebar', async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    const toggle = panel.getByRole('button', { name: /Dugaan AI/ });
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(toggle).toContainText('Server pembayaran');
    // The header buttons must not cut the recording's title.
    expect(await page.locator('.rp-page .page-title').evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight + 1)).toBe(true);
    await page.screenshot({ path: process.env.SHOT_TITLE || test.info().outputPath('ponsel.png') });
    expect((await panel.boundingBox())!.y).toBeGreaterThan((await page.locator('.rp-video').boundingBox())!.y);
    await toggle.click();
    await panel.getByRole('button', { name: /POST 500/ }).click();
    await expect(page.locator('.rp-log[aria-current="true"]')).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await page.setViewportSize({ width: 1280, height: 720 });
  });

  await test.step('Tautan publik tidak menampilkannya', async () => {
    const api = await adminApi();
    const share = await (await api.post('/api/replay/recordings/action', { data: { action: 'share-public', ...ids } })).json();
    const token = String(share.link).split('/s/')[1];
    const body = await (await fetch(`${BASE_URL}/api/shared/${token}`)).text();
    expect(body).toContain('Kirim pembayaran');
    expect(body).not.toContain('Server pembayaran');
  });

  await test.step('Pemilik menghapus analisis, tombol prompt muncul', async () => {
    await page.reload();
    await panel.getByRole('button', { name: 'Hapus analisis' }).click();
    await panel.getByRole('button', { name: 'Hapus', exact: true }).click();
    await expect(panel).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Salin prompt analisis' })).toBeVisible();
    await page.reload();
    await expect(page.getByRole('button', { name: 'Salin prompt analisis' })).toBeVisible();
    await expect(panel).toHaveCount(0);
  });
});

test('dugaan AI: tombol salin prompt hanya untuk rekaman gagal milik sendiri; penerima bagikan hanya membaca', async ({ page, context, browser }) => {
  const project = `Prompt ${Date.now().toString(36)}`;
  const run = await upload(project, 'bayar.spec.ts › Gagal di CI');
  const passed = await upload(project, 'bayar.spec.ts › Berhasil', 'passed');
  const button = page.getByRole('button', { name: 'Salin prompt analisis' });

  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE_URL });
  await login(page, ADMIN.email, ADMIN.password);
  await page.goto(run.url);
  await button.click();
  await expect(page.getByText('Prompt disalin.')).toBeVisible();
  const prompt = await page.evaluate(() => navigator.clipboard.readText());
  for (const part of [run.projectId, run.runId, 'get_failure_summary', 'save_failure_analysis']) expect(prompt).toContain(part);

  await page.goto(passed.url);
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Berhasil');
  await expect(button).toHaveCount(0);

  const guest = { email: `tamu-${Date.now().toString(36)}@e2e.test`, password: 'tamu-Pass-12345' };
  const api = await adminApi();
  const made = await api.post('/api/admin/users', { data: guest });
  expect(made.ok(), await made.text()).toBe(true);
  const shared = await api.post('/api/replay/shares', { data: { projectId: run.projectId, runId: run.runId, email: guest.email } });
  expect(shared.ok(), await shared.text()).toBe(true);
  const guestPage = await (await browser.newContext({ baseURL: BASE_URL })).newPage();
  await login(guestPage, guest.email, guest.password);
  await guestPage.goto(run.url);
  await expect(guestPage.locator('.rp-steps')).toContainText('Kirim pembayaran');
  await expect(guestPage.getByRole('button', { name: 'Salin prompt analisis' })).toHaveCount(0);

  const key = await createApiKey({ scopes: ['read', 'write'] });
  await mcp(key, 'save_failure_analysis', { projectId: run.projectId, runId: run.runId, cause: 'Dugaan untuk tamu' });
  await guestPage.reload();
  const panel = guestPage.getByRole('region', { name: 'Dugaan penyebab dari AI' });
  await expect(panel).toContainText('Dugaan untuk tamu');
  await expect(panel.getByRole('button', { name: 'Hapus analisis' })).toHaveCount(0);
  await guestPage.context().close();
});
