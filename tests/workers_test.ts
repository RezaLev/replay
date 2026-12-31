import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cp, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import appWorker, { APP_SECURITY_HEADERS } from '../workers/app.ts';
import { CLEANUP_CRON, EMAIL_CRON } from '../workers/lib/cron.ts';
import shareWorker, { SHARE_ROUTE_RE } from '../workers/share.ts';
import type {
  D1Database,
  D1PreparedStatement,
  D1Result,
  Fetcher,
  R2Bucket,
  R2GetOptions,
  R2HTTPMetadata,
  R2Object,
  R2ObjectBody,
  R2PutOptions,
  WorkerEnv,
} from '../workers/env.d.ts';
import { buildMigrationPlan } from '../scripts/migrate-to-r2.ts';
import { groupBatches, type RunBatch } from '../shared/batch.ts';
import { INIT_SWEEP_BATCH, PENDING_SWEEP_GRACE_MS, sweepExpiredUploads } from '../workers/lib/storage.ts';
import { GUIDE_MAX_IMAGE_BYTES, GUIDE_MAX_UPLOAD_IMAGES, RECORDING_MAX_BYTES } from '../shared/guide.ts';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function createMockD1(sqlite: DatabaseSync): D1Database {
  const makeStmt = (sql: string, bound: SQLInputValue[] = []): D1PreparedStatement => ({
    bind(...values: unknown[]) {
      return makeStmt(
        sql,
        values.map((v) => (v === undefined ? null : (v as SQLInputValue))),
      );
    },
    async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
      const stmt = sqlite.prepare(sql);
      const row = stmt.get(...bound) as Record<string, unknown> | undefined;
      if (!row) return null;
      if (colName) return (row[colName] as T) ?? null;
      return row as T;
    },
    async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
      const stmt = sqlite.prepare(sql);
      const results = stmt.all(...bound) as T[];
      return { results, success: true };
    },
    async run<T = Record<string, unknown>>(): Promise<D1Result<T>> {
      const stmt = sqlite.prepare(sql);
      const info = stmt.run(...bound);
      return {
        results: [] as T[],
        success: true,
        meta: { changes: Number(info.changes), last_row_id: Number(info.lastInsertRowid) },
      };
    },
  });

  return {
    prepare(query: string) {
      return makeStmt(query);
    },
    async batch<T = Record<string, unknown>>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> {
      const results: D1Result<T>[] = [];
      sqlite.exec('BEGIN');
      try {
        for (const s of statements) results.push(await s.run<T>());
        sqlite.exec('COMMIT');
      } catch (err) {
        sqlite.exec('ROLLBACK');
        throw err;
      }
      return results;
    },
  };
}

function createMockR2(): R2Bucket {
  const objects = new Map<string, { data: Uint8Array; httpMetadata?: R2HTTPMetadata }>();

  const makeMeta = (key: string, data: Uint8Array, httpMetadata?: R2HTTPMetadata): R2Object => ({
    key,
    size: data.byteLength,
    httpMetadata,
  });

  return {
    async head(key: string) {
      const entry = objects.get(key);
      return entry ? makeMeta(key, entry.data, entry.httpMetadata) : null;
    },
    async get(key: string, options?: R2GetOptions): Promise<R2ObjectBody | null> {
      const entry = objects.get(key);
      if (!entry) return null;
      let slice = entry.data;
      if (options?.range && 'offset' in options.range) {
        const offset = options.range.offset ?? 0;
        const length = options.range.length ?? entry.data.byteLength - offset;
        slice = entry.data.subarray(offset, offset + length);
      }
      const copy = new Uint8Array(slice);
      return {
        ...makeMeta(key, slice, entry.httpMetadata),
        body: new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(copy);
            controller.close();
          },
        }),
        async text() {
          return new TextDecoder().decode(copy);
        },
        async json<T = unknown>() {
          return JSON.parse(new TextDecoder().decode(copy)) as T;
        },
        async arrayBuffer() {
          return copy.buffer.slice(copy.byteOffset, copy.byteOffset + copy.byteLength);
        },
      };
    },
    async put(key: string, value, options?: R2PutOptions) {
      let bytes: Uint8Array;
      if (value === null) bytes = new Uint8Array(0);
      else if (typeof value === 'string') bytes = new TextEncoder().encode(value);
      else if (value instanceof ArrayBuffer) bytes = new Uint8Array(value);
      else if (ArrayBuffer.isView(value)) bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
      else bytes = new Uint8Array(await new Response(value).arrayBuffer());

      const stored = new Uint8Array(bytes);
      objects.set(key, { data: stored, httpMetadata: options?.httpMetadata });
      return makeMeta(key, stored, options?.httpMetadata);
    },
    async delete(keys: string | string[]) {
      for (const k of Array.isArray(keys) ? keys : [keys]) objects.delete(k);
    },
  };
}

function createMockAssets(): Fetcher {
  return {
    async fetch(input: Request | string | URL) {
      const req = input instanceof Request ? input : new Request(input);
      const url = new URL(req.url);
      if (url.pathname === '/share.html') {
        return new Response('<!doctype html><div id="share"></div>', {
          status: 200,
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
        });
      }
      if (url.pathname === '/assets/style.css') {
        return new Response('body{}', { status: 200, headers: { 'Content-Type': 'text/css; charset=utf-8' } });
      }
      if (url.pathname === '/icons/logo.svg' || url.pathname === '/favicon.svg') {
        return new Response('<svg/>', { status: 200, headers: { 'Content-Type': 'image/svg+xml' } });
      }
      if (url.pathname === '/agent-setup.txt') {
        return new Response('URL=<REPLAY_URL>/mcp', { status: 200, headers: { 'Content-Type': 'text/plain' } });
      }
      return new Response('<!doctype html><div id="app"></div>', {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      });
    },
  };
}

async function setupEnv(extra: Partial<WorkerEnv> = {}): Promise<{ sqlite: DatabaseSync; env: WorkerEnv }> {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON;');
  sqlite.exec(await readFile(path.join(rootDir, 'workers', 'schema.sql'), 'utf8'));
  const env: WorkerEnv = {
    DB: createMockD1(sqlite),
    BUCKET: createMockR2(),
    ASSETS: createMockAssets(),
    SHARE_PUBLIC_URL: 'https://replay-share.example.workers.dev',
    ...extra,
  };
  return { sqlite, env };
}

test('Cloudflare Workers auth, upload (fallback PUT & R2 presigned), MCP, range streaming, and public share', async () => {
  const { sqlite, env } = await setupEnv();
  try {
    // 1. Register & login
    const status0 = await appWorker.fetch(new Request('https://app.example.workers.dev/api/auth/status'), env);
    assert.deepEqual(await status0.json(), {
      setup: true,
      registrationMode: 'private',
      allowlistActive: false,
      google: false,
      email: false,
      brand: { name: 'Replay', org: null },
    });

    const reg = await appWorker.fetch(
      new Request('https://app.example.workers.dev/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://app.example.workers.dev' },
        body: JSON.stringify({ email: 'reza@example.com', password: 'password123' }),
      }),
      env,
    );
    assert.equal(reg.status, 200);

    const reg2 = await appWorker.fetch(
      new Request('https://app.example.workers.dev/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'other@example.com', password: 'password123' }),
      }),
      env,
    );
    assert.equal(reg2.status, 403);

    const login = await appWorker.fetch(
      new Request('https://app.example.workers.dev/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'reza@example.com', password: 'password123' }),
      }),
      env,
    );
    assert.equal(login.status, 200);
    const cookie = (login.headers.get('set-cookie') || '').split(';')[0];
    assert.ok(cookie.startsWith('replay_session='));

    // 2. Create API keys (read-only & write+share)
    const readKey = (await (
      await appWorker.fetch(
        new Request('https://app.example.workers.dev/api/auth/keys', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: cookie },
          body: JSON.stringify({ name: 'reader', scopes: ['read'] }),
        }),
        env,
      )
    ).json()) as { key: string };

    const rwKey = (await (
      await appWorker.fetch(
        new Request('https://app.example.workers.dev/api/auth/keys', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: cookie },
          body: JSON.stringify({ name: 'agent', scopes: ['read', 'write', 'share'] }),
        }),
        env,
      )
    ).json()) as { key: string };

    // Read-only key cannot init upload
    const denied = await appWorker.fetch(
      new Request('https://app.example.workers.dev/api/replay/upload/init', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${readKey.key}` },
        body: JSON.stringify({ title: 'Denied' }),
      }),
      env,
    );
    assert.equal(denied.status, 403);

    // 3. Fallback PUT upload via Worker into R2 + MCP commit_recording
    const initMcp = await appWorker.fetch(
      new Request('https://app.example.workers.dev/mcp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${rwKey.key}` },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: {
            name: 'request_upload',
            arguments: { title: 'Checkout Flow', projectName: 'web-app', projectPath: '/work/web-app', status: 'passed' },
          },
        }),
      }),
      env,
    );
    const initJson = JSON.parse(((await initMcp.json()) as { result: { content: { text: string }[] } }).result.content[0].text);

    // structuredContent must be a JSON object (MCP spec); list results are text-only.
    const listMcp = await appWorker.fetch(
      new Request('https://app.example.workers.dev/mcp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${rwKey.key}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'list_projects', arguments: {} } }),
      }),
      env,
    );
    const listResult = ((await listMcp.json()) as { result: { content: { text: string }[]; structuredContent?: unknown } }).result;
    assert.ok(Array.isArray(JSON.parse(listResult.content[0].text)));
    assert.equal(listResult.structuredContent, undefined);
    assert.equal(typeof initJson, 'object');
    assert.ok(initJson.uploadUrl.startsWith('https://app.example.workers.dev/api/replay/upload/'));

    // Starts with the WebM (EBML) magic: commit checks it.
    const payload = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, ...new TextEncoder().encode('456789WEBM')]);
    const putRes = await appWorker.fetch(
      new Request(initJson.uploadUrl, { method: 'PUT', headers: { 'Content-Type': 'video/webm' }, body: payload }),
      env,
    );
    assert.equal(putRes.status, 200);

    const commitMcp = await appWorker.fetch(
      new Request('https://app.example.workers.dev/mcp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${rwKey.key}` },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: {
            name: 'commit_recording',
            arguments: {
              uploadToken: initJson.uploadToken,
              skema: { langkah: ['Buka halaman /login'], ekspektasi: ['Judul **Login** terlihat di layar'], bukti: null },
              guide: {
                v: 1,
                steps: [
                  { n: 1, text: 'Klik tombol Masuk', action: 'click', waktu: '2026-12-18T00:00:00.000Z', url: 'https://app.test/login?token=abc', pageTitle: 'Login', image: '001.jpg', viewport: { w: 1280, h: 720 }, box: { x: 1, y: 2, w: 3, h: 4 }, point: { x: 2, y: 3 } },
                  { n: 2, text: 'Isi kolom email', action: 'fill', waktu: '2026-12-18T00:00:01.000Z', url: null, pageTitle: null, image: '002.jpg', viewport: null, box: null, point: null },
                  { n: 3, text: 'Gambar WebP', action: 'press', waktu: '', url: null, pageTitle: null, image: '003.webp', viewport: { w: 1280, h: 720 }, box: null, point: null },
                  { n: 4, text: 'WebP palsu', action: 'press', waktu: '', url: null, pageTitle: null, image: '004.webp', viewport: null, box: null, point: null },
                ],
                images: {
                  '001.jpg': Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]).toString('base64'),
                  '002.jpg': Buffer.from('bukan jpeg sama sekali').toString('base64'),
                  '009.jpg': Buffer.from([0xff, 0xd8, 0xff, 0xe0, 9]).toString('base64'),
                  '003.webp': Buffer.concat([Buffer.from('RIFF'), Buffer.from([4, 0, 0, 0]), Buffer.from('WEBPVP8 '), Buffer.from([1, 2, 3, 4])]).toString('base64'),
                  '004.webp': Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8, 9]).toString('base64'), // JPEG bytes under a .webp name
                },
              },
              events: [
                {
                  langkah: 'Login',
                  metode: 'POST',
                  url: 'https://api.test/auth?token=abc',
                  headers: { authorization: 'Bearer topsecret123' },
                },
              ],
            },
          },
        }),
      }),
      env,
    );
    const commitJson = JSON.parse(((await commitMcp.json()) as { result: { content: { text: string }[] } }).result.content[0].text);
    assert.equal(commitJson.ok, true);

    // 3b. Readable report + export (scenarios table)
    const reportRes = await appWorker.fetch(
      new Request(`https://app.example.workers.dev/api/replay/report?projectId=${initJson.projectId}`, { headers: { Authorization: `Bearer ${readKey.key}` } }),
      env,
    );
    assert.equal(reportRes.status, 200);
    const report = (await reportRes.json()) as { summary: { total: number; rate: number }; scenarios: { id: string; langkah: string[]; hasSkema: boolean }[] };
    assert.equal(report.summary.total, 1);
    assert.equal(report.summary.rate, 100);
    assert.deepEqual(report.scenarios[0].langkah, ['Buka halaman /login']);
    assert.equal(report.scenarios[0].hasSkema, true);
    const csvRes = await appWorker.fetch(
      new Request(`https://app.example.workers.dev/api/replay/export?projectId=${initJson.projectId}&format=csv`, { headers: { Authorization: `Bearer ${readKey.key}` } }),
      env,
    );
    assert.equal(csvRes.status, 200);
    assert.match(csvRes.headers.get('content-disposition') || '', /attachment; filename="test-report-.*\.csv"/);
    assert.match(await csvRes.text(), /Buka halaman \/login/);
    const pdfRes = await appWorker.fetch(
      new Request(`https://app.example.workers.dev/api/replay/export?projectId=${initJson.projectId}&format=pdf`, { headers: { Authorization: `Bearer ${readKey.key}` } }),
      env,
    );
    assert.equal(new TextDecoder().decode((await pdfRes.arrayBuffer()).slice(0, 5)), '%PDF-');
    const noAuth = await appWorker.fetch(new Request(`https://app.example.workers.dev/api/replay/export?projectId=${initJson.projectId}&format=csv`), env);
    assert.equal(noAuth.status, 401);

    // 4. Range streaming on /replay-files/
    const videoRes = await appWorker.fetch(
      new Request(`https://app.example.workers.dev/replay-files/${initJson.projectId}/${initJson.runId}/video.webm`, {
        headers: { Authorization: `Bearer ${readKey.key}`, Range: 'bytes=10-13' },
      }),
      env,
    );
    assert.equal(videoRes.status, 206);
    assert.equal(videoRes.headers.get('content-range'), `bytes 10-13/${payload.byteLength}`);
    // Auth-gated files must never be stored by a shared cache (Cloudflare caches .webm by extension).
    assert.equal(videoRes.headers.get('cache-control'), 'private, no-cache');
    assert.equal(await videoRes.text(), 'WEBM');

    // 5. Public share link + replay-share worker + redaction + revocation
    const shareMcp = await appWorker.fetch(
      new Request('https://app.example.workers.dev/mcp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${rwKey.key}` },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: { name: 'get_share_link', arguments: { projectId: initJson.projectId, runId: initJson.runId, expiresIn: '7d' } },
        }),
      }),
      env,
    );
    const shareInfo = JSON.parse(((await shareMcp.json()) as { result: { content: { text: string }[] } }).result.content[0].text);
    assert.ok(shareInfo.link.startsWith('https://replay-share.example.workers.dev/s/'));
    const token = shareInfo.link.split('/').pop()!;

    const shareHtml = await shareWorker.fetch(new Request(`https://replay-share.example.workers.dev/s/${token}`), env);
    assert.equal(shareHtml.status, 200);
    assert.equal(shareHtml.headers.get('x-frame-options'), 'DENY');

    for (const file of ['icons/logo.svg', 'favicon.svg']) { // the logo, player icons and tab icon
      const icon = await shareWorker.fetch(new Request(`https://replay-share.example.workers.dev/${file}`), env);
      assert.deepEqual([icon.status, icon.headers.get('Content-Type')], [200, 'image/svg+xml'], file);
    }
    const shareApi = await shareWorker.fetch(new Request(`https://replay-share.example.workers.dev/api/shared/${token}`), env);
    assert.equal(shareApi.status, 200);
    const shareData = (await shareApi.json()) as { events: { headers: { authorization: string }; url: string }[] };
    assert.equal(shareData.events[0].headers.authorization, '[disembunyikan]');
    assert.ok(!shareData.events[0].url.includes('abc'));

    const shareVid = await shareWorker.fetch(
      new Request(`https://replay-share.example.workers.dev/video/${token}`, { headers: { Range: 'bytes=0-3' } }),
      env,
    );
    assert.equal(shareVid.status, 206);
    assert.deepEqual([...new Uint8Array(await shareVid.arrayBuffer())], [0x1a, 0x45, 0xdf, 0xa3]);

    // replay-app serves the same share routes itself (one domain), keeping the share headers.
    const appShareHtml = await appWorker.fetch(new Request(`https://app.example.workers.dev/s/${token}`), env);
    assert.equal(appShareHtml.status, 200);
    assert.match(await appShareHtml.text(), /id="share"/);
    assert.equal(appShareHtml.headers.get('referrer-policy'), 'no-referrer');
    const appShareApi = await appWorker.fetch(new Request(`https://app.example.workers.dev/api/shared/${token}`), env);
    assert.equal(appShareApi.status, 200);
    const appShareVid = await appWorker.fetch(
      new Request(`https://app.example.workers.dev/video/${token}`, { headers: { Range: 'bytes=0-3' } }),
      env,
    );
    assert.equal(appShareVid.status, 206);
    // Asset config with html_handling "auto-trailing-slash" redirects /share.html → /share; the share page follows it.
    const redirectingAssets: Fetcher = {
      async fetch(input: Request | string | URL) {
        const req = input instanceof Request ? input : new Request(input);
        const p = new URL(req.url).pathname;
        if (p === '/share.html') return new Response(null, { status: 307, headers: { Location: '/share' } });
        if (p === '/share') return new Response('<!doctype html><div id="share"></div>', { status: 200, headers: { 'Content-Type': 'text/html' } });
        return new Response('nope', { status: 404 });
      },
    };
    const redirected = await appWorker.fetch(new Request(`https://app.example.workers.dev/s/${token}`), { ...env, ASSETS: redirectingAssets });
    assert.equal(redirected.status, 200);
    assert.match(await redirected.text(), /id="share"/);

    // 5b. Guide: stored guide.json + only valid, referenced JPEGs; share exposes guide
    const guideRes = await appWorker.fetch(
      new Request(`https://app.example.workers.dev/replay-files/${initJson.projectId}/${initJson.runId}/guide.json`, {
        headers: { Authorization: `Bearer ${readKey.key}` },
      }),
      env,
    );
    assert.equal(guideRes.status, 200);
    assert.equal(guideRes.headers.get('cache-control'), 'private, no-cache');
    const stored = (await guideRes.json()) as { steps: { image: string | null }[]; images?: unknown };
    assert.deepEqual(stored.steps.map((x) => x.image), ['001.jpg', null, '003.webp', null]);
    assert.equal(stored.images, undefined);
    const guideNoAuth = await appWorker.fetch(
      new Request(`https://app.example.workers.dev/replay-files/${initJson.projectId}/${initJson.runId}/guide.json`),
      env,
    );
    assert.equal(guideNoAuth.status, 401);
    const guideImgRes = await appWorker.fetch(
      new Request(`https://app.example.workers.dev/replay-files/${initJson.projectId}/${initJson.runId}/guide/001.jpg`, {
        headers: { Authorization: `Bearer ${readKey.key}` },
      }),
      env,
    );
    assert.equal(guideImgRes.status, 200);
    assert.equal(guideImgRes.headers.get('content-type'), 'image/jpeg');
    assert.equal(guideImgRes.headers.get('cache-control'), 'private, no-cache');
    assert.equal((await guideImgRes.arrayBuffer()).byteLength, 8);
    const webpRes = await appWorker.fetch(
      new Request(`https://app.example.workers.dev/replay-files/${initJson.projectId}/${initJson.runId}/guide/003.webp`, {
        headers: { Authorization: `Bearer ${readKey.key}` },
      }),
      env,
    );
    assert.equal(webpRes.status, 200);
    assert.equal(webpRes.headers.get('content-type'), 'image/webp');
    const webpBad = await appWorker.fetch(
      new Request(`https://app.example.workers.dev/replay-files/${initJson.projectId}/${initJson.runId}/guide/004.webp`, {
        headers: { Authorization: `Bearer ${readKey.key}` },
      }),
      env,
    );
    assert.equal(webpBad.status, 404);
    for (const name of ['002.jpg', '009.jpg']) {
      const missing = await appWorker.fetch(
        new Request(`https://app.example.workers.dev/replay-files/${initJson.projectId}/${initJson.runId}/guide/${name}`, {
          headers: { Authorization: `Bearer ${readKey.key}` },
        }),
        env,
      );
      assert.equal(missing.status, 404);
    }
    const imgNoAuth = await appWorker.fetch(
      new Request(`https://app.example.workers.dev/replay-files/${initJson.projectId}/${initJson.runId}/guide/001.jpg`),
      env,
    );
    assert.equal(imgNoAuth.status, 401);

    // Panduan step descriptions: saved by the owner, kept in run.json, shown read-only on the share link.
    const guideNote = (index: unknown, note: unknown) =>
      appWorker.fetch(
        new Request('https://app.example.workers.dev/api/replay/recordings/action', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: 'https://app.example.workers.dev' },
          body: JSON.stringify({ action: 'guide-note', projectId: initJson.projectId, runId: initJson.runId, index, note }),
        }),
        env,
      );
    assert.equal((await guideNote(1, '  Pakai email kantor.  ')).status, 200);
    assert.equal((await guideNote(3, 'sementara')).status, 200);
    assert.equal((await guideNote(3, '   ')).status, 200); // blank removes it
    assert.equal((await guideNote(300, 'x')).status, 400);
    assert.equal((await guideNote(0, 'x'.repeat(2001))).status, 400);
    const runAfterNotes = (await (
      await appWorker.fetch(
        new Request(`https://app.example.workers.dev/replay-files/${initJson.projectId}/${initJson.runId}/run.json`, { headers: { Cookie: cookie } }),
        env,
      )
    ).json()) as { guideNotes?: Record<string, string> };
    assert.deepEqual(runAfterNotes.guideNotes, { 1: 'Pakai email kantor.' });

    // Agents: add_annotation target=panduan writes the same field; get_recording lists the Panduan steps.
    const mcpCall = async (id: number, name: string, args: Record<string, unknown>) => {
      const res = await appWorker.fetch(
        new Request('https://app.example.workers.dev/mcp', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${rwKey.key}` },
          body: JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }),
        }),
        env,
      );
      const body = (await res.json()) as { result: { content: { text: string }[]; isError?: boolean } };
      return JSON.parse(body.result.content[0].text);
    };
    const mcpNote = await mcpCall(31, 'add_annotation', { projectId: initJson.projectId, runId: initJson.runId, index: 0, note: 'Tombol ada di kanan atas.', target: 'panduan' });
    assert.deepEqual(mcpNote, { ok: true, guideNotes: { 0: 'Tombol ada di kanan atas.', 1: 'Pakai email kantor.' } });
    const mcpRec = await mcpCall(32, 'get_recording', { projectId: initJson.projectId, runId: initJson.runId, includeEvents: false });
    assert.deepEqual(mcpRec.panduan.slice(0, 3), [
      { index: 0, text: 'Klik tombol Masuk', image: true, note: 'Tombol ada di kanan atas.' },
      { index: 1, text: 'Isi kolom email', image: false, note: 'Pakai email kantor.' },
      { index: 2, text: 'Gambar WebP', image: true },
    ]);
    assert.equal((await guideNote(0, '')).status, 200);

    const shareGuide = (await (await shareWorker.fetch(new Request(`https://replay-share.example.workers.dev/api/shared/${token}`), env)).json()) as {
      guide: { steps: { text: string; url: string | null }[] } | null;
      guideNotes?: Record<string, string>;
    };
    assert.equal(shareGuide.guide?.steps.length, 4);
    assert.deepEqual(shareGuide.guideNotes, { 1: 'Pakai email kantor.' });
    assert.ok(!shareGuide.guide!.steps[0].url!.includes('abc'));
    const shareImg = await shareWorker.fetch(new Request(`https://replay-share.example.workers.dev/guide/${token}/001.jpg`), env);
    assert.equal(shareImg.status, 200);
    assert.equal(shareImg.headers.get('content-type'), 'image/jpeg');
    assert.equal(shareImg.headers.get('x-content-type-options'), 'nosniff');
    const shareWebp = await shareWorker.fetch(new Request(`https://replay-share.example.workers.dev/guide/${token}/003.webp`), env);
    assert.equal(shareWebp.status, 200);
    assert.equal(shareWebp.headers.get('content-type'), 'image/webp');
    const shareImgMissing = await shareWorker.fetch(new Request(`https://replay-share.example.workers.dev/guide/${token}/002.jpg`), env);
    assert.equal(shareImgMissing.status, 404);
    const shareImgBadToken = await shareWorker.fetch(new Request(`https://replay-share.example.workers.dev/guide/${'A'.repeat(43)}/001.jpg`), env);
    assert.equal(shareImgBadToken.status, 404);

    const blockedLogin = await shareWorker.fetch(new Request('https://replay-share.example.workers.dev/login.html'), env);
    assert.equal(blockedLogin.status, 404);

    // Revoke share -> 404 immediately
    await appWorker.fetch(
      new Request('https://app.example.workers.dev/mcp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${rwKey.key}` },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 4,
          method: 'tools/call',
          params: { name: 'manage_recording', arguments: { action: 'revoke-share', projectId: initJson.projectId, runId: initJson.runId } },
        }),
      }),
      env,
    );
    const shareGone = await shareWorker.fetch(new Request(`https://replay-share.example.workers.dev/api/shared/${token}`), env);
    assert.equal(shareGone.status, 404);
    const shareImgGone = await shareWorker.fetch(new Request(`https://replay-share.example.workers.dev/guide/${token}/001.jpg`), env);
    assert.equal(shareImgGone.status, 404);

    // 6. R2 SigV4 Presigned PUT URL mode (when R2 S3 credentials are configured)
    const r2Env: WorkerEnv = {
      ...env,
      R2_ACCOUNT_ID: 'acct123456',
      R2_BUCKET_NAME: 'replay-recordings',
      R2_ACCESS_KEY_ID: 'r2keyid123',
      R2_SECRET_ACCESS_KEY: 'r2secret123',
    };
    const signedInit = await appWorker.fetch(
      new Request('https://app.example.workers.dev/api/replay/upload/init', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${rwKey.key}` },
        body: JSON.stringify({ title: 'Presigned R2 Upload', projectName: 'web-app' }),
      }),
      r2Env,
    );
    assert.equal(signedInit.status, 200);
    const signedJson = (await signedInit.json()) as { uploadUrl: string; projectId: string; runId: string };
    const signedUrl = new URL(signedJson.uploadUrl);
    assert.equal(signedUrl.hostname, 'acct123456.r2.cloudflarestorage.com');
    assert.equal(signedUrl.pathname, `/replay-recordings/recordings/${signedJson.projectId}/${signedJson.runId}/video.webm`);
    assert.equal(signedUrl.searchParams.get('X-Amz-Algorithm'), 'AWS4-HMAC-SHA256');
    // Content-Type is always signed; no videoBytes was sent, so Content-Length is not.
    assert.equal(signedUrl.searchParams.get('X-Amz-SignedHeaders'), 'content-type;host');
    assert.match(signedUrl.searchParams.get('X-Amz-Signature') || '', /^[a-f0-9]{64}$/);

    // 7. Free-tier storage cap guard (507 when stored bytes >= R2_MAX_BYTES)
    const cappedRes = await appWorker.fetch(
      new Request('https://app.example.workers.dev/api/replay/upload/init', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${rwKey.key}` },
        body: JSON.stringify({ title: 'Over Quota', projectName: 'web-app' }),
      }),
      { ...env, R2_MAX_BYTES: '10' },
    );
    assert.equal(cappedRes.status, 507);

    // Deleting moves the run to the trash; purging it there removes the guide objects from R2
    const gKey = (n: string) => `recordings/${initJson.projectId}/${initJson.runId}/${n}`;
    assert.ok(await env.BUCKET.head(gKey('guide.json')));
    assert.ok(await env.BUCKET.head(gKey('guide/001.jpg')));
    assert.ok(await env.BUCKET.head(gKey('guide/003.webp')));
    assert.equal(await env.BUCKET.head(gKey('guide/004.webp')), null);
    assert.equal(await env.BUCKET.head(gKey('guide/002.jpg')), null);
    assert.equal(await env.BUCKET.head(gKey('guide/009.jpg')), null);
    const delMcp = await appWorker.fetch(
      new Request('https://app.example.workers.dev/mcp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${rwKey.key}` },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 5,
          method: 'tools/call',
          params: { name: 'manage_recording', arguments: { action: 'delete', projectId: initJson.projectId, runId: initJson.runId } },
        }),
      }),
      env,
    );
    assert.equal(delMcp.status, 200);
    assert.ok(await env.BUCKET.head(gKey('guide.json')), 'delete only moves the run to the trash, its files stay');
    const purge = await appWorker.fetch(
      new Request('https://app.example.workers.dev/api/replay/recordings/action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${rwKey.key}` },
        body: JSON.stringify({ action: 'purge', projectId: initJson.projectId, runId: initJson.runId }),
      }),
      env,
    );
    assert.equal(purge.status, 200);
    assert.equal(await env.BUCKET.head(gKey('guide.json')), null);
    assert.equal(await env.BUCKET.head(gKey('guide/001.jpg')), null);
    assert.equal(await env.BUCKET.head(gKey('guide/003.webp')), null);

    // 8. agent-setup.txt injects Worker origin and UTF-8 charset header
    const promptRes = await appWorker.fetch(new Request('https://app.example.workers.dev/agent-setup.txt'), env);
    assert.equal(promptRes.status, 200);
    assert.equal(promptRes.headers.get('content-type'), 'text/plain; charset=utf-8');
    assert.equal(await promptRes.text(), 'URL=https://app.example.workers.dev/mcp');
  } finally {
    sqlite.close();
  }
});

test('migrate-to-r2 generates valid D1 SQL compatible with Cloudflare Worker queries', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'replay-migrate-'));
  const { sqlite, env } = await setupEnv();
  try {
    const recRoot = path.join(tmp, 'recordings');
    const authPath = path.join(tmp, 'auth.json');
    const projectId = 'a1b2c3d4e5f60708';
    const runId = '0123456789abcdef0123';
    const runDir = path.join(recRoot, projectId, runId);
    await mkdir(runDir, { recursive: true });
    await writeFile(path.join(recRoot, projectId, 'project.json'), JSON.stringify({ id: projectId, name: 'demo-proj', path: '/tmp/demo' }));

    const rawShareToken = 'B'.repeat(43);
    const tokenHash = createHash('sha256').update(rawShareToken).digest('hex');
    await writeFile(
      path.join(runDir, 'run.json'),
      JSON.stringify({
        id: runId,
        projectId,
        title: "Migrated 'quoted' run",
        status: 'failed',
        startedAt: '2026-12-17T05:00:00Z',
        video: `/replay-files/${projectId}/${runId}/video.webm`,
        events: [{ langkah: 'Open page' }],
        share: { visibility: 'public', tokenHash, expiresAt: null },
      }),
    );
    await writeFile(path.join(runDir, 'video.webm'), Buffer.from('VIDEO_BYTES'));
    await writeFile(
      authPath,
      JSON.stringify({
        users: [{ id: 'u1', email: 'reza@example.com', salt: '00'.repeat(16), passwordHash: '11'.repeat(32), iterations: 100000, createdAt: '2026-12-17T00:00:00Z' }],
        sessions: [],
        keys: [],
      }),
    );

    const plan = await buildMigrationPlan(recRoot, authPath);
    assert.equal(plan.warnings.length, 0);
    assert.equal(plan.counts.projects, 1);
    assert.equal(plan.counts.runs, 1);
    assert.equal(plan.counts.shares, 1);
    assert.equal(plan.uploads.length, 2);

    // Execute generated SQL + upload objects into mock D1/R2
    sqlite.exec(plan.sql);
    for (const u of plan.uploads) {
      await env.BUCKET.put(u.key, await readFile(u.filePath), { httpMetadata: { contentType: u.contentType } });
    }

    const shareRes = await shareWorker.fetch(new Request(`https://replay-share.example.workers.dev/api/shared/${rawShareToken}`), env);
    assert.equal(shareRes.status, 200);
    const shareJson = (await shareRes.json()) as { title: string; projectName: string; hasVideo: boolean };
    assert.equal(shareJson.title, "Migrated 'quoted' run");
    assert.equal(shareJson.projectName, 'demo-proj');
    assert.equal(shareJson.hasVideo, true);
  } finally {
    sqlite.close();
    await rm(tmp, { recursive: true, force: true });
  }
});

test('app responses carry security headers; share keeps its own stricter policy', async () => {
  const { sqlite, env } = await setupEnv();
  try {
    const res = await appWorker.fetch(new Request('https://app.example.workers.dev/api/auth/status'), env);
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    const csp = res.headers.get('content-security-policy') || '';
    assert.match(csp, /frame-ancestors 'none'/);
    assert.match(csp, /script-src 'self'(;|$)/);
  } finally {
    sqlite.close();
  }
});

test('login rate limit is stored in the database, so it holds across server instances', async () => {
  const { sqlite, env } = await setupEnv();
  try {
    const attempt = () =>
      appWorker.fetch(
        new Request('https://app.example.workers.dev/api/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: 'https://app.example.workers.dev', 'cf-connecting-ip': '203.0.113.9' },
          body: JSON.stringify({ email: 'nobody@example.com', password: 'wrong-password' }),
        }),
        env,
      );
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++) statuses.push((await attempt()).status);
    assert.deepEqual(statuses.slice(0, 10), Array(10).fill(401));
    assert.equal(statuses[10], 429);
    const row = sqlite.prepare('SELECT count FROM auth_rate_limits WHERE key = ?').get('login:203.0.113.9') as { count: number } | undefined;
    assert.equal(row?.count, 11);

    // Falls back to a per-instance counter (and reports it to admins) when the table is unusable.
    sqlite.exec('DROP TABLE auth_rate_limits');
    assert.equal((await attempt()).status, 401); // fallback counter starts fresh, login still answers
    const { rateLimitHealth } = await import('../workers/lib/auth.ts');
    assert.equal(rateLimitHealth.store, 'memory');
    assert.match(rateLimitHealth.lastError || '', /auth_rate_limits/);
  } finally {
    sqlite.close();
  }
});

test('registration modes (public/private + allowlist), admin invites, Google sign-in and branding', async () => {
  const mails: { to: string; subject: string; text: string }[] = [];
  const { sqlite, env } = await setupEnv({
    APP_NAME: 'Acme QA',
    APP_ORG: 'Acme Inc',
    GOOGLE_CLIENT_ID: 'gid',
    GOOGLE_CLIENT_SECRET: 'gsecret',
    SHARE_PUBLIC_URL: 'https://app.example.workers.dev',
    MAILER: { async send(m) { mails.push(m); } },
  });
  const base = 'https://app.example.workers.dev';
  const call = (path: string, init: RequestInit = {}, cookie = '') =>
    appWorker.fetch(
      new Request(`${base}${path}`, {
        ...init,
        headers: { 'Content-Type': 'application/json', Origin: base, ...(cookie ? { Cookie: cookie } : {}), ...(init.headers || {}) },
      }),
      env,
    );
  const post = (path: string, body: unknown, cookie = '') => call(path, { method: 'POST', body: JSON.stringify(body) }, cookie);
  const linkToken = (text: string) => decodeURIComponent(/token=([^\s&]+)/.exec(text)![1]);
  const realFetch = globalThis.fetch;
  try {
    assert.equal((await post('/api/auth/register', { email: 'admin@acme.test', password: 'password123' })).status, 200);
    const adminCookie = ((await post('/api/auth/login', { email: 'admin@acme.test', password: 'password123' })).headers.get('set-cookie') || '').split(';')[0];
    const setMode = (registrationMode: string) => call('/api/admin/settings', { method: 'PATCH', body: JSON.stringify({ registrationMode }) }, adminCookie);

    // Fresh instance with an empty allowlist: private, branding from env.
    const st = (await (await call('/api/auth/status')).json()) as Record<string, unknown>;
    assert.deepEqual(st, {
      setup: false,
      registrationMode: 'private',
      allowlistActive: false,
      google: true,
      email: true,
      brand: { name: 'Acme QA', org: 'Acme Inc' },
    });
    const denied = await post('/api/auth/register', { email: 'x@else.test', password: 'password123' });
    assert.equal(denied.status, 403);
    assert.match(((await denied.json()) as { error: string }).error, /undangan/);

    // Public without allowlist: anyone may sign up; emails carry the brand.
    assert.equal((await setMode('public')).status, 200);
    assert.equal((await setMode('allowlist')).status, 400);
    assert.equal((await post('/api/auth/register', { email: 'x@else.test', password: 'password123' })).status, 200);
    assert.equal(mails.at(-1)!.subject, 'Aktivasi akun Acme QA Anda');

    // Public with allowlist entries: only matching emails.
    assert.equal((await post('/api/admin/allowlist', { pattern: '@team.test' }, adminCookie)).status, 200);
    assert.equal(((await (await call('/api/auth/status')).json()) as { allowlistActive: boolean }).allowlistActive, true);
    assert.equal((await post('/api/auth/register', { email: 'y@else.test', password: 'password123' })).status, 403);
    assert.equal((await post('/api/auth/register', { email: 'ok@team.test', password: 'password123' })).status, 200);

    // Private + invite: the invitee sets a password from the link and is signed in.
    assert.equal((await setMode('private')).status, 200);
    const inv = await post('/api/admin/users', { email: 'invitee@else.test', role: 'user', invite: true }, adminCookie);
    assert.equal(inv.status, 200);
    const invited = ((await inv.json()) as { user: { id: string; status: string } }).user;
    assert.equal(invited.status, 'pending');
    assert.equal(mails.at(-1)!.subject, 'Undangan bergabung ke Acme QA');
    assert.match(mails.at(-1)!.text, /admin@acme\.test mengundang Anda/);
    assert.match(mails.at(-1)!.text, /https:\/\/app\.example\.workers\.dev\/login\?mode=invite&token=/);
    // Resending issues a new link; the old one stops working.
    const firstToken = linkToken(mails.at(-1)!.text);
    assert.equal((await post(`/api/admin/users/${invited.id}/invite`, {}, adminCookie)).status, 200);
    const inviteToken = linkToken(mails.at(-1)!.text);
    assert.equal((await post('/api/auth/accept-invite', { token: firstToken, password: 'newpass123' })).status, 400);
    assert.equal((await post('/api/auth/accept-invite', { token: inviteToken, password: 'short' })).status, 400);
    const accepted = await post('/api/auth/accept-invite', { token: inviteToken, password: 'newpass123' });
    assert.equal(accepted.status, 200);
    const inviteeCookie = (accepted.headers.get('set-cookie') || '').split(';')[0];
    assert.equal(((await (await call('/api/auth/me', {}, inviteeCookie)).json()) as { user: { email: string } }).user.email, 'invitee@else.test');
    assert.equal((await post('/api/auth/accept-invite', { token: inviteToken, password: 'newpass123' })).status, 400);
    assert.equal((await post(`/api/admin/users/${invited.id}/invite`, {}, adminCookie)).status, 400);

    // Google sign-in.
    const start = await call('/api/auth/google/start');
    assert.equal(start.status, 302);
    const loc = new URL(start.headers.get('location')!);
    assert.equal(loc.origin + loc.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
    assert.equal(loc.searchParams.get('client_id'), 'gid');
    assert.equal(loc.searchParams.get('redirect_uri'), `${base}/api/auth/google/callback`);
    const state = loc.searchParams.get('state')!;
    const stateCookie = (start.headers.get('set-cookie') || '').split(';')[0];
    let profile = { email: 'gina@else.test', email_verified: true };
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const u = String(input instanceof Request ? input.url : input);
      if (u === 'https://oauth2.googleapis.com/token') return new Response(JSON.stringify({ access_token: 'at' }), { status: 200 });
      if (u === 'https://openidconnect.googleapis.com/v1/userinfo') return new Response(JSON.stringify(profile), { status: 200 });
      return new Response('unexpected', { status: 500 });
    }) as typeof fetch;
    const callback = (s = state, cookie = stateCookie) => call(`/api/auth/google/callback?code=c&state=${s}`, {}, cookie);
    const errorOf = (res: Response) => new URL(res.headers.get('location')!, base).searchParams.get('error');

    assert.match(errorOf(await callback('wrong')) || '', /kedaluwarsa/);
    // Private and not invited.
    assert.match(errorOf(await callback()) || '', /undangan/);
    // Invited (pending) user: Google proves the address and activates the account.
    const gInv = (await (await post('/api/admin/users', { email: 'gina@else.test', invite: true }, adminCookie)).json()) as { user: { id: string } };
    const gOk = await callback();
    assert.equal(gOk.status, 302);
    assert.equal(gOk.headers.get('location'), '/');
    const gCookie = gOk.headers.getSetCookie().find((c) => c.startsWith('replay_session='))!.split(';')[0];
    assert.equal(((await (await call('/api/auth/me', {}, gCookie)).json()) as { user: { id: string; status: string } }).user.id, gInv.user.id);
    // Unverified Google email is refused; public mode creates new accounts (still subject to the allowlist).
    profile = { email: 'new@team.test', email_verified: false };
    assert.match(errorOf(await callback()) || '', /terverifikasi/);
    await setMode('public');
    profile = { email: 'new@else.test', email_verified: true };
    assert.match(errorOf(await callback()) || '', /izin pendaftaran/);
    profile = { email: 'new@team.test', email_verified: true };
    assert.equal((await callback()).headers.get('location'), '/');
    const row = sqlite.prepare("SELECT role, status, email_verified_at FROM users WHERE email = 'new@team.test'").get() as { role: string; status: string; email_verified_at: string | null };
    assert.equal(row.role, 'user');
    assert.equal(row.status, 'active');
    assert.ok(row.email_verified_at);

    // Without Google credentials the routes are off.
    const off = await appWorker.fetch(new Request(`${base}/api/auth/google/start`), { ...env, GOOGLE_CLIENT_ID: undefined });
    assert.equal(off.status, 404);
  } finally {
    globalThis.fetch = realFetch;
    sqlite.close();
  }
});

test('legacy registration_mode values keep their behaviour', async () => {
  const { sqlite, env } = await setupEnv();
  try {
    const { getRegistrationMode } = await import('../workers/lib/auth.ts');
    const set = (v: string) => sqlite.prepare("INSERT INTO app_settings (key, value, updated_at) VALUES ('registration_mode', ?, 'x') ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(v);
    set('open');
    assert.equal(await getRegistrationMode(env.DB), 'public');
    set('closed');
    assert.equal(await getRegistrationMode(env.DB), 'private');
    set('allowlist');
    assert.equal(await getRegistrationMode(env.DB), 'private');
    sqlite.prepare("INSERT INTO email_allowlist (id, pattern, note, created_by, created_at) VALUES ('a', '@team.test', '', NULL, 'x')").run();
    assert.equal(await getRegistrationMode(env.DB), 'public');
  } finally {
    sqlite.close();
  }
});

test('Resend mailer posts to the Resend API and surfaces failures', async () => {
  const { createResendMailer, withMailerFromEnv } = await import('../workers/lib/mailer.ts');
  const calls: { url: string; init: RequestInit }[] = [];
  let status = 200;
  const mailer = createResendMailer('re_key', 'Acme <noreply@acme.test>', (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response('{"id":"1"}', { status });
  }) as unknown as typeof fetch);
  await mailer.send({ to: 'a@b.test', subject: 'S', text: 'T', html: '<p>T</p>' });
  assert.equal(calls[0].url, 'https://api.resend.com/emails');
  assert.equal((calls[0].init.headers as Record<string, string>).Authorization, 'Bearer re_key');
  assert.deepEqual(JSON.parse(String(calls[0].init.body)), { from: 'Acme <noreply@acme.test>', to: ['a@b.test'], subject: 'S', text: 'T', html: '<p>T</p>' });
  status = 422;
  const origError = console.error;
  console.error = () => undefined;
  try {
    await assert.rejects(() => mailer.send({ to: 'a@b.test', subject: 'S', text: 'T', html: 'T' }), /Email gagal dikirim/);
  } finally {
    console.error = origError;
  }
  const { env } = await setupEnv({ RESEND_API_KEY: 're_x' });
  assert.ok(withMailerFromEnv(env).MAILER);
  assert.equal(withMailerFromEnv({ ...env, RESEND_API_KEY: undefined }).MAILER, undefined);
});

test('run history (Riwayat pengujian): same title in one folder, newest first, access-checked', async () => {
  const { sqlite, env } = await setupEnv();
  try {
    const now = new Date().toISOString();
    const session = (userId: string, email: string, role = 'user') => {
      sqlite
        .prepare("INSERT INTO users (id, email, salt, password_hash, role, status, created_at) VALUES (?, ?, 'x', 'x', ?, 'active', ?)")
        .run(userId, email, role, now);
      const token = `tok-${userId}`;
      sqlite
        .prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)')
        .run(createHash('sha256').update(token).digest('hex'), userId, Date.now() + 3600_000);
      return `replay_session=${token}`;
    };
    const owner = session('u-owner', 'owner@example.com');
    const folderGuest = session('u-folder', 'folder@example.com');
    const recGuest = session('u-rec', 'rec@example.com');
    const stranger = session('u-none', 'none@example.com');
    const admin = session('u-admin', 'admin@example.com', 'admin');

    const P1 = 'a'.repeat(16);
    const P2 = 'b'.repeat(16);
    for (const p of [P1, P2]) {
      sqlite.prepare("INSERT INTO projects (id, name, path, owner_user_id, created_at) VALUES (?, ?, '', 'u-owner', ?)").run(p, `Folder ${p[0]}`, now);
    }
    const rid = (n: number) => String(n).padStart(20, '0');
    const addRun = (p: string, id: string, title: string, status: string, startedAt: string | null, deleted = false) =>
      sqlite
        .prepare('INSERT INTO runs (project_id, id, title, status, started_at, duration, deleted_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(p, id, title, status, startedAt, 4200, deleted ? now : null, startedAt || now);
    const T = 'login.spec.ts › Login berhasil';
    addRun(P1, rid(1), T, 'passed', '2026-12-20T01:00:00.000Z');
    addRun(P1, rid(2), T, 'failed', '2026-12-21T01:00:00.000Z');
    addRun(P1, rid(3), T, 'passed', '2026-12-22T01:00:00.000Z');
    addRun(P1, rid(4), T, 'passed', '2026-12-23T01:00:00.000Z', true); // deleted
    addRun(P1, rid(5), 'Skenario lain', 'failed', '2026-12-23T02:00:00.000Z');
    addRun(P2, rid(6), T, 'failed', '2026-12-23T03:00:00.000Z'); // same title, other folder
    sqlite
      .prepare("INSERT INTO user_shares (id, resource_type, project_id, run_scope, shared_with_user_id, granted_by_user_id, created_at) VALUES ('s1', 'folder', ?, '', 'u-folder', 'u-owner', ?)")
      .run(P1, now);
    sqlite
      .prepare("INSERT INTO user_shares (id, resource_type, project_id, run_scope, shared_with_user_id, granted_by_user_id, created_at) VALUES ('s2', 'recording', ?, ?, 'u-rec', 'u-owner', ?)")
      .run(P1, rid(2), now);

    const history = async (cookie: string, projectId: string, runId: string) => {
      const res = await appWorker.fetch(
        new Request(`https://app.example.workers.dev/api/replay/history?projectId=${projectId}&runId=${runId}`, { headers: { Cookie: cookie } }),
        env,
      );
      return { status: res.status, body: (await res.json()) as Record<string, unknown> & { attempts?: { runId: string; current: boolean }[] } };
    };

    const full = await history(owner, P1, rid(2));
    assert.equal(full.status, 200);
    assert.deepEqual(
      { title: full.body.title, total: full.body.total, passed: full.body.passed, failed: full.body.failed },
      { title: T, total: 3, passed: 2, failed: 1 },
    );
    assert.deepEqual(full.body.attempts, [
      { runId: rid(3), status: 'passed', startedAt: '2026-12-22T01:00:00.000Z', duration: 4200, current: false },
      { runId: rid(2), status: 'failed', startedAt: '2026-12-21T01:00:00.000Z', duration: 4200, current: true },
      { runId: rid(1), status: 'passed', startedAt: '2026-12-20T01:00:00.000Z', duration: 4200, current: false },
    ]);

    // Other folder: only its own attempt.
    const other = await history(owner, P2, rid(6));
    assert.equal(other.body.total, 1);
    assert.deepEqual(other.body.attempts?.map((a) => a.runId), [rid(6)]);

    // Folder share and admin see the whole folder history.
    assert.equal((await history(folderGuest, P1, rid(1))).body.total, 3);
    assert.equal((await history(admin, P1, rid(1))).body.total, 3);

    // A recording-only share sees just the attempts shared with them; other runs stay hidden.
    const rec = await history(recGuest, P1, rid(2));
    assert.equal(rec.status, 200);
    assert.equal(rec.body.total, 1);
    assert.deepEqual(rec.body.attempts?.map((a) => a.runId), [rid(2)]);
    assert.equal((await history(recGuest, P1, rid(3))).status, 403);

    // No access at all, deleted current run for non-owners, bad ids, no login.
    assert.equal((await history(stranger, P1, rid(2))).status, 403);
    assert.equal((await history(folderGuest, P1, rid(4))).status, 404);
    assert.equal((await history(owner, P1, 'nope')).status, 400);
    const anon = await appWorker.fetch(new Request(`https://app.example.workers.dev/api/replay/history?projectId=${P1}&runId=${rid(2)}`), env);
    assert.equal(anon.status, 401);
  } finally {
    sqlite.close();
  }
});

test('batches: batchId/batchLabel travel init → commit (HTTP + MCP), are validated, and group per folder with access', async () => {
  const { sqlite, env } = await setupEnv();
  try {
    const now = new Date().toISOString();
    const base = 'https://app.example.workers.dev';
    const session = (userId: string, email: string) => {
      sqlite
        .prepare("INSERT INTO users (id, email, salt, password_hash, role, status, created_at) VALUES (?, ?, 'x', 'x', 'user', 'active', ?)")
        .run(userId, email, now);
      const token = `tok-${userId}`;
      sqlite
        .prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)')
        .run(createHash('sha256').update(token).digest('hex'), userId, Date.now() + 3600_000);
      return `replay_session=${token}`;
    };
    const owner = session('u-owner', 'owner@example.com');
    const recGuest = session('u-rec', 'rec@example.com');
    const key = ((await (
      await appWorker.fetch(
        new Request(`${base}/api/auth/keys`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: owner },
          body: JSON.stringify({ name: 'ci', scopes: ['read', 'write'] }),
        }),
        env,
      )
    ).json()) as { key: string }).key;
    const auth = { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` };
    const httpInit = (body: Record<string, unknown>) =>
      appWorker.fetch(new Request(`${base}/api/replay/upload/init`, { method: 'POST', headers: auth, body: JSON.stringify(body) }), env);
    const mcp = async (name: string, args: Record<string, unknown>) => {
      const res = await appWorker.fetch(
        new Request(`${base}/mcp`, {
          method: 'POST',
          headers: auth,
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
        }),
        env,
      );
      const result = ((await res.json()) as { result: { content: { text: string }[]; isError?: boolean } }).result;
      return { isError: Boolean(result.isError), text: result.content[0].text };
    };
    const commit = async (uploadToken: string) => {
      const res = await appWorker.fetch(
        new Request(`${base}/api/replay/upload/commit`, { method: 'POST', headers: auth, body: JSON.stringify({ uploadToken, events: [] }) }),
        env,
      );
      assert.equal(res.status, 200);
      return (await res.json()) as { projectId: string; runId: string };
    };
    const folder = { projectName: 'web', projectPath: '/work/web', hasVideo: false };
    const upload = async (title: string, status: string, startedAt: string, batch: Record<string, string> = {}) => {
      const init = await httpInit({ ...folder, title, status, startedAt, ...batch });
      assert.equal(init.status, 200);
      return commit(((await init.json()) as { uploadToken: string }).uploadToken);
    };

    // HTTP init → commit carries the batch; an old-style upload (no batch) still works.
    const a1 = await upload('a.spec.ts › satu', 'passed', '2026-12-23T01:00:00.000Z', { batchId: 'gh-42-1', batchLabel: 'Regresi pagi' });
    const a2 = await upload('a.spec.ts › dua', 'failed', '2026-12-23T01:00:05.000Z', { batchId: 'gh-42-1', batchLabel: 'Regresi pagi' });
    const old = await upload('a.spec.ts › lama', 'passed', '2026-12-22T01:00:00.000Z');
    const row = (runId: string) =>
      sqlite.prepare('SELECT batch_id, batch_label FROM runs WHERE id = ?').get(runId) as { batch_id: string | null; batch_label: string | null };
    assert.deepEqual({ ...row(a1.runId) }, { batch_id: 'gh-42-1', batch_label: 'Regresi pagi' });
    assert.deepEqual({ ...row(old.runId) }, { batch_id: null, batch_label: null });
    const runJson = JSON.parse(await (await env.BUCKET.get(`recordings/${a2.projectId}/${a2.runId}/run.json`))!.text()) as Record<string, unknown>;
    assert.equal(runJson.batchId, 'gh-42-1');
    assert.equal(runJson.batchLabel, 'Regresi pagi');

    // MCP request_upload advertises and accepts the batch fields.
    const tools = await appWorker.fetch(
      new Request(`${base}/mcp`, { method: 'POST', headers: auth, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) }),
      env,
    );
    const toolList = ((await tools.json()) as { result: { tools: { name: string; inputSchema: { properties: Record<string, unknown> } }[] } }).result.tools;
    const props = toolList.find((t) => t.name === 'request_upload')!.inputSchema.properties;
    assert.ok(props.batchId && props.batchLabel);
    const viaMcp = await mcp('request_upload', { ...folder, title: 'b.spec.ts › mcp', status: 'passed', startedAt: '2026-12-23T05:00:00.000Z', batchId: 'b-2', batchLabel: '  Sore  ' });
    assert.equal(viaMcp.isError, false);
    const b1 = await commit((JSON.parse(viaMcp.text) as { uploadToken: string }).uploadToken);
    assert.deepEqual({ ...row(b1.runId) }, { batch_id: 'b-2', batch_label: 'Sore' });

    // Invalid batchId: bad characters, too long, wrong type — rejected before anything is stored.
    const pendingBefore = (sqlite.prepare('SELECT COUNT(*) AS n FROM pending_uploads').get() as { n: number }).n;
    for (const batchId of ['bad id!', 'x'.repeat(65), 'a/b', 42]) {
      const res = await httpInit({ ...folder, title: 'x', batchId });
      assert.equal(res.status, 400, String(batchId));
      assert.match(((await res.json()) as { error: string }).error, /batchId/);
    }
    assert.equal((await mcp('request_upload', { ...folder, title: 'x', batchId: 'no spaces' })).isError, true);
    assert.equal((sqlite.prepare('SELECT COUNT(*) AS n FROM pending_uploads').get() as { n: number }).n, pendingBefore);

    // Library payload exposes the fields; grouping: newest batch first, "Tanpa batch" last, counts per batch.
    const projects = async (cookie: string) =>
      (await (await appWorker.fetch(new Request(`${base}/api/replay/projects`, { headers: { Cookie: cookie } }), env)).json()) as {
        id: string;
        recordingsOnly?: boolean;
        runs: { id: string; title: string; status: string; startedAt?: string; duration?: number; batchId?: string; batchLabel?: string }[];
      }[];
    const web = (await projects(owner)).find((p) => p.id === a1.projectId)!;
    assert.equal(web.recordingsOnly, undefined);
    assert.equal(web.runs.find((r) => r.id === a1.runId)?.batchLabel, 'Regresi pagi');
    assert.equal(web.runs.find((r) => r.id === old.runId)?.batchId, undefined);
    const summary = (bs: RunBatch[]) => bs.map((b) => [b.batchId, b.label, b.startedAt, b.total, b.passed, b.failed, b.runs.map((r) => r.runId)]);
    // batches with a failure come first, then newest first; runs inside a batch keep the order they ran in
    assert.deepEqual(summary(groupBatches(web.runs)), [
      ['gh-42-1', 'Regresi pagi', '2026-12-23T01:00:00.000Z', 2, 1, 1, [a1.runId, a2.runId]],
      ['b-2', 'Sore', '2026-12-23T05:00:00.000Z', 1, 1, 0, [b1.runId]],
      [null, null, '2026-12-22T01:00:00.000Z', 1, 1, 0, [old.runId]],
    ]);

    // Recording-only share: the payload (and so the Batch tab) only holds the runs shared with them.
    sqlite
      .prepare("INSERT INTO user_shares (id, resource_type, project_id, run_scope, shared_with_user_id, granted_by_user_id, created_at) VALUES ('s1', 'recording', ?, ?, 'u-rec', 'u-owner', ?)")
      .run(a2.projectId, a2.runId, now);
    const guestWeb = (await projects(recGuest)).find((p) => p.id === a1.projectId)!;
    assert.deepEqual(summary(groupBatches(guestWeb.runs)), [['gh-42-1', 'Regresi pagi', '2026-12-23T01:00:05.000Z', 1, 0, 1, [a2.runId]]]);
    // ...and is flagged recordingsOnly, so the Player hides the batch playlist (no folder-level access).
    assert.equal(guestWeb.recordingsOnly, true);
  } finally {
    sqlite.close();
  }
});

test('groupBatches: endedAt is the latest start + duration, and says when it is not exact', () => {
  const run = (id: string, startedAt: string | null | undefined, duration: number | null | undefined, batchId: string | null = 'b') => ({ id, title: id, status: 'passed', startedAt, duration, batchId });
  const only = (...runs: ReturnType<typeof run>[]) => {
    const [g, ...rest] = groupBatches(runs);
    assert.equal(rest.length, 0);
    return { startedAt: g.startedAt, endedAt: g.endedAt, unknownEnds: g.unknownEnds };
  };
  const T0 = '2026-12-22T16:58:00.000Z';

  // Parallel workers: the run that started first ends last (and past midnight WIB).
  assert.deepEqual(only(run('late', '2026-12-22T16:59:00.000Z', 6000), run('long', T0, 185_000)), {
    startedAt: T0, endedAt: '2026-12-22T17:01:05.000Z', unknownEnds: 0,
  });
  // Duration 0 (a skipped test) is a real duration.
  assert.deepEqual(only(run('a', T0, 0)), { startedAt: T0, endedAt: T0, unknownEnds: 0 });

  // Unusable durations are unknown, not 0; the known end stays as a lower bound.
  for (const bad of [null, undefined, NaN, Infinity, -5, 1e300]) {
    assert.deepEqual(only(run('a', T0, 4000), run('b', T0, bad)), { startedAt: T0, endedAt: '2026-12-22T16:58:04.000Z', unknownEnds: 1 }, String(bad));
  }
  // ...raised to the start of the run without a duration when that is later.
  assert.deepEqual(only(run('a', T0, 4000), run('b', '2026-12-22T16:59:00.000Z', null)), { startedAt: T0, endedAt: '2026-12-22T16:59:00.000Z', unknownEnds: 1 });
  // A run without a usable start counts as unknown and never affects the times.
  for (const bad of [null, undefined, '', 'bukan tanggal']) {
    assert.deepEqual(only(run('b', bad, 9_000_000), run('a', T0, 4000)), { startedAt: T0, endedAt: '2026-12-22T16:58:04.000Z', unknownEnds: 1 }, String(bad));
  }
  // No run has a known end: nothing to show.
  assert.deepEqual(only(run('a', T0, null), run('b', '2026-12-22T16:59:00.000Z', null)), { startedAt: T0, endedAt: null, unknownEnds: 2 });
  assert.deepEqual(only(run('a', null, 4000)), { startedAt: null, endedAt: null, unknownEnds: 1 });

  // Different UTC offsets compare as instants: 00:30+07:00 on the 23rd is before 18:00Z on the 22nd.
  const wib = '2026-12-23T00:30:00.000+07:00';
  assert.deepEqual(only(run('utc', '2026-12-22T18:00:00.000Z', 1000), run('wib', wib, 1000)), { startedAt: wib, endedAt: '2026-12-22T18:00:01.000Z', unknownEnds: 0 });
  assert.deepEqual(groupBatches([run('1', wib, 1000, 'older'), run('2', '2026-12-22T18:00:00.000Z', 1000, 'newer'), run('3', null, 1000, 'no-start'), run('4', T0, 1000, null)]).map((b) => b.batchId), ['newer', 'older', 'no-start', null]);
});

test('sharing with an unregistered email invites them (pending account + share + email), respecting registration rules', async () => {
  const mails: { to: string; subject: string; text: string }[] = [];
  let failMail = false;
  const { sqlite, env } = await setupEnv({
    APP_NAME: 'Acme QA',
    SHARE_PUBLIC_URL: 'https://app.example.workers.dev',
    MAILER: {
      async send(m) {
        if (failMail) throw new Error('Email gagal dikirim.');
        mails.push(m);
      },
    },
  });
  const base = 'https://app.example.workers.dev';
  try {
    const now = new Date().toISOString();
    const session = (userId: string, email: string, role = 'user', status = 'active') => {
      sqlite
        .prepare("INSERT INTO users (id, email, salt, password_hash, role, status, created_at) VALUES (?, ?, 'x', 'x', ?, ?, ?)")
        .run(userId, email, role, status, now);
      const token = `tok-${userId}`;
      sqlite
        .prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)')
        .run(createHash('sha256').update(token).digest('hex'), userId, Date.now() + 3600_000);
      return `replay_session=${token}`;
    };
    const owner = session('u-owner', 'owner@acme.test');
    const admin = session('u-admin', 'admin@acme.test', 'admin');
    const P = 'c'.repeat(16);
    const PA = 'd'.repeat(16);
    const RUN = '1'.repeat(20);
    sqlite.prepare("INSERT INTO projects (id, name, path, owner_user_id, created_at) VALUES (?, 'Checkout QA', '', 'u-owner', ?)").run(P, now);
    sqlite.prepare("INSERT INTO projects (id, name, path, owner_user_id, created_at) VALUES (?, 'Admin folder', '', 'u-admin', ?)").run(PA, now);
    sqlite
      .prepare("INSERT INTO runs (project_id, id, title, status, started_at, duration, created_at) VALUES (?, ?, 'Bayar dengan kartu', 'passed', ?, 1000, ?)")
      .run(P, RUN, now, now);
    const setMode = (v: string) =>
      sqlite.prepare("INSERT INTO app_settings (key, value, updated_at) VALUES ('registration_mode', ?, 'x') ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(v);
    const call = (path: string, init: RequestInit = {}, cookie = '', e: WorkerEnv = env) =>
      appWorker.fetch(
        new Request(`${base}${path}`, {
          ...init,
          headers: { 'Content-Type': 'application/json', Origin: base, ...(cookie ? { Cookie: cookie } : {}), ...(init.headers || {}) },
        }),
        e,
      );
    const share = async (cookie: string, body: Record<string, unknown>, e: WorkerEnv = env) => {
      const res = await call('/api/replay/shares', { method: 'POST', body: JSON.stringify(body) }, cookie, e);
      return { status: res.status, body: (await res.json()) as { error?: string; invited?: boolean; item?: { id: string; email: string; status: string } } };
    };
    const list = async (cookie: string, projectId: string, runId = '') => {
      const res = await call(`/api/replay/shares?projectId=${projectId}${runId ? `&runId=${runId}` : ''}`, {}, cookie);
      return ((await res.json()) as { items: { email: string; status: string }[] }).items;
    };
    const userCount = (email: string) => Number((sqlite.prepare('SELECT COUNT(*) AS n FROM users WHERE email = ?').get(email) as { n: number }).n);
    const shareCount = () => Number((sqlite.prepare('SELECT COUNT(*) AS n FROM user_shares').get() as { n: number }).n);
    const linkToken = (text: string) => decodeURIComponent(/token=([^\s&]+)/.exec(text)![1]);

    // Public registration: the owner invites a brand-new email.
    setMode('public');
    const added = await share(owner, { projectId: P, email: ' New.Person@Else.test ' });
    assert.equal(added.status, 200);
    assert.equal(added.body.invited, true);
    assert.equal(added.body.item?.status, 'pending');
    assert.equal(added.body.item?.email, 'new.person@else.test');
    const newUser = sqlite.prepare("SELECT id, role, status FROM users WHERE email = 'new.person@else.test'").get() as { id: string; role: string; status: string };
    assert.deepEqual({ role: newUser.role, status: newUser.status }, { role: 'user', status: 'pending' });
    assert.equal(mails.length, 1);
    assert.equal(mails[0].to, 'new.person@else.test');
    assert.equal(mails[0].subject, 'owner@acme.test membagikan folder "Checkout QA" di Acme QA');
    assert.match(mails[0].text, /owner@acme\.test membagikan folder "Checkout QA" kepada Anda/);
    assert.match(mails[0].text, /https:\/\/app\.example\.workers\.dev\/login\?mode=invite&token=/);
    assert.deepEqual((await list(owner, P)).map((i) => [i.email, i.status]), [['new.person@else.test', 'pending']]);
    // Sharing again with the same pending person changes nothing and sends nothing.
    const again = await share(owner, { projectId: P, email: 'new.person@else.test' });
    assert.equal(again.body.invited, false);
    assert.equal(again.body.item?.id, added.body.item?.id);
    assert.equal(mails.length, 1);

    // An invalid email is refused.
    assert.equal((await share(owner, { projectId: P, email: 'not-an-email' })).status, 400);

    // Private registration: a non-admin owner may not create accounts…
    setMode('private');
    const denied = await share(owner, { projectId: P, email: 'stranger@else.test' });
    assert.equal(denied.status, 403);
    assert.match(denied.body.error || '', /undangan administrator/);
    assert.equal(userCount('stranger@else.test'), 0);
    // …but an admin owner may.
    const byAdmin = await share(admin, { projectId: PA, email: 'stranger@else.test' });
    assert.equal(byAdmin.status, 200);
    assert.equal(byAdmin.body.invited, true);
    assert.match(mails.at(-1)!.text, /admin@acme\.test membagikan folder "Admin folder"/);

    // An already-pending person (invited elsewhere) gets the share and a fresh invite naming this resource.
    const sharesBefore = shareCount();
    const toPending = await share(owner, { projectId: P, runId: RUN, email: 'stranger@else.test' });
    assert.equal(toPending.status, 200);
    assert.equal(toPending.body.invited, true);
    assert.equal(shareCount(), sharesBefore + 1);
    assert.equal(userCount('stranger@else.test'), 1);
    assert.match(mails.at(-1)!.text, /membagikan rekaman "Bayar dengan kartu"/);
    assert.deepEqual((await list(owner, P, RUN)).map((i) => [i.email, i.status]), [['stranger@else.test', 'pending']]);

    // Public with an allowlist: only matching emails.
    setMode('public');
    sqlite.prepare("INSERT INTO email_allowlist (id, pattern, created_at) VALUES ('al1', '@team.test', ?)").run(now);
    assert.equal((await share(owner, { projectId: P, email: 'other@else.test' })).status, 403);
    assert.equal(userCount('other@else.test'), 0);
    assert.equal((await share(owner, { projectId: P, email: 'mate@team.test' })).status, 200);

    // No mailer: 503 and nothing stored.
    const before = shareCount();
    const noMail = await share(owner, { projectId: P, email: 'friend@team.test' }, { ...env, MAILER: undefined });
    assert.equal(noMail.status, 503);
    assert.equal(userCount('friend@team.test'), 0);
    assert.equal(shareCount(), before);
    // Mailer failure: the new account and its share are rolled back.
    failMail = true;
    assert.equal((await share(owner, { projectId: P, email: 'friend@team.test' })).status, 400);
    assert.equal(userCount('friend@team.test'), 0);
    assert.equal(shareCount(), before);
    failMail = false;

    // Blocked accounts still cannot receive shares; active ones are shared without an email.
    session('u-blocked', 'blocked@team.test', 'user', 'blocked');
    const blocked = await share(owner, { projectId: P, email: 'blocked@team.test' });
    assert.equal(blocked.status, 400);
    assert.equal(blocked.body.error, 'Akun pengguna tersebut belum aktif atau sedang diblokir.');
    session('u-active', 'active@team.test');
    const mailsBefore = mails.length;
    const active = await share(owner, { projectId: P, email: 'active@team.test' });
    assert.deepEqual([active.body.invited, active.body.item?.status], [false, 'active']);
    assert.equal(mails.length, mailsBefore);

    // Resend: only for a pending person who has this share, by someone with write access.
    const resend = (cookie: string, body: Record<string, unknown>) => call('/api/replay/shares/resend', { method: 'POST', body: JSON.stringify(body) }, cookie);
    const firstToken = linkToken(mails[0].text);
    assert.equal((await resend(owner, { projectId: P, email: 'new.person@else.test' })).status, 200);
    assert.equal(mails.at(-1)!.to, 'new.person@else.test');
    assert.match(mails.at(-1)!.text, /folder "Checkout QA"/);
    const inviteToken = linkToken(mails.at(-1)!.text);
    assert.equal((await resend(owner, { projectId: P, email: 'active@team.test' })).status, 400);
    assert.equal((await resend(owner, { projectId: P, email: 'nobody@team.test' })).status, 404);
    assert.equal((await resend(admin, { projectId: P, email: 'new.person@else.test' })).status, 403);

    // Accepting the (latest) invite activates the account and the shared folder is already there.
    assert.equal((await call('/api/auth/accept-invite', { method: 'POST', body: JSON.stringify({ token: firstToken, password: 'newpass123' }) })).status, 400);
    const accepted = await call('/api/auth/accept-invite', { method: 'POST', body: JSON.stringify({ token: inviteToken, password: 'newpass123' }) });
    assert.equal(accepted.status, 200);
    const inviteeCookie = (accepted.headers.get('set-cookie') || '').split(';')[0];
    const projects = (await (await call('/api/replay/projects', {}, inviteeCookie)).json()) as { id: string; access: string; runs: { id: string }[] }[];
    assert.deepEqual(projects.map((p) => [p.id, p.access, p.runs.map((r) => r.id)]), [[P, 'shared', [RUN]]]);
    assert.equal((await list(owner, P)).find((i) => i.email === 'new.person@else.test')?.status, 'active');

    // A non-admin cannot pile up unanswered invitations.
    for (let i = 0; i < 20; i++) {
      sqlite.prepare("INSERT INTO users (id, email, salt, password_hash, role, status, created_at) VALUES (?, ?, 'x', 'x', 'user', 'pending', ?)").run(`u-p${i}`, `p${i}@team.test`, now);
      sqlite
        .prepare("INSERT INTO user_shares (id, resource_type, project_id, run_scope, shared_with_user_id, granted_by_user_id, created_at) VALUES (?, 'folder', ?, '', ?, 'u-owner', ?)")
        .run(`sp${i}`, P, `u-p${i}`, now);
    }
    const capped = await share(owner, { projectId: P, email: 'one-more@team.test' });
    assert.equal(capped.status, 429);
    assert.equal(userCount('one-more@team.test'), 0);
    sqlite.prepare("DELETE FROM users WHERE id LIKE 'u-p%'").run();

    // Removing a pending share works through the usual DELETE; the pending account stays (it may have other shares).
    const pendingShare = (await list(owner, P, RUN))[0] as unknown as { id: string };
    assert.equal((await call(`/api/replay/shares?id=${pendingShare.id}`, { method: 'DELETE' }, owner)).status, 200);
    assert.deepEqual(await list(owner, P, RUN), []);
    assert.equal(userCount('stranger@else.test'), 1);
  } finally {
    sqlite.close();
  }
});

test('share invitations: at most 3 emails per recipient per hour for non-admins; a concurrent account creation is absorbed', async () => {
  const mails: { to: string }[] = [];
  const { sqlite, env } = await setupEnv({ MAILER: { async send(m) { mails.push(m); } } });
  const base = 'https://app.example.workers.dev';
  try {
    const now = new Date().toISOString();
    const session = (userId: string, email: string, role = 'user') => {
      sqlite
        .prepare("INSERT INTO users (id, email, salt, password_hash, role, status, created_at) VALUES (?, ?, 'x', 'x', ?, 'active', ?)")
        .run(userId, email, role, now);
      const token = `tok-${userId}`;
      sqlite
        .prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)')
        .run(createHash('sha256').update(token).digest('hex'), userId, Date.now() + 3600_000);
      return `replay_session=${token}`;
    };
    const owner = session('u-owner', 'owner@acme.test');
    const admin = session('u-admin', 'admin@acme.test', 'admin');
    const P = 'c'.repeat(16);
    const PA = 'd'.repeat(16);
    sqlite.prepare("INSERT INTO projects (id, name, path, owner_user_id, created_at) VALUES (?, 'Checkout QA', '', 'u-owner', ?)").run(P, now);
    sqlite.prepare("INSERT INTO projects (id, name, path, owner_user_id, created_at) VALUES (?, 'Admin folder', '', 'u-admin', ?)").run(PA, now);
    sqlite.prepare("INSERT INTO app_settings (key, value, updated_at) VALUES ('registration_mode', 'public', 'x')").run();
    const call = (p: string, body: Record<string, unknown>, cookie: string, e: WorkerEnv = env) =>
      appWorker.fetch(
        new Request(`${base}${p}`, { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json', Origin: base, Cookie: cookie } }),
        e,
      );

    // New invite + 2 resends = 3 emails to one address; the 4th within the hour is refused.
    assert.equal((await call('/api/replay/shares', { projectId: P, email: 'target@else.test' }, owner)).status, 200);
    assert.equal((await call('/api/replay/shares/resend', { projectId: P, email: 'target@else.test' }, owner)).status, 200);
    assert.equal((await call('/api/replay/shares/resend', { projectId: P, email: 'target@else.test' }, owner)).status, 200);
    const limited = await call('/api/replay/shares/resend', { projectId: P, email: 'target@else.test' }, owner);
    assert.equal(limited.status, 429);
    assert.match(((await limited.json()) as { error: string }).error, /terlalu sering dikirim/);
    assert.equal(mails.filter((m) => m.to === 'target@else.test').length, 3);
    // The limit counts per recipient across actors; admins are exempt.
    const adminShare = await call('/api/replay/shares', { projectId: PA, email: 'target@else.test' }, admin);
    assert.equal(adminShare.status, 200);
    assert.equal(mails.filter((m) => m.to === 'target@else.test').length, 4);
    // Other recipients are unaffected.
    assert.equal((await call('/api/replay/shares', { projectId: P, email: 'other@else.test' }, owner)).status, 200);
    const reset = sqlite.prepare("SELECT reset_at FROM auth_rate_limits WHERE key = 'share-invite-to:target@else.test'").get() as { reset_at: number };
    assert.ok(reset.reset_at - Date.now() > 50 * 60_000, 'recipient window lasts an hour');

    // Race: another request creates the pending account between our lookup and our insert.
    const raceEmail = 'race@else.test';
    let armed = true;
    const realDb = env.DB;
    const racingDb: D1Database = {
      ...realDb,
      prepare(sql: string) {
        const stmt = realDb.prepare(sql);
        if (sql !== 'SELECT id, email, status FROM users WHERE email = ?') return stmt;
        return {
          ...stmt,
          bind(...values: unknown[]) {
            const bound = stmt.bind(...values);
            if (!armed || values[0] !== raceEmail) return bound;
            return {
              ...bound,
              async first() {
                armed = false;
                sqlite
                  .prepare("INSERT INTO users (id, email, salt, password_hash, role, status, created_at) VALUES ('u-race', ?, 'x', 'x', 'user', 'pending', ?)")
                  .run(raceEmail, now);
                return null;
              },
            } as D1PreparedStatement;
          },
        } as D1PreparedStatement;
      },
    };
    const raced = await call('/api/replay/shares', { projectId: P, email: raceEmail }, owner, { ...env, DB: racingDb });
    assert.equal(armed, false);
    assert.equal(raced.status, 200);
    const racedBody = (await raced.json()) as { invited: boolean; item: { userId: string; status: string } };
    assert.deepEqual([racedBody.invited, racedBody.item.userId, racedBody.item.status], [true, 'u-race', 'pending']);
    assert.equal(Number((sqlite.prepare('SELECT COUNT(*) AS n FROM users WHERE email = ?').get(raceEmail) as { n: number }).n), 1);
    assert.equal(mails.at(-1)!.to, raceEmail);
  } finally {
    sqlite.close();
  }
});

test('Panduan images via guideUploadUrls: init validates names, PUT (proxy + presigned), commit verifies, inline still works', async () => {
  const { sqlite, env } = await setupEnv();
  try {
    const now = new Date().toISOString();
    const base = 'https://app.example.workers.dev';
    sqlite
      .prepare("INSERT INTO users (id, email, salt, password_hash, role, status, created_at) VALUES ('u-g', 'g@example.com', 'x', 'x', 'user', 'active', ?)")
      .run(now);
    sqlite
      .prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)')
      .run(createHash('sha256').update('tok-g').digest('hex'), 'u-g', Date.now() + 3600_000);
    const key = ((await (
      await appWorker.fetch(
        new Request(`${base}/api/auth/keys`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: 'replay_session=tok-g' },
          body: JSON.stringify({ name: 'ci', scopes: ['read', 'write'] }),
        }),
        env,
      )
    ).json()) as { key: string }).key;
    const auth = { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` };
    type Init = { uploadToken: string; projectId: string; runId: string; guideUploadUrls: Record<string, string> };
    const init = (body: Record<string, unknown>, e: WorkerEnv = env) =>
      appWorker.fetch(new Request(`${base}/api/replay/upload/init`, { method: 'POST', headers: auth, body: JSON.stringify(body) }), e);
    const commit = async (body: Record<string, unknown>) => {
      const res = await appWorker.fetch(new Request(`${base}/api/replay/upload/commit`, { method: 'POST', headers: auth, body: JSON.stringify(body) }), env);
      assert.equal(res.status, 200);
      return (await res.json()) as { guideSteps: number; guideImages: number; guideMissingImages?: string[]; hasVideo: boolean; skema: boolean };
    };
    const folder = { projectName: 'web', projectPath: '/work/web', hasVideo: false, title: 'guide.spec.ts › alur' };
    const webp = (size = 64) => {
      const b = new Uint8Array(size);
      b.set([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);
      return b;
    };
    const jpg = (size = 32) => {
      const b = new Uint8Array(size);
      b.set([0xff, 0xd8, 0xff, 0xe0]);
      return b;
    };
    const step = (n: number, image: string | null) => ({
      n, text: `Langkah ${n}`, action: 'click', waktu: now, url: 'https://app.test/', image,
      viewport: { w: 1280, h: 720 }, box: { x: 1, y: 2, w: 3, h: 4 }, point: { x: 2, y: 3 },
    });
    const storedGuide = async (pid: string, rid: string) =>
      JSON.parse(await (await env.BUCKET.get(`recordings/${pid}/${rid}/guide.json`))!.text()) as { steps: { image: string | null }[] };

    // Invalid names / types / too many → 400 before anything is stored.
    for (const guideImages of [['x.png'], ['1.webp'], ['../001.webp'], '001.webp', [42], Array.from({ length: 301 }, (_, i) => `${String(i).padStart(3, '0')}.webp`)]) {
      const res = await init({ ...folder, guideImages });
      assert.equal(res.status, 400, JSON.stringify(guideImages).slice(0, 40));
      assert.match(((await res.json()) as { error: string }).error, /guideImages|gambar panduan/i);
    }
    assert.equal((sqlite.prepare('SELECT COUNT(*) AS n FROM pending_uploads').get() as { n: number }).n, 0);
    // No guideImages → empty map (older clients unaffected).
    assert.deepEqual(((await (await init(folder)).json()) as Init).guideUploadUrls, {});

    // 1. Without S3 credentials: URLs point at the Worker proxy route, which checks size + magic bytes.
    const res1 = await init({ ...folder, guideImages: ['001.webp', '002.jpg', '003.webp', '001.webp'] });
    assert.equal(res1.status, 200);
    const a = (await res1.json()) as Init;
    assert.deepEqual(Object.keys(a.guideUploadUrls), ['001.webp', '002.jpg', '003.webp']);
    assert.equal(a.guideUploadUrls['001.webp'], `${base}/api/replay/upload/${a.uploadToken}/guide/001.webp`);
    const put = (url: string, body: Uint8Array<ArrayBuffer>, type = 'image/webp') =>
      appWorker.fetch(new Request(url, { method: 'PUT', headers: { 'Content-Type': type }, body }), env);
    assert.equal((await put(a.guideUploadUrls['001.webp'], webp())).status, 200);
    assert.equal((await put(a.guideUploadUrls['002.jpg'], webp(), 'image/jpeg')).status, 400); // wrong magic for .jpg
    assert.equal((await put(a.guideUploadUrls['002.jpg'], jpg(1024 * 1024 + 1), 'image/jpeg')).status, 413);
    assert.equal((await put(`${base}/api/replay/upload/${'A'.repeat(43)}/guide/001.webp`, webp())).status, 401);
    // Only names requested at init: 004.webp was not requested.
    assert.equal((await put(`${base}/api/replay/upload/${a.uploadToken}/guide/004.webp`, webp())).status, 400);
    // Chunked body without Content-Length is still cut off past 1 MB.
    const chunked = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(webp(600 * 1024));
        c.enqueue(new Uint8Array(600 * 1024));
        c.close();
      },
    });
    const chunkedRes = await appWorker.fetch(
      new Request(a.guideUploadUrls['003.webp'], { method: 'PUT', body: chunked, duplex: 'half' } as RequestInit & { duplex: 'half' }),
      env,
    );
    assert.equal(chunkedRes.status, 413);
    // An object that bypassed the checks (e.g. a presigned PUT) with the wrong content is rejected at commit.
    const gk = (name: string) => `recordings/${a.projectId}/${a.runId}/guide/${name}`;
    await env.BUCKET.put(gk('003.webp'), jpg());
    const c1 = await commit({ uploadToken: a.uploadToken, events: [], guide: { v: 1, steps: [step(1, '001.webp'), step(2, '002.jpg'), step(3, '003.webp'), step(4, null)] } });
    assert.equal(c1.guideSteps, 4);
    assert.equal(c1.guideImages, 1);
    assert.deepEqual(c1.guideMissingImages, ['002.jpg', '003.webp']);
    assert.deepEqual((await storedGuide(a.projectId, a.runId)).steps.map((s) => s.image), ['001.webp', null, null, null]);
    assert.ok(await env.BUCKET.head(gk('001.webp')));
    assert.equal(await env.BUCKET.head(gk('003.webp')), null); // invalid upload deleted
    const img = await appWorker.fetch(new Request(`${base}/replay-files/${a.projectId}/${a.runId}/guide/001.webp`, { headers: { Cookie: 'replay_session=tok-g' } }), env);
    assert.equal(img.status, 200);
    assert.equal(img.headers.get('content-type'), 'image/webp');

    // 2. With S3 credentials: presigned R2 PUT URLs per image (same mechanism/expiry as the video URL).
    const r2Env: WorkerEnv = { ...env, R2_ACCOUNT_ID: 'acct123456', R2_BUCKET_NAME: 'replay-recordings', R2_ACCESS_KEY_ID: 'k', R2_SECRET_ACCESS_KEY: 's' };
    const res2 = await init({ ...folder, title: 'guide.spec.ts › presigned', hasVideo: true, guideImages: ['001.webp', '002.webp'] }, r2Env);
    const b = (await res2.json()) as Init & { uploadUrl: string };
    const signed = new URL(b.guideUploadUrls['002.webp']);
    // With presigned URLs issued, the Worker fallback route is closed.
    const viaWorker = await appWorker.fetch(
      new Request(`${base}/api/replay/upload/${b.uploadToken}/guide/001.webp`, { method: 'PUT', body: webp() }),
      r2Env,
    );
    assert.equal(viaWorker.status, 400);
    assert.equal(signed.hostname, 'acct123456.r2.cloudflarestorage.com');
    assert.equal(signed.pathname, `/replay-recordings/recordings/${b.projectId}/${b.runId}/guide/002.webp`);
    assert.equal(signed.searchParams.get('X-Amz-Expires'), new URL(b.uploadUrl).searchParams.get('X-Amz-Expires'));
    assert.match(signed.searchParams.get('X-Amz-Signature') || '', /^[a-f0-9]{64}$/);
    // Simulate the client's PUTs to R2: 001 fine, 002 too large (no guideImageBytes → size not locked).
    await env.BUCKET.put(`recordings/${b.projectId}/${b.runId}/video.webm`, new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3]));
    await env.BUCKET.put(`recordings/${b.projectId}/${b.runId}/guide/001.webp`, webp());
    await env.BUCKET.put(`recordings/${b.projectId}/${b.runId}/guide/002.webp`, webp(1024 * 1024 + 1));
    const c2 = await commit({
      uploadToken: b.uploadToken,
      events: [{ langkah: 'Klik', waktu: now }],
      skema: { langkah: ['Klik'], ekspektasi: [], bukti: null },
      guide: { v: 1, steps: [step(1, '001.webp'), step(2, '002.webp')] },
    });
    assert.deepEqual([c2.guideSteps, c2.guideImages, c2.guideMissingImages, c2.hasVideo, c2.skema], [2, 1, ['002.webp'], true, true]);
    assert.equal(await env.BUCKET.head(`recordings/${b.projectId}/${b.runId}/guide/002.webp`), null);

    // 3. Inline base64 images keep working, and can be mixed with uploaded ones.
    const c = (await (await init({ ...folder, title: 'guide.spec.ts › inline', guideImages: ['002.webp'] })).json()) as Init;
    assert.equal((await put(c.guideUploadUrls['002.webp'], webp())).status, 200);
    const c3 = await commit({
      uploadToken: c.uploadToken,
      guide: { v: 1, steps: [step(1, '001.jpg'), step(2, '002.webp')], images: { '001.jpg': Buffer.from(jpg()).toString('base64') } },
    });
    assert.deepEqual([c3.guideSteps, c3.guideImages, c3.guideMissingImages], [2, 2, undefined]);
    assert.deepEqual((await storedGuide(c.projectId, c.runId)).steps.map((s) => s.image), ['001.jpg', '002.webp']);
    // No guide at all → guideSteps 0.
    const d = (await (await init({ ...folder, title: 'guide.spec.ts › tanpa' })).json()) as Init;
    assert.equal((await commit({ uploadToken: d.uploadToken })).guideSteps, 0);

    // 5. Stale images: re-uploading the same runId never reuses an old object. A requested name that is not PUT
    // again (old object deleted at init) and an unrequested name still in the bucket both end up missing.
    const reInit = async (guideImages: string[]) =>
      (await (await init({ ...folder, title: 'guide.spec.ts › ulang', runId: 'ab'.repeat(10), guideImages })).json()) as Init;
    const r1 = await reInit(['001.webp', '002.webp']);
    await put(r1.guideUploadUrls['001.webp'], webp());
    await put(r1.guideUploadUrls['002.webp'], webp());
    assert.equal((await commit({ uploadToken: r1.uploadToken, guide: { v: 1, steps: [step(1, '001.webp'), step(2, '002.webp')] } })).guideImages, 2);
    const r2 = await reInit(['001.webp']);
    assert.equal(await env.BUCKET.head(`recordings/${r2.projectId}/${r2.runId}/guide/001.webp`), null); // cleared at init
    const c5 = await commit({ uploadToken: r2.uploadToken, guide: { v: 1, steps: [step(1, '001.webp'), step(2, '002.webp')] } });
    assert.deepEqual([c5.guideImages, c5.guideMissingImages], [0, ['001.webp', '002.webp']]);
    assert.equal(await env.BUCKET.head(`recordings/${r2.projectId}/${r2.runId}/guide/002.webp`), null); // stale, removed

    // 4. MCP request_upload accepts guideImages and returns guideUploadUrls; invalid names are an error.
    const mcp = async (args: Record<string, unknown>) => {
      const r = await appWorker.fetch(
        new Request(`${base}/mcp`, {
          method: 'POST',
          headers: auth,
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'request_upload', arguments: args } }),
        }),
        env,
      );
      return ((await r.json()) as { result: { content: { text: string }[]; isError?: boolean } }).result;
    };
    const viaMcp = await mcp({ ...folder, title: 'mcp', guideImages: ['001.webp'] });
    assert.ok(!viaMcp.isError);
    assert.deepEqual(Object.keys((JSON.parse(viaMcp.content[0].text) as Init).guideUploadUrls), ['001.webp']);
    assert.equal((await mcp({ ...folder, title: 'mcp', guideImages: ['nope.gif'] })).isError, true);
  } finally {
    sqlite.close();
  }
});

test('presigned uploads: Content-Type/Content-Length signed, sizes validated at init, video checked at commit', async () => {
  const { sqlite, env } = await setupEnv();
  try {
    const now = new Date().toISOString();
    const base = 'https://app.example.workers.dev';
    sqlite
      .prepare("INSERT INTO users (id, email, salt, password_hash, role, status, created_at) VALUES ('u-p', 'p@example.com', 'x', 'x', 'user', 'active', ?)")
      .run(now);
    sqlite
      .prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)')
      .run(createHash('sha256').update('tok-p').digest('hex'), 'u-p', Date.now() + 3600_000);
    const key = ((await (
      await appWorker.fetch(
        new Request(`${base}/api/auth/keys`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: 'replay_session=tok-p' },
          body: JSON.stringify({ name: 'ci', scopes: ['read', 'write'] }),
        }),
        env,
      )
    ).json()) as { key: string }).key;
    const auth = { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` };
    type Upload = { url: string; contentType: string; bytes?: number };
    type Init = {
      uploadToken: string; uploadUrl: string; contentType: string | null; videoBytes?: number; projectId: string; runId: string;
      guideUploadUrls: Record<string, string>; guideUploads: Record<string, Upload>; error?: string;
    };
    const r2Env: WorkerEnv = { ...env, R2_ACCOUNT_ID: 'acct123456', R2_BUCKET_NAME: 'replay-recordings', R2_ACCESS_KEY_ID: 'k', R2_SECRET_ACCESS_KEY: 's' };
    const init = (body: Record<string, unknown>, e: WorkerEnv = env) =>
      appWorker.fetch(new Request(`${base}/api/replay/upload/init`, { method: 'POST', headers: auth, body: JSON.stringify(body) }), e);
    const commit = (body: Record<string, unknown>) =>
      appWorker.fetch(new Request(`${base}/api/replay/upload/commit`, { method: 'POST', headers: auth, body: JSON.stringify(body) }), env);
    const folder = { projectName: 'web', projectPath: '/work/presign', title: 'presign.spec.ts › alur' };
    const signedHeaders = (u: string) => new URL(u).searchParams.get('X-Amz-SignedHeaders');

    // 1. Sizes given → content-length;content-type;host; without sizes → content-type;host.
    const res = await init(
      { ...folder, videoExt: 'mp4', videoBytes: 1234, guideImages: ['001.webp', '002.jpg'], guideImageBytes: { '001.webp': 100 } },
      r2Env,
    );
    assert.equal(res.status, 200);
    const a = (await res.json()) as Init;
    assert.equal(a.contentType, 'video/mp4');
    assert.equal(a.videoBytes, 1234);
    assert.equal(signedHeaders(a.uploadUrl), 'content-length;content-type;host');
    assert.deepEqual(
      Object.fromEntries(Object.entries(a.guideUploads).map(([n, u]) => [n, [u.contentType, u.bytes, signedHeaders(u.url), u.url === a.guideUploadUrls[n]]])),
      { '001.webp': ['image/webp', 100, 'content-length;content-type;host', true], '002.jpg': ['image/jpeg', undefined, 'content-type;host', true] },
    );
    const plain = (await (await init({ ...folder, title: 'tanpa ukuran' }, r2Env)).json()) as Init;
    assert.equal(signedHeaders(plain.uploadUrl), 'content-type;host');
    assert.equal(plain.videoBytes, undefined);
    // Different locks → different signatures for the same key and time window.
    assert.notEqual(new URL(a.uploadUrl).searchParams.get('X-Amz-Signature'), new URL(plain.uploadUrl).searchParams.get('X-Amz-Signature'));

    // 2. Size validation at init: nothing is stored for a rejected request.
    const pendingBefore = (sqlite.prepare('SELECT COUNT(*) AS n FROM pending_uploads').get() as { n: number }).n;
    const bad: [Record<string, unknown>, number, RegExp][] = [
      [{ videoBytes: RECORDING_MAX_BYTES + 1 }, 413, /500 MB/],
      [{ videoBytes: 0 }, 400, /videoBytes/],
      [{ videoBytes: 1.5 }, 400, /videoBytes/],
      [{ videoBytes: '10' }, 400, /videoBytes/],
      [{ guideImages: ['001.webp'], guideImageBytes: { '001.webp': 1024 * 1024 + 1 } }, 413, /melebihi batas 1 MB/],
      [{ guideImages: ['001.webp'], guideImageBytes: { '002.webp': 10 } }, 400, /tidak ada di guideImages/],
      [{ guideImages: ['001.webp'], guideImageBytes: [10] }, 400, /guideImageBytes/],
      [
        // The limit is for the video and the images together.
        { videoBytes: RECORDING_MAX_BYTES - 100, guideImages: ['001.webp', '002.webp'], guideImageBytes: { '001.webp': 60, '002.webp': 60 } },
        413,
        /500 MB/,
      ],
    ];
    for (const [extra, status, msg] of bad) {
      const r = await init({ ...folder, ...extra }, r2Env);
      assert.equal(r.status, status, JSON.stringify(extra).slice(0, 60));
      assert.match(((await r.json()) as Init).error || '', msg);
    }
    assert.equal((sqlite.prepare('SELECT COUNT(*) AS n FROM pending_uploads').get() as { n: number }).n, pendingBefore);
    // hasVideo:false ignores videoBytes; a declared video that would cross the storage cap → 507.
    assert.equal((await init({ ...folder, hasVideo: false, videoBytes: RECORDING_MAX_BYTES * 2 })).status, 200);
    assert.equal((await init({ ...folder, videoBytes: 1000 }, { ...env, R2_MAX_BYTES: '500' })).status, 507);

    // 3. Commit checks the stored video: oversize → 413, wrong magic → 400; the object is deleted, the token stays.
    const b = (await (await init({ ...folder, title: 'video check' })).json()) as Init;
    const vkey = `recordings/${b.projectId}/${b.runId}/video.webm`;
    await env.BUCKET.put(vkey, new TextEncoder().encode('<html>not a video</html>'));
    const wrong = await commit({ uploadToken: b.uploadToken, events: [] });
    assert.equal(wrong.status, 400);
    assert.match(((await wrong.json()) as Init).error || '', /\.webm/);
    assert.equal(await env.BUCKET.head(vkey), null);
    await env.BUCKET.put(vkey, new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 1, 2]));
    const realBucket = env.BUCKET;
    env.BUCKET = {
      ...realBucket,
      head: async (k: string) => (k === vkey ? { key: k, size: RECORDING_MAX_BYTES + 1 } : realBucket.head(k)),
    } as R2Bucket;
    const big = await commit({ uploadToken: b.uploadToken, events: [] });
    env.BUCKET = realBucket;
    assert.equal(big.status, 413);
    assert.equal(await env.BUCKET.head(vkey), null);
    // The images get what the video leaves: of two images only the first still fits. Both count as used storage.
    const c = (await (await init({ ...folder, title: 'budget', guideImages: ['001.webp', '002.webp'] })).json()) as Init;
    const ckey = `recordings/${c.projectId}/${c.runId}`;
    const picture = new TextEncoder().encode('RIFF....WEBP' + 'x'.repeat(48)); // 60 bytes
    await env.BUCKET.put(`${ckey}/video.webm`, new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 1, 2]));
    for (const name of ['001.webp', '002.webp']) await env.BUCKET.put(`${ckey}/guide/${name}`, picture);
    env.BUCKET = {
      ...realBucket,
      head: async (k: string) => (k === `${ckey}/video.webm` ? { key: k, size: RECORDING_MAX_BYTES - 100 } : realBucket.head(k)),
    } as R2Bucket;
    const steps = [1, 2].map((n) => ({ n, text: `langkah ${n}`, action: 'click', image: `00${n}.webp` }));
    const tight = await commit({ uploadToken: c.uploadToken, events: [], guide: { v: 1, steps } });
    env.BUCKET = realBucket;
    assert.equal(tight.status, 200);
    const stored = (await tight.json()) as { guideImages: number; guideMissingImages: string[] };
    assert.equal(stored.guideImages, 1);
    assert.deepEqual(stored.guideMissingImages, ['002.webp']);
    assert.equal((sqlite.prepare('SELECT video_bytes AS n FROM runs WHERE id = ?').get(c.runId) as { n: number }).n, RECORDING_MAX_BYTES - 40);
    sqlite.prepare('DELETE FROM runs WHERE id = ?').run(c.runId); // back under the storage cap
    // A valid video through the (size/type-checked) Worker route; the same token still commits.
    const put = await appWorker.fetch(
      new Request(b.uploadUrl, { method: 'PUT', headers: { 'Content-Type': 'video/webm' }, body: new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 9, 9]) }),
      env,
    );
    assert.equal(put.status, 200);
    const ok = await commit({ uploadToken: b.uploadToken, events: [] });
    assert.equal(ok.status, 200);
    assert.equal(((await ok.json()) as { hasVideo: boolean }).hasVideo, true);
    // Re-upload of the same runId whose PUT never arrived: the object is the live run's video. Even if it fails
    // the new checks (e.g. an older upload), commit rejects WITHOUT deleting it.
    const again = (await (await init({ ...folder, title: 'video check', runId: b.runId })).json()) as Init;
    assert.equal(again.runId, b.runId);
    const legacy = new TextEncoder().encode('legacy video bytes');
    await env.BUCKET.put(vkey, legacy); // stands in for a live video the new checks would refuse
    const notReceived = await commit({ uploadToken: again.uploadToken, events: [] });
    assert.equal(notReceived.status, 400);
    assert.match(((await notReceived.json()) as Init).error || '', /belum diterima/);
    assert.equal((await env.BUCKET.head(vkey))?.size, legacy.byteLength); // live video kept

    // mp4: an ISO-BMFF box type at offset 4 passes.
    const m = (await (await init({ ...folder, title: 'mp4', videoExt: 'mp4' })).json()) as Init;
    await env.BUCKET.put(`recordings/${m.projectId}/${m.runId}/video.mp4`, new Uint8Array([0, 0, 0, 0x20, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]));
    assert.equal((await commit({ uploadToken: m.uploadToken })).status, 200);

    // 4. MCP request_upload advertises and forwards the size fields.
    const tools = ((await (
      await appWorker.fetch(new Request(`${base}/mcp`, { method: 'POST', headers: auth, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) }), env)
    ).json()) as { result: { tools: { name: string; inputSchema: { properties: Record<string, unknown> } }[] } }).result.tools;
    const props = tools.find((t) => t.name === 'request_upload')!.inputSchema.properties;
    const { videoBytes, guideImages, guideImageBytes } = props as Record<string, { maximum?: number; maxItems?: number; additionalProperties?: { maximum: number } }>;
    // the schema must allow what the server accepts: clients check their arguments against it
    assert.deepEqual([videoBytes.maximum, guideImages.maxItems, guideImageBytes.additionalProperties?.maximum], [RECORDING_MAX_BYTES, GUIDE_MAX_UPLOAD_IMAGES, GUIDE_MAX_IMAGE_BYTES]);
    const viaMcp = await appWorker.fetch(
      new Request(`${base}/mcp`, {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({
          jsonrpc: '2.0', id: 2, method: 'tools/call',
          params: { name: 'request_upload', arguments: { ...folder, title: 'mcp', videoBytes: RECORDING_MAX_BYTES + 1 } },
        }),
      }),
      env,
    );
    assert.equal(((await viaMcp.json()) as { result: { isError?: boolean } }).result.isError, true);
  } finally {
    sqlite.close();
  }
});

test('sweepExpiredUploads: deletes orphaned objects of expired sessions, keeps live run files, grace + batch, cron wired', async () => {
  const { sqlite, env } = await setupEnv();
  try {
    const nowIso = new Date().toISOString();
    const base = 'https://app.example.workers.dev';
    sqlite
      .prepare("INSERT INTO users (id, email, salt, password_hash, role, status, created_at) VALUES ('u-s', 's@example.com', 'x', 'x', 'user', 'active', ?)")
      .run(nowIso);
    sqlite
      .prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)')
      .run(createHash('sha256').update('tok-s').digest('hex'), 'u-s', Date.now() + 3600_000);
    const key = ((await (
      await appWorker.fetch(
        new Request(`${base}/api/auth/keys`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: 'replay_session=tok-s' },
          body: JSON.stringify({ name: 'ci', scopes: ['read', 'write'] }),
        }),
        env,
      )
    ).json()) as { key: string }).key;
    const auth = { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` };
    type Init = { uploadToken: string; projectId: string; runId: string };
    const init = async (body: Record<string, unknown>) =>
      (await (
        await appWorker.fetch(new Request(`${base}/api/replay/upload/init`, { method: 'POST', headers: auth, body: JSON.stringify(body) }), env)
      ).json()) as Init;
    const commit = (body: Record<string, unknown>) =>
      appWorker.fetch(new Request(`${base}/api/replay/upload/commit`, { method: 'POST', headers: auth, body: JSON.stringify(body) }), env);
    const folder = { projectName: 'web', projectPath: '/work/sweep' };
    const webm = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3]);
    const webp = new Uint8Array(32);
    webp.set([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);
    const k = (i: Init, name: string) => `recordings/${i.projectId}/${i.runId}/${name}`;
    const has = async (key: string) => !!(await env.BUCKET.head(key));
    const tokenHash = (t: string) => createHash('sha256').update(t).digest('hex');
    const expire = (i: Init, agoMs: number) =>
      sqlite.prepare('UPDATE pending_uploads SET expires_at = ? WHERE token_hash = ?').run(Date.now() - agoMs, tokenHash(i.uploadToken));
    const pending = (i: Init) => !!sqlite.prepare('SELECT 1 FROM pending_uploads WHERE token_hash = ?').get(tokenHash(i.uploadToken));
    const longAgo = PENDING_SWEEP_GRACE_MS + 60_000;

    // 1. Never committed: video (stored ext) + requested images are deleted with the row; unrelated objects stay.
    const o = await init({ ...folder, title: 'orphan', videoExt: 'mp4', guideImages: ['001.webp', '002.jpg'] });
    await env.BUCKET.put(k(o, 'video.mp4'), webm);
    await env.BUCKET.put(k(o, 'guide/001.webp'), webp);
    await env.BUCKET.put(k(o, 'guide/009.webp'), webp); // not requested by this session
    // 2. Expired but still inside the grace period: untouched (a commit may be in flight).
    const g = await init({ ...folder, title: 'grace', guideImages: ['001.webp'] });
    await env.BUCKET.put(k(g, 'video.webm'), webm);
    expire(o, longAgo);
    expire(g, 60_000);
    // An expired token is refused at commit, but the row is left for the sweep (which removes the objects).
    assert.equal((await commit({ uploadToken: o.uploadToken })).status, 401);
    assert.ok(pending(o));
    assert.deepEqual(await sweepExpiredUploads(env), { rows: 1, objects: 3 });
    assert.ok(!pending(o));
    assert.deepEqual([await has(k(o, 'video.mp4')), await has(k(o, 'guide/001.webp')), await has(k(o, 'guide/009.webp'))], [false, false, true]);
    assert.ok(pending(g));
    assert.ok(await has(k(g, 'video.webm')));

    // 3. Re-upload of a committed run: live files are kept, only keys the live run doesn't use are deleted.
    const runId = 'cd'.repeat(10);
    const live = await init({ ...folder, title: 'live', runId, guideImages: ['001.webp', '002.webp'] });
    await env.BUCKET.put(k(live, 'video.webm'), webm);
    await env.BUCKET.put(k(live, 'guide/001.webp'), webp);
    await env.BUCKET.put(k(live, 'guide/002.webp'), webp);
    const step = (n: number, image: string) => ({ n, text: `L${n}`, action: 'click', waktu: nowIso, url: 'https://a.test/', image });
    assert.equal((await commit({ uploadToken: live.uploadToken, guide: { v: 1, steps: [step(1, '001.webp'), step(2, '002.webp')] } })).status, 200);
    // Same ext as the live video (same key) + an image the live guide references + a new one; and an mp4 session.
    const re1 = await init({ ...folder, title: 'live', runId, guideImages: ['002.webp', '003.webp'] });
    await env.BUCKET.put(k(re1, 'video.webm'), webm);
    await env.BUCKET.put(k(re1, 'guide/002.webp'), webp);
    await env.BUCKET.put(k(re1, 'guide/003.webp'), webp);
    const re2 = await init({ ...folder, title: 'live', runId, videoExt: 'mp4' });
    await env.BUCKET.put(k(re2, 'video.mp4'), webm);
    // While re2 can still commit, re1's objects (same keys) are left alone; only re1's row goes.
    expire(re1, longAgo);
    await sweepExpiredUploads(env);
    assert.ok(!pending(re1));
    assert.ok(await has(k(live, 'guide/003.webp')));
    expire(re2, longAgo);
    // Simulate re1 again, now with no session in flight.
    const re3 = await init({ ...folder, title: 'live', runId, guideImages: ['002.webp', '003.webp'] });
    await env.BUCKET.put(k(re3, 'guide/002.webp'), webp);
    expire(re3, longAgo);
    await sweepExpiredUploads(env);
    assert.ok(!pending(re2) && !pending(re3));
    assert.deepEqual(
      await Promise.all(['video.webm', 'run.json', 'guide.json', 'guide/001.webp', 'guide/002.webp', 'video.mp4', 'guide/003.webp'].map((n) => has(k(live, n)))),
      [true, true, true, true, true, false, false],
    );

    // 4. Batch size bounds one sweep; init sweeps opportunistically too (small batch: INIT_SWEEP_BATCH).
    const many = [];
    for (let i = 0; i < 3 + INIT_SWEEP_BATCH; i++) many.push(await init({ ...folder, title: `batch ${i}`, hasVideo: false }));
    for (const i of many) expire(i, longAgo);
    assert.equal((await sweepExpiredUploads(env, { limit: 2 })).rows, 2);
    assert.equal(many.filter(pending).length, 1 + INIT_SWEEP_BATCH);
    await init({ ...folder, title: 'trigger', hasVideo: false });
    assert.equal(many.filter(pending).length, 1); // init swept only INIT_SWEEP_BATCH rows
    await init({ ...folder, title: 'trigger 2', hasVideo: false });
    assert.equal(many.filter(pending).length, 0);

    // 4b. guide.json of the live run exists but cannot be read (transient stream error): the row is kept and
    // nothing is deleted; the next sweep (readable again) proceeds.
    const runId2 = 'ef'.repeat(10);
    const l2 = await init({ ...folder, title: 'live2', runId: runId2, hasVideo: false, guideImages: ['001.webp'] });
    await env.BUCKET.put(k(l2, 'guide/001.webp'), webp);
    assert.equal((await commit({ uploadToken: l2.uploadToken, guide: { v: 1, steps: [step(1, '001.webp')] } })).status, 200);
    const r4 = await init({ ...folder, title: 'live2', runId: runId2, hasVideo: false, guideImages: ['001.webp'] });
    await env.BUCKET.put(k(r4, 'guide/001.webp'), webp); // init cleared it; the re-upload PUT restores it
    expire(r4, longAgo);
    const realBucket = env.BUCKET;
    const brokenEnv = {
      ...env,
      BUCKET: {
        ...realBucket,
        get: async (key: string, o?: R2GetOptions) => {
          const obj = await realBucket.get(key, o);
          if (!obj || key !== k(l2, 'guide.json')) return obj;
          return { ...obj, json: async () => { throw new Error('stream reset'); } } as R2ObjectBody;
        },
      } as R2Bucket,
    };
    const origError = console.error;
    console.error = () => {};
    try {
      assert.deepEqual(await sweepExpiredUploads(brokenEnv), { rows: 0, objects: 0 });
    } finally {
      console.error = origError;
    }
    assert.ok(pending(r4));
    assert.ok(await has(k(l2, 'guide/001.webp')));
    assert.equal((await sweepExpiredUploads(env)).rows, 1);
    assert.ok(!pending(r4));
    assert.ok(await has(k(l2, 'guide/001.webp'))); // referenced by the live guide.json → kept

    // 5. The Worker cron (scheduled handler) runs the sweep; the grace row from step 2 is now old enough.
    expire(g, longAgo);
    const waits: Promise<unknown>[] = [];
    await appWorker.scheduled({}, env, { waitUntil: (p: Promise<unknown>) => waits.push(p), passThroughOnException() {} });
    await Promise.all(waits);
    assert.ok(!pending(g));
    assert.equal(await has(k(g, 'video.webm')), false);
  } finally {
    sqlite.close();
  }
});

test('kit version: public GET /api/replay/kit-version, kitVersion in upload/init (HTTP + MCP), equal to the kit VERSION', async () => {
  const { KIT_VERSION } = await import('../shared/kitVersion.ts');
  assert.match(KIT_VERSION, /^[0-9a-f]{12}$/);
  const { sqlite, env } = await setupEnv();
  try {
    const base = 'https://app.example.workers.dev';
    const pub = await appWorker.fetch(new Request(`${base}/api/replay/kit-version`), env);
    assert.equal(pub.status, 200);
    assert.deepEqual(await pub.json(), { kitVersion: KIT_VERSION, download: `${base}/replay-agent-kit.zip` });
    assert.equal((await appWorker.fetch(new Request(`${base}/api/replay/kit-version`, { method: 'POST' }), env)).status, 405);

    sqlite
      .prepare("INSERT INTO users (id, email, salt, password_hash, role, status, created_at) VALUES ('u-k', 'k@example.com', 'x', 'x', 'user', 'active', ?)")
      .run(new Date().toISOString());
    sqlite
      .prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)')
      .run(createHash('sha256').update('tok-k').digest('hex'), 'u-k', Date.now() + 3600_000);
    const keyRes = await appWorker.fetch(
      new Request(`${base}/api/auth/keys`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: 'replay_session=tok-k' },
        body: JSON.stringify({ name: 'ci', scopes: ['read', 'write'] }),
      }),
      env,
    );
    const auth = { 'Content-Type': 'application/json', Authorization: `Bearer ${((await keyRes.json()) as { key: string }).key}` };
    const folder = { projectName: 'web', projectPath: '/work/web', hasVideo: false, title: 'kit' };
    const init = await appWorker.fetch(new Request(`${base}/api/replay/upload/init`, { method: 'POST', headers: auth, body: JSON.stringify(folder) }), env);
    assert.equal(init.status, 200);
    assert.equal(((await init.json()) as { kitVersion: string }).kitVersion, KIT_VERSION);
    const mcp = await appWorker.fetch(
      new Request(`${base}/mcp`, {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'request_upload', arguments: folder } }),
      }),
      env,
    );
    const text = ((await mcp.json()) as { result: { content: { text: string }[] } }).result.content[0].text;
    assert.equal((JSON.parse(text) as { kitVersion: string }).kitVersion, KIT_VERSION);
  } finally {
    sqlite.close();
  }
  // the zip served at /replay-agent-kit.zip carries the same version (scripts/build_kit.py writes both)
  const { unzipSync } = await import('fflate');
  const zip = unzipSync(new Uint8Array(await readFile(path.join(rootDir, 'public', 'replay-agent-kit.zip'))));
  assert.equal(new TextDecoder().decode(zip['skills/replay/VERSION']).trim(), KIT_VERSION);
});

test('import skenario: catalog lands in the upload/init folder, replace/merge, access rules, Skema + exports, MCP, folder delete', async () => {
  const { sqlite, env } = await setupEnv();
  try {
    const now = new Date().toISOString();
    const base = 'https://app.example.workers.dev';
    const session = (userId: string, email: string, role = 'user') => {
      sqlite
        .prepare("INSERT INTO users (id, email, salt, password_hash, role, status, created_at) VALUES (?, ?, 'x', 'x', ?, 'active', ?)")
        .run(userId, email, role, now);
      const token = `tok-${userId}`;
      sqlite
        .prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)')
        .run(createHash('sha256').update(token).digest('hex'), userId, Date.now() + 3600_000);
      return `replay_session=${token}`;
    };
    const owner = session('u-owner', 'owner@example.com');
    const folderGuest = session('u-folder', 'folder@example.com');
    const recGuest = session('u-rec', 'rec@example.com');
    const stranger = session('u-none', 'none@example.com');
    const admin = session('u-admin', 'admin@example.com', 'admin');
    const makeKey = async (scopes: string[]) =>
      ((await (
        await appWorker.fetch(
          new Request(`${base}/api/auth/keys`, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: owner }, body: JSON.stringify({ name: 'k', scopes }) }),
          env,
        )
      ).json()) as { key: string }).key;
    const key = await makeKey(['read', 'write']);
    const readKey = await makeKey(['read']);
    const auth = (k = key) => ({ 'Content-Type': 'application/json', Authorization: `Bearer ${k}` });
    const post = (pathname: string, body: unknown, headers: Record<string, string> = auth()) =>
      appWorker.fetch(new Request(`${base}${pathname}`, { method: 'POST', headers, body: JSON.stringify(body) }), env);
    const folder = { projectName: 'shop', projectPath: '/repo/shop/' };
    const S = (title: string, langkah: string[] = []) => ({ title, file: title.split(' › ')[0], line: 3, langkah });
    const A = 'login.spec.ts › Login berhasil';
    const B = 'cart.spec.ts › Tambah barang';
    const C = 'cart.spec.ts › Hapus barang';
    const D = 'profil.spec.ts › Ubah foto';

    // A run uploaded first (as collect.py does) → its folder.
    const init = await post('/api/replay/upload/init', { ...folder, title: A, status: 'passed', startedAt: '2026-12-22T01:00:00.000Z', hasVideo: false });
    assert.equal(init.status, 200);
    const { uploadToken, projectId, runId: runA } = (await init.json()) as { uploadToken: string; projectId: string; runId: string };
    assert.equal((await post('/api/replay/upload/commit', { uploadToken, events: [] })).status, 200);

    // Import with the same name/path (trailing slash cleaned like upload/init) → same folder.
    const imp = await post('/api/replay/scenarios/import', { ...folder, scenarios: [S(A), S(B), S(C, ['Buka keranjang', 'Klik Hapus']), S(D), S(D)] });
    assert.equal(imp.status, 200);
    assert.deepEqual(await imp.json(), { ok: true, projectId, url: `/folders/${projectId}`, mode: 'replace', imported: 4, removed: 0 });

    const report = async (cookie: string) => {
      const res = await appWorker.fetch(new Request(`${base}/api/replay/report?projectId=${projectId}`, { headers: { Cookie: cookie } }), env);
      return { status: res.status, body: (await res.json()) as { summary: Record<string, number>; scenarios: { name: string; hasil: string; runId: string; notRun?: boolean; langkah: string[] }[] } };
    };
    const full = await report(owner);
    assert.deepEqual(full.body.summary, { total: 4, passed: 1, failed: 0, flaky: 0, skipped: 3, judged: 1, rate: 100 });
    const hapus = full.body.scenarios.find((s) => s.name === 'Hapus barang')!;
    assert.deepEqual([hapus.hasil, hapus.runId, hapus.notRun, hapus.langkah], ['skipped', '', true, ['Buka keranjang', 'Klik Hapus']]);
    assert.equal(full.body.scenarios.find((s) => s.name === 'Login berhasil')!.notRun, undefined);

    // The query hands every attempt to the report, most recently received first (decides between equal start times).
    const attempt = sqlite.prepare("INSERT INTO runs (project_id, id, title, status, started_at, created_at) VALUES (?, ?, ?, ?, ?, ?)");
    const loginHasil = async () => (await report(owner)).body.scenarios.find((s) => s.name === 'Login berhasil')!;
    attempt.run(projectId, 'old-fail', A, 'failed', null, '2026-12-01T00:00:00.000Z');
    assert.equal((await loginHasil()).hasil, 'flaky');
    for (let i = 1; i <= 4; i++) attempt.run(projectId, `pass-${i}`, A, 'passed', '2026-12-21T00:00:00.000Z', `2026-12-2${i}T00:00:00.000Z`);
    assert.equal((await loginHasil()).hasil, 'passed');
    attempt.run(projectId, 'tie-old', A, 'failed', '2026-12-23T00:00:00.000Z', '2026-12-23T00:00:01.000Z');
    attempt.run(projectId, 'tie-new', A, 'passed', '2026-12-23T00:00:00.000Z', '2026-12-23T00:00:02.000Z');
    assert.deepEqual([(await loginHasil()).hasil, (await loginHasil()).runId], ['flaky', 'tie-new']);
    sqlite.prepare("DELETE FROM runs WHERE project_id = ? AND id != ?").run(projectId, runA);

    // Folder share and admin see the catalog; a recording-only share sees just its run; strangers nothing.
    const share = sqlite.prepare(
      'INSERT INTO user_shares (id, resource_type, project_id, run_scope, shared_with_user_id, granted_by_user_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    );
    share.run('s1', 'folder', projectId, '', 'u-folder', 'u-owner', now);
    share.run('s2', 'recording', projectId, runA, 'u-rec', 'u-owner', now);
    assert.equal((await report(folderGuest)).body.summary.total, 4);
    assert.equal((await report(admin)).body.summary.total, 4);
    const rec = await report(recGuest);
    assert.equal(rec.status, 200);
    assert.deepEqual(rec.body.scenarios.map((s) => s.name), ['Login berhasil']);
    assert.equal((await report(stranger)).status, 403);

    // Exports include the not-run rows.
    const csv = await (await appWorker.fetch(new Request(`${base}/api/replay/export?projectId=${projectId}&format=csv`, { headers: { Cookie: owner } }), env)).text();
    assert.match(csv, /"Hapus barang","1\. Buka keranjang\n2\. Klik Hapus","—","Belum dijalankan"/);

    // merge upserts only; replace drops catalog-only titles while a run's title keeps showing from the run.
    const merged = (await (await post('/api/replay/scenarios/import', { projectId, mode: 'merge', scenarios: [S('extra.spec.ts › E')] })).json()) as Record<string, unknown>;
    assert.deepEqual([merged.imported, merged.removed], [1, 0]);
    assert.equal((await report(owner)).body.summary.total, 5);
    const replaced = (await (await post('/api/replay/scenarios/import', { ...folder, scenarios: [S(B), S(C)] })).json()) as Record<string, unknown>;
    assert.deepEqual([replaced.projectId, replaced.imported, replaced.removed], [projectId, 2, 3]);
    assert.deepEqual((await report(owner)).body.scenarios.map((s) => s.name).sort(), ['Hapus barang', 'Login berhasil', 'Tambah barang']);

    // Session auth works too (same as upload/init); a new path creates its folder like a first upload would.
    const viaSession = await post('/api/replay/scenarios/import', { projectName: 'baru', projectPath: '/repo/baru', scenarios: [S(A)] }, {
      'Content-Type': 'application/json', Cookie: owner, Origin: base,
    });
    assert.equal(viaSession.status, 200);
    const newId = ((await viaSession.json()) as { projectId: string }).projectId;
    assert.equal(sqlite.prepare('SELECT owner_user_id, path FROM projects WHERE id = ?').get(newId)?.path, '/repo/baru');
    const init2 = await post('/api/replay/upload/init', { projectName: 'baru', projectPath: '/repo/baru', title: A, hasVideo: false });
    assert.equal(((await init2.json()) as { projectId: string }).projectId, newId);

    // Rejections: read-only key, someone else's folder, bad mode, invalid list, missing folder, no auth.
    assert.equal((await post('/api/replay/scenarios/import', { ...folder, scenarios: [S(A)] }, auth(readKey))).status, 403);
    const foreign = await post('/api/replay/scenarios/import', { projectId, scenarios: [S(A)] }, { 'Content-Type': 'application/json', Cookie: folderGuest, Origin: base });
    assert.equal(foreign.status, 403);
    assert.equal((await post('/api/replay/scenarios/import', { ...folder, mode: 'wipe', scenarios: [] })).status, 400);
    assert.equal((await post('/api/replay/scenarios/import', { ...folder, scenarios: [{ title: '' }] })).status, 400);
    // An empty replace (a broken --list) never wipes the catalog; an empty merge is a no-op.
    const before = sqlite.prepare('SELECT COUNT(*) AS n FROM scenario_catalog WHERE project_id = ?').get(projectId)?.n;
    const empty = await post('/api/replay/scenarios/import', { ...folder, scenarios: [] });
    assert.equal(empty.status, 400);
    assert.match(((await empty.json()) as { error: string }).error, /Daftar skenario kosong: katalog tidak diganti/);
    const emptyMerge = await post('/api/replay/scenarios/import', { ...folder, mode: 'merge', scenarios: [] });
    assert.equal(emptyMerge.status, 200);
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM scenario_catalog WHERE project_id = ?').get(projectId)?.n, before);
    assert.ok(Number(before) > 0);
    assert.equal((await post('/api/replay/scenarios/import', { projectName: 'x', scenarios: [S(A)] })).status, 400);
    assert.equal((await post('/api/replay/scenarios/import', { projectId: 'f'.repeat(16), scenarios: [S(A)] })).status, 404);
    assert.equal((await post('/api/replay/scenarios/import', { ...folder, scenarios: [S(A)] }, { 'Content-Type': 'application/json' })).status, 401);

    // MCP: import_scenarios (write scope) and list_projects catalog counts.
    const mcp = async (name: string, args: Record<string, unknown>, k = key) => {
      const res = await post('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, auth(k));
      const result = ((await res.json()) as { result: { content: { text: string }[]; isError?: boolean } }).result;
      return { isError: Boolean(result.isError), text: result.content[0].text };
    };
    const viaMcp = await mcp('import_scenarios', { projectId, mode: 'merge', scenarios: [S(D)] });
    assert.equal(viaMcp.isError, false, viaMcp.text);
    assert.equal((JSON.parse(viaMcp.text) as { imported: number }).imported, 1);
    assert.equal((await mcp('import_scenarios', { projectId, scenarios: [S(A)] }, readKey)).isError, true);
    const projects = JSON.parse((await mcp('list_projects', {})).text) as { id: string; catalog?: { scenarios: number; notRun: number } }[];
    assert.deepEqual(projects.find((p) => p.id === projectId)!.catalog, { scenarios: 3, notRun: 3 });

    // Deleting the folder removes its catalog.
    const del = await appWorker.fetch(
      new Request(`${base}/api/replay/projects/action`, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: owner, Origin: base }, body: JSON.stringify({ action: 'delete', projectId }) }),
      env,
    );
    assert.equal(del.status, 200);
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM scenario_catalog WHERE project_id = ?').get(projectId)?.n, 0);
  } finally {
    sqlite.close();
  }
});

test('import skenario: 2000 scenarios go in a few multi-row INSERTs (≤ 100 bound params each), replace stays atomic', async () => {
  const { sqlite, env } = await setupEnv();
  try {
    const now = new Date().toISOString();
    const base = 'https://app.example.workers.dev';
    sqlite.prepare("INSERT INTO users (id, email, salt, password_hash, role, status, created_at) VALUES ('u1', 'u1@example.com', 'x', 'x', 'user', 'active', ?)").run(now);
    sqlite.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)').run(createHash('sha256').update('tok-u1').digest('hex'), 'u1', Date.now() + 3600_000);
    const batches: { sql: string; params: number }[][] = [];
    const realPrepare = env.DB.prepare.bind(env.DB);
    const meta = new WeakMap<object, { sql: string; params: number }>();
    env.DB.prepare = (query: string) => {
      const stmt = realPrepare(query);
      const realBind = stmt.bind.bind(stmt);
      stmt.bind = (...values: unknown[]) => {
        const bound = realBind(...values);
        meta.set(bound, { sql: query, params: values.length });
        return bound;
      };
      return stmt;
    };
    const realBatch = env.DB.batch.bind(env.DB);
    env.DB.batch = async (statements) => {
      batches.push(statements.map((s) => meta.get(s) || { sql: '?', params: 0 }));
      return realBatch(statements);
    };
    const post = (body: unknown) =>
      appWorker.fetch(
        new Request(`${base}/api/replay/scenarios/import`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: 'replay_session=tok-u1' },
          body: JSON.stringify(body),
        }),
        env,
      );
    const scenarios = Array.from({ length: 2000 }, (_, i) => ({
      title: `suite${i % 7}.spec.ts › Skenario nomor ${i} dengan judul 'kutip' ?`,
      file: `suite${i % 7}.spec.ts`,
      line: i + 1,
      langkah: [`Langkah ${i}`, 'Klik **Simpan**'],
      tags: i % 2 ? ['@smoke'] : [],
    }));
    const res = await post({ projectName: 'besar', projectPath: '/repo/besar', scenarios });
    assert.equal(res.status, 200, await res.clone().text());
    const { projectId, imported } = (await res.json()) as { projectId: string; imported: number };
    assert.equal(imported, 2000);
    const last = batches[batches.length - 1];
    const inserts = last.filter((s) => s.sql.includes('INSERT INTO scenario_catalog'));
    assert.equal(inserts.length, 80);
    assert.ok(last.length <= 83, `${last.length} statements`);
    assert.ok(last.every((s) => s.params <= 100));
    assert.ok(last.some((s) => s.sql.startsWith('DELETE FROM scenario_catalog')));
    const rows = sqlite.prepare('SELECT title, line, langkah, tags FROM scenario_catalog WHERE project_id = ? ORDER BY line').all(projectId) as { title: string; line: number; langkah: string; tags: string }[];
    assert.equal(rows.length, 2000);
    assert.deepEqual({ ...rows[1] }, { title: scenarios[1].title, line: 2, langkah: JSON.stringify(scenarios[1].langkah), tags: '["@smoke"]' });

    // A failing batch rolls back: the previous catalog survives (delete + inserts are one transaction).
    const broken = [...scenarios.slice(0, 30)];
    env.DB.batch = async (statements) => {
      const realRun = statements[statements.length - 1].run.bind(statements[statements.length - 1]);
      statements[statements.length - 1].run = async () => {
        await realRun();
        throw new Error('boom');
      };
      return realBatch(statements);
    };
    assert.equal((await post({ projectId, scenarios: broken })).status, 400);
    assert.equal((sqlite.prepare('SELECT COUNT(*) AS n FROM scenario_catalog WHERE project_id = ?').get(projectId) as { n: number }).n, 2000);
  } finally {
    sqlite.close();
  }
});

test('tempat sampah: delete keeps the files, restore brings the run back, bulk actions touch only own folders', async () => {
  const { sqlite, env } = await setupEnv();
  try {
    const now = new Date().toISOString();
    const session = (id: string) => {
      sqlite
        .prepare("INSERT INTO users (id, email, salt, password_hash, role, status, created_at) VALUES (?, ?, 'x', 'x', 'user', 'active', ?)")
        .run(id, `${id}@example.com`, now);
      const token = `session-${id}`;
      sqlite
        .prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)')
        .run(createHash('sha256').update(token).digest('hex'), id, new Date(Date.now() + 3600_000).toISOString());
      return `replay_session=${token}`;
    };
    const owner = session('u-owner');
    const guest = session('u-guest');
    const other = session('u-other');
    const P1 = 'a'.repeat(16);
    const P2 = 'b'.repeat(16);
    sqlite.prepare("INSERT INTO projects (id, name, path, owner_user_id, created_at) VALUES (?, 'Satu', '', 'u-owner', ?)").run(P1, now);
    sqlite.prepare("INSERT INTO projects (id, name, path, owner_user_id, created_at) VALUES (?, 'Dua', '', 'u-other', ?)").run(P2, now);
    const rid = (n: number) => String(n).padStart(20, '0');
    const key = (p: string, n: number, file: string) => `recordings/${p}/${rid(n)}/${file}`;
    const addRun = async (p: string, n: number, deleted = false) => {
      const record = { id: rid(n), projectId: p, title: `Tes ${n}`, status: 'passed', events: [], share: { visibility: 'public', tokenHash: 'x', expiresAt: null } };
      await env.BUCKET.put(key(p, n, 'run.json'), JSON.stringify(record));
      await env.BUCKET.put(key(p, n, 'video.webm'), 'video');
      sqlite
        .prepare("INSERT INTO runs (project_id, id, title, status, video_key, video_ext, deleted_at, created_at) VALUES (?, ?, ?, 'passed', ?, 'webm', ?, ?)")
        .run(p, rid(n), `Tes ${n}`, key(p, n, 'video.webm'), deleted ? now : null, now);
    };
    const share = sqlite.prepare(
      "INSERT INTO user_shares (id, resource_type, project_id, run_scope, shared_with_user_id, granted_by_user_id, created_at) VALUES (?, ?, ?, ?, 'u-guest', 'u-owner', ?)",
    );
    const count = (sql: string) => Number((sqlite.prepare(sql).get() as { n: number }).n);
    const call = (cookie: string, path: string, body?: unknown) =>
      appWorker.fetch(
        new Request(`https://app.example.workers.dev${path}`, {
          method: body ? 'POST' : 'GET',
          headers: { Cookie: cookie, Origin: 'https://app.example.workers.dev', ...(body ? { 'Content-Type': 'application/json' } : {}) },
          ...(body ? { body: JSON.stringify(body) } : {}),
        }),
        env,
      );
    const act = async (cookie: string, action: string, n?: number) =>
      (await call(cookie, '/api/replay/recordings/action', { action, ...(n ? { projectId: P1, runId: rid(n) } : {}) })).status;
    const video = async (cookie: string) => (await call(cookie, `/replay-files/${P1}/${rid(1)}/video.webm`)).status;

    await addRun(P1, 1);
    share.run('s1', 'recording', P1, rid(1), now);
    sqlite
      .prepare("INSERT INTO shares (token_hash, project_id, run_id, visibility, expires_at, created_at) VALUES ('h', ?, ?, 'public', NULL, ?)")
      .run(P1, rid(1), now);
    assert.equal(await video(guest), 200);

    // delete: trashed, not gone. The public link ends, the user share waits for a restore, others lose the video at once.
    assert.equal(await act(owner, 'purge', 1), 404, 'an active run cannot be purged directly');
    assert.equal(await act(other, 'delete', 1), 403);
    assert.equal(await act(owner, 'delete', 1), 200);
    assert.ok(await env.BUCKET.head(key(P1, 1, 'video.webm')));
    assert.equal(count('SELECT COUNT(*) AS n FROM shares'), 0);
    assert.equal(count('SELECT COUNT(*) AS n FROM user_shares'), 1);
    assert.equal((await (await env.BUCKET.get(key(P1, 1, 'run.json')))!.json<{ share?: unknown }>()).share, undefined);
    assert.equal(await video(guest), 404);
    assert.equal(await video(owner), 200);
    assert.equal(await act(owner, 'delete', 1), 404, 'already in the trash');

    assert.equal(await act(owner, 'restore', 1), 200);
    assert.equal(await video(guest), 200);

    // Bulk actions: more than one purge round, and never someone else's trash.
    for (let n = 2; n <= 60; n++) await addRun(P1, n, true);
    await addRun(P2, 90, true);
    assert.equal(await act(owner, 'restore-all'), 200);
    assert.equal(count(`SELECT COUNT(*) AS n FROM runs WHERE project_id = '${P1}' AND deleted_at IS NULL`), 60);
    assert.equal(count(`SELECT COUNT(*) AS n FROM runs WHERE project_id = '${P2}' AND deleted_at IS NOT NULL`), 1);

    sqlite.prepare('UPDATE runs SET deleted_at = ? WHERE project_id = ? AND id <> ?').run(now, P1, rid(2));
    assert.equal(await act(owner, 'empty-trash'), 200);
    assert.deepEqual(sqlite.prepare('SELECT id FROM runs WHERE project_id = ?').all(P1).map((r) => (r as { id: string }).id), [rid(2)]);
    assert.equal(count('SELECT COUNT(*) AS n FROM user_shares'), 0, 'shares of purged runs go too');
    assert.equal(await env.BUCKET.head(key(P1, 1, 'video.webm')), null);
    assert.equal(await env.BUCKET.head(key(P1, 60, 'run.json')), null);
    assert.ok(await env.BUCKET.head(key(P1, 2, 'video.webm')));
    assert.ok(await env.BUCKET.head(key(P2, 90, 'video.webm')));
    assert.equal(await act(owner, 'empty-trash'), 200, 'an empty trash is fine');
  } finally {
    sqlite.close();
  }
});

test('pertama tercatat: D1 upgrade keeps old rows; the date survives replace and merge, and recording-only shares do not get it', async () => {
  const { sqlite, env } = await setupEnv();
  try {
    const base = 'https://app.example.workers.dev';
    const P = 'a'.repeat(16);
    const OLD = '2026-12-10T00:00:00.000Z';
    const [A, B, C, D] = ['a.spec.ts › A', 'a.spec.ts › B', 'a.spec.ts › C', 'a.spec.ts › D'];
    const cookies: Record<string, string> = {};
    for (const id of ['owner', 'folder', 'rec']) {
      sqlite.prepare("INSERT INTO users (id, email, salt, password_hash, role, status, created_at) VALUES (?, ?, 'x', 'x', 'user', 'active', ?)").run(id, `${id}@example.com`, OLD);
      sqlite.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)').run(createHash('sha256').update(`tok-${id}`).digest('hex'), id, Date.now() + 3600_000);
      cookies[id] = `replay_session=tok-${id}`;
    }

    // A database from before this feature: no scenario_first_seen, catalog rows with only imported_at.
    sqlite.exec('DROP TABLE scenario_first_seen');
    sqlite.prepare("INSERT INTO projects (id, name, path, owner_user_id, created_at) VALUES (?, 'P', '/p', 'owner', ?)").run(P, OLD);
    for (const title of [A, B]) sqlite.prepare("INSERT INTO scenario_catalog (project_id, title, langkah, imported_at) VALUES (?, ?, '[\"x\"]', ?)").run(P, title, OLD);
    const addRun = (id: string, title: string, startedAt: string, archivedAt: string | null = null, deletedAt: string | null = null) =>
      sqlite.prepare("INSERT INTO runs (project_id, id, title, status, started_at, archived_at, deleted_at, created_at) VALUES (?, ?, ?, 'passed', ?, ?, ?, ?)").run(P, id.repeat(20), title, startedAt, archivedAt, deletedAt, startedAt);
    addRun('1', B, '2026-12-05T00:00:00.000Z'); // recorded before its import
    addRun('2', D, '2026-12-12T00:00:00.000Z'); // never imported
    addRun('3', D, '2026-12-11T00:00:00.000Z', OLD); // archived: still dates D
    addRun('4', D, '2026-12-01T00:00:00.000Z', null, OLD); // in the trash: does not
    const catalogRows = () => sqlite.prepare('SELECT * FROM scenario_catalog ORDER BY title').all().map((r) => ({ ...r }));
    const runCount = () => sqlite.prepare('SELECT COUNT(*) AS n FROM runs').get()?.n;
    const beforeUpgrade = catalogRows();
    const migration = await readFile(path.join(rootDir, 'workers', 'migrate-2026-12-30.sql'), 'utf8');
    sqlite.exec(migration);
    sqlite.exec(migration); // idempotent
    assert.deepEqual(catalogRows(), beforeUpgrade);
    assert.equal(runCount(), 4);
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM scenario_first_seen WHERE first_seen_at = ?').get(OLD)?.n, 2);

    const report = async (who: string) => {
      const res = await appWorker.fetch(new Request(`${base}/api/replay/report?projectId=${P}`, { headers: { Cookie: cookies[who] } }), env);
      assert.equal(res.status, 200);
      const body = (await res.json()) as { scenarios: { title: string; firstSeenAt: string | null }[] };
      return Object.fromEntries(body.scenarios.map((s) => [s.title, s.firstSeenAt]));
    };
    const imp = async (titles: string[], mode?: string) => {
      const res = await appWorker.fetch(
        new Request(`${base}/api/replay/scenarios/import`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: cookies.owner, Origin: base },
          body: JSON.stringify({ projectId: P, mode, scenarios: titles.map((title) => ({ title })) }),
        }),
        env,
      );
      assert.equal(res.status, 200, await res.clone().text());
      await new Promise((r) => setTimeout(r, 5)); // the next import gets a later timestamp
    };
    const old = { [A]: OLD, [B]: '2026-12-05T00:00:00.000Z', [D]: '2026-12-11T00:00:00.000Z' };
    assert.deepEqual(await report('owner'), old);

    // A new scenario gets the date of its first import; the known ones keep theirs.
    const t0 = new Date().toISOString();
    await imp([A, B, C]);
    const first = await report('owner');
    assert.ok(first[C]! >= t0 && first[C]! <= new Date().toISOString(), String(first[C]));
    assert.deepEqual(first, { ...old, [C]: first[C] });

    await imp([A, B, C]); // replace
    assert.deepEqual(await report('owner'), first);
    await imp([A, C], 'merge');
    assert.deepEqual(await report('owner'), first);
    const importedAt = sqlite.prepare('SELECT imported_at FROM scenario_catalog WHERE title = ?').get(C)?.imported_at;
    assert.ok(String(importedAt) > first[C]!); // the catalog date did move
    await imp([A, B]); // C is gone from the code for one import ...
    assert.equal(C in (await report('owner')), false);
    await imp([A, B, C]); // ... and comes back with its own date
    assert.deepEqual(await report('owner'), first);

    // Folder shares see the same dates; a recording-only share sees its run without one.
    const share = sqlite.prepare("INSERT INTO user_shares (id, resource_type, project_id, run_scope, shared_with_user_id, granted_by_user_id, created_at) VALUES (?, ?, ?, ?, ?, 'owner', ?)");
    share.run('s1', 'folder', P, '', 'folder', OLD);
    share.run('s2', 'recording', P, '2'.repeat(20), 'rec', OLD);
    assert.deepEqual(await report('folder'), first);
    assert.deepEqual(await report('rec'), { [D]: null });

    const del = await appWorker.fetch(
      new Request(`${base}/api/replay/projects/action`, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookies.owner, Origin: base }, body: JSON.stringify({ action: 'delete', projectId: P }) }),
      env,
    );
    assert.equal(del.status, 200);
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM scenario_first_seen').get()?.n, 0);
  } finally {
    sqlite.close();
  }
});

test('pertama tercatat: dev mode keeps the date too, including an old catalog.json and the kit rewriting it', async () => {
  // recordings.ts stores next to itself (../recordings): run a copy so the real recordings/ is never touched.
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'replay-dev-'));
  try {
    for (const dir of ['scripts', 'shared']) await cp(path.join(rootDir, dir), path.join(tmp, dir), { recursive: true });
    await writeFile(path.join(tmp, 'package.json'), '{"type":"module"}');
    const dev = (await import(pathToFileURL(path.join(tmp, 'scripts', 'recordings.ts')).href)) as typeof import('../scripts/recordings.ts');
    const P = 'b'.repeat(16);
    const OLD = '2026-12-10T00:00:00.000Z';
    const [A, B, C, D] = ['a.spec.ts › A', 'a.spec.ts › B', 'a.spec.ts › C', 'a.spec.ts › D'];
    const file = (name: string) => path.join(tmp, 'recordings', P, name);
    const writeCatalog = (titles: string[], importedAt?: string) =>
      writeFile(file('catalog.json'), JSON.stringify({ v: 1, importedAt, scenarios: titles.map((title) => ({ title, file: 'a.spec.ts', line: 1, langkah: [], tags: [] })) }));
    await mkdir(file('1'.repeat(20)), { recursive: true });
    await writeFile(file('project.json'), JSON.stringify({ id: P, name: 'P', path: '/p' }));
    await writeFile(path.join(file('1'.repeat(20)), 'run.json'), JSON.stringify({ id: '1'.repeat(20), projectId: P, title: B, status: 'passed', startedAt: '2026-12-05T00:00:00.000Z', events: [] }));
    const report = async () => Object.fromEntries((await dev.reportData(P)).scenarios.map((s) => [s.title, s.firstSeenAt]));
    const imp = async (titles: string[], mode?: string) => {
      await dev.importScenarios({ projectId: P, mode, scenarios: titles.map((title) => ({ title })) });
      await new Promise((r) => setTimeout(r, 5));
    };

    // An old catalog.json: only a file-level importedAt. The first import after the upgrade must not lose it.
    await writeCatalog([A, B], OLD);
    const t0 = new Date().toISOString();
    await imp([A, B, C]);
    const first = await report();
    assert.ok(first[C]! >= t0 && first[C]! <= new Date().toISOString(), String(first[C]));
    assert.deepEqual(first, { [A]: OLD, [B]: '2026-12-05T00:00:00.000Z', [C]: first[C] });
    await imp([A, B, C]); // replace
    assert.deepEqual(await report(), first);
    await imp([A, C], 'merge');
    assert.deepEqual(await report(), first);

    // The kit's local mode (import_scenarios.py) rewrites catalog.json by itself.
    await writeCatalog([A, B, C, D], '2027-01-05T00:00:00.000Z');
    assert.deepEqual(await report(), { ...first, [D]: '2027-01-05T00:00:00.000Z' });

    // No date anywhere (importedAt missing) → unknown, and the report still loads.
    await rm(file('catalog-first-seen.json'));
    await writeCatalog([A, B]);
    assert.deepEqual(await report(), { [A]: null, [B]: '2026-12-05T00:00:00.000Z' });
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test('tempat sampah: dev mode moves a deleted run to .trash, restores and purges it', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'replay-dev-')); // a copy, as above
  try {
    for (const dir of ['scripts', 'shared']) await cp(path.join(rootDir, dir), path.join(tmp, dir), { recursive: true });
    await writeFile(path.join(tmp, 'package.json'), '{"type":"module"}');
    const dev = (await import(pathToFileURL(path.join(tmp, 'scripts', 'recordings.ts')).href)) as typeof import('../scripts/recordings.ts');
    const P = 'c'.repeat(16);
    const ids = ['1'.repeat(20), '2'.repeat(20)];
    const write = async (id: string) => {
      const dir = path.join(tmp, 'recordings', P, id);
      await mkdir(dir, { recursive: true });
      await writeFile(path.join(dir, 'run.json'), JSON.stringify({ id, projectId: P, title: id, status: 'passed', events: [], share: { visibility: 'public', tokenHash: 'x', expiresAt: null } }));
    };
    for (const id of ids) await write(id);
    await writeFile(path.join(tmp, 'recordings', P, 'project.json'), JSON.stringify({ id: P, name: 'P', path: '/p' }));
    const state = async () => {
      const [p] = await dev.library();
      return { runs: p.runs.map((r) => r.id).sort(), trash: p.trash.map((r) => r.id).sort() };
    };
    const act = (action: string, runId?: string) => dev.manageRunAction({ action, projectId: P, runId });

    await act('delete', ids[0]);
    assert.deepEqual(await state(), { runs: [ids[1]], trash: [ids[0]] });
    await act('restore', ids[0]);
    assert.deepEqual(await state(), { runs: ids, trash: [] });
    assert.equal((await dev.library())[0].runs.find((r) => r.id === ids[0])?.shareVisibility, 'private');

    await act('delete', ids[0]);
    await write(ids[0]); // the same run synced again while its old copy is in the trash
    for (const id of ids) await act('delete', id);
    assert.deepEqual(await state(), { runs: [], trash: ids });
    await act('restore-all');
    assert.deepEqual(await state(), { runs: ids, trash: [] });

    for (const id of ids) await act('delete', id);
    await act('purge', ids[0]);
    assert.deepEqual(await state(), { runs: [], trash: [ids[1]] });
    await act('empty-trash');
    assert.deepEqual(await state(), { runs: [], trash: [] });
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test('replay-app: every public share route reaches the worker instead of the single-page-app fallback', async () => {
  const toml = await readFile(path.join(rootDir, 'workers', 'wrangler.app.toml'), 'utf8');
  const first = JSON.parse(/^run_worker_first = (\[.*\])$/m.exec(toml)![1]) as string[];
  const token = 'A'.repeat(43);
  for (const p of [`/s/${token}`, `/p/${token}`, `/p/${token}/r/${'a'.repeat(20)}`, `/video/${token}`, `/guide/${token}/001.jpg`, `/api/shared/${token}`, `/api/public/${token}/report`]) {
    assert.match(p, SHARE_ROUTE_RE);
    assert.ok(first.some((r) => (r.endsWith('*') ? p.startsWith(r.slice(0, -1)) : p === r)), `${p} is missing from run_worker_first`);
  }
});

test('folder public link: one active link per folder, anonymous read-only viewer, rotate / revoke / expire', async () => {
  const { sqlite, env } = await setupEnv();
  try {
    const app = 'https://app.example.workers.dev';
    const json = (cookie: string, body: unknown) => ({
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: app, ...(cookie ? { Cookie: cookie } : {}) },
      body: JSON.stringify(body),
    });
    await appWorker.fetch(new Request(`${app}/api/auth/register`, json('', { email: 'o@example.com', password: 'password123' })), env);
    const login = await appWorker.fetch(new Request(`${app}/api/auth/login`, json('', { email: 'o@example.com', password: 'password123' })), env);
    const cookie = (login.headers.get('set-cookie') || '').split(';')[0];

    const created = (await (await appWorker.fetch(new Request(`${app}/api/replay/projects/action`, json(cookie, { action: 'create', name: 'Demo', path: '/demo' })), env)).json()) as {
      project: { id: string };
    };
    const projectId = created.project.id;
    const live = 'a'.repeat(20);
    const archived = 'b'.repeat(20);
    for (const [id, archivedAt] of [[live, null], [archived, '2026-01-01T00:00:00Z']] as const) {
      sqlite
        .prepare('INSERT INTO runs (project_id, id, title, status, started_at, archived_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(projectId, id, `run ${id[0]}`, 'passed', '2026-01-02T00:00:00Z', archivedAt, '2026-01-02T00:00:00Z');
      await env.BUCKET.put(
        `recordings/${projectId}/${id}/run.json`,
        JSON.stringify({ id, projectId, title: `run ${id[0]}`, status: 'passed', events: [{ langkah: 'x', headers: { authorization: 'Bearer topsecret' } }] }),
      );
    }

    // anonymous cannot enable
    assert.equal((await appWorker.fetch(new Request(`${app}/api/replay/projects/action`, json('', { action: 'share-public', projectId })), env)).status, 401);

    const share = async (expiresIn = '7d') =>
      (await (await appWorker.fetch(new Request(`${app}/api/replay/projects/action`, json(cookie, { action: 'share-public', projectId, expiresIn })), env)).json()) as { link: string };
    const first = (await share()).link;
    assert.match(first, /^https:\/\/replay-share\.example\.workers\.dev\/p\/[A-Za-z0-9_-]{43}$/);
    const tok1 = first.split('/p/')[1];

    const pub = (p: string, init?: RequestInit) => shareWorker.fetch(new Request(`https://share.example.workers.dev${p}`, init), env);

    const info = (await (await pub(`/api/public/${tok1}`)).json()) as { name: string; runs: { id: string }[] };
    assert.equal(info.name, 'Demo');
    assert.deepEqual(info.runs.map((r) => r.id), [live]); // archived run hidden
    const kind = async () => {
      const list = (await (await pub(`/api/public/${tok1}`)).json()) as { runs: { appium: boolean }[] };
      const one = (await (await pub(`/api/public/${tok1}/runs/${live}`)).json()) as { appium: boolean };
      return [list.runs[0].appium, one.appium];
    };
    assert.deepEqual(await kind(), [false, false]);
    // native app (.mp4): public pages need the flag, their video URL has no extension
    const liveJson = `recordings/${projectId}/${live}/run.json`;
    const before = await (await env.BUCKET.get(liveJson))!.text();
    sqlite.prepare("UPDATE runs SET video_ext = 'mp4' WHERE id = ?").run(live);
    await env.BUCKET.put(liveJson, JSON.stringify({ ...JSON.parse(before), video: `/replay-files/${projectId}/${live}/video.mp4` }));
    assert.deepEqual(await kind(), [true, true]);
    sqlite.prepare('UPDATE runs SET video_ext = NULL WHERE id = ?').run(live);
    await env.BUCKET.put(liveJson, before);

    assert.equal((await pub(`/api/public/${tok1}/report`)).status, 200);
    assert.equal((await pub(`/api/public/${tok1}/export?format=csv`)).status, 200);
    const runBody = await (await pub(`/api/public/${tok1}/runs/${live}`)).text();
    assert.ok(!runBody.includes('topsecret'));
    // media goes through the D1 row only (no run.json read) and still supports Range
    sqlite.prepare("UPDATE runs SET video_ext = 'webm' WHERE project_id = ? AND id = ?").run(projectId, live);
    await env.BUCKET.put(`recordings/${projectId}/${live}/video.webm`, new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]));
    const vid = await pub(`/api/public/${tok1}/video/${live}`, { headers: { Range: 'bytes=0-3' } });
    assert.equal(vid.status, 206);
    assert.equal((await vid.arrayBuffer()).byteLength, 4);
    assert.equal((await pub(`/api/public/${tok1}/video/${archived}`)).status, 404);
    assert.equal((await pub(`/api/public/${tok1}/runs/${archived}`)).status, 404);
    assert.equal((await pub(`/api/public/${tok1}/runs/${'c'.repeat(20)}`)).status, 404);
    assert.equal((await pub(`/p/${tok1}/r/${live}`)).status, 200);
    assert.equal((await pub(`/api/public/${tok1}`, { method: 'POST' })).status, 405);
    assert.equal((await pub(`/api/public/${'x'.repeat(43)}`)).status, 404);

    const lib = (await (await appWorker.fetch(new Request(`${app}/api/replay/projects`, { headers: { Cookie: cookie } }), env)).json()) as { id: string; publicVisibility?: string; publicLink?: string }[];
    assert.equal(lib.find((p) => p.id === projectId)?.publicVisibility, 'public');
    assert.equal(lib.find((p) => p.id === projectId)?.publicLink, first); // owner can copy the link again

    // re-share rotates: still exactly one active link per folder
    const tok2 = (await share('30d')).link.split('/p/')[1];
    assert.notEqual(tok1, tok2);
    assert.equal((await pub(`/api/public/${tok1}`)).status, 404);
    assert.equal((await pub(`/api/public/${tok2}`)).status, 200);
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM project_public_links WHERE project_id = ?').get(projectId)!.n, 1);

    // expired
    sqlite.prepare('UPDATE project_public_links SET expires_at = ? WHERE project_id = ?').run('2000-01-01T00:00:00Z', projectId);
    assert.equal((await pub(`/api/public/${tok2}`)).status, 404);

    // revoke
    const tok3 = (await share()).link.split('/p/')[1];
    assert.equal((await pub(`/api/public/${tok3}`)).status, 200);
    assert.equal((await appWorker.fetch(new Request(`${app}/api/replay/projects/action`, json(cookie, { action: 'share-private', projectId })), env)).status, 200);
    assert.equal((await pub(`/api/public/${tok3}`)).status, 404);
    const lib2 = (await (await appWorker.fetch(new Request(`${app}/api/replay/projects`, { headers: { Cookie: cookie } }), env)).json()) as { id: string; publicVisibility?: string }[];
    assert.equal(lib2.find((p) => p.id === projectId)?.publicVisibility, 'private');
  } finally {
    sqlite.close();
  }
});

test('cron: emails and cleanup run on their own schedules, the same ones as in wrangler.app.toml', async () => {
  const toml = await readFile(path.join(rootDir, 'workers/wrangler.app.toml'), 'utf8');
  assert.deepEqual(JSON.parse(toml.match(/^crons = (\[.*\])$/m)![1]), [EMAIL_CRON, CLEANUP_CRON]);
  const jobs = async (cron?: string) => {
    let n = 0;
    const DB = { prepare: () => { throw new Error('stop'); } };
    await appWorker.scheduled({ cron }, { DB } as unknown as WorkerEnv, { waitUntil: (p: Promise<unknown>) => { n += 1; p.catch(() => {}); }, passThroughOnException() {} });
    return n;
  };
  assert.deepEqual([await jobs(EMAIL_CRON), await jobs(CLEANUP_CRON), await jobs()], [1, 2, 3]);
});

test('public/_headers: static files on Cloudflare get the same security headers as the Worker sends', async () => {
  const lines = (await readFile(new URL('../public/_headers', import.meta.url), 'utf8')).split('\n').filter((l) => l.trim() && !l.startsWith('#'));
  assert.equal(lines.shift(), '/*');
  assert.deepEqual(Object.fromEntries(lines.map((l) => { const at = l.indexOf(':'); return [l.slice(0, at).trim(), l.slice(at + 1).trim()]; })), APP_SECURITY_HEADERS);
});
