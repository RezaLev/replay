import { readFile } from 'node:fs/promises';
import { expect, request, test, type APIRequestContext, type Locator, type Page } from '@playwright/test';

export { expect, test };

export const BASE_URL = `http://127.0.0.1:${process.env.E2E_PORT || 3100}`;
export const MAILPIT_URL = process.env.E2E_MAILPIT_URL || 'http://127.0.0.1:8025';

/** Admin yang di-seed oleh e2e/global-setup.ts (pengguna pertama → admin). */
export const ADMIN = { email: 'admin@e2e.test', password: 'e2e-Admin-pass-123' } as const;

/** Login lewat halaman /login (UI asli). */
export async function login(page: Page, email: string = ADMIN.email, password: string = ADMIN.password): Promise<void> {
  // Login dibatasi 10/menit per IP; suite penuh bisa melewatinya. Saat ditolak (429), tunggu jendela berikutnya.
  for (let attempt = 0; ; attempt++) {
    await page.goto('/login');
    await page.locator('#auth-email').fill(email);
    await page.locator('#auth-password').fill(password);
    const res = page.waitForResponse((r) => r.url().endsWith('/api/auth/login') && r.request().method() === 'POST');
    await page.locator('#auth-password').press('Enter');
    if ((await res).status() !== 429 || attempt >= 2) break;
    await waitRateWindow();
  }
  await page.waitForURL((url) => !url.pathname.startsWith('/login'));
}

const RATE_WINDOW_MS = 61_000;

/** Tunggu jendela rate limit; perpanjang batas waktu tes supaya jeda ini tidak membuatnya gagal. */
async function waitRateWindow(): Promise<void> {
  try { const info = test.info(); info.setTimeout(info.timeout + RATE_WINDOW_MS); } catch { /* di luar tes */ }
  await new Promise((r) => setTimeout(r, RATE_WINDOW_MS));
}

/** APIRequestContext dengan cookie sesi user (POST /api/auth/login). Panggil dispose() setelah selesai. */
export async function apiSession(email: string = ADMIN.email, password: string = ADMIN.password): Promise<APIRequestContext> {
  const ctx = await request.newContext({ baseURL: BASE_URL });
  let res = await ctx.post('/api/auth/login', { data: { email, password } });
  for (let attempt = 0; res.status() === 429 && attempt < 2; attempt++) {
    await waitRateWindow();
    res = await ctx.post('/api/auth/login', { data: { email, password } });
  }
  if (!res.ok()) throw new Error(`Login API gagal (${res.status()}): ${await res.text()}`);
  return ctx;
}

/** Buat API key (rk_...) untuk user lewat POST /api/auth/keys. */
export async function createApiKey(
  opts: { email?: string; password?: string; name?: string; scopes?: Array<'read' | 'write' | 'share'> } = {},
): Promise<string> {
  const ctx = await apiSession(opts.email, opts.password);
  try {
    const res = await ctx.post('/api/auth/keys', {
      data: { name: opts.name || `e2e-${Date.now()}`, scopes: opts.scopes || ['read', 'write', 'share'] },
    });
    const body = await res.json();
    if (!res.ok() || typeof body.key !== 'string') throw new Error(`Buat API key gagal (${res.status()}): ${JSON.stringify(body)}`);
    return body.key;
  } finally {
    await ctx.dispose();
  }
}

let adminCtx: Promise<APIRequestContext> | null = null;
/**
 * Sesi API admin yang dipakai bersama dalam satu worker, supaya kuota login (10/menit/IP) tidak habis
 * oleh semua spec. Jangan di-dispose.
 */
export function adminApi(): Promise<APIRequestContext> {
  adminCtx ||= apiSession();
  return adminCtx;
}

const adminKeyCache = new Map<string, Promise<string>>();
function cachedKey(email: string, password: string): Promise<string> {
  let p = adminKeyCache.get(email);
  if (!p) {
    p =
      email === ADMIN.email
        ? adminApi().then(async (ctx) => {
            const res = await ctx.post('/api/auth/keys', { data: { name: 'e2e-upload', scopes: ['read', 'write', 'share'] } });
            const body = await res.json();
            if (!res.ok() || typeof body.key !== 'string') throw new Error(`Buat API key gagal (${res.status()}): ${JSON.stringify(body)}`);
            return body.key as string;
          })
        : createApiKey({ email, password, name: 'e2e-upload' });
    adminKeyCache.set(email, p);
  }
  return p;
}

export type ReplayEvent = Record<string, unknown>;

export interface UploadRecordingInput {
  projectName: string;
  /** Default: /e2e/<projectName>. Folder ditentukan oleh (owner, projectPath). */
  projectPath?: string;
  title: string;
  status?: 'passed' | 'failed' | 'skipped' | 'unknown';
  startedAt?: string;
  /** Durasi dalam milidetik (sama seperti collect.py). Default 3000; null = pengunggah tidak mengirim durasi. */
  duration?: number | null;
  /** Default: 3 langkah contoh mulai dari startedAt. */
  events?: ReplayEvent[];
  /** Diteruskan ke upload/init: rekaman dengan batchId sama tampil sebagai satu grup di tab Batch. */
  batchId?: string;
  batchLabel?: string;
  /** Path file .webm/.mp4; tanpa ini rekaman dibuat dengan hasVideo:false. */
  videoPath?: string;
  /**
   * Panduan: steps (lihat shared/guide.ts GuideStep) + isi gambar per nama file. Gambar diminta lewat
   * `guideImages` di upload/init, di-PUT ke `guideUploadUrls[nama]`, lalu commit hanya mengirim steps.
   */
  guide?: { steps: Record<string, unknown>[]; images: Record<string, Uint8Array> };
  /** Skema (tab Skema): langkah/ekspektasi/bukti, dikirim apa adanya di upload/commit seperti collect.py. */
  skema?: { langkah: string[]; ekspektasi: string[]; bukti?: string | null };
  /** Default: API key admin (dibuat sekali per worker). */
  apiKey?: string;
  as?: { email: string; password: string };
}

export interface UploadedRecording {
  projectId: string;
  runId: string;
  url: string;
  /** Dari hasil commit: jumlah langkah/gambar Panduan yang tersimpan. */
  guideSteps: number;
  guideImages: number;
  guideMissingImages?: string[];
}

/** Unggah rekaman lewat alur asli: POST /api/replay/upload/init → PUT video → POST /api/replay/upload/commit. */
export async function uploadRecording(input: UploadRecordingInput): Promise<UploadedRecording> {
  const who = input.as || ADMIN;
  const apiKey = input.apiKey || (await cachedKey(who.email, who.password));
  const startedAt = input.startedAt || new Date().toISOString();
  const t0 = Date.parse(startedAt);
  const events = input.events || [
    { langkah: 'Buka halaman', waktu: new Date(t0).toISOString(), perkiraan: false },
    { langkah: 'Isi formulir', waktu: new Date(t0 + 1500).toISOString(), perkiraan: false },
    { langkah: 'Kirim', waktu: new Date(t0 + 3000).toISOString(), perkiraan: false },
  ];
  const videoExt = input.videoPath?.toLowerCase().endsWith('.mp4') ? 'mp4' : 'webm';
  const video = input.videoPath ? await readFile(input.videoPath) : null;

  const ctx = await request.newContext({ baseURL: BASE_URL, extraHTTPHeaders: { Authorization: `Bearer ${apiKey}` } });
  try {
    const initRes = await ctx.post('/api/replay/upload/init', {
      data: {
        projectName: input.projectName,
        projectPath: input.projectPath || `/e2e/${input.projectName}`,
        title: input.title,
        status: input.status || 'passed',
        startedAt,
        duration: input.duration === undefined ? 3000 : input.duration,
        hasVideo: !!input.videoPath,
        ...(video ? { videoExt, videoBytes: video.byteLength } : {}),
        ...(input.batchId ? { batchId: input.batchId } : {}),
        ...(input.batchLabel ? { batchLabel: input.batchLabel } : {}),
        ...(input.guide
          ? {
              guideImages: Object.keys(input.guide.images),
              guideImageBytes: Object.fromEntries(Object.entries(input.guide.images).map(([n, b]) => [n, b.length])),
            }
          : {}),
      },
    });
    const init = await initRes.json();
    if (!initRes.ok()) throw new Error(`upload/init gagal (${initRes.status()}): ${JSON.stringify(init)}`);

    if (video) {
      // uploadUrl presigned (MinIO) — jangan kirim Authorization ke sana. Content-Type & ukuran ikut ditandatangani.
      const put = await fetch(init.uploadUrl, {
        method: 'PUT',
        headers: { 'Content-Type': init.contentType },
        body: video,
      });
      if (!put.ok) throw new Error(`PUT video gagal (${put.status}): ${await put.text()}`);
    }

    for (const [name, bytes] of Object.entries(input.guide?.images || {})) {
      // guideUploads juga presigned (MinIO): tanpa Authorization, Content-Type persis seperti yang dikembalikan.
      const put = await fetch(init.guideUploads[name].url, {
        method: 'PUT',
        headers: { 'Content-Type': init.guideUploads[name].contentType },
        body: new Uint8Array(bytes),
      });
      if (!put.ok) throw new Error(`PUT gambar panduan ${name} gagal (${put.status}): ${await put.text()}`);
    }

    const commitRes = await ctx.post('/api/replay/upload/commit', {
      data: {
        uploadToken: init.uploadToken,
        events,
        videoStart: input.videoPath ? startedAt : null,
        approximate: false,
        ...(input.guide ? { guide: { v: 1, steps: input.guide.steps } } : {}),
        ...(input.skema ? { skema: input.skema } : {}),
      },
    });
    const commit = await commitRes.json();
    if (!commitRes.ok()) throw new Error(`upload/commit gagal (${commitRes.status()}): ${JSON.stringify(commit)}`);
    return {
      projectId: commit.projectId,
      runId: commit.runId,
      url: commit.url,
      guideSteps: commit.guideSteps,
      guideImages: commit.guideImages,
      guideMissingImages: commit.guideMissingImages,
    };
  } finally {
    await ctx.dispose();
  }
}

/** Picks an option of a UiSelect. `scope` is the page or the dialog it is in. */
export async function pickOption(scope: Page | Locator, label: string, option: string): Promise<void> {
  await scope.getByRole('combobox', { name: label }).click();
  await scope.getByRole('option', { name: option, exact: true }).click();
}

export interface MailpitMessage {
  id: string;
  subject: string;
  to: string[];
  text: string;
  html: string;
}

/** Klien kecil untuk API Mailpit (SMTP :1025, HTTP :8025). */
export const mailpit = {
  /** Tunggu email terbaru ke `addr` (polling sampai `timeout` ms). */
  async latestEmailTo(addr: string, timeout = 10_000): Promise<MailpitMessage> {
    let found: MailpitMessage | null = null;
    await expect
      .poll(
        async () => {
          const res = await fetch(`${MAILPIT_URL}/api/v1/search?limit=1&query=${encodeURIComponent(`to:"${addr}"`)}`);
          if (!res.ok) return false;
          const list = (await res.json()) as { messages?: Array<{ ID: string }> };
          const id = list.messages?.[0]?.ID;
          if (!id) return false;
          const msg = (await (await fetch(`${MAILPIT_URL}/api/v1/message/${id}`)).json()) as {
            ID: string;
            Subject: string;
            To: Array<{ Address: string }>;
            Text: string;
            HTML: string;
          };
          found = { id: msg.ID, subject: msg.Subject, to: msg.To.map((t) => t.Address), text: msg.Text, html: msg.HTML };
          return true;
        },
        { message: `email ke ${addr} tidak masuk ke Mailpit`, timeout },
      )
      .toBe(true);
    return found!;
  },
  /** Link pertama dalam email (opsional difilter dengan substring, mis. '/login?invite='). */
  firstLink(msg: MailpitMessage, contains = ''): string | null {
    const links = (msg.text + '\n' + msg.html).match(/https?:\/\/[^\s"'<>)]+/g) || [];
    return links.map((l) => l.replace(/&amp;/g, '&')).find((l) => l.includes(contains)) || null;
  },
  async clear(): Promise<void> {
    await fetch(`${MAILPIT_URL}/api/v1/messages`, { method: 'DELETE' });
  },
};
