import { readFile, writeFile, mkdir, rename } from 'node:fs/promises';
import { randomBytes, createHash, pbkdf2 as pbkdf2cb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { httpError, type ApiScope, type PublicUser } from './types.ts';

interface StoredUser {
  id: string;
  email: string;
  salt: string;
  passwordHash: string;
  iterations?: number;
  createdAt: string;
}

interface StoredSession {
  tokenHash: string;
  userId: string;
  expiresAt: number;
}

interface StoredKey {
  id: string;
  userId: string;
  name: string;
  prefix: string;
  keyHash: string;
  scopes: ApiScope[];
  lastUsedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

interface AuthDb {
  users: StoredUser[];
  sessions: StoredSession[];
  keys: StoredKey[];
}

export interface PublicKey {
  id: string;
  name: string;
  prefix: string;
  scopes: ApiScope[];
  lastUsedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

const pbkdf2 = promisify(pbkdf2cb);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const file = process.env.REPLAY_AUTH_FILE || path.join(root, 'data', 'auth.json');
const SESSION_TTL = 30 * 24 * 60 * 60 * 1000;
const KEY_SCOPES = new Set<ApiScope>(['read', 'write', 'share']);
const ITERATIONS = 100000;
const LEGACY_ITERATIONS = 210000;

let cache: AuthDb | null = null;
async function load(): Promise<AuthDb> {
  if (cache) return cache;
  try {
    cache = JSON.parse(await readFile(file, 'utf8')) as AuthDb;
  } catch {
    cache = { users: [], sessions: [], keys: [] };
  }
  return cache;
}
async function persist(): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(cache, null, 2));
  await rename(tmp, file);
}
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const token = () => randomBytes(32).toString('base64url');
const publicUser = (u: StoredUser): PublicUser => ({ id: u.id, email: u.email });
const publicKey = (k: StoredKey): PublicKey => ({
  id: k.id,
  name: k.name,
  prefix: k.prefix,
  scopes: k.scopes,
  lastUsedAt: k.lastUsedAt,
  revokedAt: k.revokedAt,
  createdAt: k.createdAt,
});
async function hashPassword(password: string, salt: string, iterations = ITERATIONS): Promise<string> {
  return (await pbkdf2(String(password), salt, iterations, 32, 'sha256')).toString('hex');
}

// The local dev backend is single-user: only the first account can sign up.
export async function authStatus() {
  const db = await load();
  return {
    setup: db.users.length === 0,
    registrationMode: 'private' as const,
    allowlistActive: false,
    google: false,
    email: false,
    brand: { name: (process.env.APP_NAME || '').trim() || 'Replay', org: (process.env.APP_ORG || '').trim() || null },
  };
}

export async function register(email: unknown, password: unknown): Promise<PublicUser> {
  const db = await load();
  if (db.users.length) throw httpError(403, 'Pendaftaran sudah ditutup.');
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail) || cleanEmail.length > 200) throw httpError(400, 'Email tidak valid.');
  if (typeof password !== 'string' || password.length < 8 || password.length > 200) throw httpError(400, 'Kata sandi minimal 8 karakter.');
  const salt = randomBytes(16).toString('hex');
  const user: StoredUser = {
    id: token(),
    email: cleanEmail,
    salt,
    passwordHash: await hashPassword(password, salt, ITERATIONS),
    iterations: ITERATIONS,
    createdAt: new Date().toISOString(),
  };
  db.users.push(user);
  await persist();
  return publicUser(user);
}

export async function login(email: unknown, password: unknown): Promise<{ token: string; user: PublicUser }> {
  const db = await load();
  const cleanEmail = String(email || '').trim().toLowerCase();
  const user = db.users.find((u) => u.email === cleanEmail);
  const iters = user ? user.iterations || LEGACY_ITERATIONS : ITERATIONS;
  const hash = await hashPassword(typeof password === 'string' && password ? password : 'x', user ? user.salt : '0'.repeat(32), iters);
  const a = Buffer.from(hash, 'hex');
  const b = Buffer.from(user?.passwordHash || '0'.repeat(64), 'hex');
  if (!user || a.length !== b.length || !timingSafeEqual(a, b)) throw httpError(401, 'Email atau kata sandi salah.');
  if (iters !== ITERATIONS) {
    // Re-hash under 100k iterations so local accounts migrate cleanly to Cloudflare Workers.
    const nextSalt = randomBytes(16).toString('hex');
    user.salt = nextSalt;
    user.passwordHash = await hashPassword(password as string, nextSalt, ITERATIONS);
    user.iterations = ITERATIONS;
  }
  const t = token();
  db.sessions = db.sessions.filter((s) => s.expiresAt > Date.now());
  db.sessions.push({ tokenHash: sha256(t), userId: user.id, expiresAt: Date.now() + SESSION_TTL });
  await persist();
  return { token: t, user: publicUser(user) };
}

export async function sessionUser(t: string | null): Promise<PublicUser | null> {
  if (!t) return null;
  const db = await load();
  const s = db.sessions.find((x) => x.tokenHash === sha256(t) && x.expiresAt > Date.now());
  if (!s) return null;
  const u = db.users.find((x) => x.id === s.userId);
  return u ? publicUser(u) : null;
}

export async function logout(t: string | null): Promise<void> {
  if (!t) return;
  const db = await load();
  const h = sha256(t);
  db.sessions = db.sessions.filter((s) => s.tokenHash !== h);
  await persist();
}

export async function createKey(userId: string, name: unknown, scopes: unknown): Promise<PublicKey & { key: string }> {
  const db = await load();
  if (!db.users.some((u) => u.id === userId)) throw httpError(401, 'Login diperlukan.');
  const cleanName = String(name || '').trim();
  if (!cleanName || cleanName.length > 80) throw httpError(400, 'Nama key wajib diisi (maks 80 karakter).');
  const validScopes = [...new Set(Array.isArray(scopes) ? scopes : [])].filter((s): s is ApiScope => typeof s === 'string' && KEY_SCOPES.has(s as ApiScope));
  if (!validScopes.length) throw httpError(400, 'Pilih minimal satu scope.');
  const key = `rk_${randomBytes(24).toString('base64url')}`;
  const rec: StoredKey = {
    id: token(),
    userId,
    name: cleanName,
    prefix: key.slice(0, 10),
    keyHash: sha256(key),
    scopes: validScopes,
    lastUsedAt: null,
    revokedAt: null,
    createdAt: new Date().toISOString(),
  };
  db.keys.push(rec);
  await persist();
  return { ...publicKey(rec), key };
}

export async function listKeys(userId: string): Promise<PublicKey[]> {
  const db = await load();
  return db.keys.filter((k) => k.userId === userId).map(publicKey);
}

export async function revokeKey(userId: string, keyId: string | null): Promise<void> {
  const db = await load();
  const k = db.keys.find((x) => x.id === keyId && x.userId === userId);
  if (!k) throw httpError(404, 'Key tidak ditemukan.');
  k.revokedAt = new Date().toISOString();
  await persist();
}

export async function verifyKey(t: string): Promise<{ user: PublicUser; scopes: ApiScope[]; keyId: string } | null> {
  if (!t || !t.startsWith('rk_')) return null;
  const db = await load();
  const h = sha256(t);
  const k = db.keys.find((x) => x.keyHash === h && !x.revokedAt);
  if (!k) return null;
  const u = db.users.find((x) => x.id === k.userId);
  if (!u) return null;
  k.lastUsedAt = new Date().toISOString();
  await persist();
  return { user: publicUser(u), scopes: k.scopes, keyId: k.id };
}

export async function changePassword(
  userId: string,
  currentPassword: unknown,
  newPassword: unknown,
  keepToken: string | null = null,
): Promise<void> {
  const db = await load();
  const user = db.users.find((u) => u.id === userId);
  if (!user) throw httpError(401, 'Login diperlukan.');
  if (typeof currentPassword !== 'string' || !currentPassword) throw httpError(400, 'Kata sandi saat ini wajib diisi.');
  if (typeof newPassword !== 'string' || newPassword.length < 8 || newPassword.length > 200) {
    throw httpError(400, 'Kata sandi baru minimal 8 karakter.');
  }
  const currentHash = await hashPassword(currentPassword, user.salt, user.iterations || LEGACY_ITERATIONS);
  const a = Buffer.from(currentHash, 'hex');
  const b = Buffer.from(user.passwordHash, 'hex');
  if (a.length !== b.length || !timingSafeEqual(a, b)) throw httpError(401, 'Kata sandi saat ini salah.');
  const salt = randomBytes(16).toString('hex');
  user.salt = salt;
  user.passwordHash = await hashPassword(newPassword, salt, ITERATIONS);
  user.iterations = ITERATIONS;
  const keepHash = keepToken ? sha256(keepToken) : null;
  db.sessions = db.sessions.filter((s) => s.userId !== userId || (keepHash !== null && s.tokenHash === keepHash));
  await persist();
}
