import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { createPostgresD1Adapter, ensurePostgresSchema } from '../server/postgres.ts';
import { mentionedEmails, splitMentions } from '../shared/mentions.ts';
import type { Discussion, StepComment } from '../shared/comments.ts';
import appWorker from '../workers/app.ts';
import type { D1Database, D1PreparedStatement, R2Bucket, WorkerEnv } from '../workers/env.d.ts';
import { MAX_COMMENTS_PER_RUN } from '../workers/lib/comments.ts';
import { sha256Hex } from '../workers/lib/types.ts';

const workersDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'workers');
const BASE = 'https://app.example.test';
const NOW = '2026-12-01T00:00:00.000Z';
const F1 = '1'.repeat(16);
const F2 = '2'.repeat(16);
const RUN = 'a'.repeat(20);
const OTHER = 'b'.repeat(20);

test('mentions: only whole known emails, longest first, and the text always survives', () => {
  const people = ['a@x.co', 'a@x.com', 'b+qa@x.com'];
  const found = (text: string) => mentionedEmails(text, people);
  assert.deepEqual(found('@a@x.com cek (@b+qa@x.com), lalu @A@X.COM.'), ['a@x.com', 'b+qa@x.com']);
  assert.deepEqual(found('@a@x.community @a@x.com.id @a@x.com-x foo@a@x.com a@x.com @c@x.com'), []);
  assert.deepEqual(found('@a@x.co, @a@x.com…'), ['a@x.co', 'a@x.com']);
  for (const text of ['', '@', 'x @a@x.com\n@a@x.com!', '@a@x.com,@b+qa@x.com', '<b>@a@x.com</b>']) {
    assert.equal(splitMentions(text, people).map((p) => p.text).join(''), text);
  }
  assert.deepEqual(splitMentions('hai @A@x.com.', people), [{ text: 'hai ' }, { text: '@A@x.com', email: 'a@x.com' }, { text: '.' }]);
});

function sqliteD1(sqlite: DatabaseSync): D1Database {
  const stmt = (sql: string, bound: SQLInputValue[] = []): D1PreparedStatement => ({
    bind: (...values: unknown[]) => stmt(sql, values.map((v) => (v === undefined ? null : (v as SQLInputValue)))),
    first: async <T>() => (sqlite.prepare(sql).get(...bound) as T) ?? null,
    all: async <T>() => ({ results: sqlite.prepare(sql).all(...bound) as T[], success: true }),
    run: async <T>() => ({ results: [] as T[], success: true, meta: { changes: Number(sqlite.prepare(sql).run(...bound).changes) } }),
  });
  return {
    prepare: (q) => stmt(q),
    async batch<T>(list: D1PreparedStatement[]) {
      sqlite.exec('BEGIN');
      try {
        const out = [];
        for (const s of list) out.push(await s.run<T>());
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
  const files = new Map<string, string>();
  const meta = (key: string) => ({ key, size: files.get(key)!.length });
  return {
    head: async (key: string) => (files.has(key) ? meta(key) : null),
    get: async (key: string) => {
      const text = files.get(key);
      if (text === undefined) return null;
      return { ...meta(key), text: async () => text, json: async () => JSON.parse(text), arrayBuffer: async () => new TextEncoder().encode(text).buffer };
    },
    put: async (key: string, value: unknown) => {
      files.set(key, typeof value === 'string' ? value : new TextDecoder().decode(value as ArrayBuffer));
      return meta(key);
    },
    delete: async (keys: string | string[]) => {
      for (const k of [keys].flat()) files.delete(k);
    },
  } as unknown as R2Bucket;
}

type Db = { db: D1Database; close: () => Promise<void> };

/** Same checks on the D1 schema (fresh and upgraded with the migration) and on a real Postgres. */
const DATABASES: Record<string, () => Promise<Db | null>> = {
  'D1 schema': async () => {
    const sqlite = new DatabaseSync(':memory:');
    sqlite.exec(await readFile(path.join(workersDir, 'schema.sql'), 'utf8'));
    return { db: sqliteD1(sqlite), close: async () => sqlite.close() };
  },
  'D1 migration': async () => {
    const sqlite = new DatabaseSync(':memory:');
    sqlite.exec(await readFile(path.join(workersDir, 'schema.sql'), 'utf8'));
    sqlite.exec('DROP TABLE step_comment_mentions; DROP TABLE step_comments;');
    const migration = await readFile(path.join(workersDir, 'migrate-2026-12-31-discussion.sql'), 'utf8');
    sqlite.exec(migration);
    sqlite.exec(migration);
    return { db: sqliteD1(sqlite), close: async () => sqlite.close() };
  },
  Postgres: async () => {
    const adminUrl = process.env.TEST_PG_ADMIN_URL || 'postgres://postgres@127.0.0.1:5432/postgres';
    const admin = new pg.Client({ connectionString: adminUrl, connectionTimeoutMillis: 2000 });
    try {
      await admin.connect();
    } catch {
      return null;
    }
    const name = `replay_test_talk_${process.pid}_${Date.now()}`;
    await admin.query(`CREATE DATABASE ${name}`);
    const url = new URL(adminUrl);
    url.pathname = `/${name}`;
    const pool = new pg.Pool({ connectionString: url.href });
    await ensurePostgresSchema(pool);
    await ensurePostgresSchema(pool); // every boot
    return {
      db: createPostgresD1Adapter(pool),
      close: async () => {
        await pool.end();
        await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
        await admin.end();
      },
    };
  },
};

const mail = (name: string) => `${name}@example.com`;

async function setup(db: D1Database) {
  const env: WorkerEnv = { DB: db, BUCKET: memoryBucket(), SHARE_PUBLIC_URL: BASE };
  const run = (sql: string, ...values: unknown[]) => db.prepare(sql).bind(...values).run();
  // folder: F1 shared as a folder; rec / viewer: only RUN is shared; root: an admin without any share.
  for (const id of ['root', 'owner', 'folder', 'rec', 'viewer', 'outsider']) {
    await run('INSERT INTO users (id, email, salt, password_hash, role, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', id, mail(id), 'x', 'x', id === 'root' ? 'admin' : 'user', 'active', NOW);
    await run('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)', await sha256Hex(`s-${id}`), id, Date.now() + 3600000);
  }
  for (const f of [F1, F2]) await run('INSERT INTO projects (id, name, path, owner_user_id, created_at) VALUES (?, ?, ?, ?, ?)', f, f, `/${f}`, 'owner', NOW);
  for (const id of [RUN, OTHER]) {
    await run('INSERT INTO runs (project_id, id, title, status, annotations, note_count, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', F1, id, `Tes ${id[0]}`, 'passed', '{"0":"Catatan lama"}', 1, NOW);
    await env.BUCKET.put(`recordings/${F1}/${id}/run.json`, JSON.stringify({ id, projectId: F1, title: `Tes ${id[0]}`, status: 'passed', events: [], annotations: { 0: 'Catatan lama' } }));
  }
  const share = (user: string, type: string, scope: string) =>
    run('INSERT INTO user_shares (id, resource_type, project_id, run_scope, shared_with_user_id, granted_by_user_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', `sh-${user}`, type, F1, scope, user, 'owner', NOW);
  await share('folder', 'folder', '');
  await share('rec', 'recording', RUN);
  await share('viewer', 'recording', RUN);

  const api = async <T = Record<string, unknown>>(user: string | null, method: string, url: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await appWorker.fetch(
      new Request(`${BASE}${url}`, {
        method,
        headers: { ...(user ? { Cookie: `replay_session=s-${user}` } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
      env,
    );
    return { status: res.status, body: (await res.json().catch(() => null)) as T };
  };
  const list = (user: string | null, projectId = F1, runId = RUN) => api<Discussion & { error?: string }>(user, 'GET', `/api/replay/comments?projectId=${projectId}&runId=${runId}`);
  const reply = async (user: string | null, text: unknown, over: Record<string, unknown> = {}, headers?: Record<string, string>) => {
    await new Promise((r) => setTimeout(r, 2)); // replies are ordered by time in ms
    return api<{ item: StepComment; error?: string }>(user, 'POST', '/api/replay/comments', { projectId: F1, runId: RUN, index: 0, text, ...over }, headers);
  };
  const remove = (user: string | null, id: string, headers?: Record<string, string>) => api(user, 'DELETE', `/api/replay/comments?id=${id}`, undefined, headers);
  const action = async (body: Record<string, unknown>, kind = 'recordings') => {
    const res = await api<{ error?: string; link?: string }>('owner', 'POST', `/api/replay/${kind}/action`, { projectId: F1, runId: RUN, ...body });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    return res.body;
  };
  const count = async (table: string) => Number((await db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>())!.n);
  return { env, run, api, list, reply, remove, action, count };
}

for (const [name, open] of Object.entries(DATABASES)) {
  /** One subtest with its own fresh data. */
  const check = (title: string, fn: (x: Awaited<ReturnType<typeof setup>>) => Promise<void>) =>
    test(`diskusi (${name}): ${title}`, async (t) => {
      const opened = await open();
      if (!opened) return t.skip('Postgres is not reachable (TEST_PG_ADMIN_URL, default 127.0.0.1:5432)');
      try {
        await fn(await setup(opened.db));
      } finally {
        await opened.close();
      }
    });

  check('everyone with read access and a login can read and reply, nobody else', async ({ api, list, reply, remove }) => {
    for (const who of ['owner', 'folder', 'rec', 'root']) {
      const res = await reply(who, ` dari ${who} \r\n<b>baris</b> `);
      assert.equal(res.status, 200, who);
      assert.equal(res.body.item.author, mail(who));
      assert.equal(res.body.item.text, `dari ${who} \n<b>baris</b>`);
      assert.ok(Date.parse(res.body.item.at) > Date.parse(NOW));
    }
    for (const who of ['owner', 'folder', 'rec', 'viewer', 'root']) {
      const { status, body } = await list(who);
      assert.equal(status, 200);
      assert.deepEqual(body.items.map((c) => c.author), ['owner', 'folder', 'rec', 'root'].map(mail));
    }
    // A recording share covers that recording only.
    assert.equal((await reply('folder', 'x', { runId: OTHER })).status, 200);
    assert.equal((await list('rec', F1, OTHER)).status, 403);
    assert.equal((await reply('rec', 'x', { runId: OTHER })).status, 403);

    assert.equal((await list('outsider')).status, 403);
    assert.equal((await reply('outsider', 'x')).status, 403);
    assert.equal((await list(null)).status, 401);
    assert.equal((await reply(null, 'x')).status, 401);
    const id = (await list('owner')).body.items[0].id;
    assert.equal((await remove(null, id)).status, 401);
    assert.equal((await remove('outsider', id)).status, 404);

    // Session only, own origin only.
    const key = (await api<{ key: string }>('owner', 'POST', '/api/auth/keys', { name: 'k', scopes: ['read', 'write', 'share'] })).body.key;
    const bearer = { Authorization: `Bearer ${key}` };
    assert.equal((await reply(null, 'x', {}, bearer)).status, 403);
    assert.equal((await remove(null, id, bearer)).status, 403);
    assert.equal((await reply('owner', 'x', {}, { Origin: 'https://evil.example' })).status, 403);
    assert.equal((await remove('owner', id, { Origin: 'https://evil.example' })).status, 403);
    assert.equal((await list('owner')).body.items.length, 4);
  });

  check('input limits, rate limit and the cap per recording', async ({ run, reply, list, count }) => {
    for (const text of ['', '  \n ', 5, null, 'x'.repeat(2001)]) assert.equal((await reply('owner', text)).status, 400);
    for (const index of [-1, 1.5, '0', null, 10000]) assert.equal((await reply('owner', 'x', { index })).status, 400);
    assert.equal((await reply('owner', 'x', { runId: 'c'.repeat(20) })).status, 404);
    assert.equal((await reply('owner', 'x', { projectId: "' OR 1=1" })).status, 400);
    assert.equal((await reply('owner', 'x'.repeat(2000))).status, 200);
    assert.equal((await reply('owner', 'a\u0000b\tc')).body.item.text, 'ab\tc'); // Postgres refuses NUL
    let last = 200;
    for (let i = 0; i < 40 && last === 200; i++) last = (await reply('folder', `n${i}`)).status;
    assert.equal(last, 429);
    assert.equal((await list('folder')).body.items.filter((c) => c.author === mail('folder')).length, 30);
    assert.equal((await reply('rec', 'x')).status, 200); // the limit is per user

    for (let i = await count('step_comments'); i < MAX_COMMENTS_PER_RUN; i++) {
      await run('INSERT INTO step_comments (id, project_id, run_id, step_index, author_user_id, body, created_at) VALUES (?, ?, ?, 0, ?, ?, ?)', `f${i}`, F1, RUN, 'owner', 'x', NOW);
    }
    assert.equal((await reply('owner', 'x')).status, 409);
  });

  check('the mention list does not reveal the other recipients; mentions are stored as user ids', async ({ env, run, list, reply, count }) => {
    const people = async (who: string) => (await list(who)).body.people;
    assert.deepEqual(await people('owner'), ['folder', 'rec', 'viewer'].map(mail));
    for (const who of ['folder', 'rec', 'viewer', 'root']) assert.deepEqual(await people(who), [mail('owner')], who);

    // rec guesses viewer: the same answer as for someone without access, so nothing is learned.
    const guess = await reply('rec', `@${mail('viewer')} @${mail('outsider')} @${mail('owner')}`);
    assert.deepEqual(guess.body.item.mentions, [mail('owner')]);
    assert.deepEqual(await people('viewer'), ['owner', 'rec'].map(mail));
    assert.deepEqual(await people('rec'), [mail('owner')]); // never yourself

    const named = await reply('owner', `@${mail('viewer')} tolong cek`);
    assert.deepEqual(named.body.item.mentions, [mail('viewer')]);
    const stored = await env.DB.prepare('SELECT user_id FROM step_comment_mentions WHERE comment_id = ?').bind(named.body.item.id).all<{ user_id: string }>();
    assert.deepEqual(stored.results.map((r) => r.user_id), ['viewer']);

    await reply('root', 'admin ikut'); // an admin has access without a share
    assert.deepEqual(await people('rec'), ['owner', 'root'].map(mail));

    // Access lost: no longer offered, not mentionable, the text stays.
    await run("DELETE FROM user_shares WHERE shared_with_user_id IN ('rec', 'viewer')");
    assert.deepEqual(await people('owner'), ['folder', 'root'].map(mail));
    assert.deepEqual(await people('folder'), ['owner', 'root'].map(mail));
    assert.deepEqual((await reply('owner', `@${mail('rec')}`)).body.item.mentions, []);
    assert.equal((await list('rec')).status, 403);
    assert.ok((await list('folder')).body.items.some((c) => c.text === `@${mail('viewer')} tolong cek`));
    assert.equal(await count('step_comment_mentions'), 2);
  });

  check('authors delete their own reply, the owner any, an admin only their own', async ({ run, list, reply, remove, count }) => {
    const add = async (who: string) => (await reply(who, `@${mail('owner')} dari ${who}`)).body.item.id;
    const [byFolder, byRec, byRoot, byOwner] = [await add('folder'), await add('rec'), await add('root'), await add('owner')];
    const can = async (who: string) => (await list(who)).body.items.filter((c) => c.canDelete).map((c) => c.id).sort();
    assert.deepEqual(await can('owner'), [byFolder, byRec, byRoot, byOwner].sort());
    assert.deepEqual(await can('rec'), [byRec]);
    assert.deepEqual(await can('root'), [byRoot]);
    for (const who of ['folder', 'root']) assert.equal((await remove(who, byRec)).status, 403);
    assert.equal((await remove('rec', byOwner)).status, 403);
    assert.equal((await remove('rec', byRec)).status, 200);
    assert.equal((await remove('rec', byRec)).status, 404);
    assert.equal((await remove('owner', byFolder)).status, 200);
    await run("UPDATE users SET role = 'user' WHERE id = 'root'"); // access gone: no delete either
    assert.equal((await remove('root', byRoot)).status, 404);
    assert.deepEqual((await list('owner')).body.items.map((c) => c.id), [byRoot, byOwner]);
    assert.equal(await count('step_comment_mentions'), 1); // byRoot; the owner cannot mention themselves
  });

  check('public links return no replies, authors or numbers; the lists count notes + replies', async ({ api, reply, action }) => {
    await reply('folder', 'RAHASIA satu');
    await reply('rec', 'RAHASIA dua', { index: 3 });
    const token = (link?: string) => link!.split('/').pop()!;
    const run = token((await action({ action: 'share-public' })).link);
    const folder = token((await action({ action: 'share-public' }, 'projects')).link);
    for (const url of [`/api/shared/${run}`, `/api/public/${folder}`, `/api/public/${folder}/runs/${RUN}`, `/api/public/${folder}/report`]) {
      const res = await api(null, 'GET', url);
      assert.equal(res.status, 200, url);
      assert.doesNotMatch(JSON.stringify(res.body), /RAHASIA|example\.com|noteCount|note_count|replies|comments/i, url);
    }
    assert.deepEqual((await api(null, 'GET', `/api/shared/${run}`)).body.annotations, { 0: 'Catatan lama' });

    type Lib = { runs: { id: string; noteCount: number }[] }[];
    const notes = async (who: string) => Object.fromEntries((await api<Lib>(who, 'GET', '/api/replay/projects')).body.flatMap((p) => p.runs.map((r) => [r.id, r.noteCount])));
    for (const who of ['owner', 'folder', 'root']) assert.deepEqual(await notes(who), { [RUN]: 3, [OTHER]: 1 }, who);
    assert.deepEqual(await notes('rec'), { [RUN]: 3 });
    assert.deepEqual(await notes('outsider'), {});
  });

  check('MCP get_recording returns the replies to readers only', async ({ api, reply }) => {
    await reply('rec', 'Kenapa gagal?', { index: 2 });
    const get = async (who: string, includeEvents: boolean) => {
      const key = (await api<{ key: string }>(who, 'POST', '/api/auth/keys', { name: 'k', scopes: ['read'] })).body.key;
      const res = await api<{ result: { isError?: boolean; content: { text: string }[] } }>(null, 'POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_recording', arguments: { projectId: F1, runId: RUN, includeEvents } } }, { Authorization: `Bearer ${key}` });
      return JSON.stringify(res.body).includes('Kenapa gagal?') ? JSON.parse(res.body.result.content[0].text) : null;
    };
    for (const events of [true, false]) {
      const rec = await get('folder', events);
      assert.deepEqual(rec.replies.map((r: Record<string, unknown>) => ({ ...r, time: typeof r.time })), [{ index: 2, author: mail('rec'), time: 'string', text: 'Kenapa gagal?' }]);
      assert.deepEqual(rec.annotations, { 0: 'Catatan lama' });
    }
    assert.equal(await get('outsider', false), null);
  });

  check('replies follow the run: move, trash, re-upload, purge, folder delete', async ({ api, list, reply, action, count }) => {
    const first = (await reply('rec', `@${mail('owner')} satu`)).body.item;
    await reply('folder', 'dua', { runId: OTHER });

    await action({ action: 'move', destinationId: F2 });
    assert.equal((await list('owner')).status, 404);
    assert.deepEqual((await list('rec', F2)).body.items, [{ ...first, canDelete: true }]); // the recording share moved too
    assert.equal((await list('folder', F2)).status, 403);
    await action({ action: 'move', projectId: F2, destinationId: F1 });

    // Uploading the same run again keeps note and replies, like annotations.
    const init = await api<{ uploadToken: string }>('owner', 'POST', '/api/replay/upload/init', { projectId: F1, projectName: 'F', runId: RUN, title: 'Tes a', status: 'failed', hasVideo: false });
    assert.equal((await api('owner', 'POST', '/api/replay/upload/commit', { uploadToken: init.body.uploadToken, events: [] })).status, 200);
    assert.deepEqual((await list('owner')).body.items.map((c) => c.id), [first.id]);
    const lib = (await api<{ runs: { id: string; noteCount: number }[] }[]>('owner', 'GET', '/api/replay/projects')).body;
    assert.equal(lib.flatMap((p) => p.runs).find((r) => r.id === RUN)!.noteCount, 2);

    // In the trash nobody sees or writes replies; a restore brings them back.
    await action({ action: 'delete' });
    for (const who of ['owner', 'rec']) assert.equal((await list(who)).status, 404);
    assert.equal((await reply('owner', 'x')).status, 404);
    await action({ action: 'restore' });
    assert.equal((await list('rec')).body.items.length, 1);

    await action({ action: 'delete' });
    await action({ action: 'purge' });
    assert.equal(await count('step_comments'), 1);
    assert.equal(await count('step_comment_mentions'), 0);

    // Deleting a folder: its runs move along with their replies, or everything goes.
    await action({ action: 'delete', destinationId: F2 }, 'projects');
    assert.deepEqual((await list('owner', F2, OTHER)).body.items.map((c) => c.text), ['dua']);
    await action({ action: 'delete', projectId: F2 }, 'projects');
    assert.equal(await count('step_comments'), 0);
  });

  check('deleting users: a reply stays without a name, the owner takes the discussion along', async ({ api, list, reply, count }) => {
    await reply('rec', 'dari rec');
    await reply('owner', `@${mail('rec')} terima kasih`);
    const del = async (id: string) => assert.equal((await api('root', 'DELETE', `/api/admin/users/${id}`)).status, 200);
    await del('rec');
    const { items, people } = (await list('owner')).body;
    assert.deepEqual(items.map((c) => [c.author, c.text, c.mentions]), [[null, 'dari rec', []], [mail('owner'), `@${mail('rec')} terima kasih`, []]]);
    assert.deepEqual(people, ['folder', 'viewer'].map(mail));
    assert.equal(await count('step_comment_mentions'), 0);
    await del('owner');
    assert.equal(await count('step_comments'), 0);
  });
}
