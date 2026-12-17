import { readFile, writeFile, mkdir, rename } from 'node:fs/promises';
import { randomBytes, createHash, pbkdf2 as pbkdf2cb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const pbkdf2 = promisify(pbkdf2cb);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const file = process.env.REPLAY_AUTH_FILE || path.join(root, 'data', 'auth.json');
const SESSION_TTL = 30 * 24 * 60 * 60 * 1000;
const KEY_SCOPES = new Set(['read', 'write', 'share']);
const ITERATIONS = 210000;

let cache = null;
async function load() {
  if (cache) return cache;
  try { cache = JSON.parse(await readFile(file, 'utf8')); }
  catch { cache = { users: [], sessions: [], keys: [] }; }
  return cache;
}
async function persist() {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(cache, null, 2));
  await rename(tmp, file);
}
const sha256 = (s) => createHash('sha256').update(s).digest('hex');
const token = () => randomBytes(32).toString('base64url');
const err = (status, message) => Object.assign(new Error(message), { status });
const publicUser = (u) => ({ id: u.id, email: u.email });
const publicKey = (k) => ({ id: k.id, name: k.name, prefix: k.prefix, scopes: k.scopes, lastUsedAt: k.lastUsedAt, revokedAt: k.revokedAt, createdAt: k.createdAt });
async function hashPassword(password, salt) {
  return (await pbkdf2(String(password), salt, ITERATIONS, 32, 'sha256')).toString('hex');
}

export async function authStatus() {
  const db = await load();
  return { setup: db.users.length === 0 };
}

export async function register(email, password) {
  const db = await load();
  if (db.users.length) throw err(403, 'Pendaftaran sudah ditutup.');
  email = String(email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200) throw err(400, 'Email tidak valid.');
  if (typeof password !== 'string' || password.length < 8 || password.length > 200) throw err(400, 'Kata sandi minimal 8 karakter.');
  const salt = randomBytes(16).toString('hex');
  const user = { id: token(), email, salt, passwordHash: await hashPassword(password, salt), createdAt: new Date().toISOString() };
  db.users.push(user);
  await persist();
  return publicUser(user);
}

export async function login(email, password) {
  const db = await load();
  email = String(email || '').trim().toLowerCase();
  const user = db.users.find((u) => u.email === email);
  const hash = await hashPassword(password || 'x', user ? user.salt : '0'.repeat(32));
  const a = Buffer.from(hash, 'hex');
  const b = Buffer.from(user?.passwordHash || '0'.repeat(64), 'hex');
  if (!user || a.length !== b.length || !timingSafeEqual(a, b)) throw err(401, 'Email atau kata sandi salah.');
  const t = token();
  db.sessions = db.sessions.filter((s) => s.expiresAt > Date.now());
  db.sessions.push({ tokenHash: sha256(t), userId: user.id, expiresAt: Date.now() + SESSION_TTL });
  await persist();
  return { token: t, user: publicUser(user) };
}

export async function sessionUser(t) {
  if (!t) return null;
  const db = await load();
  const s = db.sessions.find((x) => x.tokenHash === sha256(t) && x.expiresAt > Date.now());
  if (!s) return null;
  const u = db.users.find((x) => x.id === s.userId);
  return u ? publicUser(u) : null;
}

export async function logout(t) {
  if (!t) return;
  const db = await load();
  const h = sha256(t);
  db.sessions = db.sessions.filter((s) => s.tokenHash !== h);
  await persist();
}

export async function createKey(userId, name, scopes) {
  const db = await load();
  if (!db.users.some((u) => u.id === userId)) throw err(401, 'Login diperlukan.');
  name = String(name || '').trim();
  if (!name || name.length > 80) throw err(400, 'Nama key wajib diisi (maks 80 karakter).');
  scopes = [...new Set(Array.isArray(scopes) ? scopes : [])].filter((s) => KEY_SCOPES.has(s));
  if (!scopes.length) throw err(400, 'Pilih minimal satu scope.');
  const key = `rk_${randomBytes(24).toString('base64url')}`;
  const rec = { id: token(), userId, name, prefix: key.slice(0, 10), keyHash: sha256(key), scopes, lastUsedAt: null, revokedAt: null, createdAt: new Date().toISOString() };
  db.keys.push(rec);
  await persist();
  return { ...publicKey(rec), key };
}

export async function listKeys(userId) {
  const db = await load();
  return db.keys.filter((k) => k.userId === userId).map(publicKey);
}

export async function revokeKey(userId, keyId) {
  const db = await load();
  const k = db.keys.find((x) => x.id === keyId && x.userId === userId);
  if (!k) throw err(404, 'Key tidak ditemukan.');
  k.revokedAt = new Date().toISOString();
  await persist();
}

export async function verifyKey(t) {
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
