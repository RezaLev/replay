import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import appWorker from '../workers/app.ts';
import { createNodeAppHandler } from '../server/app.ts';
import { POSTGRES_SCHEMA_SQL } from '../server/postgres.ts';
import type { D1Database, D1PreparedStatement, D1Result, R2Bucket, WorkerEnv } from '../workers/env.d.ts';
import { parseCreatedTask, parseProjects, seal, timeboxConfig, unseal } from '../workers/lib/timebox.ts';
import { redactText } from '../shared/redactText.ts';
import { buildTaskDraft } from '../shared/timeboxTask.ts';
import { startTimeboxMock, type TimeboxMock } from '../e2e/timebox-mock.ts';

const ORIGIN = 'https://replay.test';
const KEY = Buffer.alloc(32, 7).toString('base64');
const P = 'a'.repeat(16);
const RUN = 'b'.repeat(20);
const PASSED = 'c'.repeat(20);
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

function d1(sqlite: DatabaseSync): D1Database {
  const stmt = (sql: string, bound: SQLInputValue[] = []): D1PreparedStatement => ({
    bind: (...v: unknown[]) => stmt(sql, v.map((x) => (x === undefined ? null : (x as SQLInputValue)))),
    first: async <T>() => (sqlite.prepare(sql).get(...bound) as T | undefined) ?? null,
    all: async <T>(): Promise<D1Result<T>> => ({ results: sqlite.prepare(sql).all(...bound) as T[], success: true }),
    run: async <T>(): Promise<D1Result<T>> => ({ results: [], success: true, meta: { changes: Number(sqlite.prepare(sql).run(...bound).changes) } }),
  });
  return {
    prepare: (q) => stmt(q),
    batch: async <T>(list: D1PreparedStatement[]) => { const out: D1Result<T>[] = []; for (const s of list) out.push(await s.run<T>()); return out; },
  };
}

let mock: TimeboxMock;
let sqlite: DatabaseSync;
let env: WorkerEnv;
const files = new Map<string, string>();
const schema = await readFile(new URL('../workers/schema.sql', import.meta.url), 'utf8');

/** Request as a signed-in user ("alice" has the cookie alice-session). */
function call(user: string | null, path: string, init: { method?: string; body?: unknown; headers?: Record<string, string>; session?: string } = {}) {
  const post = init.body !== undefined;
  return appWorker.fetch(new Request(path.startsWith('http') ? path : ORIGIN + path, {
    method: init.method || (post ? 'POST' : 'GET'),
    headers: { ...(user ? { Cookie: `replay_session=${init.session || `${user}-session`}` } : {}), ...(post ? { 'Content-Type': 'application/json', Origin: ORIGIN } : {}), ...init.headers },
    ...(post ? { body: JSON.stringify(init.body) } : {}),
  }), env);
}
const api = async (user: string | null, action: string, body?: unknown) => {
  const res = await call(user, `/api/replay/timebox/${action}`, body === undefined ? {} : { body });
  return { status: res.status, body: (await res.json()) as Record<string, any> };
};
const startUrl = async (user: string, returnTo?: string) => {
  const r = await api(user, 'connect', { returnTo });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.url as string;
};
const landing = async (user: string | null, callback: string, session?: string) => {
  const res = await call(user, callback, { session });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  return res.headers.get('location');
};
const connect = async (user: string) => assert.equal(await landing(user, await mock.approve(await startUrl(user))), '/settings?timebox=ok');
const task = (extra: Record<string, unknown> = {}) => ({ projectId: P, runId: RUN, title: 'Tes gagal: login', description: 'Langkah', ...extra });
const people = (project = 'p-web', run = RUN) => `people?project=${project}&projectId=${P}&runId=${run}`;
const row = (user: string) => sqlite.prepare('SELECT * FROM timebox_connections WHERE user_id = ?').get(user) as Record<string, any> | undefined;

before(async () => { mock = await startTimeboxMock(); });
after(() => mock.close());

beforeEach(() => {
  Object.assign(mock, { protocol: 'stateless', sse: false, structured: true, failNext: '', links: true, tokenDelayMs: 0, tokenDown: false, iss: mock.base });
  mock.tasks.length = 0;
  mock.log.length = 0;
  mock.keys.clear();
  sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON');
  sqlite.exec(schema);
  const now = new Date().toISOString();
  for (const [u, role] of [['owner', 'user'], ['folder', 'user'], ['single', 'user'], ['stranger', 'user'], ['boss', 'admin']]) {
    sqlite.prepare("INSERT INTO users (id, email, salt, password_hash, role, status, created_at) VALUES (?, ?, 's', 'h', ?, 'active', ?)").run(u, `${u}@x.test`, role, now);
    for (const s of ['session', 'laptop']) sqlite.prepare('INSERT INTO sessions VALUES (?, ?, ?)').run(sha(`${u}-${s}`), u, Date.now() + 1e9);
  }
  sqlite.prepare("INSERT INTO projects VALUES (?, 'Toko', '/toko', 'owner', ?)").run(P, now);
  for (const [id, status] of [[RUN, 'failed'], [PASSED, 'passed']]) {
    sqlite.prepare("INSERT INTO runs (project_id, id, title, status, created_at) VALUES (?, ?, 'login.spec.ts › Login › masuk', ?, ?)").run(P, id, status, now);
    files.set(`recordings/${P}/${id}/run.json`, JSON.stringify({
      id, projectId: P, title: 'login.spec.ts › Login › masuk', status,
      events: [
        { langkah: 'Klik Masuk', waktu: '2026-12-31T01:00:02Z' },
        { langkah: 'Buka halaman', waktu: '2026-12-31T01:00:01Z' },
        { metode: 'POST', url: 'https://toko.test/api/login?token=rahasia1', status: 500, waktu: '2026-12-31T01:00:03Z', payload: { password: 'rahasia2' } },
      ],
    }));
  }
  sqlite.prepare("INSERT INTO scenarios (project_id, run_id, bukti, created_at) VALUES (?, ?, 'Error: gagal, api_key=rahasia3', ?)").run(P, RUN, now);
  sqlite.prepare("INSERT INTO user_shares VALUES ('s1', 'folder', ?, '', 'folder', 'owner', ?)").run(P, now);
  sqlite.prepare("INSERT INTO user_shares VALUES ('s2', 'recording', ?, ?, 'single', 'owner', ?)").run(P, RUN, now);
  env = {
    DB: d1(sqlite),
    BUCKET: { get: async (k: string) => { const f = files.get(k); return f ? { json: async () => JSON.parse(f), text: async () => f } : null; } } as unknown as R2Bucket,
    SHARE_PUBLIC_URL: ORIGIN,
    TIMEBOX_TOKEN_KEY: KEY,
    TIMEBOX_BASE_URL: mock.base,
  };
});

test('connect, list projects, create a task, disconnect', async () => {
  assert.deepEqual((await api('owner', 'status')).body, { enabled: true, connected: false, since: null, viaKey: false });
  const url = new URL(await startUrl('owner', `/recordings/${P}/${RUN}`));
  assert.equal(url.searchParams.get('redirect_uri'), `${ORIGIN}/api/replay/timebox/callback`);
  assert.equal(url.searchParams.get('resource'), `${mock.base}/mcp`);
  assert.equal(await landing('owner', await mock.approve(url.href)), `/recordings/${P}/${RUN}?timebox=ok`);
  assert.equal((await api('owner', 'status')).body.connected, true);

  const { projects } = (await api('owner', 'projects')).body;
  assert.deepEqual(projects, [
    { id: 'p-inbox', name: 'Inbox', team: null, inbox: true },
    { id: 'p-web', name: 'Web', team: 'Tim QA', inbox: false },
  ]);
  const made = await api('owner', 'tasks', task({ timeboxProjectId: 'p-web' }));
  assert.deepEqual(made, { status: 200, body: { ok: true, url: `${mock.base}/app/task/t-1` } });
  assert.deepEqual(mock.tasks, [{ id: 't-1', content: 'Tes gagal: login', description: 'Langkah', project_id: 'p-web' }]);

  const alive = mock.aliveGrants();
  assert.deepEqual((await api('owner', 'disconnect', {})).body, { ok: true, revoked: true });
  assert.equal(mock.aliveGrants(), alive - 1);
  assert.equal(row('owner'), undefined);
  assert.equal((await api('owner', 'tasks', task())).body.code, 'not_connected');
});

test('every answer the MCP spec allows is understood', async () => {
  await connect('owner');
  for (const protocol of ['stateless', 'session'] as const) for (const sse of [false, true]) for (const structured of [true, false]) {
    Object.assign(mock, { protocol, sse, structured });
    mock.tasks.length = 0;
    const label = `${protocol} sse=${sse} structured=${structured}`;
    assert.equal((await api('owner', 'projects')).body.projects?.length, 2, label);
    const made = await api('owner', 'tasks', task());
    assert.equal(made.body.url, `${mock.base}/app/task/t-1`, label);
    assert.equal(mock.tasks.length, 1, label);
  }
  // The handshake ends its session, and is remembered: no refused request before the next call.
  mock.log.length = 0;
  await api('owner', 'projects');
  assert.deepEqual(mock.log, ['mcp initialize', 'mcp notifications/initialized', 'mcp tools/call', 'mcp DELETE']);
});

test('tokens are encrypted at rest, bound to the user, and never returned', async () => {
  await connect('owner');
  await api('owner', 'projects');
  const dump = JSON.stringify([sqlite.prepare('SELECT * FROM timebox_connections').all(), sqlite.prepare('SELECT * FROM timebox_oauth_states').all()]);
  for (const s of mock.secrets) assert.ok(!dump.includes(s));
  for (const a of ['status', 'projects']) { const text = JSON.stringify((await api('owner', a)).body); for (const s of mock.secrets) assert.ok(!text.includes(s)); }

  const key = timeboxConfig(env)!.key;
  const sealed = await seal(key, 'at_123', 'owner', 'access');
  assert.notEqual(sealed, await seal(key, 'at_123', 'owner', 'access')); // fresh IV
  assert.equal(await unseal(key, sealed, 'owner', 'access'), 'at_123');
  assert.equal(await unseal(key, sealed, 'stranger', 'access'), null);
  assert.equal(await unseal(key, sealed, 'owner', 'refresh'), null);
  assert.equal(await unseal(new Uint8Array(32), sealed, 'owner', 'access'), null);
  assert.equal(await unseal(key, `${sealed.slice(0, -2)}AA`, 'owner', 'access'), null);
  assert.equal(await unseal(key, 'x', 'owner', 'access'), null);

  // A row copied to another user is useless there and asks for a new connection.
  const r = row('owner')!;
  sqlite.prepare('INSERT INTO timebox_connections VALUES (?, ?, ?, ?, ?, ?, 0, ?)').run('stranger', r.client_id, r.access_token, r.refresh_token, r.expires_at, r.rev, r.created_at);
  assert.equal((await api('stranger', 'projects')).body.code, 'reconnect');
  assert.equal(row('stranger'), undefined);
});

test('state: only once, only the same user and session, only for ten minutes', async () => {
  const callback = await mock.approve(await startUrl('owner'));
  assert.equal(await landing('stranger', callback), '/settings?timebox=state');
  assert.equal(await landing('owner', callback, 'owner-laptop'), '/settings?timebox=state');
  assert.equal(await landing(null, callback), '/settings?timebox=state');
  assert.equal(row('owner'), undefined);
  assert.equal(await landing('owner', callback), '/settings?timebox=ok'); // the attempts above did not use it up
  assert.equal(await landing('owner', callback), '/settings?timebox=state');

  const late = await mock.approve(await startUrl('stranger'));
  sqlite.exec('UPDATE timebox_oauth_states SET expires_at = 1');
  assert.equal(await landing('stranger', late), '/settings?timebox=state');
  assert.equal(row('stranger'), undefined);
  assert.equal(await landing('owner', '/api/replay/timebox/callback?code=x'), '/settings?timebox=state');
});

test('callback: iss is required and checked before error; a refusal is reported', async () => {
  for (const iss of [null, 'https://evil.test', `${mock.base}/`]) {
    mock.iss = iss;
    const callback = await mock.approve(await startUrl('owner'));
    const before = mock.log.length;
    assert.equal(await landing('owner', callback), '/settings?timebox=failed');
    assert.equal(mock.log.length, before, 'the code is not sent anywhere');
  }
  const denied = async (iss: string) => {
    const state = new URL(await startUrl('owner')).searchParams.get('state')!;
    return landing('owner', `/api/replay/timebox/callback?${new URLSearchParams({ error: 'access_denied', state, iss })}`);
  };
  assert.equal(await denied(mock.base), '/settings?timebox=denied');
  assert.equal(await denied('https://evil.test'), '/settings?timebox=failed');
});

test('the way back is a page of this app, the redirect URI comes from configuration', async () => {
  for (const bad of ['https://evil.test', '//evil.test', '/settings?x=1', `/recordings/${P}`, '/\\evil.test']) {
    assert.equal(await landing('owner', await mock.approve(await startUrl('owner', bad))), '/settings?timebox=ok');
    sqlite.exec('DELETE FROM auth_rate_limits');
  }
  // Opened under another host: refused, instead of sending the code there.
  const other = await call('owner', 'https://evil.test/api/replay/timebox/connect', { body: {}, headers: { Origin: 'https://evil.test' } });
  assert.equal(other.status, 400);
  // Node server without SHARE_PUBLIC_URL falls back to the Host header for share links; Timebox must stay off then.
  const node = createNodeAppHandler({ distDir: '/nonexistent', env: { ...env, SHARE_PUBLIC_URL: undefined } });
  const status = await node(new Request('https://evil.test/api/replay/timebox/status', { headers: { Cookie: 'replay_session=owner-session' } }));
  assert.equal(((await status.json()) as { enabled: boolean }).enabled, false);
});

test('client registration: once, one winner when two start together, again when Timebox forgot it', async () => {
  await Promise.all([startUrl('owner'), startUrl('stranger')]);
  assert.equal(sqlite.prepare('SELECT count(*) AS n FROM timebox_clients').get()!.n, 1);
  const saved = () => sqlite.prepare('SELECT client_id FROM timebox_clients').get()!.client_id;
  const first = saved();
  mock.log.length = 0;
  assert.equal(new URL(await startUrl('owner')).searchParams.get('client_id'), first);
  assert.ok(!mock.log.includes('POST /oauth/register'));

  mock.forgetClients();
  await connect('owner'); // noticed before the user is sent to an error page
  assert.notEqual(saved(), first);

  mock.forgetClients(); // forgotten while the user was on the consent page
  const state = new URL(await startUrl('owner')).searchParams.get('state')!;
  mock.forgetClients();
  assert.equal(await landing('owner', `/api/replay/timebox/callback?${new URLSearchParams({ code: 'x', state, iss: mock.base })}`), '/settings?timebox=failed');
  assert.equal(sqlite.prepare('SELECT count(*) AS n FROM timebox_clients').get()!.n, 0);
});

test('refresh: simultaneous requests use the refresh token once', async () => {
  await connect('owner');
  mock.expireAccess();
  sqlite.exec('UPDATE timebox_connections SET expires_at = 1');
  mock.tokenDelayMs = 300;
  mock.log.length = 0;
  const all = await Promise.all(Array.from({ length: 4 }, (_, i) => api('owner', i % 2 ? 'projects' : 'tasks', i % 2 ? undefined : task())));
  assert.deepEqual(all.map((r) => r.status), [200, 200, 200, 200], JSON.stringify(all));
  assert.equal(mock.log.filter((l) => l === 'POST /oauth/token').length, 1);
  assert.equal(mock.tasks.length, 2);
});

test('refresh: a refused access token is renewed once; a revoked connection asks to reconnect', async () => {
  await connect('owner');
  mock.expireAccess(); // Replay still thinks it is valid
  assert.equal((await api('owner', 'tasks', task())).status, 200);
  assert.equal(mock.tasks.length, 1);

  mock.revokeAll();
  assert.deepEqual(await api('owner', 'tasks', task()), { status: 409, body: { error: 'Sambungan Timebox sudah tidak berlaku. Hubungkan lagi.', code: 'reconnect' } });
  assert.equal((await api('owner', 'status')).body.connected, false);
});

test('refresh: an outage keeps the connection; disconnecting meanwhile leaves no live token', async () => {
  await connect('owner');
  sqlite.exec('UPDATE timebox_connections SET expires_at = 1');
  mock.tokenDown = true;
  assert.equal((await api('owner', 'projects')).body.code, 'unreachable');
  mock.tokenDown = false;
  assert.equal((await api('owner', 'projects')).status, 200); // the lease was given back

  const alive = mock.aliveGrants();
  sqlite.exec('UPDATE timebox_connections SET expires_at = 1');
  mock.tokenDelayMs = 200;
  const pending = api('owner', 'projects');
  await new Promise((r) => setTimeout(r, 80));
  await api('owner', 'disconnect', {});
  assert.equal((await pending).body.code, 'reconnect');
  assert.equal(row('owner'), undefined);
  assert.equal(mock.aliveGrants(), alive - 1);
});

test('failures while creating a task: refusals are told, a lost answer is never repeated', async () => {
  await connect('owner');
  mock.failNext = 'tool';
  const tool = await api('owner', 'tasks', task());
  assert.equal(tool.body.code, 'rejected');
  assert.match(tool.body.error, /project not found/);
  assert.doesNotMatch(tool.body.error, /abc123/);
  mock.failNext = 'entry';
  assert.match((await api('owner', 'tasks', task())).body.error, /project is read-only/);
  assert.equal(mock.tasks.length, 0);
  for (const mode of ['lost', '500'] as const) {
    mock.failNext = mode;
    mock.log.length = 0;
    assert.equal((await api('owner', 'tasks', task())).body.code, 'uncertain');
    assert.equal(mock.log.filter((l) => l === 'mcp tools/call').length, 1);
  }
  mock.links = false;
  assert.deepEqual((await api('owner', 'tasks', task())).body, { ok: true, url: null });
});

const API_KEY = `tbx_test_k3j9x2ma_${'9f86d081'.repeat(8)}`;

test('API key: checked, encrypted, used over REST, removed', async () => {
  mock.keys.set(API_KEY, ['create', 'read']);
  assert.deepEqual(await api('owner', 'key', { key: ` ${API_KEY}\n` }), { status: 200, body: { ok: true } });
  const saved = row('owner')!;
  assert.doesNotMatch(JSON.stringify(saved), /tbx_/);
  assert.equal(await unseal(timeboxConfig(env)!.key, saved.access_token, 'owner', 'access'), API_KEY);
  const { body: status } = await api('owner', 'status');
  assert.deepEqual([status.connected, status.viaKey], [true, true]);
  assert.doesNotMatch(JSON.stringify(status), /tbx_/);

  assert.deepEqual((await api('owner', 'projects')).body.projects.map((p: { id: string }) => p.id), ['p-inbox', 'p-web']);
  const made = await api('owner', 'tasks', task({ timeboxProjectId: 'p-web' }));
  assert.deepEqual(mock.tasks, [{ id: mock.tasks[0].id, content: 'Tes gagal: login', description: 'Langkah', project_id: 'p-web' }]);
  assert.deepEqual(made.body, { ok: true, url: `${mock.base}/task/${mock.tasks[0].id}` });

  assert.deepEqual((await api('owner', 'disconnect', {})).body, { ok: true, revoked: true });
  assert.equal(row('owner'), undefined);
  assert.equal(mock.log.some((l) => l.startsWith('mcp') || l.includes('/oauth/')), false);
});

test('API key: wrong keys are not stored; a missing right or an ended key is explained', async () => {
  for (const bad of ['', 'abc', 'https://x.test', null, 5]) assert.equal((await api('owner', 'key', { key: bad })).status, 400);
  assert.equal(mock.log.length, 0); // nothing was sent
  const wrong = await api('owner', 'key', { key: API_KEY });
  assert.equal(wrong.status, 400);
  assert.match(wrong.body.error, /menolak API key/);
  assert.doesNotMatch(wrong.body.error, /tbx_/);
  mock.keys.set(API_KEY, ['create']);
  assert.match((await api('owner', 'key', { key: API_KEY })).body.error, /akses read/);
  assert.equal(row('owner'), undefined);

  mock.keys.set(API_KEY, ['read']);
  assert.equal((await api('owner', 'key', { key: API_KEY })).status, 200);
  const denied = await api('owner', 'tasks', task());
  assert.match(denied.body.error, /akses create/);
  assert.equal((await api('owner', 'status')).body.connected, true);

  mock.keys.clear();
  assert.equal((await api('owner', 'tasks', task())).body.code, 'reconnect');
  assert.equal((await api('owner', 'status')).body.connected, false);
});

test('API key: refusals are told without secrets, a lost answer is never repeated', async () => {
  mock.keys.set(API_KEY, ['create', 'read']);
  await api('owner', 'key', { key: API_KEY });
  mock.failNext = 'entry';
  const refused = await api('owner', 'tasks', task());
  assert.match(refused.body.error, /project is read-only/);
  assert.doesNotMatch(refused.body.error, /abc123/);
  for (const mode of ['lost', '500'] as const) {
    mock.failNext = mode;
    mock.log.length = 0;
    assert.equal((await api('owner', 'tasks', task())).body.code, 'uncertain');
    assert.deepEqual(mock.log, ['POST /app/v1/tasks']);
  }
});

test('API key: replaces an OAuth connection and ends it; a session of the same site is needed', async () => {
  await connect('owner');
  const alive = mock.aliveGrants();
  mock.keys.set(API_KEY, ['create', 'read']);
  assert.equal((await api(null, 'key', { key: API_KEY })).status, 401);
  assert.equal((await call('owner', '/api/replay/timebox/key', { body: { key: API_KEY }, headers: { Origin: 'https://evil.test' } })).status, 403);
  assert.equal((await api('owner', 'status')).body.viaKey, false);
  assert.equal((await api('owner', 'key', { key: API_KEY })).status, 200);
  assert.equal(mock.aliveGrants(), alive - 1);
  await connect('owner'); // and back again
  assert.equal((await api('owner', 'status')).body.viaKey, false);
});

test('default project of a folder: the owner sets it, everyone who makes a task from it gets it', async () => {
  for (const u of ['owner', 'folder', 'single', 'stranger', 'boss']) await connect(u);
  const seen = async (u: string, run = `&runId=${RUN}`) => {
    const r = await api(u, `projects?projectId=${P}${run}`);
    return r.status === 200 ? r.body.folderProject : r.status;
  };
  assert.equal(await seen('owner', ''), null);
  assert.deepEqual(await api('owner', 'folder-project', { projectId: P, timeboxProjectId: 'p-web' }), { status: 200, body: { ok: true } });
  assert.equal(await seen('owner', ''), 'p-web');
  for (const u of ['owner', 'folder', 'single', 'boss']) assert.equal(await seen(u), 'p-web', u);
  assert.ok(Number(await seen('stranger')) >= 403);
  for (const u of ['folder', 'single', 'stranger', 'boss']) {
    assert.equal(await seen(u, ''), 403, u);
    assert.equal((await api(u, 'folder-project', { projectId: P, timeboxProjectId: 'p-inbox' })).status, 403, u);
  }
  for (const bad of [undefined, 5, 'a b', 'x'.repeat(101)]) assert.equal((await api('owner', 'folder-project', { projectId: P, timeboxProjectId: bad })).status, 400);
  assert.equal((await api('owner', 'folder-project', { projectId: 'f'.repeat(16), timeboxProjectId: 'p-web' })).status, 404);
  assert.equal((await call('owner', '/api/replay/timebox/folder-project', { body: { projectId: P, timeboxProjectId: '' }, headers: { Origin: 'https://evil.test' } })).status, 403);

  await api('owner', 'folder-project', { projectId: P, timeboxProjectId: 'p-inbox' });
  assert.equal(await seen('owner'), 'p-inbox');
  await api('owner', 'folder-project', { projectId: P, timeboxProjectId: '' });
  assert.equal(await seen('owner'), null);
  await api('owner', 'folder-project', { projectId: P, timeboxProjectId: 'p-web' });
  sqlite.prepare('DELETE FROM projects WHERE id = ?').run(P);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM folder_timebox').get()!.n, 0);
});

test('assignee, due date and points: the same over OAuth and with an API key', async () => {
  mock.keys.set(API_KEY, ['create', 'read']);
  for (const via of ['oauth', 'key']) {
    if (via === 'oauth') await connect('owner');
    else await api('owner', 'key', { key: API_KEY });
    assert.equal((await api('owner', 'projects')).body.me, 'u-me', via);
    // sorted and without the account of a team key
    assert.deepEqual((await api('owner', people())).body, { owner: true, people: [{ id: 'u-adi', name: 'Adi', shareWith: 'adi@timebox.test' }, { id: 'u-me', name: 'Reza', shareWith: 'reza@timebox.test' }] }, via);
    assert.deepEqual((await api('owner', people('p-inbox'))).body, { owner: true, people: [] }, via);
    mock.tasks.length = 0;
    assert.equal((await api('owner', 'tasks', task({ timeboxProjectId: 'p-web', assigneeId: 'u-adi', dueDate: '2027-02-28', point: 0.3 }))).status, 200, via);
    assert.deepEqual({ ...mock.tasks[0], id: 0 }, { id: 0, content: 'Tes gagal: login', description: 'Langkah', project_id: 'p-web', assignee_id: 'u-adi', due_date: '2027-02-28', point: 0.3 }, via);
    await api('owner', 'tasks', task({ assigneeId: '', dueDate: '', point: null }));
    assert.deepEqual(Object.keys(mock.tasks[1]).sort(), ['content', 'description', 'id'], via);
  }
  mock.tasks.length = 0;
  for (const bad of [{ assigneeId: 'a b' }, { assigneeId: 5 }, { dueDate: '2027-02-30' }, { dueDate: 'besok' }, { dueDate: 5 }, { point: 0 }, { point: 8.1 }, { point: 0.25 }, { point: '2' }, { point: -1 }]) {
    assert.equal((await api('owner', 'tasks', task(bad))).status, 400, JSON.stringify(bad));
  }
  assert.equal(mock.tasks.length, 0);
  assert.equal((await api('owner', people('../../x'))).status, 400);
  assert.equal((await api('owner', people(''))).status, 400);
  assert.equal((await api('single', people())).body.code, 'not_connected');
});

test('people: only the owner learns who cannot open the recording yet', async () => {
  for (const user of ['owner', 'folder', 'single', 'boss', 'stranger']) await connect(user);
  const shareWith = async (user = 'owner', run = RUN) => {
    const { status, body } = await api(user, people('p-web', run));
    assert.equal(status, 200, user);
    return [body.owner, ...body.people.map((p: { shareWith?: string }) => p.shareWith ?? '')];
  };
  const adi = (role: string, status: string) => {
    sqlite.prepare("DELETE FROM users WHERE id = 'adi'").run();
    sqlite.prepare("INSERT INTO users (id, email, salt, password_hash, role, status, created_at) VALUES ('adi', 'adi@timebox.test', 's', 'h', ?, ?, 'x')").run(role, status);
  };
  const share = (type: string, run: string) => sqlite.prepare("INSERT INTO user_shares VALUES ('s-adi', ?, ?, ?, 'adi', 'owner', 'x')").run(type, P, run);
  const [no, yes] = [[true, 'adi@timebox.test', 'reza@timebox.test'], [true, '', 'reza@timebox.test']];

  assert.deepEqual(await shareWith(), no); // no account
  adi('user', 'active');
  assert.deepEqual(await shareWith(), no); // an account without a share looks the same
  share('folder', '');
  assert.deepEqual(await shareWith(), yes);
  for (const user of ['folder', 'single', 'boss']) assert.deepEqual(await shareWith(user), [false, '', ''], user);
  adi('user', 'pending');
  share('recording', RUN);
  assert.deepEqual(await shareWith(), yes); // invited: opens it after signing up
  assert.deepEqual(await shareWith('owner', PASSED), no); // another recording
  adi('admin', 'active');
  assert.deepEqual(await shareWith(), yes);
  adi('admin', 'blocked');
  assert.deepEqual(await shareWith(), no);

  assert.equal((await api('stranger', people())).status, 403);
  assert.equal((await api('single', people('p-web', PASSED))).status, 403);
  assert.equal((await api('owner', 'people?project=p-web')).status, 400);
});

test('access: only people who can read the recording, only failed ones, never an API key', async () => {
  for (const user of ['owner', 'folder', 'single', 'boss']) {
    await connect(user);
    assert.equal((await api(user, `draft?projectId=${P}&runId=${RUN}`)).status, 200, user);
    assert.equal((await api(user, 'tasks', task())).status, 200, user);
  }
  await connect('stranger');
  const made = mock.tasks.length;
  assert.equal((await api('stranger', `draft?projectId=${P}&runId=${RUN}`)).status, 403);
  assert.equal((await api('stranger', 'tasks', task())).status, 403);
  assert.equal((await api('single', 'tasks', task({ runId: PASSED }))).status, 403);
  assert.equal((await api('owner', 'tasks', task({ runId: PASSED }))).status, 400);
  assert.equal((await api('owner', 'tasks', task({ runId: 'x' }))).status, 400);
  sqlite.prepare("UPDATE runs SET deleted_at = 'x' WHERE id = ?").run(RUN);
  for (const user of ['owner', 'folder', 'boss']) assert.equal((await api(user, 'tasks', task())).status, 404, user);
  assert.equal(mock.tasks.length, made);

  sqlite.prepare("INSERT INTO api_keys VALUES ('k', 'owner', 'k', 'rk_', ?, '[\"read\",\"write\",\"share\"]', NULL, NULL, 'x')").run(sha('rk_test'));
  for (const [action, body] of [['status'], ['projects'], [`draft?projectId=${P}&runId=${RUN}`], ['connect', {}], ['disconnect', {}], ['tasks', task()]] as [string, unknown?][]) {
    const res = await call('owner', `/api/replay/timebox/${action}`, { body, headers: { Authorization: 'Bearer rk_test' } });
    assert.equal(res.status, 403, action);
    assert.equal((await api(null, action, body)).status, 401, action);
  }
  assert.ok(row('owner'));
});

test('requests from other sites, wrong types and too many attempts are refused', async () => {
  for (const action of ['connect', 'disconnect', 'tasks']) {
    assert.equal((await call('owner', `/api/replay/timebox/${action}`, { body: {}, headers: { Origin: 'https://evil.test' } })).status, 403);
    assert.equal((await call('owner', `/api/replay/timebox/${action}`, { method: 'GET' })).status, 405);
    assert.equal((await call('owner', `/api/replay/timebox/${action}`, { body: {}, headers: { 'Content-Type': 'text/plain' } })).status, 415);
  }
  await connect('owner');
  for (const bad of [{ title: ' ' }, { title: 'x'.repeat(501) }, { description: 'x'.repeat(10_001) }, { timeboxProjectId: '../x' }, { timeboxProjectId: 5 }]) {
    assert.equal((await api('owner', 'tasks', task(bad))).status, 400, JSON.stringify(bad).slice(0, 40));
  }
  let last = 0;
  for (let i = 0; i < 25; i++) last = (await api('owner', 'tasks', task({ title: '' }))).status;
  assert.equal(last, 429);
});

test('off without a valid key: nothing contacts Timebox and every action answers off', async () => {
  const quiet = console.error;
  console.error = () => {};
  try {
    for (const key of [undefined, '', 'short', Buffer.alloc(16).toString('base64')]) {
      env.TIMEBOX_TOKEN_KEY = key;
      assert.equal((await api('owner', 'status')).body.enabled, false);
      assert.equal((await api('owner', 'connect', {})).status, 404);
      assert.equal((await api('owner', 'tasks', task())).body.code, 'off');
      assert.equal((await api('owner', `draft?projectId=${P}&runId=${RUN}`)).status, 404);
    }
    env.TIMEBOX_TOKEN_KEY = KEY;
    env.TIMEBOX_BASE_URL = 'http://api.timebox.id'; // tokens never travel without TLS
    assert.equal((await api('owner', 'status')).body.enabled, false);
  } finally { console.error = quiet; }
  assert.deepEqual(mock.log, []);
});

test('deleting an account ends its Timebox access', async () => {
  await connect('stranger');
  const alive = mock.aliveGrants();
  const res = await call('boss', '/api/admin/users/stranger', { method: 'DELETE', headers: { Origin: ORIGIN } });
  assert.equal(res.status, 200, await res.text());
  assert.equal(mock.aliveGrants(), alive - 1);
  assert.equal(row('stranger'), undefined);
});

test('the draft: name, folder, error, steps in order, failed requests, link, and no secrets', async () => {
  const { title, description } = (await api('single', `draft?projectId=${P}&runId=${RUN}`)).body;
  assert.equal(title, 'Tes gagal: masuk');
  assert.equal(description, [
    'Tes: login.spec.ts › Login › masuk', 'Folder: Toko', `Rekaman: ${ORIGIN}/recordings/${P}/${RUN}`, '',
    '**Error**', '```', 'Error: gagal, api_key=[disembunyikan]', '```', '',
    '**Langkah sampai gagal**', '1. Buka halaman', '2. Klik Masuk', '',
    '**Request gagal**', '- POST https://toko.test/api/login → 500',
  ].join('\n'));

  const many = buildTaskDraft({
    title: 'x', link: 'https://r.test/recordings/1/2',
    events: [
      ...Array.from({ length: 40 }, (_, i) => ({ langkah: `Langkah ke-${i + 1}`, waktu: new Date(1000 * i).toISOString() })),
      { type: 'console', level: 'error', message: '``` token=abc ```', waktu: new Date(99_000).toISOString() }, null, 'x',
    ],
  });
  assert.match(many.description, /\(10 langkah awal tidak ditampilkan\)\n11\. Langkah ke-11\n/);
  assert.match(many.description, /```\n''' token=\[disembunyikan\] '''\n```/);
});

test('what the user typed is redacted on the server too', async () => {
  await connect('owner');
  await api('owner', 'tasks', task({ title: 'Gagal password=hunter2', description: 'Authorization: Bearer abc.def\nhttps://x.test/a?access_token=zzz&page=2' }));
  assert.equal(mock.tasks[0].content, 'Gagal password=[disembunyikan]');
  assert.equal(mock.tasks[0].description, 'Authorization: [disembunyikan]\nhttps://x.test/a?access_token=[disembunyikan]&page=2');
});

test('redactText hides secrets in free text, keeps the rest, and is stable', () => {
  const H = '[disembunyikan]';
  const cases: [string, string][] = [
    ['Error: expect(received).toBe(expected)\nReceived: "Tes: a"', 'Error: expect(received).toBe(expected)\nReceived: "Tes: a"'],
    ['{"password":"a b","name":"Budi"}', `{"password":"${H}","name":"Budi"}`],
    ['body {\\"api_key\\":\\"abc\\",\\"n\\":1}', `body {\\"api_key\\":\\"${H}\\",\\"n\\":1}`],
    ["Cookie: a=1; b=2\nHost: x", `Cookie: ${H}\nHost: x`],
    ['postgres://user:pw@db.test/x', `postgres://${H}@db.test/x`],
    ['https://db.test/x?mail=a@b.test', 'https://db.test/x?mail=a@b.test'],
    ['got eyJhbGciOiJI.eyJzdWIiOiIx.c2lnbmF0dXJl end', `got ${H} end`],
    ['key rk_abcdefghijklmnop123 used', `key ${H} used`],
    ['https://s3.test/v?X-Amz-Signature=abc&X-Amz-Expires=9', `https://s3.test/v?X-Amz-Signature=${H}&X-Amz-Expires=9`],
    ['sessionId=abc123, pin: 1234', `sessionId=${H}, pin: ${H}`],
    ['password: "belum ditutup', `password: "${H}" ditutup`],
    ["getByLabel('Password') tidak ditemukan pada 10:30:05", "getByLabel('Password') tidak ditemukan pada 10:30:05"],
  ];
  for (const [raw, want] of cases) {
    assert.equal(redactText(raw), want);
    assert.equal(redactText(want), want, 'twice');
  }
  const started = Date.now();
  redactText('a.'.repeat(100_000));
  redactText('"token":'.repeat(20_000));
  assert.ok(Date.now() - started < 2000);
});

test('answers of an unknown shape: links only to Timebox, projects under data', () => {
  const link = (url: string) => parseCreatedTask({ data: { created: [{ task: { id: 7, content: 'x', url } }] }, text: '' }, 'https://api.timebox.id').url;
  assert.equal(link('https://app.timebox.id/task/7'), 'https://app.timebox.id/task/7');
  assert.equal(link('https://timebox.id/task/7'), 'https://timebox.id/task/7');
  for (const bad of ['javascript:alert(1)', 'https://eviltimebox.id/task/7', 'http://app.timebox.id/task/7', 'https://u:p@app.timebox.id/']) assert.equal(link(bad), null);
  assert.equal(parseCreatedTask({ data: null, text: 'Dibuat: https://app.timebox.id/task/abc.' }, 'https://api.timebox.id').url, 'https://app.timebox.id/task/abc');
  const id = '015fd70f-3053-75ff-afb0-1c0b671fc761';
  assert.equal(parseCreatedTask({ data: { id, content: 'x' }, text: '' }, 'https://api.timebox.id').url, `https://app.timebox.id/task/${id}`);
  assert.equal(parseProjects({ data: { projects: [{ id: 1, name: 'A' }] } })[0].id, '1');
  assert.throws(() => parseProjects('x'));
});

test('the same tables exist for D1, the migration and Postgres', async () => {
  const migration = await readFile(new URL('../workers/migrate-2026-12-31-timebox.sql', import.meta.url), 'utf8');
  const tables = (sql: string) => [...sql.replaceAll('BIGINT', 'INTEGER').matchAll(/CREATE TABLE IF NOT EXISTS (timebox_\w+) \([\s\S]*?\n\);/g)].map((m) => m[0]);
  assert.equal(tables(migration).length, 3);
  assert.deepEqual(tables(migration), tables(schema));
  assert.deepEqual(tables(migration), tables(POSTGRES_SCHEMA_SQL));
  sqlite.exec(migration);
  sqlite.exec(migration);
  const folder = await readFile(new URL('../workers/migrate-2026-12-31-timebox-folder.sql', import.meta.url), 'utf8');
  const table = /CREATE TABLE IF NOT EXISTS folder_timebox \([\s\S]*?\n\);/.exec(folder)![0];
  for (const sql of [schema, POSTGRES_SCHEMA_SQL]) assert.ok(sql.includes(table));
  sqlite.exec(folder);
});
