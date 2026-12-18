import test from 'node:test';
import assert from 'node:assert/strict';
import type { IncomingMessage } from 'node:http';
import { Readable } from 'node:stream';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { createNodeAppHandler, toWebRequest } from '../server/app.ts';
import { createPostgresD1Adapter, toPostgresSql, type PgPoolLike, type PgQueryable } from '../server/postgres.ts';
import { presignR2PutUrl } from '../workers/lib/sigv4.ts';
import type {
  D1Database,
  D1PreparedStatement,
  D1Result,
  R2Bucket,
  R2GetOptions,
  R2HTTPMetadata,
  R2Object,
  R2ObjectBody,
  R2PutOptions,
} from '../workers/env.d.ts';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function createSqliteD1(sqlite: DatabaseSync): D1Database {
  const makeStmt = (sql: string, bound: SQLInputValue[] = []): D1PreparedStatement => ({
    bind(...values: unknown[]) {
      return makeStmt(
        sql,
        values.map((v) => (v === undefined ? null : (v as SQLInputValue))),
      );
    },
    async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
      const row = sqlite.prepare(sql).get(...bound) as Record<string, unknown> | undefined;
      if (!row) return null;
      return (colName ? (row[colName] as T) : (row as T)) ?? null;
    },
    async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
      return { results: sqlite.prepare(sql).all(...bound) as T[], success: true };
    },
    async run<T = Record<string, unknown>>(): Promise<D1Result<T>> {
      const info = sqlite.prepare(sql).run(...bound);
      return { results: [] as T[], success: true, meta: { changes: Number(info.changes) } };
    },
  });

  return {
    prepare: (q: string) => makeStmt(q),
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

function createMemoryR2(): R2Bucket {
  const objects = new Map<string, { data: Uint8Array; httpMetadata?: R2HTTPMetadata }>();
  const makeMeta = (key: string, data: Uint8Array, httpMetadata?: R2HTTPMetadata): R2Object => ({
    key,
    size: data.byteLength,
    httpMetadata,
  });
  return {
    async head(key) {
      const entry = objects.get(key);
      return entry ? makeMeta(key, entry.data, entry.httpMetadata) : null;
    },
    async get(key, options?: R2GetOptions): Promise<R2ObjectBody | null> {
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
        text: async () => new TextDecoder().decode(copy),
        json: async <T = unknown>() => JSON.parse(new TextDecoder().decode(copy)) as T,
        arrayBuffer: async () => copy.buffer.slice(copy.byteOffset, copy.byteOffset + copy.byteLength),
      };
    },
    async put(key, value, options?: R2PutOptions) {
      const bytes =
        value === null
          ? new Uint8Array(0)
          : typeof value === 'string'
            ? new TextEncoder().encode(value)
            : value instanceof ArrayBuffer
              ? new Uint8Array(value)
              : ArrayBuffer.isView(value)
                ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
                : new Uint8Array(await new Response(value).arrayBuffer());
      const stored = new Uint8Array(bytes);
      objects.set(key, { data: stored, httpMetadata: options?.httpMetadata });
      return makeMeta(key, stored, options?.httpMetadata);
    },
    async delete(keys) {
      for (const k of Array.isArray(keys) ? keys : [keys]) objects.delete(k);
    },
  };
}

test('toPostgresSql converts placeholders outside string literals', () => {
  assert.equal(
    toPostgresSql("SELECT * FROM runs WHERE project_id = ? AND title != 'why?' AND id = ?"),
    "SELECT * FROM runs WHERE project_id = $1 AND title != 'why?' AND id = $2",
  );
  assert.equal(
    toPostgresSql("INSERT INTO projects VALUES (?, 'it''s?', ?)"),
    "INSERT INTO projects VALUES ($1, 'it''s?', $2)",
  );
});

test('PostgresD1Adapter binds queries and wraps batch in a transaction', async () => {
  const log: { text: string; values?: unknown[] }[] = [];
  let failOnSecond = false;
  let released = 0;

  const queryable: PgQueryable = {
    async query<T extends Record<string, unknown>>(text: string, values?: unknown[]) {
      log.push({ text, values });
      if (failOnSecond && text.startsWith('INSERT INTO runs')) {
        throw new Error('boom');
      }
      return { rows: [{ count: 3 } as unknown as T], rowCount: 1 };
    },
  };

  const pool: PgPoolLike = {
    ...queryable,
    async connect() {
      return {
        ...queryable,
        release() {
          released++;
        },
      };
    },
  };

  const db = createPostgresD1Adapter(pool);
  const count = await db.prepare('SELECT COUNT(*) AS count FROM users WHERE id = ?').bind('u1').first<number>('count');
  assert.equal(count, 3);
  assert.equal(log[0].text, 'SELECT COUNT(*) AS count FROM users WHERE id = $1');
  assert.deepEqual(log[0].values, ['u1']);

  await db.batch([
    db.prepare('INSERT INTO projects VALUES (?, ?)').bind('p1', 'Proj'),
    db.prepare('INSERT INTO runs VALUES (?, ?)').bind('p1', 'r1'),
  ]);
  assert.deepEqual(
    log.slice(1).map((e) => e.text),
    ['BEGIN', 'INSERT INTO projects VALUES ($1, $2)', 'INSERT INTO runs VALUES ($1, $2)', 'COMMIT'],
  );
  assert.equal(released, 1);

  log.length = 0;
  failOnSecond = true;
  await assert.rejects(
    db.batch([
      db.prepare('INSERT INTO projects VALUES (?, ?)').bind('p1', 'Proj'),
      db.prepare('INSERT INTO runs VALUES (?, ?)').bind('p1', 'r1'),
    ]),
    /boom/,
  );
  assert.deepEqual(
    log.map((e) => e.text),
    ['BEGIN', 'INSERT INTO projects VALUES ($1, $2)', 'INSERT INTO runs VALUES ($1, $2)', 'ROLLBACK'],
  );
  assert.equal(released, 2);
});

test('presignR2PutUrl supports custom R2_ENDPOINT and region', async () => {
  const url = await presignR2PutUrl(
    {
      endpoint: 'https://storage.venturo.internal/s3',
      region: 'us-east-1',
      bucketName: 'replay-staging',
      accessKeyId: 'AKIA123',
      secretAccessKey: 'SECRET123',
    },
    'projects/abc/video.webm',
    300,
    new Date('2026-12-18T00:00:00.000Z'),
  );
  const parsed = new URL(url);
  assert.equal(parsed.origin, 'https://storage.venturo.internal');
  assert.equal(parsed.pathname, '/s3/replay-staging/projects/abc/video.webm');
  assert.equal(parsed.searchParams.get('X-Amz-Credential'), 'AKIA123/20261218/us-east-1/s3/aws4_request');
  assert.equal(parsed.searchParams.get('X-Amz-Expires'), '300');
});

test('toWebRequest preserves https origin from cf-visitor or matching SHARE_PUBLIC_URL when ingress downgrades x-forwarded-proto', () => {
  const mockPost = (headers: Record<string, string>) =>
    Object.assign(Readable.from(['{}']), {
      method: 'POST',
      url: '/api/auth/register',
      headers,
    }) as unknown as IncomingMessage;

  const withCfVisitor = toWebRequest(
    mockPost({
      host: 'replay.venturo.pro',
      'x-forwarded-proto': 'http',
      'cf-visitor': '{"scheme":"https"}',
    }),
  );
  assert.equal(withCfVisitor.url, 'https://replay.venturo.pro/api/auth/register');

  const withPublicUrl = toWebRequest(
    mockPost({
      host: 'replay.venturo.pro',
      'x-forwarded-proto': 'http',
    }),
    'https://replay.venturo.pro',
  );
  assert.equal(withPublicUrl.url, 'https://replay.venturo.pro/api/auth/register');

  const localHttp = toWebRequest(
    mockPost({
      host: 'localhost:13000',
      'x-forwarded-proto': 'http',
    }),
    'https://replay.venturo.pro',
  );
  assert.equal(localHttp.url, 'http://localhost:13000/api/auth/register');
});

test('Node unified app handles healthz, forwarded HTTPS origin, static SPA, and single-domain sharing', async () => {
  const tmpDist = await mkdtemp(path.join(os.tmpdir(), 'replay-node-dist-'));
  try {
    await mkdir(path.join(tmpDist, 'assets'), { recursive: true });
    await writeFile(path.join(tmpDist, 'index.html'), '<!doctype html><div id="root">app</div>');
    await writeFile(path.join(tmpDist, 'login.html'), '<!doctype html><div id="login">login</div>');
    await writeFile(path.join(tmpDist, 'share.html'), '<!doctype html><div id="share">share</div>');
    await writeFile(path.join(tmpDist, 'agent-setup.txt'), 'MCP=<REPLAY_URL>/mcp');
    await writeFile(path.join(tmpDist, 'assets/app.js'), 'console.log("ok")');

    const sqlite = new DatabaseSync(':memory:');
    sqlite.exec(await readFile(path.join(rootDir, 'workers/schema.sql'), 'utf8'));
    const db = createSqliteD1(sqlite);
    const bucket = createMemoryR2();

    const handler = createNodeAppHandler({
      distDir: tmpDist,
      env: {
        DB: db,
        BUCKET: bucket,
        SHARE_PUBLIC_URL: 'https://replay.venturo.pro',
      },
    });

    const health = await handler(new Request('https://replay.venturo.pro/healthz'));
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { ok: true });

    // Verify X-Forwarded-Proto & X-Forwarded-Host preserve https origin for originOk & Secure cookies
    const fakeIncoming = {
      method: 'GET',
      url: '/agent-setup.txt',
      headers: {
        host: 'internal-pod:3000',
        'x-forwarded-host': 'replay.venturo.pro',
        'x-forwarded-proto': 'https',
      },
    } as unknown as IncomingMessage;
    const forwardedReq = toWebRequest(fakeIncoming);
    assert.equal(forwardedReq.url, 'https://replay.venturo.pro/agent-setup.txt');
    const setupRes = await handler(forwardedReq);
    assert.equal(setupRes.status, 200);
    assert.equal(await setupRes.text(), 'MCP=https://replay.venturo.pro/mcp');

    // Clean /login URL & /login.html redirect
    const loginClean = await handler(new Request('https://replay.venturo.pro/login'));
    assert.equal(loginClean.status, 200);
    assert.match(await loginClean.text(), /id="login"/);

    const loginLegacy = await handler(new Request('https://replay.venturo.pro/login.html'));
    assert.equal(loginLegacy.status, 302);
    assert.equal(loginLegacy.headers.get('Location'), '/login');

    // SPA route fallback
    const guideRes = await handler(new Request('https://replay.venturo.pro/panduan'));
    assert.equal(guideRes.status, 200);
    assert.match(await guideRes.text(), /id="root"/);

    // Register & login over https origin
    const reg = await handler(
      new Request('https://replay.venturo.pro/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://replay.venturo.pro' },
        body: JSON.stringify({ email: 'reza@venturo.id', password: 'password123' }),
      }),
    );
    assert.equal(reg.status, 200);

    const login = await handler(
      new Request('https://replay.venturo.pro/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://replay.venturo.pro' },
        body: JSON.stringify({ email: 'reza@venturo.id', password: 'password123' }),
      }),
    );
    assert.equal(login.status, 200);
    const cookieHeader = login.headers.get('set-cookie') || '';
    assert.match(cookieHeader, /Secure/);
    const sessionCookie = cookieHeader.split(';')[0];

    // Upload a run & create a public share on the same domain (replay.venturo.pro)
    const init = await handler(
      new Request('https://replay.venturo.pro/api/replay/upload/init', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://replay.venturo.pro',
          Cookie: sessionCookie,
        },
        body: JSON.stringify({
          projectName: 'bca-rfid',
          title: 'Uji staging',
          hasVideo: true,
          videoExt: 'webm',
        }),
      }),
    );
    assert.equal(init.status, 200);
    const initBody = (await init.json()) as { uploadToken: string; uploadUrl: string };
    const putVideo = await handler(
      new Request(initBody.uploadUrl, {
        method: 'PUT',
        headers: { 'Content-Type': 'video/webm' },
        body: new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7]),
      }),
    );
    assert.equal(putVideo.status, 200);

    const commit = await handler(
      new Request('https://replay.venturo.pro/api/replay/upload/commit', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://replay.venturo.pro',
          Cookie: sessionCookie,
        },
        body: JSON.stringify({
          uploadToken: initBody.uploadToken,
          events: [{ waktu: '2026-12-18T00:00:00.000Z', langkah: 'Buka halaman' }],
        }),
      }),
    );
    assert.equal(commit.status, 200);
    const commitBody = (await commit.json()) as { projectId: string; runId: string };

    const shareCreate = await handler(
      new Request('https://replay.venturo.pro/api/replay/recordings/action', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://replay.venturo.pro',
          Cookie: sessionCookie,
        },
        body: JSON.stringify({
          action: 'share-public',
          projectId: commitBody.projectId,
          runId: commitBody.runId,
          expiresIn: '7d',
        }),
      }),
    );
    assert.equal(shareCreate.status, 200);
    const { link } = (await shareCreate.json()) as { link: string };
    assert.ok(link.startsWith('https://replay.venturo.pro/s/'));
    const token = link.split('/').pop()!;

    // Single-domain share page & video range streaming
    const shareHtml = await handler(new Request(`https://replay.venturo.pro/s/${token}`));
    assert.equal(shareHtml.status, 200);
    assert.equal(shareHtml.headers.get('X-Frame-Options'), 'DENY');
    assert.match(await shareHtml.text(), /id="share"/);

    const shareApi = await handler(new Request(`https://replay.venturo.pro/api/shared/${token}`));
    assert.equal(shareApi.status, 200);
    assert.equal(((await shareApi.json()) as { title: string }).title, 'Uji staging');

    const shareVideo = await handler(
      new Request(`https://replay.venturo.pro/video/${token}`, { headers: { Range: 'bytes=0-3' } }),
    );
    assert.equal(shareVideo.status, 206);
    assert.equal(shareVideo.headers.get('Content-Range'), 'bytes 0-3/8');
  } finally {
    await rm(tmpDist, { recursive: true, force: true });
  }
});
