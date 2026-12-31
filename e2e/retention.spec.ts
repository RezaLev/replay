import pg from 'pg';
import { createPostgresD1Adapter } from '../server/postgres.ts';
import { createS3R2Bucket } from '../server/s3.ts';
import { sweepRetention } from '../workers/lib/retention.ts';
import { expect, login, test, uploadRecording } from './fixtures.ts';

// Tangkapan layar untuk cek tampilan hanya ditulis bila RETENTION_SHOTS_DIR diisi.
const SHOTS = process.env.RETENTION_SHOTS_DIR;
const DAY = 86_400_000;

test('hapus otomatis: atur batas, lihat jumlah dan konfirmasi, lalu tanggal hapus permanen di Tempat sampah', async ({ page }) => {
  const id = Date.now().toString(36);
  const projectName = `Retensi ${id}`;
  const title = (n: number) => `retensi.spec.ts › Tes ${id}-${n}`;
  const runs: { projectId: string; runId: string }[] = [];
  await test.step('Unggah tiga rekaman', async () => {
    for (const n of [1, 2, 3]) runs.push(await uploadRecording({ projectName, title: title(n) }));
  });
  const folder = runs[0].projectId;

  // Umur rekaman tidak bisa diatur lewat API, jadi dimundurkan di database. Sapuannya dijalankan di sini dengan database
  // dan MinIO yang sama seperti server, supaya tes tidak menunggu interval server.
  const admin = process.env.E2E_PG_ADMIN_URL || 'postgres://postgres@127.0.0.1:5432/postgres';
  const pool = new pg.Pool({ connectionString: Object.assign(new URL(admin), { pathname: `/${process.env.E2E_DB || 'replay_e2e'}` }).href });
  const env = {
    DB: createPostgresD1Adapter(pool),
    BUCKET: createS3R2Bucket({
      endpoint: 'http://127.0.0.1:9100', region: 'us-east-1', bucketName: process.env.E2E_BUCKET || 'replay-e2e',
      accessKeyId: 'replaye2e', secretAccessKey: 'replaye2e-secret', forcePathStyle: true,
    }),
  };
  const age = (n: number, days: number) =>
    pool.query('UPDATE runs SET created_at = $1 WHERE id = $2', [new Date(Date.now() - days * DAY).toISOString(), runs[n - 1].runId]);

  const dialog = page.getByRole('dialog', { name: 'Hapus otomatis' });
  const card = (n: number) => page.locator('.lib-card, .lib-row').filter({ hasText: `Tes ${id}-${n}` });
  // Menu ⋯ folder baru tampil saat disorot, dan sidebar bisa render ulang: ulangi sampai dialog terbuka.
  const openDialog = () => expect(async () => {
    await page.getByRole('button', { name: projectName, exact: true }).hover();
    await page.getByRole('button', { name: `Kelola folder ${projectName}` }).click({ timeout: 2000 });
    await expect(page.getByRole('menuitem', { name: 'Hapus otomatis' })).toBeVisible({ timeout: 2000 });
    if (SHOTS) {
      await page.waitForTimeout(300); // animasi menu selesai
      await page.screenshot({ path: `${SHOTS}/retention-menu.png` });
    }
    await page.getByRole('menuitem', { name: 'Hapus otomatis' }).click({ timeout: 2000 });
    await expect(dialog).toBeVisible({ timeout: 1000 });
  }).toPass();
  const shots = async (name: string) => {
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 800 });
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, `lebar halaman ${name} ${width}px`).toBeLessThanOrEqual(0);
      if (!SHOTS) continue;
      await page.waitForTimeout(500); // laci sidebar selesai bergeser
      await page.screenshot({ path: `${SHOTS}/retention-${name}-${width}.png`, fullPage: true });
    }
    await page.setViewportSize({ width: 1280, height: 800 });
  };

  try {
    await age(1, 100);
    await age(2, 45);
    await login(page);
    await page.goto(`/folders/${folder}`);

    await test.step('Nyalakan 30 hari: jumlah rekaman ditampilkan dulu, belum disimpan sebelum dikonfirmasi', async () => {
      await openDialog();
      await expect(dialog.getByRole('button', { name: 'Simpan' })).toBeDisabled();
      await expect(dialog).toContainText('Rekaman di Arsip tidak ikut');
      await dialog.getByLabel('Pindahkan ke Tempat sampah setelah').selectOption('30');
      await shots('dialog');
      await dialog.getByRole('button', { name: 'Simpan' }).click();
      await expect(dialog.getByRole('alert')).toContainText('2 rekaman sudah berumur 30 hari atau lebih');
      await shots('confirm');
      await dialog.getByRole('button', { name: 'Kembali' }).click();
      await dialog.getByRole('button', { name: 'Batal' }).click();
      await expect(dialog).toHaveCount(0);
      expect((await pool.query('SELECT 1 FROM project_retention WHERE project_id = $1', [folder])).rowCount).toBe(0);
    });

    await test.step('Konfirmasi menyimpan batasnya', async () => {
      await openDialog();
      await dialog.getByLabel('Pindahkan ke Tempat sampah setelah').selectOption('30');
      await dialog.getByRole('button', { name: 'Simpan' }).click();
      await dialog.getByRole('button', { name: 'Ya, aktifkan' }).click();
      await expect(page.getByText('Hapus otomatis aktif: 30 hari.')).toBeVisible();
      await expect(page.getByText('Hapus otomatis 30 hari', { exact: false }).first()).toBeVisible();
    });

    await test.step('Tempat sampah menampilkan tanggal hapus permanen tiap rekaman', async () => {
      await sweepRetention(env);
      await page.goto('/trash');
      await expect(page.getByText('Rekaman di sini dihapus permanen setelah 30 hari.')).toBeVisible();
      await expect(card(3)).toHaveCount(0);
      for (const n of [1, 2]) await expect(card(n)).toContainText(/Dihapus permanen \d{1,2} [A-Z][a-z]{2}/);
      // Hampir habis: hitung mundur.
      await pool.query("INSERT INTO app_settings (key, value, updated_at) VALUES ('trash_purge_start', $1, $1) ON CONFLICT (key) DO UPDATE SET value = excluded.value", [new Date(Date.now() - 60 * DAY).toISOString()]);
      await pool.query('UPDATE runs SET deleted_at = $1 WHERE id = $2', [new Date(Date.now() - 27.5 * DAY).toISOString(), runs[0].runId]);
      await page.reload();
      await expect(card(1)).toContainText('Dihapus permanen 3 hari lagi');
      await shots('trash-cards');
      await page.getByRole('button', { name: /^Tampilan:/ }).click();
      await expect(card(1)).toContainText('Dihapus permanen 3 hari lagi');
      await shots('trash-list');
      await page.getByRole('button', { name: /^Tampilan:/ }).click();
    });

    await test.step('Rekaman yang dipulihkan tidak kembali ke Tempat sampah pada sapuan berikutnya', async () => {
      await card(2).getByRole('button', { name: 'Pulihkan' }).click();
      await expect(card(2)).toHaveCount(0);
      await sweepRetention(env);
      await page.reload();
      await expect(card(1)).toBeVisible();
      await expect(card(2)).toHaveCount(0);
    });

    await test.step('Setelah 30 hari, rekaman dan filenya hilang', async () => {
      const key = `recordings/${folder}/${runs[0].runId}/run.json`;
      expect(await env.BUCKET.head(key)).not.toBeNull();
      await pool.query('UPDATE runs SET deleted_at = $1 WHERE id = $2', [new Date(Date.now() - 31 * DAY).toISOString(), runs[0].runId]);
      await sweepRetention(env);
      expect(await env.BUCKET.head(key)).toBeNull();
      await page.reload();
      await expect(card(1)).toHaveCount(0);
      await page.goto(`/folders/${folder}`);
      await page.getByRole('tab', { name: 'Rekaman' }).click();
      await expect(card(2)).toBeVisible();
      await expect(card(3)).toBeVisible();
    });

    await test.step('Dialog hapus menyebut 30 hari; Mati langsung tersimpan', async () => {
      await card(3).hover();
      await card(3).getByRole('button', { name: 'Kelola rekaman' }).click();
      await page.getByRole('menuitem', { name: 'Hapus rekaman' }).click();
      await expect(page.getByRole('dialog', { name: 'Hapus rekaman' })).toContainText('masih bisa dipulihkan dari sana selama 30 hari.');
      await page.getByRole('dialog', { name: 'Hapus rekaman' }).getByRole('button', { name: 'Batal' }).click();
      await openDialog();
      await dialog.getByLabel('Pindahkan ke Tempat sampah setelah').selectOption('0');
      await dialog.getByRole('button', { name: 'Simpan' }).click();
      await expect(page.getByText('Hapus otomatis dimatikan.')).toBeVisible();
    });
  } finally {
    await pool.end();
  }
});
