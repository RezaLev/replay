import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import pg from 'pg';
import type { D1Database, D1PreparedStatement, D1Result, EmailMessage, R2Bucket, WorkerEnv } from '../workers/env.d.ts';
import appWorker from '../workers/app.ts';
import { createPostgresD1Adapter, ensurePostgresSchema } from '../server/postgres.ts';
import { batchEmail, MAX_NOTIFY_RECIPIENTS, RETRY_DELAYS_MS, sweepBatchEmails } from '../workers/lib/notify.ts';
import { commitUpload, deleteProject, initUpload, manageRunAction, shareProjectPrivate, shareProjectPublic } from '../workers/lib/storage.ts';
import { randomHex, sha256Hex } from '../workers/lib/types.ts';
import { groupBatches } from '../shared/batch.ts';

const read = (name: string) => readFile(new URL(`../${name}`, import.meta.url), 'utf8');
const BASE = 'https://replay.example.com';
const MIN = 60_000;

function sqliteD1(sqlite: DatabaseSync): D1Database {
  const write = new WeakMap<D1PreparedStatement, () => number>();
  const make = (sql: string, bound: SQLInputValue[] = []): D1PreparedStatement => {
    const changes = () => Number(sqlite.prepare(sql).run(...bound).changes);
    const stmt: D1PreparedStatement = {
      bind: (...values) => make(sql, values.map((v) => (v === undefined ? null : (v as SQLInputValue)))),
      first: async <T>(col?: string) => {
        const row = sqlite.prepare(sql).get(...bound) as Record<string, unknown> | undefined;
        return ((row && col ? row[col] : row) ?? null) as T | null;
      },
      all: async <T>() => ({ results: sqlite.prepare(sql).all(...bound) as T[], success: true }),
      run: async <T>() => ({ results: [] as T[], success: true, meta: { changes: changes() } }),
    };
    write.set(stmt, changes);
    return stmt;
  };
  return {
    prepare: (sql) => make(sql),
    async batch<T>(statements: D1PreparedStatement[]) {
      const out: D1Result<T>[] = [];
      sqlite.exec('BEGIN');
      try {
        // synchronous, so no other statement slips into the transaction (D1 batches are atomic)
        for (const s of statements) out.push({ results: [], success: true, meta: { changes: write.get(s)!() } });
        sqlite.exec('COMMIT');
        return out;
      } catch (err) {
        sqlite.exec('ROLLBACK');
        throw err;
      }
    },
  };
}

function memoryBucket(): R2Bucket {
  const objects = new Map<string, string>();
  return {
    head: async (key) => (objects.has(key) ? { key, size: objects.get(key)!.length } : null),
    get: async (key) => {
      const text = objects.get(key);
      if (text === undefined) return null;
      return { key, size: text.length, body: new Blob([text]).stream(), text: async () => text, json: async <T>() => JSON.parse(text) as T, arrayBuffer: async () => new TextEncoder().encode(text).buffer };
    },
    put: async (key, value) => (objects.set(key, String(value)), null),
    delete: async (keys) => { for (const k of [keys].flat()) objects.delete(k); },
  } as R2Bucket;
}

interface Upload { title: string; status?: string; batchId?: string; runId?: string; batchLabel?: string }

async function world(db: D1Database, second: D1Database = db) {
  const outbox: EmailMessage[] = [];
  const mail = { fail: (_: EmailMessage) => false, tries: 0 };
  const env: WorkerEnv = {
    DB: db,
    BUCKET: memoryBucket(),
    SHARE_PUBLIC_URL: BASE,
    ASSETS: { fetch: async () => new Response('<!doctype html>page') },
    MAILER: {
      async send(m) {
        mail.tries++;
        await new Promise((r) => setTimeout(r, 1));
        if (mail.fail(m)) throw new Error('mail server says no');
        outbox.push(m);
      },
    },
  };
  const exec = (sql: string, ...values: unknown[]) => db.prepare(sql).bind(...values).run();
  const rows = async (sql: string, ...values: unknown[]) => (await db.prepare(sql).bind(...values).all()).results;
  const user = async (name: string, role: 'admin' | 'user' = 'user', status = 'active') => {
    await exec("INSERT INTO users (id, email, salt, password_hash, role, status, created_at) VALUES (?, ?, 'x', 'x', ?, ?, '2026-12-01T00:00:00.000Z')", name, `${name}@team.test`, role, status);
    await exec('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)', await sha256Hex(name), name, Date.now() + 3600_000);
  };
  const owner = { userId: 'owner', role: 'user' as const };
  await user('admin', 'admin');
  await user('owner');
  const projectId = randomHex(8);
  await exec("INSERT INTO projects (id, name, path, owner_user_id, created_at) VALUES (?, 'Checkout', '/p', 'owner', 'x')", projectId);

  const init = (u: Upload, project = projectId) =>
    initUpload(env, { projectId: project, title: u.title, status: u.status ?? 'passed', batchId: u.batchId, batchLabel: u.batchLabel, runId: u.runId, hasVideo: false } as Parameters<typeof initUpload>[1], owner);
  const commit = (i: { uploadToken: string }) => commitUpload(env, { uploadToken: i.uploadToken }, owner);
  const upload = async (u: Upload, project = projectId) => (await commit(await init(u, project))).runId;
  const share = (who: string) =>
    exec("INSERT INTO user_shares (id, resource_type, project_id, run_scope, shared_with_user_id, granted_by_user_id, created_at) VALUES (?, 'folder', ?, '', ?, 'owner', 'x')", `s-${who}`, projectId, who);
  type Settings = { error?: string; available: boolean; enabled: boolean; recipients: { email: string; kind: string; state: string }[]; added?: { kind: string; state: string } };
  const api = async (body: Record<string, unknown> | null, as = 'owner', e: WorkerEnv = env) => {
    const res = await appWorker.fetch(
      new Request(`${BASE}/api/replay/notify${body ? '' : `?projectId=${projectId}`}`, {
        method: body ? 'POST' : 'GET',
        headers: { Cookie: `replay_session=${as}`, 'Content-Type': 'application/json' },
        ...(body ? { body: JSON.stringify({ projectId, ...body }) } : {}),
      }),
      e,
    );
    return { status: res.status, body: (await res.json()) as Settings };
  };
  const add = async (email: string) => {
    const r = await api({ action: 'add', email });
    assert.equal(r.status, 200, r.body.error);
    return r.body.added!;
  };
  const enable = () => api({ action: 'enable' });
  /** Sweep `minutes` from now. */
  const sweep = (minutes: number, e: Partial<WorkerEnv> = {}) => sweepBatchEmails({ ...env, ...e }, { now: Date.now() + minutes * MIN, batches: 20, emails: 100 });
  const take = () => outbox.splice(0);
  return { db, second, env, mail, outbox, exec, rows, user, owner, projectId, init, commit, upload, share, api, add, enable, sweep, take };
}
type World = Awaited<ReturnType<typeof world>>;

/** Every scenario runs on SQLite (= D1) and on a throwaway Postgres database, since the same SQL serves both. */
function scenario(name: string, fn: (w: World) => Promise<void>) {
  test(`notifikasi email (sqlite): ${name}`, async () => {
    const sqlite = new DatabaseSync(':memory:');
    sqlite.exec(await read('workers/schema.sql'));
    try {
      await fn(await world(sqliteD1(sqlite)));
    } finally {
      sqlite.close();
    }
  });
  test(`notifikasi email (postgres): ${name}`, (t) => withPostgres(t, async (pool, other) => fn(await world(createPostgresD1Adapter(pool), createPostgresD1Adapter(other)))));
}

async function withPostgres(t: TestContext, fn: (pool: pg.Pool, other: pg.Pool) => Promise<void>) {
  const adminUrl = process.env.TEST_PG_ADMIN_URL || 'postgres://postgres@127.0.0.1:5432/postgres';
  const admin = new pg.Client({ connectionString: adminUrl, connectionTimeoutMillis: 2000 });
  try {
    await admin.connect();
  } catch {
    return t.skip('Postgres is not reachable (TEST_PG_ADMIN_URL, default 127.0.0.1:5432)');
  }
  const name = `replay_test_notify_${process.pid}_${Date.now()}`;
  await admin.query(`CREATE DATABASE ${name}`);
  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  const pools = [new pg.Pool({ connectionString: url.href, max: 4 }), new pg.Pool({ connectionString: url.href, max: 4 })];
  try {
    await ensurePostgresSchema(pools[0]);
    await ensurePostgresSchema(pools[0]); // every boot
    await fn(pools[0], pools[1]);
  } finally {
    await Promise.all(pools.map((p) => p.end()));
    // no FORCE: it would kill connections that are still closing; without it Postgres waits for them
    await admin.query(`DROP DATABASE IF EXISTS ${name}`);
    await admin.end();
  }
}

scenario('a batch is mailed once it is quiet and nothing is uploading; counts follow the Batch tab', async (w) => {
  assert.equal((await w.api(null)).body.enabled, false);
  await w.enable();
  await w.add('owner@team.test');

  await w.upload({ title: 'Bayar', status: 'failed', batchId: 'b1', batchLabel: 'CI #1' });
  await w.upload({ title: 'Masuk', batchId: 'b1' });
  await w.upload({ title: 'Lewat', status: 'skipped', batchId: 'b1' });
  const trashed = await w.upload({ title: 'Dihapus', status: 'failed', batchId: 'b1' });
  const archived = await w.upload({ title: 'Diarsipkan', status: 'failed', batchId: 'b1' });
  await manageRunAction(w.env, { action: 'delete', projectId: w.projectId, runId: trashed }, w.owner);
  await manageRunAction(w.env, { action: 'archive', projectId: w.projectId, runId: archived }, w.owner);
  await w.upload({ title: 'Tanpa batch', status: 'failed' });

  await w.sweep(9);
  assert.equal(w.take().length, 0, 'last recording is less than 10 minutes old');

  const pending = await w.init({ title: 'Masih diunggah', batchId: 'b1' });
  await w.sweep(11);
  assert.equal(w.take().length, 0, 'a valid upload session holds the batch');
  await w.commit(pending);
  await w.sweep(11);
  const mails = w.take();
  assert.equal(mails.length, 1);
  assert.equal(mails[0].to, 'owner@team.test');
  assert.equal(mails[0].subject, 'Replay: 1 tes gagal di folder "Checkout"');
  assert.match(mails[0].text, /CI #1[\s\S]*Berhasil 2 · Gagal 1 · Dilewati 1[\s\S]*- Bayar/);
  assert.doesNotMatch(mails[0].text, /Dihapus|Diarsipkan|Tanpa batch/);
  assert.ok(mails[0].text.includes(`${BASE}/folders/${w.projectId}`));
  assert.equal(mails[0].headers, undefined);

  // an abandoned upload session only holds the batch until it expires
  await w.upload({ title: 'X', status: 'failed', batchId: 'b2' });
  await w.init({ title: 'Ditinggal', batchId: 'b2' });
  await w.sweep(29);
  assert.equal(w.take().length, 0);
  await w.sweep(31);
  assert.equal(w.take().length, 1);
});

scenario('exactly once with overlapping sweeps on two connections, and nothing for late recordings', async (w) => {
  await w.enable();
  await w.user('member');
  await w.share('member');
  await w.add('owner@team.test');
  await w.add('member@team.test');
  await w.add('luar@else.test');
  for (const batchId of ['b1', 'b2']) await w.upload({ title: 'Bayar', status: 'failed', batchId });
  await Promise.all([w.sweep(11), w.sweep(11, { DB: w.second }), w.sweep(11), w.sweep(11, { DB: w.second }), w.sweep(11.001)]);
  const to = w.take().map((m) => m.to).sort();
  assert.deepEqual(to, ['luar@else.test', 'luar@else.test', 'member@team.test', 'member@team.test', 'owner@team.test', 'owner@team.test']);

  await w.upload({ title: 'Terlambat', status: 'failed', batchId: 'b1' });
  await w.sweep(30);
  await w.sweep(60);
  assert.equal(w.take().length, 0);

  // a batch that finished without failures was not mailed, so a late failure still is
  await w.upload({ title: 'Aman', batchId: 'b3' });
  await w.sweep(11);
  assert.equal(w.take().length, 0);
  await w.upload({ title: 'Gagal belakangan', status: 'failed', batchId: 'b3' });
  await w.sweep(11);
  assert.equal(w.take().length, 3);
});

scenario('a sweep that read a batch before something else happened to it does not claim it', async (w) => {
  await w.enable();
  await w.add('owner@team.test');
  /** Runs `first` between the moment a sweep has read the batch's recordings and its claim. */
  const behind = (first: () => Promise<unknown>): D1Database => {
    let batches = 0;
    return { prepare: (q) => w.db.prepare(q), batch: async (s) => { if (++batches === 2) await first(); return w.db.batch(s); } };
  };
  await w.upload({ title: 'Bayar', status: 'failed', batchId: 'b1' });
  await w.sweep(11, { DB: behind(() => w.sweep(11)) });
  assert.equal(w.take().length, 1, 'the other sweep mailed it completely');

  await w.upload({ title: 'Bayar', status: 'failed', batchId: 'b2' });
  await new Promise((r) => setTimeout(r, 5));
  await w.sweep(11, { DB: behind(() => w.upload({ title: 'Masuk', batchId: 'b2' })) });
  assert.equal(w.take().length, 0, 'a recording arrived: the batch is running again');
  await w.init({ title: 'Lain', batchId: 'b2' }).then(w.commit);
  await w.sweep(11, { DB: behind(() => w.init({ title: 'Lain', batchId: 'b2' })) });
  assert.equal(w.take().length, 0, 'an upload started');
  await w.sweep(45);
  assert.equal(w.take().length, 1);
});

scenario('a refused email is retried at most twice, without mailing the others again', async (w) => {
  await w.enable();
  await w.add('owner@team.test');
  await w.add('rusak@else.test');
  await w.upload({ title: 'Bayar', status: 'failed', batchId: 'b1' });
  w.mail.fail = (m) => m.to === 'rusak@else.test';
  assert.deepEqual(await w.sweep(11), { sent: 1, failed: 1 });
  assert.deepEqual(w.take().map((m) => m.to), ['owner@team.test']);
  assert.deepEqual(await w.sweep(12), { sent: 0, failed: 0 }, 'waits before the next attempt');
  const retry1 = 11 + RETRY_DELAYS_MS[0] / MIN + 1;
  assert.deepEqual(await w.sweep(retry1), { sent: 0, failed: 1 });
  const retry2 = retry1 + RETRY_DELAYS_MS[1] / MIN + 1;
  assert.deepEqual(await w.sweep(retry2), { sent: 0, failed: 1 });
  for (const m of [60, 120, 600]) assert.deepEqual(await w.sweep(retry2 + m), { sent: 0, failed: 0 });
  assert.equal(w.mail.tries, 4);

  // a retry that succeeds
  await w.upload({ title: 'Bayar', status: 'failed', batchId: 'b2' });
  await w.sweep(11);
  w.mail.fail = () => false;
  assert.deepEqual(await w.sweep(retry1), { sent: 1, failed: 0 });
  assert.deepEqual(w.take().map((m) => m.to), ['owner@team.test', 'rusak@else.test']);

  // switching off drops waiting retries
  await w.upload({ title: 'Bayar', status: 'failed', batchId: 'b3' });
  w.mail.fail = () => true;
  await w.sweep(11);
  w.mail.fail = () => false;
  await w.api({ action: 'disable' });
  await w.enable();
  assert.deepEqual(await w.sweep(retry1), { sent: 0, failed: 0 });
});

scenario('suggestions: people the owner already knows, never other accounts, and who still needs access', async (w) => {
  const suggested = async (as = 'owner') => ((await w.api(null, as)).body as unknown as { suggestions: { email: string; kind: string; access: boolean }[] }).suggestions;
  const item = (email: string, kind: string, access: boolean) => ({ email, kind, access });
  for (const name of ['member', 'elsewhere', 'viewer', 'stranger']) await w.user(name);
  await w.user('blocked', 'user', 'blocked');
  await w.user('invited', 'user', 'pending');
  for (const name of ['member', 'blocked', 'invited']) await w.share(name);
  const [other, foreign] = [randomHex(8), randomHex(8)];
  for (const [id, by] of [[other, 'owner'], [foreign, 'stranger']]) {
    await w.exec("INSERT INTO projects (id, name, path, owner_user_id, created_at) VALUES (?, 'Lain', ?, ?, 'x')", id, `/${id}`, by);
    for (const email of [`klien-${by}@luar.test`, `henti-${by}@luar.test`]) await w.exec("INSERT INTO notify_recipients (project_id, email, created_at) VALUES (?, ?, 'x')", id, email);
  }
  const shareIn = (id: string, project: string, type: string, scope: string, who: string) =>
    w.exec("INSERT INTO user_shares (id, resource_type, project_id, run_scope, shared_with_user_id, granted_by_user_id, created_at) VALUES (?, ?, ?, ?, ?, 'owner', 'x')", id, type, project, scope, who);
  await shareIn('e', other, 'folder', '', 'elsewhere');
  await shareIn('v', w.projectId, 'recording', '1'.repeat(20), 'viewer'); // one recording is not the folder
  await w.exec("INSERT INTO notify_optouts (project_id, email, created_at) VALUES (?, 'henti-owner@luar.test', 'x')", w.projectId);

  const known = [item('member@team.test', 'user', true), item('owner@team.test', 'user', true), item('klien-owner@luar.test', 'outside', true), item('elsewhere@team.test', 'user', false), item('viewer@team.test', 'user', false)];
  assert.deepEqual(await suggested(), known);
  for (const s of known) assert.equal((await w.api({ action: 'add', email: s.email })).status, s.access ? 200 : 400, s.email);
  assert.equal((await w.api(null, 'member')).status, 403);
  assert.equal(await suggested('member'), undefined);

  await w.exec("UPDATE users SET role = 'admin' WHERE id = 'owner'"); // may list every account anyway
  assert.deepEqual((await suggested()).map((s) => s.email).sort(), ['admin@team.test', ...known.map((s) => s.email), 'stranger@team.test'].sort());
});

scenario('a Replay user who lost access, is blocked or was deleted gets nothing', async (w) => {
  await w.enable();
  for (const name of ['keeps', 'revoked', 'blocked', 'deleted']) {
    await w.user(name);
    await w.share(name);
    assert.deepEqual(await w.add(`${name}@team.test`), { email: `${name}@team.test`, kind: 'user', state: 'active' });
  }
  assert.equal((await w.add('admin@team.test')).kind, 'user'); // admins see every folder
  await w.user('stranger');
  const refused = await w.api({ action: 'add', email: 'stranger@team.test' });
  assert.equal(refused.status, 400);
  assert.match(refused.body.error!, /belum punya akses/);

  await w.upload({ title: 'Bayar', status: 'failed', batchId: 'b1' });
  await w.exec("DELETE FROM user_shares WHERE shared_with_user_id = 'revoked'");
  await w.exec("UPDATE users SET status = 'blocked' WHERE id = 'blocked'");
  await w.exec("DELETE FROM users WHERE id = 'deleted'");
  await w.sweep(11);
  assert.deepEqual(w.take().map((m) => m.to).sort(), ['admin@team.test', 'keeps@team.test']);
  const states = Object.fromEntries((await w.api(null)).body.recipients.map((r) => [r.email, r.state]));
  assert.deepEqual(states, { 'keeps@team.test': 'active', 'revoked@team.test': 'no-access', 'blocked@team.test': 'no-access', 'admin@team.test': 'active' });

  // a blocked owner's folder sends nothing either
  await w.upload({ title: 'Bayar', status: 'failed', batchId: 'b2' });
  await w.exec("UPDATE users SET status = 'blocked' WHERE id = 'owner'");
  await w.sweep(11);
  assert.equal(w.take().length, 0);
});

scenario('batches from before the switch are never mailed; a re-upload counts as new activity', async (w) => {
  const runId = await w.upload({ title: 'Bayar', status: 'failed', batchId: 'old' });
  await w.enable();
  await w.add('owner@team.test');
  await w.sweep(11);
  await w.sweep(600);
  assert.equal(w.take().length, 0);

  // on -> off -> on: the batch recorded in the first period is old
  await w.upload({ title: 'Bayar', status: 'failed', batchId: 'first' });
  await w.api({ action: 'disable' });
  await w.upload({ title: 'Bayar', status: 'failed', batchId: 'while-off' });
  await new Promise((r) => setTimeout(r, 5));
  await w.enable();
  await w.sweep(11);
  assert.equal(w.take().length, 0);

  // "enable" while on keeps the running batch
  await w.upload({ title: 'Bayar', status: 'failed', batchId: 'running' });
  await new Promise((r) => setTimeout(r, 5));
  await w.enable();
  await w.sweep(11);
  assert.equal(w.take().length, 1);

  // collect.py reuses the run id when the same report path is uploaded again: runs.created_at stays old
  await w.exec("UPDATE runs SET created_at = '2026-01-01T00:00:00.000Z' WHERE id = ?", runId);
  await w.upload({ title: 'Bayar', status: 'failed', batchId: 'rerun', runId });
  await w.sweep(5);
  assert.equal(w.take().length, 0);
  await w.sweep(11);
  assert.equal(w.take().length, 1);

  // the server or mailer was down for days: not mailed late
  await w.upload({ title: 'Bayar', status: 'failed', batchId: 'stale' });
  await w.sweep(11, { MAILER: undefined });
  await w.sweep(25 * 60);
  assert.equal(w.take().length, 0);
});

scenario('outside addresses get the existing public link only while it works, and it is never switched on', async (w) => {
  await w.enable();
  assert.deepEqual(await w.add('Luar@Else.test '), { email: 'luar@else.test', kind: 'outside', state: 'active' });
  const next = async (batchId: string, e: Partial<WorkerEnv> = {}) => {
    await w.upload({ title: 'Bayar', status: 'failed', batchId });
    await w.sweep(11, e);
    const mails = w.take();
    assert.equal(mails.length, 1);
    return mails[0];
  };
  const publicLinks = () => w.rows('SELECT project_id FROM project_public_links');

  const off = await next('off');
  assert.doesNotMatch(off.text + off.html, /\/p\/|\/folders\//);
  assert.match(off.text, /Tautan ke folder ini sedang tidak tersedia/);
  assert.match(off.text, /owner@team\.test menambahkan alamat Anda/);
  assert.equal((await publicLinks()).length, 0);

  const { link } = await shareProjectPublic(w.env, w.projectId, '1d', w.owner);
  const on = await next('on');
  assert.ok(on.text.includes(link) && on.html.includes(link));
  assert.doesNotMatch(on.text, /\/folders\//);

  await w.exec("UPDATE project_public_links SET expires_at = '2026-01-01T00:00:00.000Z'");
  assert.doesNotMatch((await next('expired')).text, /\/p\//);

  await shareProjectPublic(w.env, w.projectId, 'never', w.owner);
  const noBase = await next('nobase', { SHARE_PUBLIC_URL: undefined });
  assert.doesNotMatch(noBase.text + noBase.html, /https?:|href=/);
  assert.equal(noBase.headers, undefined);
  await shareProjectPrivate(w.db, w.projectId, w.owner);
  assert.equal((await publicLinks()).length, 0);
});

scenario('unsubscribe: opening the link does nothing, POST stops the mails for good, the owner sees it', async (w) => {
  await w.enable();
  await w.add('luar@else.test');
  await w.upload({ title: 'Bayar', status: 'failed', batchId: 'b1' });
  await w.sweep(11);
  const [mail] = w.take();
  const url = mail.headers!['List-Unsubscribe'].slice(1, -1);
  assert.equal(mail.headers!['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');
  assert.ok(mail.text.includes(url) && mail.html.includes(url));
  const token = url.split('/').pop()!;
  assert.equal(url, `${BASE}/unsubscribe/${token}`);
  const [stored] = await w.rows('SELECT * FROM notify_unsub_tokens');
  assert.ok(!JSON.stringify(stored).includes(token), 'only the hash is stored');

  const call = (path: string, method = 'GET', headers = {}) => appWorker.fetch(new Request(BASE + path, { method, headers }), w.env);
  const info = async () => (await (await call(`/api/unsubscribe/${token}`)).json()) as Record<string, unknown>;
  for (const method of ['GET', 'HEAD']) {
    const page = await call(`/unsubscribe/${token}`, method);
    assert.equal(page.status, 200);
    assert.match(page.headers.get('Content-Security-Policy')!, /frame-ancestors 'none'/);
    assert.equal(page.headers.get('Referrer-Policy'), 'no-referrer');
    assert.equal(page.headers.get('Cache-Control'), 'no-store');
  }
  assert.deepEqual(await info(), { folder: 'Checkout', email: 'luar@else.test', unsubscribed: false });
  const wrong = 'A'.repeat(43);
  assert.equal((await call(`/api/unsubscribe/${wrong}`)).status, 404);
  assert.equal((await call(`/unsubscribe/${wrong}`, 'POST')).status, 404);
  assert.equal((await call(`/api/unsubscribe/${token}`, 'POST')).status, 405);
  assert.equal((await call(`/unsubscribe/${token}`, 'DELETE')).status, 405);
  assert.equal((await call(`/p/${token}`, 'POST')).status, 405);

  // removed by the owner first: the link in the old mail still works
  await w.api({ action: 'remove', email: 'luar@else.test' });
  // browsers send Origin: null here (Referrer-Policy: no-referrer), mail apps send none
  assert.equal((await call(`/unsubscribe/${token}`, 'POST', { Origin: 'null' })).status, 200);
  assert.equal((await call(`/unsubscribe/${token}`, 'POST')).status, 200);
  assert.equal((await info()).unsubscribed, true);
  assert.deepEqual(await w.add('luar@else.test'), { email: 'luar@else.test', kind: 'outside', state: 'unsubscribed' });
  await w.upload({ title: 'Bayar', status: 'failed', batchId: 'b2' });
  await w.sweep(11);
  assert.equal(w.take().length, 0);

  // even when the folder is deleted and comes back with the same id
  await deleteProject(w.db, w.env.BUCKET, w.projectId, '', w.owner);
  assert.equal((await call(`/unsubscribe/${token}`, 'POST')).status, 404);
  await w.exec("INSERT INTO projects (id, name, path, owner_user_id, created_at) VALUES (?, 'Checkout', '/p', 'owner', 'x')", w.projectId);
  assert.equal((await w.api(null)).body.recipients.length, 0);
  assert.equal((await w.add('luar@else.test')).state, 'unsubscribed');
});

scenario('settings: owner only, share scope, valid addresses, 20 recipients, rate limit, no mailer', async (w) => {
  await w.user('member');
  await w.share('member');
  for (const as of ['admin', 'member']) {
    assert.equal((await w.api(null, as)).status, 403);
    assert.equal((await w.api({ action: 'enable' }, as)).status, 403);
  }
  assert.equal((await w.api(null, 'nobody')).status, 401);
  for (const [i, scopes] of [['read', 'write'], ['read', 'share']].entries()) {
    const key = `rk_${randomHex(24)}`;
    await w.exec('INSERT INTO api_keys (id, user_id, name, prefix, key_hash, scopes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', `k${i}`, 'owner', 'k', key.slice(0, 10), await sha256Hex(key), JSON.stringify(scopes), 'x');
    const res = await appWorker.fetch(new Request(`${BASE}/api/replay/notify`, { method: 'POST', headers: { Authorization: `Bearer ${key}` }, body: JSON.stringify({ projectId: w.projectId, action: 'disable' }) }), w.env);
    assert.equal(res.status, i ? 200 : 403);
  }
  const cross = await appWorker.fetch(new Request(`${BASE}/api/replay/notify`, { method: 'POST', headers: { Cookie: 'replay_session=owner', Origin: 'https://evil.test' }, body: '{}' }), w.env);
  assert.equal(cross.status, 403);

  for (const email of ['', 'x', 'a b@c.de', 'x<a@else.test>', 'a,b@else.test', 'a@else.test\r\nBcc: v@else.test', '"a"@else.test', 'a@else']) {
    assert.equal((await w.api({ action: 'add', email })).status, 400, email);
  }
  await w.exec('DELETE FROM auth_rate_limits');
  for (let i = 0; i < MAX_NOTIFY_RECIPIENTS; i++) await w.add(`luar${i}@else.test`);
  const full = await w.api({ action: 'add', email: 'lagi@else.test' });
  assert.equal(full.status, 400);
  assert.match(full.body.error!, /Maksimal 20/);
  assert.equal((await w.api(null)).body.recipients.length, 20);

  const noMail = { ...w.env, MAILER: undefined };
  assert.equal((await w.api(null, 'owner', noMail)).body.available, false);
  assert.equal((await w.api({ action: 'enable' }, 'owner', noMail)).status, 503);
  const statuses = [];
  for (let i = 0; i < 12; i++) statuses.push((await w.api({ action: 'disable' })).status);
  assert.equal(statuses.at(-1), 429);
});

scenario('moving a recording, deleting the folder', async (w) => {
  await w.enable();
  await w.add('owner@team.test');
  const other = randomHex(8);
  await w.exec("INSERT INTO projects (id, name, path, owner_user_id, created_at) VALUES (?, 'Lain', '/q', 'owner', 'x')", other);

  // an old failed batch moved into a folder with notifications is not new activity
  const old = await w.upload({ title: 'Lama', status: 'failed', batchId: 'old' }, other);
  await manageRunAction(w.env, { action: 'move', projectId: other, runId: old, destinationId: w.projectId }, w.owner);
  // the only failure left the folder before the batch finished
  const gone = await w.upload({ title: 'Pindah', status: 'failed', batchId: 'b1' });
  await manageRunAction(w.env, { action: 'move', projectId: w.projectId, runId: gone, destinationId: other }, w.owner);
  await w.sweep(11);
  assert.equal(w.take().length, 0);

  await w.upload({ title: 'Bayar', status: 'failed', batchId: 'b2' });
  await deleteProject(w.db, w.env.BUCKET, w.projectId, other, w.owner);
  await w.sweep(11);
  assert.equal(w.take().length, 0);
  for (const table of ['folder_notify', 'notify_recipients', 'notify_batches', 'notify_deliveries']) assert.equal((await w.rows(`SELECT * FROM ${table}`)).length, 0, table);
});

scenario('work per sweep is bounded and the rest follows', async (w) => {
  await w.enable();
  for (let i = 0; i < 5; i++) await w.add(`luar${i}@else.test`);
  for (let i = 0; i < 4; i++) await w.upload({ title: 'Bayar', status: 'failed', batchId: `b${i}` });
  const now = Date.now() + 11 * MIN;
  const sent = [];
  let queries = 0;
  const counting: D1Database = { prepare: (q) => (queries++, w.db.prepare(q)), batch: (s) => w.db.batch(s) };
  for (let i = 0; i < 4; i++) {
    queries = 0;
    sent.push((await sweepBatchEmails({ ...w.env, DB: counting }, { now: now + i * 5 * MIN })).sent);
    assert.ok(queries <= 50, `${queries} queries: more than a Worker on the free plan may run`);
  }
  assert.deepEqual(sent, [8, 8, 4, 0]);
  assert.equal(new Set(w.take().map((m) => m.to + m.headers!['List-Unsubscribe'])).size, 20);
});

test('notifikasi email: names cannot inject headers or HTML, and the list is capped', () => {
  const runs = Array.from({ length: 13 }, (_, i) => ({ id: `${i}`, title: i ? `Tes ${i}` : '<img src=x onerror=alert(1)>\r\nBcc: v@else.test', status: 'failed', batchId: 'b', batchLabel: 'CI "<b>"' }));
  const [batch] = groupBatches(runs);
  const mail = batchEmail({ to: 'a@else.test', app: 'Replay', folder: 'Toko\r\nBcc: v@else.test\u202e<script>', ownerEmail: 'o@team.test', batch, link: `${BASE}/p/x?a=1&b="`, outside: true, unsubscribeUrl: `${BASE}/unsubscribe/x` });
  assert.equal(mail.subject, 'Replay: 13 tes gagal di folder "Toko Bcc: v@else.test<script>"');
  assert.doesNotMatch(mail.html, /<script|<img|<b>/);
  assert.match(mail.html, /&lt;script&gt;/);
  assert.doesNotMatch(mail.text, /^Bcc/m);
  assert.equal(mail.text.match(/^- Tes /gm)?.length, 9);
  assert.match(mail.text, /- dan 3 tes gagal lainnya/);
});

test('notifikasi email: the Worker cron runs every job, and one failing does not stop the others', async () => {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(await read('workers/schema.sql'));
  const w = await world(sqliteD1(sqlite));
  await w.enable();
  await w.add('owner@team.test');
  await w.upload({ title: 'Bayar', status: 'failed', batchId: 'b1' });
  await w.exec('UPDATE notify_batches SET last_activity = last_activity - ?', 11 * MIN);
  await w.exec('UPDATE folder_notify SET enabled_since = 0');
  const broken: D1Database = { batch: (s) => w.db.batch(s), prepare: (q) => { if (q.includes('FROM pending_uploads WHERE expires_at')) throw new Error('boom'); return w.db.prepare(q); } };
  const waits: Promise<unknown>[] = [];
  await appWorker.scheduled({}, { ...w.env, DB: broken }, { waitUntil: (p) => void waits.push(p), passThroughOnException() {} });
  const settled = await Promise.allSettled(waits);
  assert.deepEqual(settled.map((s) => s.status), ['fulfilled', 'rejected', 'fulfilled']); // emails, upload sessions, cleanup
  assert.equal(w.take().length, 1);
  sqlite.close();
});

test('notifikasi email: the D1 migration is idempotent and equals schema.sql', async () => {
  const [schema, migration] = await Promise.all([read('workers/schema.sql'), read('workers/migrate-2026-12-31-email.sql')]);
  const objects = (db: DatabaseSync) => db.prepare("SELECT name, sql FROM sqlite_master WHERE name LIKE '%notify%' ORDER BY name").all().map((r) => ({ ...r }));
  const fresh = new DatabaseSync(':memory:');
  fresh.exec(schema);
  const old = new DatabaseSync(':memory:');
  old.exec(schema.slice(0, schema.indexOf('-- "Notifikasi email"')));
  assert.equal(objects(old).length, 0);
  old.exec(migration);
  old.exec(migration);
  assert.deepEqual(objects(old), objects(fresh));
});
