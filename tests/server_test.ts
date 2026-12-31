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
import { createSmtpMailerFromEnv, readSmtpConfigFromEnv } from '../server/email.ts';
import pg from 'pg';
import { createPostgresD1Adapter, createPostgresPoolFromEnv, ensurePostgresSchema, toPostgresSql, type PgPoolLike, type PgQueryable } from '../server/postgres.ts';
import { importScenarios, reportData } from '../workers/lib/storage.ts';
import { presignR2PutUrl } from '../workers/lib/sigv4.ts';
import type {
  D1Database,
  D1PreparedStatement,
  D1Result,
  EmailMessage,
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

test('a Postgres restart does not take the server down: dropped connections are replaced', async (t) => {
  const adminUrl = process.env.TEST_PG_ADMIN_URL || 'postgres://postgres@127.0.0.1:5432/postgres';
  const admin = new pg.Client({ connectionString: adminUrl, connectionTimeoutMillis: 2000 });
  try {
    await admin.connect();
  } catch {
    return t.skip(`Postgres is not reachable (TEST_PG_ADMIN_URL, default 127.0.0.1:5432)`);
  }
  const logged = t.mock.method(console, 'error', () => {});
  const pool = createPostgresPoolFromEnv({ DATABASE_URL: adminUrl });
  try {
    const pid = async (q: { query: pg.Pool['query'] }) => Number((await q.query('SELECT pg_backend_pid() AS pid')).rows[0].pid);
    // Ends one connection the way a restart does. An 'error' event nobody listens to would end this process.
    const drop = async (backend: number) => {
      const before = logged.mock.callCount();
      await admin.query('SELECT pg_terminate_backend($1)', [backend]);
      for (let i = 0; i < 200 && logged.mock.callCount() === before; i++) await new Promise((r) => setTimeout(r, 10));
      assert.ok(logged.mock.callCount() > before);
    };
    const idle = await pid(pool);
    await drop(idle);
    assert.notEqual(await pid(pool), idle);

    const client = await pool.connect(); // in a transaction, between two queries
    await client.query('BEGIN');
    const busy = await pid(client);
    await drop(busy);
    await assert.rejects(client.query('SELECT 1'));
    client.release();
    assert.notEqual(await pid(pool), busy);
  } finally {
    await pool.end();
    await admin.end();
  }
});

test('pertama tercatat: an old Postgres database upgrades at boot without losing rows; the date survives re-imports', async (t) => {
  // Needs a real server; uses its own throwaway database.
  const adminUrl = process.env.TEST_PG_ADMIN_URL || 'postgres://postgres@127.0.0.1:5432/postgres';
  const admin = new pg.Client({ connectionString: adminUrl, connectionTimeoutMillis: 2000 });
  try {
    await admin.connect();
  } catch {
    return t.skip(`Postgres is not reachable (TEST_PG_ADMIN_URL, default 127.0.0.1:5432)`);
  }
  const name = `replay_test_${process.pid}_${Date.now()}`;
  await admin.query(`CREATE DATABASE ${name}`);
  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  const pool = new pg.Pool({ connectionString: url.href });
  try {
    const P = 'a'.repeat(16);
    const OLD = '2026-12-10T00:00:00.000Z';
    const [A, B, C] = ['a.spec.ts › A', 'a.spec.ts › B', 'a.spec.ts › C'];
    await ensurePostgresSchema(pool);
    await pool.query('DROP TABLE scenario_first_seen'); // = the schema before this feature
    await pool.query("INSERT INTO users (id, email, salt, password_hash, role, status, created_at) VALUES ('u1', 'u1@example.com', 'x', 'x', 'admin', 'active', $1)", [OLD]);
    await pool.query("INSERT INTO projects (id, name, path, owner_user_id, created_at) VALUES ($1, 'P', '/p', 'u1', $2)", [P, OLD]);
    for (const title of [A, B]) await pool.query('INSERT INTO scenario_catalog (project_id, title, imported_at) VALUES ($1, $2, $3)', [P, title, OLD]);
    await pool.query("INSERT INTO runs (project_id, id, title, status, started_at, created_at) VALUES ($1, $2, $3, 'passed', '2026-12-05T00:00:00.000Z', $4)", [P, '1'.repeat(20), B, OLD]);
    const rows = async () => (await pool.query('SELECT * FROM scenario_catalog ORDER BY title')).rows;
    const before = await rows();

    await ensurePostgresSchema(pool);
    await ensurePostgresSchema(pool); // every boot
    assert.deepEqual(await rows(), before);
    assert.equal((await pool.query('SELECT 1 FROM runs')).rowCount, 1);

    const db = createPostgresD1Adapter(pool);
    const actor = { userId: 'u1', role: 'admin' as const };
    const report = async () => Object.fromEntries((await reportData(db, P, actor)).scenarios.map((s) => [s.title, s.firstSeenAt]));
    const imp = async (titles: string[], mode?: string) => {
      await importScenarios(db, actor, { projectId: P, mode, scenarios: titles.map((title) => ({ title })) });
      await new Promise((r) => setTimeout(r, 5));
    };
    const old = { [A]: OLD, [B]: '2026-12-05T00:00:00.000Z' };
    assert.deepEqual(await report(), old);
    await imp([A, B, C]);
    const first = await report();
    assert.ok(first[C]! > OLD);
    assert.deepEqual(first, { ...old, [C]: first[C] });
    await imp([A, B, C]);
    assert.deepEqual(await report(), first);
    await imp([A, C], 'merge');
    assert.deepEqual(await report(), first);
  } finally {
    await pool.end();
    await admin.query(`DROP DATABASE IF EXISTS ${name}`);
    await admin.end();
  }
});

test('presignR2PutUrl supports custom R2_ENDPOINT and region', async () => {
  const url = await presignR2PutUrl(
    {
      endpoint: 'https://storage.example.internal/s3',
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
  assert.equal(parsed.origin, 'https://storage.example.internal');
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
      host: 'replay.example.com',
      'x-forwarded-proto': 'http',
      'cf-visitor': '{"scheme":"https"}',
    }),
  );
  assert.equal(withCfVisitor.url, 'https://replay.example.com/api/auth/register');

  const withPublicUrl = toWebRequest(
    mockPost({
      host: 'replay.example.com',
      'x-forwarded-proto': 'http',
    }),
    'https://replay.example.com',
  );
  assert.equal(withPublicUrl.url, 'https://replay.example.com/api/auth/register');

  const localHttp = toWebRequest(
    mockPost({
      host: 'localhost:13000',
      'x-forwarded-proto': 'http',
    }),
    'https://replay.example.com',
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
        SHARE_PUBLIC_URL: 'https://replay.example.com',
      },
    });

    const health = await handler(new Request('https://replay.example.com/healthz'));
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { ok: true });

    // Verify X-Forwarded-Proto & X-Forwarded-Host preserve https origin for originOk & Secure cookies
    const fakeIncoming = {
      method: 'GET',
      url: '/agent-setup.txt',
      headers: {
        host: 'internal-pod:3000',
        'x-forwarded-host': 'replay.example.com',
        'x-forwarded-proto': 'https',
      },
    } as unknown as IncomingMessage;
    const forwardedReq = toWebRequest(fakeIncoming);
    assert.equal(forwardedReq.url, 'https://replay.example.com/agent-setup.txt');
    const setupRes = await handler(forwardedReq);
    assert.equal(setupRes.status, 200);
    assert.equal(await setupRes.text(), 'MCP=https://replay.example.com/mcp');

    // Clean /login URL & /login.html redirect
    const loginClean = await handler(new Request('https://replay.example.com/login'));
    assert.equal(loginClean.status, 200);
    assert.match(await loginClean.text(), /id="login"/);

    const loginLegacy = await handler(new Request('https://replay.example.com/login.html'));
    assert.equal(loginLegacy.status, 302);
    assert.equal(loginLegacy.headers.get('Location'), '/login');

    // SPA route fallback
    const guideRes = await handler(new Request('https://replay.example.com/panduan'));
    assert.equal(guideRes.status, 200);
    assert.match(await guideRes.text(), /id="root"/);

    // Register & login over https origin
    const reg = await handler(
      new Request('https://replay.example.com/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://replay.example.com' },
        body: JSON.stringify({ email: 'reza@example.com', password: 'password123' }),
      }),
    );
    assert.equal(reg.status, 200);

    const login = await handler(
      new Request('https://replay.example.com/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://replay.example.com' },
        body: JSON.stringify({ email: 'reza@example.com', password: 'password123' }),
      }),
    );
    assert.equal(login.status, 200);
    const cookieHeader = login.headers.get('set-cookie') || '';
    assert.match(cookieHeader, /Secure/);
    const sessionCookie = cookieHeader.split(';')[0];

    // Upload a run & create a public share on the same domain (replay.example.com)
    const init = await handler(
      new Request('https://replay.example.com/api/replay/upload/init', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://replay.example.com',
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
        body: new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 4, 5, 6, 7]), // WebM (EBML) magic: commit checks it
      }),
    );
    assert.equal(putVideo.status, 200);

    const commit = await handler(
      new Request('https://replay.example.com/api/replay/upload/commit', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://replay.example.com',
          Cookie: sessionCookie,
        },
        body: JSON.stringify({
          uploadToken: initBody.uploadToken,
          events: [{ waktu: '2026-12-18T00:00:00.000Z', langkah: 'Buka halaman' }],
          guide: {
            v: 1,
            steps: [{ n: 1, text: 'Buka halaman', action: 'goto', waktu: '2026-12-18T00:00:00.000Z', url: null, pageTitle: null, image: '001.jpg', viewport: null, box: null, point: null },
              { n: 2, text: 'Klik', action: 'click', waktu: '2026-12-18T00:00:01.000Z', url: null, pageTitle: null, image: '002.webp', viewport: null, box: null, point: null },
              { n: 3, text: 'Klik lagi', action: 'click', waktu: '2026-12-18T00:00:02.000Z', url: null, pageTitle: null, image: '003.webp', viewport: null, box: null, point: null }],
            images: {
              '001.jpg': Buffer.from([0xff, 0xd8, 0xff, 0xdb, 0, 1]).toString('base64'),
              '002.webp': Buffer.concat([Buffer.from('RIFF'), Buffer.from([4, 0, 0, 0]), Buffer.from('WEBPVP8 '), Buffer.from([1, 2])]).toString('base64'),
              '003.webp': Buffer.from([0xff, 0xd8, 0xff, 0xdb, 0, 1]).toString('base64'), // wrong magic for .webp
            },
          },
        }),
      }),
    );
    assert.equal(commit.status, 200);
    const commitBody = (await commit.json()) as { projectId: string; runId: string };

    const shareCreate = await handler(
      new Request('https://replay.example.com/api/replay/recordings/action', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://replay.example.com',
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
    assert.ok(link.startsWith('https://replay.example.com/s/'));
    const token = link.split('/').pop()!;

    // Single-domain share page & video range streaming
    const shareHtml = await handler(new Request(`https://replay.example.com/s/${token}`));
    assert.equal(shareHtml.status, 200);
    assert.equal(shareHtml.headers.get('X-Frame-Options'), 'DENY');
    assert.match(await shareHtml.text(), /id="share"/);

    const shareApi = await handler(new Request(`https://replay.example.com/api/shared/${token}`));
    assert.equal(shareApi.status, 200);
    assert.equal(((await shareApi.json()) as { title: string }).title, 'Uji staging');

    const shareGuide = (await (await handler(new Request(`https://replay.example.com/api/shared/${token}`))).json()) as {
      guide: { steps: { image: string | null }[] } | null;
    };
    assert.equal(shareGuide.guide?.steps[0].image, '001.jpg');
    const shareGuideImg = await handler(new Request(`https://replay.example.com/guide/${token}/001.jpg`));
    assert.equal(shareGuideImg.status, 200);
    assert.equal(shareGuideImg.headers.get('Content-Type'), 'image/jpeg');
    assert.equal(shareGuideImg.headers.get('X-Frame-Options'), 'DENY');
    assert.deepEqual(
      (await (await handler(new Request(`https://replay.example.com/api/shared/${token}`))).json() as { guide: { steps: { image: string | null }[] } }).guide.steps.map((x) => x.image),
      ['001.jpg', '002.webp', null],
    );
    const shareWebp = await handler(new Request(`https://replay.example.com/guide/${token}/002.webp`));
    assert.equal(shareWebp.status, 200);
    assert.equal(shareWebp.headers.get('Content-Type'), 'image/webp');
    assert.equal((await handler(new Request(`https://replay.example.com/guide/${token}/003.webp`))).status, 404);
    const guideOwner = await handler(
      new Request(`https://replay.example.com/replay-files/${commitBody.projectId}/${commitBody.runId}/guide/001.jpg`, { headers: { Cookie: sessionCookie } }),
    );
    assert.equal(guideOwner.status, 200);
    const guideAnon = await handler(
      new Request(`https://replay.example.com/replay-files/${commitBody.projectId}/${commitBody.runId}/guide.json`),
    );
    assert.equal(guideAnon.status, 401);

    const shareVideo = await handler(
      new Request(`https://replay.example.com/video/${token}`, { headers: { Range: 'bytes=0-3' } }),
    );
    assert.equal(shareVideo.status, 206);
    assert.equal(shareVideo.headers.get('Content-Range'), 'bytes 0-3/8');
  } finally {
    await rm(tmpDist, { recursive: true, force: true });
  }
});

test('readSmtpConfigFromEnv parses SMTP settings and rejects unconfigured mailer', async () => {
  assert.equal(readSmtpConfigFromEnv({}), null);
  const unconfigured = createSmtpMailerFromEnv({});
  await assert.rejects(
    () => unconfigured.send({ to: 'a@b.com', subject: 'hi', text: 'hi', html: 'hi' }),
    /SMTP belum dikonfigurasi/i,
  );
  assert.deepEqual(
    readSmtpConfigFromEnv({
      SMTP_HOST: 'smtp.gmail.com',
      SMTP_PORT: '465',
      SMTP_USER: 'bot@example.com',
      SMTP_PASS: 'secret',
      MAIL_FROM: 'Replay <no-reply@example.com>',
    }),
    {
      host: 'smtp.gmail.com',
      port: 465,
      secure: true,
      user: 'bot@example.com',
      pass: 'secret',
      from: 'Replay <no-reply@example.com>',
    },
  );
});

test('Multi-user RBAC, allowlist, email activation, forgot password, ownership isolation, and private sharing', async () => {
  const tmpDist = await mkdtemp(path.join(os.tmpdir(), 'replay-rbac-dist-'));
  try {
    await mkdir(tmpDist, { recursive: true });
    await writeFile(path.join(tmpDist, 'index.html'), '<!doctype html><div id="root">app</div>');

    const sqlite = new DatabaseSync(':memory:');
    sqlite.exec(await readFile(path.join(rootDir, 'workers/schema.sql'), 'utf8'));
    const db = createSqliteD1(sqlite);
    const bucket = createMemoryR2();
    const outbox: EmailMessage[] = [];

    const handler = createNodeAppHandler({
      distDir: tmpDist,
      env: {
        DB: db,
        BUCKET: bucket,
        SHARE_PUBLIC_URL: 'https://replay.example.com',
        MAILER: {
          async send(msg) {
            outbox.push(msg);
          },
        },
      },
    });

    const jsonReq = (urlPath: string, method: string, body?: unknown, headers: Record<string, string> = {}) =>
      handler(
        new Request(`https://replay.example.com${urlPath}`, {
          method,
          headers: {
            Origin: 'https://replay.example.com',
            ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
            ...headers,
          },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        }),
      );

    // 1. First user registers as active admin immediately without email activation
    const regAdmin = await jsonReq('/api/auth/register', 'POST', {
      email: 'admin@example.com',
      password: 'adminpassword1',
    });
    assert.equal(regAdmin.status, 200);
    const regAdminBody = (await regAdmin.json()) as {
      requiresActivation: boolean;
      user: { id: string; role: string; status: string };
    };
    assert.equal(regAdminBody.requiresActivation, false);
    assert.equal(regAdminBody.user.role, 'admin');
    assert.equal(regAdminBody.user.status, 'active');
    assert.equal(outbox.length, 0);

    const loginAdmin = await jsonReq('/api/auth/login', 'POST', {
      email: 'admin@example.com',
      password: 'adminpassword1',
    });
    assert.equal(loginAdmin.status, 200);
    const adminCookie = (loginAdmin.headers.get('set-cookie') || '').split(';')[0];

    // 2. Self-register rejected before allowlist rule exists
    const blockedReg = await jsonReq('/api/auth/register', 'POST', {
      email: 'qa@example.com',
      password: 'userpassword1',
    });
    assert.equal(blockedReg.status, 403);

    // Admin adds @example.com allowlist rule
    const addAllow = await jsonReq(
      '/api/admin/allowlist',
      'POST',
      { pattern: '@example.com', note: 'Internal' },
      { Cookie: adminCookie },
    );
    assert.equal(addAllow.status, 200);

    // 3. User B registers -> pending activation + activation email sent
    const regB = await jsonReq('/api/auth/register', 'POST', {
      email: 'qa@example.com',
      password: 'userpassword1',
    });
    assert.equal(regB.status, 200);
    const regBBody = (await regB.json()) as { requiresActivation: boolean; user: { id: string; role: string; status: string } };
    assert.equal(regBBody.requiresActivation, true);
    assert.equal(regBBody.user.role, 'user');
    assert.equal(regBBody.user.status, 'pending');
    assert.equal(outbox.length, 1);

    const activateLinkMatch = outbox[0].text.match(/token=([^\s]+)/);
    assert.ok(activateLinkMatch);
    const activateToken = decodeURIComponent(activateLinkMatch[1]);

    // Login fails while pending
    const loginPending = await jsonReq('/api/auth/login', 'POST', {
      email: 'qa@example.com',
      password: 'userpassword1',
    });
    assert.equal(loginPending.status, 403);

    // Activate account -> success, second reuse rejected
    const actRes = await jsonReq('/api/auth/activate', 'POST', { token: activateToken });
    assert.equal(actRes.status, 200);
    const actReuse = await jsonReq('/api/auth/activate', 'POST', { token: activateToken });
    assert.equal(actReuse.status, 400);

    const loginB1 = await jsonReq('/api/auth/login', 'POST', {
      email: 'qa@example.com',
      password: 'userpassword1',
    });
    assert.equal(loginB1.status, 200);
    const bCookieOld = (loginB1.headers.get('set-cookie') || '').split(';')[0];

    // 4. Forgot password & reset password revokes existing session
    const forgotRes = await jsonReq('/api/auth/forgot-password', 'POST', { email: 'qa@example.com' });
    assert.equal(forgotRes.status, 200);
    assert.equal(outbox.length, 2);
    const resetMatch = outbox[1].text.match(/token=([^\s]+)/);
    assert.ok(resetMatch);

    const resetRes = await jsonReq('/api/auth/reset-password', 'POST', {
      token: decodeURIComponent(resetMatch[1]),
      newPassword: 'userpassword2',
    });
    assert.equal(resetRes.status, 200);

    // Old session revoked
    const meOld = await jsonReq('/api/auth/me', 'GET', undefined, { Cookie: bCookieOld });
    assert.equal(meOld.status, 401);

    const loginB2 = await jsonReq('/api/auth/login', 'POST', {
      email: 'qa@example.com',
      password: 'userpassword2',
    });
    assert.equal(loginB2.status, 200);
    const bCookie = (loginB2.headers.get('set-cookie') || '').split(';')[0];

    // User B cannot access admin APIs
    assert.equal((await jsonReq('/api/admin/users', 'GET', undefined, { Cookie: bCookie })).status, 403);

    // Admin creates User C directly active
    const createC = await jsonReq(
      '/api/admin/users',
      'POST',
      { email: 'dev@example.com', password: 'devpassword1', role: 'user', requireActivation: false },
      { Cookie: adminCookie },
    );
    assert.equal(createC.status, 200);
    const userCId = ((await createC.json()) as { user: { id: string } }).user.id;
    const loginC = await jsonReq('/api/auth/login', 'POST', {
      email: 'dev@example.com',
      password: 'devpassword1',
    });
    const cCookie = (loginC.headers.get('set-cookie') || '').split(';')[0];

    // 5. Same projectName uploaded by Admin & User B creates isolated projects without collision
    const uploadFor = async (cookie: string, title: string) => {
      const init = await jsonReq(
        '/api/replay/upload/init',
        'POST',
        { title, projectName: 'shared-repo-name', hasVideo: false },
        { Cookie: cookie },
      );
      assert.equal(init.status, 200);
      const { uploadToken } = (await init.json()) as { uploadToken: string };
      const commit = await jsonReq(
        '/api/replay/upload/commit',
        'POST',
        { uploadToken, events: [{ waktu: '2026-12-18T00:00:00.000Z', langkah: 'Langkah uji' }] },
        { Cookie: cookie },
      );
      assert.equal(commit.status, 200);
      return (await commit.json()) as { projectId: string; runId: string };
    };

    const runA = await uploadFor(adminCookie, 'Run milik Admin');
    const runB = await uploadFor(bCookie, 'Run milik QA');
    assert.notEqual(runA.projectId, runB.projectId);

    // User C sees nothing; User B sees only runB; Admin sees both
    assert.equal(((await (await jsonReq('/api/replay/projects', 'GET', undefined, { Cookie: cCookie })).json()) as unknown[]).length, 0);
    const bProjects = (await (await jsonReq('/api/replay/projects', 'GET', undefined, { Cookie: bCookie })).json()) as { id: string }[];
    assert.deepEqual(
      bProjects.map((p) => p.id),
      [runB.projectId],
    );
    const adminProjects = (await (await jsonReq('/api/replay/projects', 'GET', undefined, { Cookie: adminCookie })).json()) as {
      id: string;
      access: string;
    }[];
    assert.equal(adminProjects.length, 2);
    assert.equal(adminProjects.find((p) => p.id === runB.projectId)?.access, 'admin');

    // Admin can read User B's run.json & report, but CANNOT rename or delete User B's run/folder
    assert.equal((await jsonReq(`/replay-files/${runB.projectId}/${runB.runId}/run.json`, 'GET', undefined, { Cookie: adminCookie })).status, 200);
    assert.equal((await jsonReq(`/api/replay/report?projectId=${runB.projectId}`, 'GET', undefined, { Cookie: adminCookie })).status, 200);
    assert.equal(
      (
        await jsonReq(
          '/api/replay/recordings/action',
          'POST',
          { action: 'rename', projectId: runB.projectId, runId: runB.runId, title: 'Hack' },
          { Cookie: adminCookie },
        )
      ).status,
      403,
    );
    assert.equal(
      (
        await jsonReq(
          '/api/replay/projects/action',
          'POST',
          { action: 'delete', projectId: runB.projectId },
          { Cookie: adminCookie },
        )
      ).status,
      403,
    );

    // 6. Private sharing from User B to User C
    assert.equal((await jsonReq(`/replay-files/${runB.projectId}/${runB.runId}/run.json`, 'GET', undefined, { Cookie: cCookie })).status, 403);
    const shareRes = await jsonReq(
      '/api/replay/shares',
      'POST',
      { projectId: runB.projectId, runId: runB.runId, email: 'dev@example.com' },
      { Cookie: bCookie },
    );
    assert.equal(shareRes.status, 200);
    const shareId = ((await shareRes.json()) as { item: { id: string } }).item.id;

    // User C now sees shared run (read-only), cannot rename/delete/annotate
    const cProjects = (await (await jsonReq('/api/replay/projects', 'GET', undefined, { Cookie: cCookie })).json()) as {
      id: string;
      access: string;
      runs: { id: string }[];
    }[];
    assert.equal(cProjects.length, 1);
    assert.equal(cProjects[0].access, 'shared');
    assert.equal(cProjects[0].runs[0].id, runB.runId);
    assert.equal((await jsonReq(`/replay-files/${runB.projectId}/${runB.runId}/run.json`, 'GET', undefined, { Cookie: cCookie })).status, 200);
    assert.equal(
      (
        await jsonReq(
          '/api/replay/recordings/action',
          'POST',
          { action: 'annotate', projectId: runB.projectId, runId: runB.runId, index: 0, note: 'hack' },
          { Cookie: cCookie },
        )
      ).status,
      403,
    );

    // Revoke share -> User C immediately blocked
    assert.equal((await jsonReq(`/api/replay/shares?id=${encodeURIComponent(shareId)}`, 'DELETE', undefined, { Cookie: bCookie })).status, 200);
    assert.equal((await jsonReq(`/replay-files/${runB.projectId}/${runB.runId}/run.json`, 'GET', undefined, { Cookie: cCookie })).status, 403);

    // 7. Admin blocking kills session & API key; anti-lockout prevents self-block
    const cKeyRes = await jsonReq(
      '/api/auth/keys',
      'POST',
      { name: 'c-key', scopes: ['read'] },
      { Cookie: cCookie },
    );
    assert.equal(cKeyRes.status, 200);
    const cKey = ((await cKeyRes.json()) as { key: string }).key;

    assert.equal((await jsonReq(`/api/admin/users/${encodeURIComponent(regAdminBody.user.id)}`, 'PATCH', { status: 'blocked' }, { Cookie: adminCookie })).status, 400);
    assert.equal((await jsonReq(`/api/admin/users/${encodeURIComponent(userCId)}`, 'PATCH', { status: 'blocked', blockedReason: 'Nonaktif' }, { Cookie: adminCookie })).status, 200);
    assert.equal((await jsonReq('/api/auth/me', 'GET', undefined, { Cookie: cCookie })).status, 401);
    assert.equal((await jsonReq('/api/replay/projects', 'GET', undefined, { Authorization: `Bearer ${cKey}` })).status, 401);

    // Admin deletes User B -> User B's R2 run.json cleaned up
    assert.equal((await jsonReq(`/api/admin/users/${encodeURIComponent(regBBody.user.id)}`, 'DELETE', undefined, { Cookie: adminCookie })).status, 200);
    assert.equal(await bucket.head(`recordings/${runB.projectId}/${runB.runId}/run.json`), null);
  } finally {
    await rm(tmpDist, { recursive: true, force: true });
  }
});
