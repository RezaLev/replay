import { createHash, randomBytes, randomUUID } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

// Local stand-in for Timebox (OAuth 2.1 server + MCP endpoint), used by tests/timebox_test.ts and e2e/timebox.spec.ts.
// Strict where a real server is strict: registered clients, exact redirect URI, PKCE, resource, single-use codes and
// rotating refresh tokens (a second use ends the whole grant).

/** stateless: MCP 2026-07-28. session: MCP 2025-11-25 with initialize and Mcp-Session-Id, refuses anything else with 400. */
export type Protocol = 'stateless' | 'session';

interface Grant { alive: boolean; client: string; access: Set<string>; expired: Set<string>; refresh: string; used: Set<string> }

export interface TimeboxMock {
  base: string;
  tasks: Record<string, unknown>[];
  /** "METHOD /path" of every request, MCP calls as "mcp <method>". */
  log: string[];
  /** Every token and code ever issued, to check that none of them shows up anywhere. */
  secrets: string[];
  protocol: Protocol;
  /** Answer as text/event-stream, with a notification and an empty event first and the stream left open. */
  sse: boolean;
  /** structuredContent (false: only the JSON as text). */
  structured: boolean;
  /** Next add_tasks: lost = applied but the connection drops; entry = the entry fails inside a successful call; tool = isError. */
  failNext: '' | 'lost' | 'entry' | 'tool' | '500';
  /** Tasks carry a url. */
  links: boolean;
  /** API keys and what each may do. */
  keys: Map<string, string[]>;
  tokenDelayMs: number;
  tokenDown: boolean;
  iss: string | null;
  expireAccess(): void;
  revokeAll(): void;
  forgetClients(): void;
  aliveGrants(): number;
  /** What a click on "Izinkan" does: the callback address for this authorize address. */
  approve(authorizeUrl: string): Promise<string>;
  close(): Promise<void>;
}

const token = (kind: string) => `${kind}_${randomBytes(18).toString('base64url')}`;
const PROJECTS = [
  { id: 'p-web', name: 'Web', is_inbox: false, is_joined: true, workspace_name: 'Tim QA' },
  { id: 'p-other', name: 'Tidak diikuti', is_inbox: false, is_joined: false, workspace_name: 'Tim lain' },
  { id: 'p-inbox', name: 'Inbox', is_inbox: true, is_joined: true, workspace_name: null },
];

const ME = 'u-me';
/** A project nobody else sees has no people. */
const PEOPLE: Record<string, unknown[]> = {
  'p-web': [
    { user_id: ME, name: 'Reza', email: 'reza@timebox.test' },
    { user_id: 'u-bot', name: 'Replay Bot', email: '' },
    { user_id: 'u-adi', name: 'Adi', email: 'adi@timebox.test' },
  ],
};

export async function startTimeboxMock(port = 0): Promise<TimeboxMock> {
  const clients = new Map<string, string[]>();
  const codes = new Map<string, { client: string; redirect: string; challenge: string }>();
  const grants: Grant[] = [];
  const sessions = new Set<string>();

  const issue = (grant: Grant) => {
    const access = token('at');
    if (grant.refresh) grant.used.add(grant.refresh);
    grant.refresh = token('rt');
    grant.access.add(access);
    mock.secrets.push(access, grant.refresh);
    return { access_token: access, refresh_token: grant.refresh, token_type: 'Bearer', expires_in: 3600, scope: 'mcp:read mcp:write' };
  };

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      void handle(req, res, Buffer.concat(chunks).toString('utf8')).catch((e) => { res.statusCode = 599; res.end(String(e)); });
    });
  });

  async function handle(req: http.IncomingMessage, res: http.ServerResponse, raw: string) {
    const url = new URL(req.url || '/', mock.base);
    const json = (status: number, body: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
      res.end(JSON.stringify(body));
    };
    if (url.pathname !== '/mcp') mock.log.push(`${req.method} ${url.pathname}`);

    if (url.pathname === '/oauth/register') {
      const body = JSON.parse(raw) as { redirect_uris: string[]; token_endpoint_auth_method: string };
      if (body.token_endpoint_auth_method !== 'none') return json(400, { error: 'invalid_client_metadata' });
      const id = token('client');
      clients.set(id, body.redirect_uris);
      return json(201, { client_id: id, redirect_uris: body.redirect_uris });
    }

    if (url.pathname === '/oauth/authorize') {
      const q = url.searchParams;
      const redirect = q.get('redirect_uri') || '';
      const page = (status: number, html: string) => { res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(`<!doctype html><title>Timebox tiruan</title>${html}`); };
      if (!clients.has(q.get('client_id') || '')) return page(400, '<h1>invalid_client: client not found</h1>');
      if (!clients.get(q.get('client_id')!)!.includes(redirect)) return page(400, '<h1>redirect_uri salah</h1>');
      if (q.get('response_type') !== 'code' || q.get('code_challenge_method') !== 'S256' || !q.get('code_challenge') || !q.get('state') || q.get('resource') !== `${mock.base}/mcp`) return page(400, '<h1>permintaan salah</h1>');
      const back = (params: Record<string, string>) => `${redirect}?${new URLSearchParams({ ...params, state: q.get('state')!, ...(mock.iss ? { iss: mock.iss } : {}) })}`.replaceAll('&', '&amp;');
      const code = token('code');
      mock.secrets.push(code);
      codes.set(code, { client: q.get('client_id')!, redirect, challenge: q.get('code_challenge')! });
      return page(200, `<h1>Izinkan Replay?</h1><a id="allow" href="${back({ code })}">Izinkan</a> <a id="deny" href="${back({ error: 'access_denied' })}">Tolak</a>`);
    }

    if (url.pathname === '/oauth/token') {
      if (mock.tokenDelayMs) await new Promise((r) => setTimeout(r, mock.tokenDelayMs));
      if (mock.tokenDown) return json(503, { message: 'down' });
      const f = new URLSearchParams(raw);
      if (!clients.has(f.get('client_id') || '')) return json(401, { error: 'invalid_client' });
      if (f.get('resource') !== `${mock.base}/mcp`) return json(400, { error: 'invalid_target' });
      if (f.get('grant_type') === 'authorization_code') {
        const code = codes.get(f.get('code') || '');
        codes.delete(f.get('code') || '');
        const challenge = createHash('sha256').update(f.get('code_verifier') || '').digest('base64url');
        if (!code || code.client !== f.get('client_id') || code.redirect !== f.get('redirect_uri') || code.challenge !== challenge) return json(400, { error: 'invalid_grant' });
        const grant: Grant = { alive: true, client: code.client, access: new Set(), expired: new Set(), refresh: '', used: new Set() };
        grants.push(grant);
        return json(200, issue(grant));
      }
      const old = f.get('refresh_token') || '';
      const reused = grants.find((g) => g.used.has(old));
      if (reused) reused.alive = false; // reuse detection
      const grant = grants.find((g) => g.alive && g.refresh === old && g.client === f.get('client_id'));
      return grant ? json(200, issue(grant)) : json(400, { error: 'invalid_grant' });
    }

    if (url.pathname === '/oauth/revoke') {
      const t = new URLSearchParams(raw).get('token') || '';
      for (const g of grants) if (g.refresh === t) g.alive = false; else g.access.delete(t);
      return json(200, {});
    }

    if (url.pathname.startsWith('/app/v1/')) {
      const access = mock.keys.get(String(req.headers['x-api-key'] || ''));
      const no = (status: number, code: string, message: string, errors?: unknown) => json(status, { data: null, message, code, ...(errors ? { errors } : {}) });
      if (!access) return no(401, 'unauthorized', 'Unauthorized', { detail: ['Invalid API key'] });
      const route = `${req.method} ${url.pathname}`;
      if (!access.includes(route.startsWith('GET') ? 'read' : 'create')) return no(403, 'api_key_access', 'Forbidden');
      if (route === 'GET /app/v1/overview') return json(200, { data: { user: { id: ME }, projects: PROJECTS }, message: 'OK' });
      const ofProject = /^GET \/app\/v1\/projects\/([\w-]+)\/people$/.exec(route)?.[1];
      if (ofProject) return json(200, { data: PEOPLE[ofProject] ?? [], message: 'OK' });
      if (route !== 'POST /app/v1/tasks') return no(404, 'not_found', 'Not found');
      const mode = mock.failNext;
      mock.failNext = '';
      if (mode === '500') return json(500, {});
      if (mode === 'entry' || mode === 'tool') return no(400, 'validation_failed', 'Invalid request payload', { project_id: ['project is read-only, token=abc123'] });
      const made = { id: randomUUID(), ...(JSON.parse(raw) as Record<string, unknown>) };
      mock.tasks.push(made);
      return mode === 'lost' ? void res.destroy() : json(201, { data: made, message: 'Task created' });
    }

    if (url.pathname === '/mcp') {
      const bearer = (req.headers.authorization || '').replace(/^Bearer /, '');
      const grant = grants.find((g) => g.alive && g.access.has(bearer) && !g.expired.has(bearer));
      if (!grant) return json(401, { error: 'invalid_token' }, { 'WWW-Authenticate': 'Bearer error="invalid_token"' });
      if (req.method === 'DELETE') {
        mock.log.push('mcp DELETE');
        sessions.delete(String(req.headers['mcp-session-id']));
        res.writeHead(204);
        return res.end();
      }
      if (!/application\/json/.test(req.headers.accept || '') || !/text\/event-stream/.test(req.headers.accept || '')) return json(406, {});
      const rpc = JSON.parse(raw) as { id?: number; method: string; params?: { name?: string; arguments?: { tasks?: Record<string, unknown>[] }; _meta?: Record<string, unknown> } };
      const version = req.headers['mcp-protocol-version'];
      mock.log.push(`mcp ${rpc.method}`);
      const refuse = (code: number, message: string) => json(400, { jsonrpc: '2.0', id: null, error: { code, message } });
      if (mock.protocol === 'session') {
        if (rpc.method === 'initialize') {
          const id = token('session');
          sessions.add(id);
          return json(200, { jsonrpc: '2.0', id: rpc.id, result: { protocolVersion: '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'timebox', version: '1' } } }, { 'Mcp-Session-Id': id });
        }
        if (!sessions.has(String(req.headers['mcp-session-id'])) || version !== '2025-11-25') return refuse(-32000, 'Bad Request: No valid session ID provided');
        if (rpc.method === 'notifications/initialized') { res.writeHead(202); return res.end(); }
      } else if (version !== '2026-07-28' || req.headers['mcp-method'] !== rpc.method || req.headers['mcp-name'] !== rpc.params?.name || rpc.params?._meta?.['io.modelcontextprotocol/protocolVersion'] !== version) {
        return refuse(-32020, 'HeaderMismatch');
      }

      let result: Record<string, unknown>;
      const ok = (data: unknown) => ({ ...(mock.protocol === 'stateless' ? { resultType: 'complete' } : {}), content: [{ type: 'text', text: JSON.stringify(data) }], ...(mock.structured ? { structuredContent: data } : {}), isError: false });
      if (rpc.params?.name === 'get_overview') result = ok({ today: '2026-12-31', user: { id: ME }, projects: PROJECTS, tasks: [{ id: 't-0', content: 'lain' }] });
      else if (rpc.params?.name === 'list_people') result = ok({ people: PEOPLE[(rpc.params.arguments as { project_id: string }).project_id] ?? [] });
      else if (rpc.params?.name === 'add_tasks') {
        const mode = mock.failNext;
        mock.failNext = '';
        const input = rpc.params.arguments?.tasks?.[0] || {};
        if (mode === '500') return json(500, {});
        if (mode === 'tool') result = { content: [{ type: 'text', text: 'project not found, token=abc123' }], isError: true };
        else if (mode === 'entry') result = ok({ tasks: [], failed: [{ index: 0, error: 'project is read-only' }] });
        else {
          const id = `t-${mock.tasks.length + 1}`;
          mock.tasks.push({ id, ...input });
          if (mode === 'lost') return void res.destroy();
          result = ok({ tasks: [{ id, ...input, ...(mock.links ? { url: `${mock.base}/app/task/${id}` } : {}) }], failed: [] });
        }
      } else return json(200, { jsonrpc: '2.0', id: rpc.id, error: { code: -32602, message: 'Unknown tool' } });

      const answer = { jsonrpc: '2.0', id: rpc.id, result };
      if (!mock.sse) return json(200, answer);
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(': keep-alive\r\n\r\nid: 1\r\ndata:\r\n\r\n');
      res.write(`event: message\r\ndata: ${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/progress', params: {} })}\r\n\r\n`);
      const text = `event: message\r\ndata: ${JSON.stringify(answer)}\r\n\r\n`;
      res.write(text.slice(0, 40));
      setTimeout(() => res.write(text.slice(40)), 10); // the stream stays open
      return;
    }
    json(404, {});
  }

  const mock: TimeboxMock = {
    base: '',
    tasks: [],
    log: [],
    secrets: [],
    protocol: 'stateless',
    sse: false,
    structured: true,
    failNext: '',
    links: true,
    keys: new Map(),
    tokenDelayMs: 0,
    tokenDown: false,
    iss: null,
    expireAccess() { for (const g of grants) for (const a of g.access) g.expired.add(a); },
    revokeAll() { for (const g of grants) g.alive = false; },
    forgetClients() { clients.clear(); },
    aliveGrants: () => grants.filter((g) => g.alive).length,
    async approve(authorizeUrl) {
      const html = await (await fetch(authorizeUrl)).text();
      const href = /id="allow" href="([^"]+)"/.exec(html)?.[1];
      if (!href) throw new Error(`authorize refused: ${html}`);
      return href.replaceAll('&amp;', '&');
    },
    close: () => new Promise((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
  mock.base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  mock.iss = mock.base;
  return mock;
}
