import { request, type APIRequestContext } from '@playwright/test';
import { adminApi, BASE_URL, expect, test } from './fixtures.ts';

// URL PUT presigned (MinIO di stack e2e) menandatangani Content-Type, dan Content-Length bila ukuran dikirim
// saat upload/init. Tipe/ukuran lain harus ditolak MinIO dengan 403; yang persis sama diterima.

const WEBM = (size: number) => {
  const b = new Uint8Array(size);
  b.set([0x1a, 0x45, 0xdf, 0xa3]); // header EBML (WebM) — dicek saat commit
  return b;
};
const WEBP = (size: number) => {
  const b = new Uint8Array(size);
  b.set([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);
  return b;
};

let api: APIRequestContext;
test.beforeAll(async () => {
  const admin = await adminApi();
  const res = await admin.post('/api/auth/keys', { data: { name: 'e2e-presign', scopes: ['read', 'write'] } });
  const { key } = await res.json();
  api = await request.newContext({ baseURL: BASE_URL, extraHTTPHeaders: { Authorization: `Bearer ${key}` } });
});
test.afterAll(async () => api?.dispose());

const put = async (url: string, contentType: string | null, body: Uint8Array<ArrayBuffer>) =>
  (await fetch(url, { method: 'PUT', headers: contentType ? { 'Content-Type': contentType } : {}, body })).status;

test('presigned PUT: Content-Type dan Content-Length terkunci di URL MinIO', async () => {
  const projectName = `Presign ${Date.now().toString(36)}`;
  const init = await test.step('upload/init dengan videoBytes + guideImageBytes', async () => {
    const res = await api.post('/api/replay/upload/init', {
      data: {
        projectName, projectPath: `/e2e/${projectName}`, title: 'kunci tipe & ukuran', videoExt: 'webm', videoBytes: 2048,
        guideImages: ['001.webp'], guideImageBytes: { '001.webp': 256 },
      },
    });
    expect(res.status()).toBe(200);
    return res.json();
  });
  expect(init.contentType).toBe('video/webm');
  expect(new URL(init.uploadUrl).searchParams.get('X-Amz-SignedHeaders')).toBe('content-length;content-type;host');
  expect(init.guideUploads['001.webp']).toMatchObject({ contentType: 'image/webp', bytes: 256, url: init.guideUploadUrls['001.webp'] });

  await test.step('video: tipe salah / tanpa tipe / ukuran salah ditolak, yang persis diterima', async () => {
    expect(await put(init.uploadUrl, 'text/html', WEBM(2048))).toBe(403);
    expect(await put(init.uploadUrl, null, WEBM(2048))).toBeGreaterThanOrEqual(400);
    expect(await put(init.uploadUrl, 'video/webm', WEBM(2049))).toBe(403);
    expect(await put(init.uploadUrl, 'video/webm', WEBM(100))).toBe(403);
    expect(await put(init.uploadUrl, 'video/webm', WEBM(2048))).toBe(200);
  });

  await test.step('gambar Panduan: sama', async () => {
    const url = init.guideUploads['001.webp'].url;
    expect(await put(url, 'image/jpeg', WEBP(256))).toBe(403);
    expect(await put(url, 'image/webp', WEBP(300 * 1024))).toBe(403);
    expect(await put(url, 'image/webp', WEBP(256))).toBe(200);
  });

  await test.step('commit menerima objek yang lolos', async () => {
    const step = { n: 1, text: 'Klik', action: 'click', waktu: new Date().toISOString(), url: 'https://a.test/', image: '001.webp' };
    const res = await api.post('/api/replay/upload/commit', { data: { uploadToken: init.uploadToken, events: [], guide: { v: 1, steps: [step] } } });
    expect(res.status()).toBe(200);
    expect(await res.json()).toMatchObject({ hasVideo: true, guideImages: 1 });
  });
});

test('presigned PUT tanpa ukuran: tipe tetap terkunci, ukuran/isi dicek saat commit', async () => {
  const projectName = `Presign lama ${Date.now().toString(36)}`;
  const res = await api.post('/api/replay/upload/init', {
    data: { projectName, projectPath: `/e2e/${projectName}`, title: 'tanpa ukuran', videoExt: 'webm' },
  });
  const init = await res.json();
  expect(new URL(init.uploadUrl).searchParams.get('X-Amz-SignedHeaders')).toBe('content-type;host');
  expect(await put(init.uploadUrl, 'application/octet-stream', WEBM(64))).toBe(403);
  // Ukuran bebas, tapi isi bukan WebM → commit menolak dan menghapus objeknya.
  expect(await put(init.uploadUrl, 'video/webm', new TextEncoder().encode('<html>bukan video</html>'))).toBe(200);
  const bad = await api.post('/api/replay/upload/commit', { data: { uploadToken: init.uploadToken, events: [] } });
  expect(bad.status()).toBe(400);
  expect((await bad.json()).error).toMatch(/\.webm/);
  // Token masih berlaku: PUT ulang yang benar lalu commit.
  expect(await put(init.uploadUrl, 'video/webm', WEBM(64))).toBe(200);
  const ok = await api.post('/api/replay/upload/commit', { data: { uploadToken: init.uploadToken, events: [] } });
  expect(ok.status()).toBe(200);
});
