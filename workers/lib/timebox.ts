import type { D1Database, WorkerEnv } from '../env.d.ts';
import { buildTaskDraft, POINT_MAX, POINT_MIN, TASK_DESCRIPTION_MAX, TASK_TITLE_MAX } from '../../shared/timeboxTask.ts';
import { redactText } from '../../shared/redactText.ts';
import { getCookie, originOk, rateLimited, requireAuth, SESSION_COOKIE } from './auth.ts';
import { brandFromEnv } from './mailer.ts';
import { assertProjectWriteAccess, assertRunReadAccess, readRun, type AccessActor } from './storage.ts';
import { CALL_TIMEOUT_MS, callTool, MAX_RESPONSE_BYTES, readCapped, refuse, rejected, TimeboxError, uncertain, unreachable, USER_AGENT, type ToolResult } from './timeboxMcp.ts';
import { base64UrlEncode, errStatus, httpError, jsonResponse, randomToken, readBodyText, sha256Hex, type PublicUser } from './types.ts';

// Timebox (timebox.id) integration: each user connects their own account (OAuth 2.1 authorization code + PKCE, public
// client) or pastes an API key made in Timebox, and creates tasks from failed recordings. Tokens and keys stay on the
// server, encrypted, and no response contains one.
// Off unless TIMEBOX_TOKEN_KEY and a public URL are configured; the UI then shows nothing of Timebox.

const DEFAULT_BASE = 'https://api.timebox.id';
const SCOPES = 'mcp:read mcp:write';
const CALLBACK_PATH = '/api/replay/timebox/callback';
const STATE_TTL_MS = 10 * 60 * 1000;
const OAUTH_TIMEOUT_MS = 10_000;
const OAUTH_MAX_BYTES = 64 * 1024;
/** Refresh this long before the token runs out. */
const EXPIRY_MARGIN_MS = 60_000;
/** One request refreshes, the others wait. Longer than OAUTH_TIMEOUT_MS, so the lease never ends during a refresh. */
const REFRESH_LEASE_MS = 15_000;
const REFRESH_POLL_MS = 200;
const RETURN_RE = /^(?:\/settings|\/recordings\/[a-f0-9]{16}\/[a-f0-9]{20})$/;
/** `tbx_<env>_<key_id>_<secret>`, see https://api.timebox.id/docs */
const API_KEY_RE = /^tbx_[A-Za-z0-9]{1,20}_[A-Za-z0-9_-]{8,200}$/;
/** client_id of a connection made with an API key: access_token is the key, and there is nothing to refresh or revoke. */
const VIA_KEY = 'api-key';
/** A Timebox id (project or person), or empty for none. */
const PROJECT_ID_RE = /^[A-Za-z0-9_-]{0,100}$/;
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

type TimeboxEnv = Pick<WorkerEnv, 'DB' | 'SHARE_PUBLIC_URL' | 'TIMEBOX_TOKEN_KEY' | 'TIMEBOX_BASE_URL' | 'APP_NAME' | 'APP_ORG'>;

interface Config {
  db: D1Database;
  /** Issuer and origin of the authorization server; the MCP endpoint is `${base}/mcp`. */
  base: string;
  key: Uint8Array<ArrayBuffer>;
  publicUrl: string;
  redirectUri: string;
  appName: string;
}

interface Connection {
  user_id: string;
  client_id: string;
  access_token: string;
  refresh_token: string | null;
  expires_at: number;
  /** Changes with every new token pair; a write that names an old one does nothing. */
  rev: string;
  refresh_until: number;
  created_at: string;
}

// ---- Configuration ----

const fromBase64 = (text: string): Uint8Array<ArrayBuffer> | null => {
  try {
    return Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
};

/** 32 bytes as base64 (`openssl rand -base64 32`) or 64 hex digits; anything else is refused. */
function parseKey(raw: string): Uint8Array<ArrayBuffer> | null {
  if (/^[a-f0-9]{64}$/i.test(raw)) return Uint8Array.from(raw.match(/../g)!, (h) => parseInt(h, 16));
  const bytes = fromBase64(raw);
  return bytes?.length === 32 ? bytes : null;
}

const isLoopback = (host: string) => host === 'localhost' || host === '127.0.0.1' || host === '[::1]';

function originFrom(raw: string): string | null {
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' || (u.protocol === 'http:' && isLoopback(u.hostname)) ? u.origin : null;
  } catch {
    return null;
  }
}

let warned = false;

/** null = the integration is off. */
export function timeboxConfig(env: TimeboxEnv): Config | null {
  const raw = (env.TIMEBOX_TOKEN_KEY || '').trim();
  if (!raw) return null;
  const key = parseKey(raw);
  const base = originFrom((env.TIMEBOX_BASE_URL || '').trim() || DEFAULT_BASE);
  // Only the configured address: the request's Host header must not decide where Timebox sends the code.
  const publicUrl = originFrom((env.SHARE_PUBLIC_URL || '').trim());
  if (!key || !base || !publicUrl) {
    if (!warned) console.error(`[timebox] off: ${!key ? 'TIMEBOX_TOKEN_KEY must be 32 bytes (openssl rand -base64 32)' : !base ? 'TIMEBOX_BASE_URL is not valid' : 'SHARE_PUBLIC_URL must be an https URL'}`);
    warned = true;
    return null;
  }
  return { db: env.DB, base, key, publicUrl, redirectUri: publicUrl + CALLBACK_PATH, appName: brandFromEnv(env).name };
}

// ---- Encryption at rest (AES-256-GCM) ----

const aesKey = (key: Uint8Array<ArrayBuffer>) => crypto.subtle.importKey('raw', key, 'AES-GCM', false, ['encrypt', 'decrypt']);
/** Bound to the owner and the kind of value: a ciphertext copied to another user's row does not decrypt. */
const aad = (owner: string, kind: string) => new TextEncoder().encode(`replay-timebox:v1:${kind}:${owner}`);

export async function seal(key: Uint8Array<ArrayBuffer>, text: string, owner: string, kind: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad(owner, kind) }, await aesKey(key), new TextEncoder().encode(text));
  return `v1.${base64UrlEncode(iv)}.${base64UrlEncode(new Uint8Array(data))}`;
}

/** null when it was sealed with another key, for another owner, or was changed. */
export async function unseal(key: Uint8Array<ArrayBuffer>, sealed: string, owner: string, kind: string): Promise<string | null> {
  const [version, iv, data] = sealed.split('.').map((p, i) => (i ? fromBase64(p) : p)) as [string, Uint8Array<ArrayBuffer> | null, Uint8Array<ArrayBuffer> | null];
  if (version !== 'v1' || !iv || !data) return null;
  try {
    return new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: aad(owner, kind) }, await aesKey(key), data));
  } catch {
    return null;
  }
}

// ---- OAuth ----

const reconnect = () => new TimeboxError('reconnect', 409, 'Sambungan Timebox sudah tidak berlaku. Hubungkan lagi.');

/** POST to an OAuth endpoint. An answer that is not JSON gives an empty body. Throws `unreachable` when there is no answer. */
async function oauthPost(cfg: Config, path: string, body: URLSearchParams | object): Promise<{ status: number; ok: boolean; body: Record<string, unknown> }> {
  const form = body instanceof URLSearchParams;
  try {
    const res = await fetch(cfg.base + path, {
      method: 'POST',
      redirect: 'manual',
      signal: AbortSignal.timeout(OAUTH_TIMEOUT_MS),
      headers: { 'User-Agent': USER_AGENT, 'Content-Type': form ? 'application/x-www-form-urlencoded' : 'application/json', Accept: 'application/json' },
      body: form ? body.toString() : JSON.stringify(body),
    });
    const text = (await readCapped(res, OAUTH_MAX_BYTES)) || '';
    let json: unknown = null;
    try { json = JSON.parse(text); } catch { /* not JSON */ }
    return { status: res.status, ok: res.ok, body: json && typeof json === 'object' ? (json as Record<string, unknown>) : {} };
  } catch {
    throw unreachable();
  }
}

const savedClient = (cfg: Config) =>
  cfg.db.prepare('SELECT client_id FROM timebox_clients WHERE issuer = ? AND redirect_uri = ?').bind(cfg.base, cfg.redirectUri).first<{ client_id: string }>();

const forgetClient = (cfg: Config, clientId: string) =>
  cfg.db.prepare('DELETE FROM timebox_clients WHERE issuer = ? AND redirect_uri = ? AND client_id = ?').bind(cfg.base, cfg.redirectUri, clientId).run();

/** Registers Replay once per server and redirect URI. Of two simultaneous registrations the first saved one wins for both. */
async function registerClient(cfg: Config): Promise<string> {
  const res = await oauthPost(cfg, '/oauth/register', {
    client_name: cfg.appName,
    redirect_uris: [cfg.redirectUri],
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
    scope: SCOPES,
  });
  const id = res.body.client_id;
  if (!res.ok || typeof id !== 'string' || !id || id.length > 500) throw new TimeboxError('unreachable', 502, 'Timebox menolak pendaftaran Replay. Coba lagi nanti.');
  await cfg.db
    .prepare('INSERT INTO timebox_clients (issuer, redirect_uri, client_id, created_at) VALUES (?, ?, ?, ?) ON CONFLICT (issuer, redirect_uri) DO NOTHING')
    .bind(cfg.base, cfg.redirectUri, id, new Date().toISOString())
    .run();
  return (await savedClient(cfg))?.client_id ?? id;
}

function authorizeUrl(cfg: Config, clientId: string, state: string, challenge: string): string {
  return `${cfg.base}/oauth/authorize?${new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: cfg.redirectUri,
    scope: SCOPES,
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    resource: `${cfg.base}/mcp`,
  })}`;
}

const UNKNOWN_CLIENT_RE = /invalid_client|unauthorized_client|unknown[ _]client|client[^.<\n]{0,60}(?:not found|unknown|not registered|unregistered|does not exist|tidak (?:dikenal|ditemukan|terdaftar))/i;

/**
 * An unknown client is reported on Timebox's own page, where Replay cannot see it and the user would be stuck. So a saved
 * client is first tried from here, without cookies and with a throwaway state. Only a clear "unknown client" counts.
 */
async function clientIsUnknown(cfg: Config, clientId: string): Promise<boolean> {
  try {
    const res = await fetch(authorizeUrl(cfg, clientId, randomToken(32), randomToken(32)), {
      redirect: 'manual',
      signal: AbortSignal.timeout(OAUTH_TIMEOUT_MS),
      headers: { 'User-Agent': USER_AGENT, Accept: 'text/html' },
    });
    if (res.status < 400 || res.status >= 500) {
      await res.body?.cancel().catch(() => undefined);
      return false;
    }
    return UNKNOWN_CLIENT_RE.test((await readCapped(res, OAUTH_MAX_BYTES)) || '');
  } catch {
    return false;
  }
}

async function getClient(cfg: Config): Promise<string> {
  const saved = await savedClient(cfg);
  if (!saved) return registerClient(cfg);
  if (!(await clientIsUnknown(cfg, saved.client_id))) return saved.client_id;
  await forgetClient(cfg, saved.client_id);
  return registerClient(cfg);
}

/** Starts a connection: stores a single-use state for this user and session, returns Timebox's consent address. */
async function startConnect(cfg: Config, user: PublicUser, sessionToken: string, returnTo: unknown): Promise<string> {
  const back = typeof returnTo === 'string' && RETURN_RE.test(returnTo) ? returnTo : '/settings';
  const clientId = await getClient(cfg);
  const state = randomToken(32);
  const verifier = randomToken(48);
  const challenge = base64UrlEncode(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
  const hash = await sha256Hex(state);
  const now = Date.now();
  await cfg.db.batch([
    cfg.db.prepare('DELETE FROM timebox_oauth_states WHERE expires_at <= ?').bind(now),
    cfg.db
      .prepare('INSERT INTO timebox_oauth_states (state_hash, user_id, session_hash, verifier, client_id, return_to, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind(hash, user.id, await sha256Hex(sessionToken), await seal(cfg.key, verifier, user.id, 'verifier'), clientId, back, now + STATE_TTL_MS),
  ]);
  return authorizeUrl(cfg, clientId, state, challenge);
}

interface TokenSet {
  access: string;
  refresh: string | null;
  expiresAt: number;
  scope: string | null;
}

/** Token endpoint. Returns the OAuth error code when Timebox refuses. */
async function tokenRequest(cfg: Config, clientId: string, params: Record<string, string>): Promise<TokenSet | { error: string }> {
  const { status, ok, body } = await oauthPost(cfg, '/oauth/token', new URLSearchParams({ ...params, client_id: clientId, resource: `${cfg.base}/mcp` }));
  if (ok && typeof body.access_token === 'string' && body.access_token && body.access_token.length <= 8192 && /^bearer$/i.test(String(body.token_type ?? 'bearer'))) {
    const seconds = Number(body.expires_in);
    return {
      access: body.access_token,
      refresh: typeof body.refresh_token === 'string' && body.refresh_token ? body.refresh_token : null,
      expiresAt: Date.now() + (Number.isFinite(seconds) && seconds > 0 ? seconds : 3600) * 1000,
      scope: typeof body.scope === 'string' ? body.scope : null,
    };
  }
  if (status >= 400 && status < 500 && status !== 429 && typeof body.error === 'string') return { error: body.error };
  throw unreachable();
}

/** Best effort. true = Timebox confirmed. An API key cannot end itself: its owner does that in Timebox. */
async function revokeTokens(cfg: Config, clientId: string, tokens: { access: string | null; refresh: string | null }): Promise<boolean> {
  if (clientId === VIA_KEY) return true;
  const one = async (token: string | null, hint: string) =>
    !token || (await oauthPost(cfg, '/oauth/revoke', new URLSearchParams({ token, token_type_hint: hint, client_id: clientId })).then((r) => r.ok, () => false));
  const done = await Promise.all([one(tokens.refresh, 'refresh_token'), one(tokens.access, 'access_token')]);
  return Boolean(tokens.refresh || tokens.access) && done.every(Boolean);
}

// ---- Connections ----

const loadConnection = (cfg: Config, userId: string) =>
  cfg.db.prepare('SELECT * FROM timebox_connections WHERE user_id = ?').bind(userId).first<Connection>();

async function dropConnection(cfg: Config, conn: Connection): Promise<void> {
  await cfg.db.prepare('DELETE FROM timebox_connections WHERE user_id = ? AND rev = ?').bind(conn.user_id, conn.rev).run();
}

async function openTokens(cfg: Config, conn: Connection): Promise<{ access: string | null; refresh: string | null }> {
  return {
    access: await unseal(cfg.key, conn.access_token, conn.user_id, 'access'),
    refresh: conn.refresh_token ? await unseal(cfg.key, conn.refresh_token, conn.user_id, 'refresh') : null,
  };
}

async function saveConnection(cfg: Config, userId: string, clientId: string, tokens: TokenSet): Promise<void> {
  const previous = await loadConnection(cfg, userId);
  await cfg.db
    .prepare(
      `INSERT INTO timebox_connections (user_id, client_id, access_token, refresh_token, expires_at, rev, refresh_until, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, ?)
       ON CONFLICT (user_id) DO UPDATE SET client_id = excluded.client_id, access_token = excluded.access_token, refresh_token = excluded.refresh_token,
         expires_at = excluded.expires_at, rev = excluded.rev, refresh_until = 0, created_at = excluded.created_at`,
    )
    .bind(
      userId,
      clientId,
      await seal(cfg.key, tokens.access, userId, 'access'),
      tokens.refresh ? await seal(cfg.key, tokens.refresh, userId, 'refresh') : null,
      tokens.expiresAt,
      randomToken(16),
      new Date().toISOString(),
    )
    .run();
  // Reconnected without disconnecting first: the old tokens are no longer stored anywhere, so end them too.
  if (previous) await revokeTokens(cfg, previous.client_id, await openTokens(cfg, previous));
}

/** Deletes the connection first, then tells Timebox. A refresh running at the same moment finds no row and revokes its own result. */
async function removeConnection(cfg: Config, userId: string): Promise<boolean> {
  const conn = await cfg.db.prepare('DELETE FROM timebox_connections WHERE user_id = ? RETURNING *').bind(userId).first<Connection>();
  await cfg.db.prepare('DELETE FROM timebox_oauth_states WHERE user_id = ?').bind(userId).run();
  return conn ? revokeTokens(cfg, conn.client_id, await openTokens(cfg, conn)) : true;
}

/** Before an account is deleted: ends its Timebox access. Never fails the deletion. */
export async function forgetTimeboxUser(env: TimeboxEnv, userId: string): Promise<void> {
  const cfg = timeboxConfig(env);
  if (cfg) await removeConnection(cfg, userId).catch(() => false);
}

/**
 * New token pair for `stale`. Refresh tokens are single use, and using one twice can end the whole connection, so only the
 * request that gets the lease refreshes; the others wait and take the pair it stored.
 */
async function refreshConnection(cfg: Config, stale: Connection): Promise<Connection> {
  const giveUp = Date.now() + REFRESH_LEASE_MS;
  for (;;) {
    const conn = await loadConnection(cfg, stale.user_id);
    if (!conn) throw reconnect();
    if (conn.rev !== stale.rev) return conn;
    const now = Date.now();
    const lease = await cfg.db
      .prepare('UPDATE timebox_connections SET refresh_until = ? WHERE user_id = ? AND rev = ? AND refresh_until <= ?')
      .bind(now + REFRESH_LEASE_MS, conn.user_id, conn.rev, now)
      .run();
    if (lease.meta?.changes === 1) return runRefresh(cfg, conn);
    if (now > giveUp) throw unreachable();
    await new Promise((r) => setTimeout(r, REFRESH_POLL_MS));
  }
}

/** Refresh errors after which only a new consent helps. */
const ENDED = new Set(['invalid_grant', 'invalid_client', 'unauthorized_client']);

async function runRefresh(cfg: Config, conn: Connection): Promise<Connection> {
  const { refresh } = await openTokens(cfg, conn);
  if (!refresh) {
    await dropConnection(cfg, conn);
    throw reconnect();
  }
  const releaseLease = () => cfg.db.prepare('UPDATE timebox_connections SET refresh_until = 0 WHERE user_id = ? AND rev = ?').bind(conn.user_id, conn.rev).run();
  let result: TokenSet | { error: string };
  try {
    result = await tokenRequest(cfg, conn.client_id, { grant_type: 'refresh_token', refresh_token: refresh });
  } catch (e) {
    await releaseLease();
    throw e;
  }
  if ('error' in result) {
    if (result.error === 'invalid_client') await forgetClient(cfg, conn.client_id);
    if (!ENDED.has(result.error)) {
      await releaseLease();
      throw unreachable();
    }
    await dropConnection(cfg, conn);
    throw reconnect();
  }
  const next: Connection = {
    ...conn,
    access_token: await seal(cfg.key, result.access, conn.user_id, 'access'),
    refresh_token: result.refresh ? await seal(cfg.key, result.refresh, conn.user_id, 'refresh') : conn.refresh_token,
    expires_at: result.expiresAt,
    rev: randomToken(16),
    refresh_until: 0,
  };
  const saved = await cfg.db
    .prepare('UPDATE timebox_connections SET access_token = ?, refresh_token = ?, expires_at = ?, rev = ?, refresh_until = 0 WHERE user_id = ? AND rev = ?')
    .bind(next.access_token, next.refresh_token, next.expires_at, next.rev, conn.user_id, conn.rev)
    .run();
  if (saved.meta?.changes !== 1) {
    // Disconnected (or connected anew) while refreshing: this pair belongs to nobody.
    await revokeTokens(cfg, conn.client_id, result);
    throw reconnect();
  }
  return next;
}

// ---- API key (REST) ----

/** The MCP server only takes OAuth tokens, so a key goes to the REST API. Same rules as callTool: a write is never repeated. */
async function callRest(cfg: Config, key: string, path: string, body?: unknown): Promise<unknown> {
  const lost = body ? uncertain : unreachable;
  let res: Response;
  try {
    res = await fetch(cfg.base + path, {
      method: body ? 'POST' : 'GET',
      redirect: 'manual', // never carry the key to another address
      signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
      headers: { 'X-API-Key': key, 'User-Agent': USER_AGENT, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  } catch {
    throw lost();
  }
  let json: unknown = null;
  try { json = JSON.parse((await readCapped(res, MAX_RESPONSE_BYTES)) || ''); } catch { /* cut off or not JSON */ }
  const answer = isObject(json) ? json : {};
  if (res.status === 403 && answer.code === 'api_key_access') {
    throw new TimeboxError('forbidden', 502, `API key Timebox Anda belum punya akses ${body ? 'create' : 'read'}. Ubah aksesnya di Timebox, lalu coba lagi.`);
  }
  refuse(res);
  if (res.status >= 300 && res.status < 500) throw rejected(reasonOf(Object.values(isObject(answer.errors) ? answer.errors : {})[0]) || (typeof answer.message === 'string' ? answer.message : ''));
  if (!res.ok || !answer.data || typeof answer.data !== 'object') throw lost();
  return answer.data;
}

const readOverview = (cfg: Config, key: string) => callRest(cfg, key, '/app/v1/overview');

/** Tries the key before storing it, so a wrong one is reported right away. */
async function connectKey(cfg: Config, userId: string, raw: unknown): Promise<void> {
  const key = typeof raw === 'string' ? raw.trim() : '';
  if (!API_KEY_RE.test(key)) throw httpError(400, 'Ini bukan API key Timebox. Key-nya diawali tbx_.');
  try {
    await readOverview(cfg, key);
  } catch (e) {
    throw e instanceof TimeboxError && e.code === 'unauthorized' ? httpError(400, 'Timebox menolak API key ini. Periksa apakah key-nya lengkap, belum kedaluwarsa, dan belum dicabut.') : e;
  }
  await saveConnection(cfg, userId, VIA_KEY, { access: key, refresh: null, expiresAt: 0, scope: null });
}

/** One Timebox operation, called as an MCP tool with an OAuth token or as a REST request with an API key. */
interface Operation {
  tool: string;
  args: Record<string, unknown>;
  writes?: boolean;
  rest: (key: string) => Promise<unknown>;
}

async function callAsUser(cfg: Config, userId: string, op: Operation): Promise<ToolResult> {
  const conn = await loadConnection(cfg, userId);
  if (!conn) throw new TimeboxError('not_connected', 409, 'Hubungkan akun Timebox Anda dulu.');
  if (conn.client_id !== VIA_KEY) return callWithToken(cfg, conn, op);
  const { access: key } = await openTokens(cfg, conn);
  try {
    if (!key) throw new TimeboxError('unauthorized', 401, 'API key tidak terbaca.'); // TIMEBOX_TOKEN_KEY was changed
    return { data: await op.rest(key), text: '' };
  } catch (e) {
    if (!(e instanceof TimeboxError) || e.code !== 'unauthorized') throw e;
    await dropConnection(cfg, conn);
    throw new TimeboxError('reconnect', 409, 'API key Timebox sudah tidak berlaku. Hubungkan lagi dengan key yang baru.');
  }
}

/** Calls a Timebox tool as the user, refreshing the access token when it has run out or is refused. */
async function callWithToken(cfg: Config, conn: Connection, { tool, args, writes }: Operation): Promise<ToolResult> {
  if (Number(conn.expires_at) - EXPIRY_MARGIN_MS <= Date.now()) conn = await refreshConnection(cfg, conn);
  for (let attempt = 0; ; attempt++) {
    const { access } = await openTokens(cfg, conn);
    try {
      if (!access) throw new TimeboxError('unauthorized', 401, 'Token tidak terbaca.'); // TIMEBOX_TOKEN_KEY was changed
      return await callTool(`${cfg.base}/mcp`, access, tool, args, { writes });
    } catch (e) {
      if (!(e instanceof TimeboxError) || e.code !== 'unauthorized') throw e;
      if (attempt > 0) {
        await dropConnection(cfg, conn);
        throw reconnect();
      }
      conn = await refreshConnection(cfg, conn);
    }
  }
}

// ---- Timebox answers ----

export interface TimeboxProject {
  id: string;
  name: string;
  team: string | null;
  inbox: boolean;
}

const isObject = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const idOf = (v: unknown): string => (typeof v === 'string' || typeof v === 'number' ? String(v) : '');

export function parseProjects(data: unknown): TimeboxProject[] {
  const root = isObject(data) && !Array.isArray(data.projects) && isObject(data.data) ? data.data : data;
  const list = Array.isArray(root) ? root : isObject(root) && Array.isArray(root.projects) ? root.projects : null;
  if (!list) throw new TimeboxError('unreachable', 502, 'Daftar proyek Timebox tidak terbaca.');
  return list
    .filter((p): p is Record<string, unknown> => isObject(p) && Boolean(idOf(p.id)) && typeof p.name === 'string' && p.is_joined !== false && p.is_archived !== true)
    .slice(0, 1000)
    .map((p) => ({
      id: idOf(p.id),
      name: String(p.name).slice(0, 200),
      team: typeof p.workspace_name === 'string' && p.workspace_name ? p.workspace_name.slice(0, 200) : null,
      inbox: p.is_inbox === true,
    }))
    .sort((a, b) => Number(b.inbox) - Number(a.inbox));
}

/** Who may get a task of this project, with their email in lower case. */
export function parsePeople(data: unknown): { id: string; name: string; email: string }[] {
  const list = Array.isArray(data) ? data : isObject(data) && Array.isArray(data.people) ? data.people : null;
  if (!list) throw new TimeboxError('unreachable', 502, 'Daftar orang di Timebox tidak terbaca.');
  return list
    .filter((p): p is Record<string, unknown> => isObject(p) && Boolean(idOf(p.user_id)) && p.email !== '') // no email: the account of a team API key
    .slice(0, 500)
    .map((p) => ({ id: idOf(p.user_id), name: String(p.name || p.email || 'Tanpa nama').slice(0, 200), email: typeof p.email === 'string' ? p.email.trim().toLowerCase() : '' }))
    .sort((a, b) => a.name.localeCompare(b.name, 'id'));
}

/** The user's own id in Timebox, to mark them in the list of people. */
const ownId = (data: unknown): string | null => (isObject(data) && isObject(data.user) && idOf(data.user.id)) || null;

/** A link is only passed on when it points to Timebox itself (any subdomain of the server's domain). */
function timeboxLink(base: string, raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  try {
    const u = new URL(raw);
    const host = new URL(base).hostname;
    const domain = host.replace(/^api\./, '');
    const ours = u.hostname === host || u.hostname === domain || u.hostname.endsWith(`.${domain}`);
    return ours && u.protocol === new URL(base).protocol && !u.username && !u.password ? u.href : null;
  } catch {
    return null;
  }
}

/** Timebox's answers have no link to the task. Its app is at app.<domain>, with tasks at /task/<id>. */
function taskAddress(base: string, id: string): string | null {
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)) return null;
  const u = new URL(`/task/${id}`, base);
  u.hostname = u.hostname.replace(/^api\./, 'app.');
  return u.href;
}

/** First readable text inside an error entry of unknown shape. */
function reasonOf(error: unknown): string {
  if (typeof error === 'string') return error;
  if (Array.isArray(error)) return reasonOf(error[0]);
  if (!isObject(error)) return '';
  return reasonOf(error.message ?? error.error ?? error.reason ?? error.detail) || JSON.stringify(error);
}

/** add_tasks applies each entry on its own: a "successful" call can still say that our only task failed. */
export function parseCreatedTask(result: ToolResult, base: string): { url: string | null } {
  let failure = '';
  const find = (value: unknown, depth: number): Record<string, unknown> | null => {
    if (depth > 4) return null;
    if (Array.isArray(value)) {
      for (const v of value) {
        const hit = find(v, depth + 1);
        if (hit) return hit;
      }
      return null;
    }
    if (!isObject(value)) return null;
    const error = value.error ?? value.failed ?? value.errors;
    if (error && error !== true && (!Array.isArray(error) || error.length)) {
      failure ||= reasonOf(error);
    }
    if (!value.error && (idOf(value.id) || idOf(value.task_id)) && ['content', 'title', 'url', 'link', 'task_id', 'project_id'].some((k) => k in value)) return value;
    for (const [k, v] of Object.entries(value)) {
      if (/^(?:failed|errors?|project|section|user)$/.test(k)) continue;
      const hit = find(v, depth + 1);
      if (hit) return hit;
    }
    return null;
  };
  const task = find(result.data, 0);
  if (!task && failure) throw rejected(failure);
  const fields = task ? [task.url, task.link, task.web_url, task.app_url] : [];
  const inText = result.text.match(/https?:\/\/[^\s"'<>)\]\\]+\/task\/[A-Za-z0-9_-]+/)?.[0];
  return { url: [...fields, inText].map((l) => timeboxLink(base, l)).find(Boolean) ?? (task ? taskAddress(base, idOf(task.id) || idOf(task.task_id)) : null) };
}

// ---- Routes: /api/replay/timebox/* ----

const actorOf = (user: PublicUser): AccessActor => ({ userId: user.id, role: user.role });

async function failedRun(env: WorkerEnv, projectId: unknown, runId: unknown, user: PublicUser) {
  const found = await readRun(env.DB, env.BUCKET, String(projectId || ''), String(runId || ''), actorOf(user));
  if (found.row.status !== 'failed') throw httpError(400, 'Tugas hanya bisa dibuat dari rekaman yang gagal.');
  return found;
}

async function draftFor(env: WorkerEnv, url: URL, user: PublicUser) {
  const projectId = url.searchParams.get('projectId') || '';
  const runId = url.searchParams.get('runId') || '';
  const { record, row } = await failedRun(env, projectId, runId, user);
  const [project, skema] = await Promise.all([
    env.DB.prepare('SELECT name FROM projects WHERE id = ?').bind(projectId).first<{ name: string }>(),
    env.DB.prepare('SELECT bukti FROM scenarios WHERE project_id = ? AND run_id = ?').bind(projectId, runId).first<{ bukti: string | null }>(),
  ]);
  const base = originFrom((env.SHARE_PUBLIC_URL || '').trim()) ?? url.origin;
  return buildTaskDraft({ title: row.title, projectName: project?.name, error: skema?.bukti, events: record.events, link: `${base}/recordings/${projectId}/${runId}` });
}

/** Assignee, due date and estimate: each is optional and left out when empty. */
function taskFields(body: Record<string, unknown>): Record<string, unknown> {
  const { assigneeId: who, dueDate: due, point } = body;
  const fields: Record<string, unknown> = {};
  if (who !== undefined && who !== '') {
    if (typeof who !== 'string' || !PROJECT_ID_RE.test(who)) throw httpError(400, 'Orang yang ditugaskan tidak valid.');
    fields.assignee_id = who;
  }
  if (due !== undefined && due !== '') {
    const day = typeof due === 'string' && /^20\d\d-\d\d-\d\d$/.test(due) ? new Date(`${due}T00:00:00Z`) : null;
    if (!day || Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== due) throw httpError(400, 'Tenggat tidak valid.');
    fields.due_date = due;
  }
  if (point !== undefined && point !== null) {
    const tenths = typeof point === 'number' ? Math.round(point * 10) : NaN;
    if (!(tenths >= POINT_MIN * 10 && tenths <= POINT_MAX * 10) || Math.abs(tenths - (point as number) * 10) > 1e-6) {
      throw httpError(400, 'Poin harus 0,1 sampai 8, dengan kelipatan 0,1.');
    }
    fields.point = tenths / 10;
  }
  return fields;
}

async function createTask(cfg: Config, env: WorkerEnv, user: PublicUser, body: Record<string, unknown>): Promise<{ ok: true; url: string | null }> {
  await failedRun(env, body.projectId, body.runId, user);
  const title = typeof body.title === 'string' ? redactText(body.title).replace(/\s+/g, ' ').trim() : '';
  const description = typeof body.description === 'string' ? redactText(body.description).trim() : '';
  if (!title || title.length > TASK_TITLE_MAX) throw httpError(400, `Judul wajib diisi dan maksimal ${TASK_TITLE_MAX} karakter.`);
  if (description.length > TASK_DESCRIPTION_MAX) throw httpError(400, `Deskripsi maksimal ${TASK_DESCRIPTION_MAX} karakter.`);
  const project = body.timeboxProjectId ?? '';
  if (typeof project !== 'string' || !PROJECT_ID_RE.test(project)) throw httpError(400, 'Proyek Timebox tidak valid.');
  const task = { content: title, ...(description ? { description } : {}), ...(project ? { project_id: project } : {}), ...taskFields(body) };
  const result = await callAsUser(cfg, user.id, { tool: 'add_tasks', args: { tasks: [task] }, writes: true, rest: (key) => callRest(cfg, key, '/app/v1/tasks', task) });
  return { ok: true, ...parseCreatedTask(result, cfg.base) };
}

// ---- Can the assignee open the recording? ----

/**
 * The emails that can open this recording (or can once they accept their invitation), or null when the user is not the
 * folder's owner: only the owner may share it, and nobody else may learn who it is shared with.
 */
async function readerEmails(env: WorkerEnv, projectId: string, runId: string, user: PublicUser): Promise<Set<string> | null> {
  const { access } = await assertRunReadAccess(env.DB, projectId, runId, actorOf(user));
  if (access !== 'owner') return null;
  const { results } = await env.DB
    .prepare(
      `SELECT email FROM users
       WHERE status IN ('active', 'pending') AND (id = ? OR role = 'admin' OR id IN (
         SELECT shared_with_user_id FROM user_shares
         WHERE project_id = ? AND (resource_type = 'folder' OR (resource_type = 'recording' AND run_scope = ?))))`,
    )
    .bind(user.id, projectId, runId)
    .all<{ email: string }>();
  return new Set(results.map((r) => r.email.toLowerCase()));
}

// ---- Default project of a folder ----

/** For its owner (folder menu) and for whoever makes a task from one of its recordings. */
async function folderDefault(env: WorkerEnv, url: URL, user: PublicUser): Promise<string | null> {
  const projectId = url.searchParams.get('projectId');
  if (!projectId) return null;
  const runId = url.searchParams.get('runId');
  if (runId) await failedRun(env, projectId, runId, user);
  else await assertProjectWriteAccess(env.DB, projectId, actorOf(user));
  const row = await env.DB.prepare('SELECT timebox_project_id FROM folder_timebox WHERE project_id = ?').bind(projectId).first<{ timebox_project_id: string }>();
  return row?.timebox_project_id ?? null;
}

/** Owner only. An empty id removes the default. */
async function setFolderDefault(env: WorkerEnv, user: PublicUser, body: Record<string, unknown>): Promise<void> {
  const projectId = String(body.projectId || '');
  await assertProjectWriteAccess(env.DB, projectId, actorOf(user));
  const target = body.timeboxProjectId;
  if (typeof target !== 'string' || !PROJECT_ID_RE.test(target)) throw httpError(400, 'Proyek Timebox tidak valid.');
  await (target
    ? env.DB
        .prepare('INSERT INTO folder_timebox (project_id, timebox_project_id, updated_at) VALUES (?, ?, ?) ON CONFLICT (project_id) DO UPDATE SET timebox_project_id = excluded.timebox_project_id, updated_at = excluded.updated_at')
        .bind(projectId, target, new Date().toISOString())
    : env.DB.prepare('DELETE FROM folder_timebox WHERE project_id = ?').bind(projectId)
  ).run();
}

/** Timebox sends the browser back here. Always answers with a redirect into the app: ?timebox=<result>. */
async function handleCallback(request: Request, url: URL, env: WorkerEnv): Promise<Response> {
  const back = (result: string, to = '/settings') =>
    new Response(null, { status: 302, headers: { Location: `${to}?timebox=${result}`, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' } });
  const cfg = timeboxConfig(env);
  if (!cfg) return back('off');
  const auth = await requireAuth(request, env.DB);
  if ('response' in auth || auth.cred.via !== 'session') return back('state');
  const user = auth.cred.user;
  if (await rateLimited(env.DB, `timebox-callback:${user.id}`, 20)) return back('busy');

  const state = url.searchParams.get('state') || '';
  if (!TOKEN_RE.test(state)) return back('state');
  // Deleting it is what makes it single use. Another user or session matches nothing and cannot use it up either.
  const row = await env.DB
    .prepare('DELETE FROM timebox_oauth_states WHERE state_hash = ? AND user_id = ? AND session_hash = ? RETURNING verifier, client_id, return_to, expires_at')
    .bind(await sha256Hex(state), user.id, await sha256Hex(getCookie(request, SESSION_COOKIE) || ''))
    .first<{ verifier: string; client_id: string; return_to: string; expires_at: number }>();
  if (!row || Number(row.expires_at) <= Date.now()) return back('state');
  // RFC 9207: Timebox always sends iss. Checked before anything else in the answer is used, `error` included.
  if (url.searchParams.get('iss') !== cfg.base) return back('failed', row.return_to);
  if (url.searchParams.get('error')) return back(url.searchParams.get('error') === 'access_denied' ? 'denied' : 'failed', row.return_to);
  const code = url.searchParams.get('code') || '';
  const verifier = await unseal(cfg.key, row.verifier, user.id, 'verifier');
  if (!code || code.length > 4096 || !verifier) return back('failed', row.return_to);
  try {
    const tokens = await tokenRequest(cfg, row.client_id, { grant_type: 'authorization_code', code, redirect_uri: cfg.redirectUri, code_verifier: verifier });
    if ('error' in tokens) {
      if (tokens.error === 'invalid_client') await forgetClient(cfg, row.client_id);
      return back('failed', row.return_to);
    }
    if (tokens.scope && !tokens.scope.split(' ').includes('mcp:write')) {
      await revokeTokens(cfg, row.client_id, tokens);
      return back('scope', row.return_to);
    }
    await saveConnection(cfg, user.id, row.client_id, tokens);
    return back('ok', row.return_to);
  } catch {
    return back('failed', row.return_to);
  }
}

const LIMITS: Record<string, number> = { status: 60, draft: 60, projects: 30, people: 60, connect: 10, key: 10, disconnect: 10, 'folder-project': 30, tasks: 20 };

/** null = not a Timebox route. Signed-in session only: an API key never reaches a user's Timebox account. */
export async function handleTimeboxRoutes(request: Request, url: URL, env: WorkerEnv): Promise<Response | null> {
  if (!url.pathname.startsWith('/api/replay/timebox/')) return null;
  const reply = (data: unknown, status = 200) => jsonResponse(data, status, { 'Cache-Control': 'no-store' });
  const action = url.pathname.slice('/api/replay/timebox/'.length);
  if (action === 'callback' && request.method === 'GET') return handleCallback(request, url, env);
  if (!Object.hasOwn(LIMITS, action)) return reply({ error: 'Endpoint tidak ditemukan.' }, 404);
  const reads = action === 'status' || action === 'draft' || action === 'projects' || action === 'people';
  if (request.method !== (reads ? 'GET' : 'POST')) return reply({ error: 'Metode tidak didukung.' }, 405);
  if (!reads && !originOk(request)) return reply({ error: 'Asal permintaan tidak diizinkan.' }, 403);
  const auth = await requireAuth(request, env.DB);
  if ('response' in auth) return auth.response;
  if (auth.cred.via !== 'session') return reply({ error: 'API key tidak dapat memakai sambungan Timebox.' }, 403);
  const user = auth.cred.user;
  if (await rateLimited(env.DB, `timebox-${action}:${user.id}`, LIMITS[action])) return reply({ error: 'Terlalu banyak percobaan. Coba lagi nanti.', code: 'busy' }, 429);

  let body: Record<string, unknown> = {};
  if (!reads) {
    if (!request.headers.get('content-type')?.startsWith('application/json')) return reply({ error: 'Format permintaan tidak didukung.' }, 415);
    const raw = await readBodyText(request, 64 * 1024);
    if (raw === null) return reply({ error: 'Permintaan terlalu besar.' }, 413);
    try {
      const parsed: unknown = JSON.parse(raw || '{}');
      if (!isObject(parsed)) throw new SyntaxError();
      body = parsed;
    } catch {
      return reply({ error: 'Permintaan tidak valid.' }, 400);
    }
  }

  try {
    const cfg = timeboxConfig(env);
    if (action === 'status') {
      const conn = cfg ? await loadConnection(cfg, user.id) : null;
      return reply({ enabled: Boolean(cfg), connected: Boolean(conn), since: conn?.created_at ?? null, viaKey: conn?.client_id === VIA_KEY });
    }
    if (!cfg) return reply({ error: 'Sambungan ke Timebox belum diaktifkan di server ini.', code: 'off' }, 404);
    if (action === 'draft') return reply(await draftFor(env, url, user));
    if (action === 'connect') {
      // The answer comes back to the public address; the session cookie only exists there when Replay was opened there.
      if (url.host !== new URL(cfg.publicUrl).host) return reply({ error: `Buka Replay lewat ${cfg.publicUrl} untuk menghubungkan Timebox.` }, 400);
      return reply({ url: await startConnect(cfg, user, getCookie(request, SESSION_COOKIE) || '', body.returnTo) });
    }
    if (action === 'key') {
      await connectKey(cfg, user.id, body.key);
      return reply({ ok: true });
    }
    if (action === 'disconnect') return reply({ ok: true, revoked: await removeConnection(cfg, user.id) });
    if (action === 'folder-project') {
      await setFolderDefault(env, user, body);
      return reply({ ok: true });
    }
    if (action === 'projects') {
      const folderProject = await folderDefault(env, url, user);
      const { data } = await callAsUser(cfg, user.id, { tool: 'get_overview', args: {}, rest: (key) => readOverview(cfg, key) });
      return reply({ folderProject, me: ownId(data), projects: parseProjects(data) });
    }
    if (action === 'people') {
      const project = url.searchParams.get('project') || '';
      if (!project || !PROJECT_ID_RE.test(project)) return reply({ error: 'Proyek Timebox tidak valid.' }, 400);
      const readers = await readerEmails(env, url.searchParams.get('projectId') || '', url.searchParams.get('runId') || '', user);
      const { data } = await callAsUser(cfg, user.id, { tool: 'list_people', args: { project_id: project }, rest: (key) => callRest(cfg, key, `/app/v1/projects/${project}/people`) });
      // An email is only sent for someone the owner can still share the recording with.
      const people = parsePeople(data).map(({ email, ...person }) => (readers && email && !readers.has(email) ? { ...person, shareWith: email } : person));
      return reply({ owner: Boolean(readers), people });
    }
    return reply(await createTask(cfg, env, user, body));
  } catch (e) {
    if (e instanceof TimeboxError) return reply({ error: e.message, code: e.code }, e.status);
    const status = errStatus(e);
    if (status) return reply({ error: (e as Error).message }, status);
    console.error(`[timebox] ${action} failed: ${e instanceof Error ? e.name : 'unknown error'}`); // no message: it could quote a request
    return reply({ error: 'Permintaan tidak dapat diselesaikan.' }, 500);
  }
}
