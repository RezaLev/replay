import type { D1Database } from '../env.d.ts';
import {
  bytesToHex,
  errStatus,
  httpError,
  jsonResponse,
  randomHex,
  randomToken,
  readBodyText,
  sha256Hex,
  timingSafeEqualHex,
  type ApiScope,
  type AuthCredential,
  type PublicUser,
} from './types.ts';

export interface PublicKey {
  id: string;
  name: string;
  prefix: string;
  scopes: ApiScope[];
  lastUsedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

interface UserRow {
  id: string;
  email: string;
  salt: string;
  password_hash: string;
  iterations: number;
  created_at: string;
}

interface KeyRow {
  id: string;
  user_id: string;
  name: string;
  prefix: string;
  key_hash: string;
  scopes: string;
  last_used_at: string | null;
  revoked_at: string | null;
  created_at: string;
  email?: string;
}

const SESSION_COOKIE = 'replay_session';
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const KEY_SCOPES = new Set<ApiScope>(['read', 'write', 'share']);
const PBKDF2_ITERATIONS = 100000;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const loginHits = new Map<string, { count: number; reset: number }>();
function loginLimited(ip: string): boolean {
  const now = Date.now();
  let hit = loginHits.get(ip);
  if (!hit || now > hit.reset) {
    hit = { count: 0, reset: now + 60000 };
    loginHits.set(ip, hit);
  }
  hit.count++;
  if (loginHits.size > 5000) loginHits.clear();
  return hit.count > 10;
}

async function hashPassword(password: string, salt: string, iterations = PBKDF2_ITERATIONS): Promise<string> {
  if (iterations > PBKDF2_ITERATIONS) {
    throw httpError(500, 'Hash kata sandi lama (>100k iterasi) tidak kompatibel dengan Worker. Reset kata sandi via migrasi.');
  }
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(String(password)),
    'PBKDF2',
    false,
    ['deriveBits'],
  );
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: new TextEncoder().encode(salt), iterations },
    keyMaterial,
    256,
  );
  return bytesToHex(new Uint8Array(bits));
}

function getCookie(request: Request, name: string): string | null {
  const raw = request.headers.get('cookie') || '';
  for (const part of raw.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) {
      try {
        return decodeURIComponent(v.join('='));
      } catch {
        return v.join('=');
      }
    }
  }
  return null;
}

function buildSessionCookie(request: Request, token: string, maxAge: number): string {
  const isHttps = new URL(request.url).protocol === 'https:' || request.headers.get('x-forwarded-proto') === 'https';
  return `${SESSION_COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${isHttps ? '; Secure' : ''}`;
}

export function originOk(request: Request): boolean {
  const origin = request.headers.get('origin');
  if (!origin) return true;
  const reqOrigin = new URL(request.url).origin;
  return origin === reqOrigin;
}

function parseScopes(raw: string): ApiScope[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((s): s is ApiScope => typeof s === 'string' && KEY_SCOPES.has(s as ApiScope));
  } catch {
    return [];
  }
}

function mapPublicKey(row: KeyRow): PublicKey {
  return {
    id: row.id,
    name: row.name,
    prefix: row.prefix,
    scopes: parseScopes(row.scopes),
    lastUsedAt: row.last_used_at,
    revokedAt: row.revoked_at,
    createdAt: row.created_at,
  };
}

export async function authStatus(db: D1Database): Promise<{ setup: boolean }> {
  const row = await db.prepare('SELECT COUNT(*) AS count FROM users').first<{ count: number }>();
  return { setup: Number(row?.count || 0) === 0 };
}

export async function registerUser(db: D1Database, email: unknown, password: unknown): Promise<PublicUser> {
  const existing = await db.prepare('SELECT COUNT(*) AS count FROM users').first<{ count: number }>();
  if (Number(existing?.count || 0) > 0) throw httpError(403, 'Pendaftaran sudah ditutup.');
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!EMAIL_RE.test(cleanEmail) || cleanEmail.length > 200) throw httpError(400, 'Email tidak valid.');
  if (typeof password !== 'string' || password.length < 8 || password.length > 200) {
    throw httpError(400, 'Kata sandi minimal 8 karakter.');
  }
  const id = randomToken(32);
  const salt = randomHex(16);
  const passwordHash = await hashPassword(password, salt, PBKDF2_ITERATIONS);
  const createdAt = new Date().toISOString();
  await db
    .prepare('INSERT INTO users (id, email, salt, password_hash, iterations, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(id, cleanEmail, salt, passwordHash, PBKDF2_ITERATIONS, createdAt)
    .run();
  return { id, email: cleanEmail };
}

export async function loginUser(db: D1Database, email: unknown, password: unknown): Promise<{ token: string; user: PublicUser }> {
  const cleanEmail = String(email || '').trim().toLowerCase();
  const user = await db
    .prepare('SELECT id, email, salt, password_hash, iterations, created_at FROM users WHERE email = ?')
    .bind(cleanEmail)
    .first<UserRow>();
  const iters = user ? Number(user.iterations || PBKDF2_ITERATIONS) : PBKDF2_ITERATIONS;
  const candidate = await hashPassword(typeof password === 'string' && password ? password : 'x', user ? user.salt : '0'.repeat(32), iters);
  if (!user || !timingSafeEqualHex(candidate, user.password_hash)) {
    throw httpError(401, 'Email atau kata sandi salah.');
  }
  const sessionToken = randomToken(32);
  const now = Date.now();
  await db.batch([
    db.prepare('DELETE FROM sessions WHERE expires_at <= ?').bind(now),
    db
      .prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)')
      .bind(await sha256Hex(sessionToken), user.id, now + SESSION_TTL_MS),
  ]);
  return { token: sessionToken, user: { id: user.id, email: user.email } };
}

export async function sessionUser(db: D1Database, sessionToken: string | null): Promise<PublicUser | null> {
  if (!sessionToken) return null;
  const hash = await sha256Hex(sessionToken);
  const row = await db
    .prepare(
      'SELECT u.id, u.email FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?',
    )
    .bind(hash, Date.now())
    .first<PublicUser>();
  return row ? { id: row.id, email: row.email } : null;
}

export async function logoutSession(db: D1Database, sessionToken: string | null): Promise<void> {
  if (!sessionToken) return;
  await db.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await sha256Hex(sessionToken)).run();
}

export async function createApiKey(db: D1Database, userId: string, name: unknown, scopes: unknown): Promise<PublicKey & { key: string }> {
  const user = await db.prepare('SELECT id FROM users WHERE id = ?').bind(userId).first<{ id: string }>();
  if (!user) throw httpError(401, 'Login diperlukan.');
  const cleanName = String(name || '').trim();
  if (!cleanName || cleanName.length > 80) throw httpError(400, 'Nama key wajib diisi (maks 80 karakter).');
  const validScopes = [...new Set(Array.isArray(scopes) ? scopes : [])].filter(
    (s): s is ApiScope => typeof s === 'string' && KEY_SCOPES.has(s as ApiScope),
  );
  if (!validScopes.length) throw httpError(400, 'Pilih minimal satu scope.');
  const key = `rk_${randomToken(24)}`;
  const id = randomToken(32);
  const prefix = key.slice(0, 10);
  const keyHash = await sha256Hex(key);
  const createdAt = new Date().toISOString();
  await db
    .prepare(
      'INSERT INTO api_keys (id, user_id, name, prefix, key_hash, scopes, last_used_at, revoked_at, created_at) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, ?)',
    )
    .bind(id, userId, cleanName, prefix, keyHash, JSON.stringify(validScopes), createdAt)
    .run();
  return {
    id,
    name: cleanName,
    prefix,
    scopes: validScopes,
    lastUsedAt: null,
    revokedAt: null,
    createdAt,
    key,
  };
}

export async function listApiKeys(db: D1Database, userId: string): Promise<PublicKey[]> {
  const { results } = await db
    .prepare('SELECT id, user_id, name, prefix, key_hash, scopes, last_used_at, revoked_at, created_at FROM api_keys WHERE user_id = ?')
    .bind(userId)
    .all<KeyRow>();
  return results.map(mapPublicKey);
}

export async function revokeApiKey(db: D1Database, userId: string, keyId: string | null): Promise<void> {
  if (!keyId) throw httpError(404, 'Key tidak ditemukan.');
  const existing = await db
    .prepare('SELECT id FROM api_keys WHERE id = ? AND user_id = ?')
    .bind(keyId, userId)
    .first<{ id: string }>();
  if (!existing) throw httpError(404, 'Key tidak ditemukan.');
  await db.prepare('UPDATE api_keys SET revoked_at = ? WHERE id = ? AND user_id = ?').bind(new Date().toISOString(), keyId, userId).run();
}

export async function verifyApiKey(db: D1Database, token: string): Promise<{ user: PublicUser; scopes: ApiScope[]; keyId: string } | null> {
  if (!token || !token.startsWith('rk_')) return null;
  const hash = await sha256Hex(token);
  const row = await db
    .prepare(
      `SELECT k.id, k.user_id, k.scopes, u.email
       FROM api_keys k
       JOIN users u ON u.id = k.user_id
       WHERE k.key_hash = ? AND k.revoked_at IS NULL`,
    )
    .bind(hash)
    .first<{ id: string; user_id: string; scopes: string; email: string }>();
  if (!row) return null;
  await db.prepare('UPDATE api_keys SET last_used_at = ? WHERE id = ?').bind(new Date().toISOString(), row.id).run();
  return {
    user: { id: row.user_id, email: row.email },
    scopes: parseScopes(row.scopes),
    keyId: row.id,
  };
}

export async function changeUserPassword(
  db: D1Database,
  userId: string,
  currentPassword: unknown,
  newPassword: unknown,
  keepToken: string | null = null,
): Promise<void> {
  const user = await db
    .prepare('SELECT id, email, salt, password_hash, iterations, created_at FROM users WHERE id = ?')
    .bind(userId)
    .first<UserRow>();
  if (!user) throw httpError(401, 'Login diperlukan.');
  if (typeof currentPassword !== 'string' || !currentPassword) throw httpError(400, 'Kata sandi saat ini wajib diisi.');
  if (typeof newPassword !== 'string' || newPassword.length < 8 || newPassword.length > 200) {
    throw httpError(400, 'Kata sandi baru minimal 8 karakter.');
  }
  const currentHash = await hashPassword(currentPassword, user.salt, Number(user.iterations || PBKDF2_ITERATIONS));
  if (!timingSafeEqualHex(currentHash, user.password_hash)) throw httpError(401, 'Kata sandi saat ini salah.');
  const salt = randomHex(16);
  const passwordHash = await hashPassword(newPassword, salt, PBKDF2_ITERATIONS);
  const keepHash = keepToken ? await sha256Hex(keepToken) : null;
  const stmts = [
    db
      .prepare('UPDATE users SET salt = ?, password_hash = ?, iterations = ? WHERE id = ?')
      .bind(salt, passwordHash, PBKDF2_ITERATIONS, userId),
  ];
  if (keepHash) {
    stmts.push(db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').bind(userId, keepHash));
  } else {
    stmts.push(db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(userId));
  }
  await db.batch(stmts);
}

export async function requireAuth(
  request: Request,
  db: D1Database,
  scope?: ApiScope,
): Promise<{ cred: AuthCredential } | { response: Response }> {
  const bearer = request.headers.get('authorization');
  if (bearer && bearer.startsWith('Bearer ')) {
    const cred = await verifyApiKey(db, bearer.slice(7));
    if (!cred) return { response: jsonResponse({ error: 'API key tidak valid atau sudah dicabut.' }, 401) };
    if (scope && !cred.scopes.includes(scope)) {
      return { response: jsonResponse({ error: 'API key tidak memiliki scope yang diperlukan.' }, 403) };
    }
    return { cred: { ...cred, via: 'key' } };
  }
  const user = await sessionUser(db, getCookie(request, SESSION_COOKIE));
  if (!user) return { response: jsonResponse({ error: 'Login diperlukan.' }, 401) };
  return { cred: { user, scopes: ['read', 'write', 'share'], via: 'session' } };
}

export async function handleAuthRoutes(request: Request, url: URL, db: D1Database): Promise<Response | null> {
  const p = url.pathname;
  if (p === '/api/auth/status' && request.method === 'GET') {
    return jsonResponse(await authStatus(db));
  }
  if (p === '/api/auth/me' && request.method === 'GET') {
    const user = await sessionUser(db, getCookie(request, SESSION_COOKIE));
    return user ? jsonResponse({ user }) : jsonResponse({ error: 'Belum masuk.' }, 401);
  }
  if (p === '/api/auth/register' && request.method === 'POST') {
    if (!originOk(request)) return jsonResponse({ error: 'Asal permintaan tidak diizinkan.' }, 403);
    const raw = await readBodyText(request, 16384);
    if (raw === null) return jsonResponse({ error: 'Permintaan terlalu besar.' }, 413);
    let body: { email?: unknown; password?: unknown };
    try {
      body = JSON.parse(raw || '{}') as { email?: unknown; password?: unknown };
    } catch {
      return jsonResponse({ error: 'Permintaan tidak valid.' }, 400);
    }
    try {
      return jsonResponse({ ok: true, user: await registerUser(db, body.email, body.password) });
    } catch (e) {
      return jsonResponse({ error: e instanceof Error ? e.message : 'Gagal mendaftar.' }, errStatus(e) || 400);
    }
  }
  if (p === '/api/auth/login' && request.method === 'POST') {
    if (!originOk(request)) return jsonResponse({ error: 'Asal permintaan tidak diizinkan.' }, 403);
    const ip = request.headers.get('cf-connecting-ip') || request.headers.get('x-forwarded-for') || 'unknown';
    if (loginLimited(ip)) return jsonResponse({ error: 'Terlalu banyak percobaan. Coba lagi nanti.' }, 429);
    const raw = await readBodyText(request, 16384);
    if (raw === null) return jsonResponse({ error: 'Permintaan terlalu besar.' }, 413);
    let body: { email?: unknown; password?: unknown };
    try {
      body = JSON.parse(raw || '{}') as { email?: unknown; password?: unknown };
    } catch {
      return jsonResponse({ error: 'Permintaan tidak valid.' }, 400);
    }
    try {
      const r = await loginUser(db, body.email, body.password);
      return jsonResponse({ user: r.user }, 200, { 'Set-Cookie': buildSessionCookie(request, r.token, 2592000) });
    } catch (e) {
      return jsonResponse({ error: e instanceof Error ? e.message : 'Login gagal.' }, errStatus(e) || 401);
    }
  }
  if (p === '/api/auth/logout' && request.method === 'POST') {
    if (!originOk(request)) return jsonResponse({ error: 'Asal permintaan tidak diizinkan.' }, 403);
    await logoutSession(db, getCookie(request, SESSION_COOKIE));
    return jsonResponse({ ok: true }, 200, { 'Set-Cookie': buildSessionCookie(request, '', 0) });
  }
  if (p === '/api/auth/keys') {
    const authResult = await requireAuth(request, db);
    if ('response' in authResult) return authResult.response;
    const { cred } = authResult;
    if (cred.via !== 'session') return jsonResponse({ error: 'API key tidak dapat mengelola key lain.' }, 403);
    if (request.method === 'GET') {
      return jsonResponse(await listApiKeys(db, cred.user.id));
    }
    if (request.method === 'POST') {
      if (!request.headers.get('content-type')?.startsWith('application/json')) {
        return jsonResponse({ error: 'Format permintaan tidak didukung.' }, 415);
      }
      const raw = await readBodyText(request, 16384);
      if (raw === null) return jsonResponse({ error: 'Permintaan terlalu besar.' }, 413);
      let body: { name?: unknown; scopes?: unknown };
      try {
        body = JSON.parse(raw || '{}') as { name?: unknown; scopes?: unknown };
      } catch {
        return jsonResponse({ error: 'Permintaan tidak valid.' }, 400);
      }
      try {
        return jsonResponse(await createApiKey(db, cred.user.id, body.name, body.scopes));
      } catch (e) {
        return jsonResponse({ error: e instanceof Error ? e.message : 'Gagal membuat key.' }, errStatus(e) || 400);
      }
    }
    if (request.method === 'DELETE') {
      const id = url.searchParams.get('id');
      try {
        await revokeApiKey(db, cred.user.id, id);
        return jsonResponse({ ok: true });
      } catch (e) {
        return jsonResponse({ error: e instanceof Error ? e.message : 'Gagal mencabut key.' }, errStatus(e) || 400);
      }
    }
    return jsonResponse({ error: 'Metode tidak didukung.' }, 405);
  }
  if (p === '/api/auth/password' && request.method === 'POST') {
    if (!originOk(request)) return jsonResponse({ error: 'Asal permintaan tidak diizinkan.' }, 403);
    const authResult = await requireAuth(request, db);
    if ('response' in authResult) return authResult.response;
    const { cred } = authResult;
    if (cred.via !== 'session') return jsonResponse({ error: 'API key tidak dapat mengubah kata sandi.' }, 403);
    if (!request.headers.get('content-type')?.startsWith('application/json')) {
      return jsonResponse({ error: 'Format permintaan tidak didukung.' }, 415);
    }
    const raw = await readBodyText(request, 16384);
    if (raw === null) return jsonResponse({ error: 'Permintaan terlalu besar.' }, 413);
    let body: { currentPassword?: unknown; newPassword?: unknown };
    try {
      body = JSON.parse(raw || '{}') as { currentPassword?: unknown; newPassword?: unknown };
    } catch {
      return jsonResponse({ error: 'Permintaan tidak valid.' }, 400);
    }
    try {
      await changeUserPassword(db, cred.user.id, body.currentPassword, body.newPassword, getCookie(request, SESSION_COOKIE));
      return jsonResponse({ ok: true });
    } catch (e) {
      return jsonResponse({ error: e instanceof Error ? e.message : 'Gagal mengubah kata sandi.' }, errStatus(e) || 400);
    }
  }
  return null;
}
