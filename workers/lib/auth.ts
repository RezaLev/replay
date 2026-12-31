import type { D1Database, EmailSender, WorkerEnv } from '../env.d.ts';
import { brandFromEnv } from './mailer.ts';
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
  type RegistrationMode,
  type UserRole,
  type UserStatus,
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

export interface UserRow {
  id: string;
  email: string;
  salt: string;
  password_hash: string;
  iterations: number;
  role: string;
  status: string;
  email_verified_at: string | null;
  blocked_at: string | null;
  blocked_reason: string | null;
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

export const SESSION_COOKIE = 'replay_session';
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const ACTIVATION_TTL_MS = 24 * 60 * 60 * 1000;
const RESET_TTL_MS = 60 * 60 * 1000;
const KEY_SCOPES = new Set<ApiScope>(['read', 'write', 'share']);
export const PBKDF2_ITERATIONS = 100000;
export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const OAUTH_STATE_COOKIE = 'replay_oauth_state';

export type AuthMailEnv = Pick<WorkerEnv, 'DB' | 'MAILER' | 'SHARE_PUBLIC_URL' | 'APP_NAME' | 'APP_ORG'>;

const rateHits = new Map<string, { count: number; reset: number }>();
function rateLimitedInMemory(bucketKey: string, maxPerMinute: number, windowMs = 60000): boolean {
  const now = Date.now();
  let hit = rateHits.get(bucketKey);
  if (!hit || now > hit.reset) {
    hit = { count: 0, reset: now + windowMs };
    rateHits.set(bucketKey, hit);
  }
  hit.count++;
  if (rateHits.size > 5000) rateHits.clear();
  return hit.count > maxPerMinute;
}

// Counted in the database so the limit holds when several server instances share the load
// (an in-memory counter per instance multiplies the limit). One atomic upsert per attempt.
// If the database is unavailable, fall back to the per-instance counter rather than locking everyone out.
// `maxPerMinute` is the limit per `windowMs` (a minute unless given).
export async function rateLimited(db: D1Database, bucketKey: string, maxPerMinute = 10, windowMs = 60000): Promise<boolean> {
  const now = Date.now();
  try {
    const row = await db
      .prepare(
        `INSERT INTO auth_rate_limits (key, count, reset_at) VALUES (?, 1, ?)
         ON CONFLICT (key) DO UPDATE SET
           count = CASE WHEN auth_rate_limits.reset_at <= ? THEN 1 ELSE auth_rate_limits.count + 1 END,
           reset_at = CASE WHEN auth_rate_limits.reset_at <= ? THEN excluded.reset_at ELSE auth_rate_limits.reset_at END
         RETURNING count`,
      )
      .bind(bucketKey, now + windowMs, now, now)
      .first<{ count: number }>();
    if (Math.random() < 0.01) await db.prepare('DELETE FROM auth_rate_limits WHERE reset_at < ?').bind(now - 3600000).run();
    rateLimitHealth.store = 'db';
    return Number(row?.count ?? 0) > maxPerMinute;
  } catch (err) {
    rateLimitHealth.store = 'memory';
    rateLimitHealth.lastError = err instanceof Error ? err.message.slice(0, 300) : String(err);
    rateLimitHealth.lastErrorAt = new Date().toISOString();
    if (now - lastRateLimitLog > 60000) {
      lastRateLimitLog = now;
      console.error(`[rate-limit] database counter unavailable, using in-memory fallback: ${rateLimitHealth.lastError}`);
    }
    return rateLimitedInMemory(bucketKey, maxPerMinute, windowMs);
  }
}

// Last outcome of the shared counter, exposed to admins via /api/admin/diagnostics.
export const rateLimitHealth: { store: 'db' | 'memory' | 'unused'; lastError: string | null; lastErrorAt: string | null } = {
  store: 'unused',
  lastError: null,
  lastErrorAt: null,
};
let lastRateLimitLog = 0;

export function clientIp(request: Request): string {
  return request.headers.get('cf-connecting-ip') || request.headers.get('x-forwarded-for') || 'unknown';
}

export function normalizeRole(raw: unknown): UserRole {
  return raw === 'admin' ? 'admin' : 'user';
}

export function normalizeStatus(raw: unknown): UserStatus {
  if (raw === 'pending') return 'pending';
  if (raw === 'blocked') return 'blocked';
  return 'active';
}

export function cleanEmailInput(email: unknown): string {
  const clean = String(email || '').trim().toLowerCase();
  if (!EMAIL_RE.test(clean) || clean.length > 200) throw httpError(400, 'Email tidak valid.');
  return clean;
}

export function validatePasswordInput(password: unknown, label = 'Kata sandi'): string {
  if (typeof password !== 'string' || password.length < 8 || password.length > 200) {
    throw httpError(400, `${label} minimal 8 karakter dan maksimal 200 karakter.`);
  }
  return password;
}

export function normalizeAllowlistPattern(raw: unknown): string {
  let clean = String(raw || '').trim().toLowerCase();
  if (!clean || clean.length > 200 || /\s/.test(clean)) {
    throw httpError(400, 'Pola email tidak valid. Gunakan email lengkap (mis. nama@domain.com) atau domain (@domain.com).');
  }
  if (clean.startsWith('*@')) clean = clean.slice(1);
  if (!clean.includes('@')) clean = `@${clean}`;
  if (clean.startsWith('@')) {
    const domain = clean.slice(1);
    if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(domain)) {
      throw httpError(400, 'Format domain allowlist tidak valid (contoh: @example.com).');
    }
    return `@${domain}`;
  }
  if (!EMAIL_RE.test(clean)) {
    throw httpError(400, 'Format email allowlist tidak valid.');
  }
  return clean;
}

export function emailMatchesPattern(email: string, pattern: string): boolean {
  const e = email.trim().toLowerCase();
  const p = pattern.trim().toLowerCase();
  if (!p) return false;
  if (p.startsWith('@')) return e.endsWith(p);
  return e === p;
}

export async function hashPassword(password: string, salt: string, iterations = PBKDF2_ITERATIONS): Promise<string> {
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

export function getCookie(request: Request, name: string): string | null {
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

function toPublicUser(row: { id: string; email: string; role?: unknown; status?: unknown }): PublicUser {
  return {
    id: row.id,
    email: row.email,
    role: normalizeRole(row.role),
    status: normalizeStatus(row.status),
  };
}

export function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function resolvePublicBaseUrl(request: Request, env: Pick<WorkerEnv, 'SHARE_PUBLIC_URL'>): string {
  const configured = (env.SHARE_PUBLIC_URL || '').trim().replace(/\/+$/, '');
  if (/^https?:\/\/.+/.test(configured)) return configured;
  return new URL(request.url).origin.replace(/\/+$/, '');
}

async function issueAuthToken(
  db: D1Database,
  userId: string,
  purpose: 'activate' | 'reset_password' | 'invite',
  ttlMs: number,
): Promise<string> {
  const token = randomToken(32);
  const hash = await sha256Hex(token);
  const now = Date.now();
  await db.batch([
    db.prepare('DELETE FROM auth_tokens WHERE user_id = ? AND purpose = ?').bind(userId, purpose),
    db
      .prepare('INSERT INTO auth_tokens (token_hash, user_id, purpose, expires_at, used_at, created_at) VALUES (?, ?, ?, ?, NULL, ?)')
      .bind(hash, userId, purpose, now + ttlMs, new Date(now).toISOString()),
  ]);
  return token;
}

function authEmailHtml(opts: { title: string; email: string; body: string; button: string; link: string; foot: string }): string {
  const safeLink = escapeHtml(opts.link);
  return `<div style="font-family:system-ui,-apple-system,sans-serif;max-width:520px;line-height:1.5;color:#1b1f3a">
      <h2 style="margin:0 0 12px">${escapeHtml(opts.title)}</h2>
      <p>Halo <strong>${escapeHtml(opts.email)}</strong>,</p>
      <p>${escapeHtml(opts.body)}</p>
      <p style="margin:20px 0"><a href="${safeLink}" style="display:inline-block;padding:10px 18px;border-radius:8px;background:#4f46e5;color:#fff;text-decoration:none;font-weight:600">${escapeHtml(opts.button)}</a></p>
      <p style="font-size:13px;color:#64748b">Atau salin tautan: <br><a href="${safeLink}">${safeLink}</a></p>
      <p style="font-size:12px;color:#94a3b8">${escapeHtml(opts.foot)}</p>
    </div>`;
}

function requireMailer(env: AuthMailEnv): EmailSender {
  if (!env.MAILER) throw httpError(503, 'Layanan email belum dikonfigurasi oleh administrator.');
  return env.MAILER;
}

export async function sendActivationEmail(env: AuthMailEnv, request: Request, userId: string, email: string): Promise<void> {
  const mailer = requireMailer(env);
  const app = brandFromEnv(env).name;
  const token = await issueAuthToken(env.DB, userId, 'activate', ACTIVATION_TTL_MS);
  const link = `${resolvePublicBaseUrl(request, env)}/login?mode=activate&token=${encodeURIComponent(token)}`;
  const body = `Klik tombol di bawah ini untuk mengaktifkan akun ${app} Anda (tautan berlaku 24 jam):`;
  const foot = 'Jika Anda tidak merasa mendaftar, abaikan email ini.';
  await mailer.send({
    to: email,
    subject: `Aktivasi akun ${app} Anda`,
    text: [`Halo ${email},`, '', body, link, '', foot].join('\n'),
    html: authEmailHtml({ title: `Aktivasi akun ${app}`, email, body, button: 'Aktifkan Akun', link, foot }),
  });
}

async function sendPasswordResetEmail(env: AuthMailEnv, request: Request, userId: string, email: string): Promise<void> {
  const mailer = requireMailer(env);
  const app = brandFromEnv(env).name;
  const token = await issueAuthToken(env.DB, userId, 'reset_password', RESET_TTL_MS);
  const link = `${resolvePublicBaseUrl(request, env)}/login?mode=reset&token=${encodeURIComponent(token)}`;
  const body = 'Klik tombol di bawah ini untuk membuat kata sandi baru (tautan berlaku 1 jam):';
  const foot = 'Jika Anda tidak meminta atur ulang kata sandi, abaikan email ini.';
  await mailer.send({
    to: email,
    subject: `Atur ulang kata sandi ${app}`,
    text: [`Halo ${email},`, '', body, link, '', foot].join('\n'),
    html: authEmailHtml({ title: `Atur ulang kata sandi ${app}`, email, body, button: 'Atur Ulang Kata Sandi', link, foot }),
  });
}

export async function sendInviteEmail(
  env: AuthMailEnv,
  request: Request,
  userId: string,
  email: string,
  invitedBy: string,
  /** Set when the invite comes from sharing a folder or recording: the email names what was shared. */
  shared?: { kind: 'folder' | 'rekaman'; name: string },
): Promise<void> {
  const mailer = requireMailer(env);
  const app = brandFromEnv(env).name;
  const token = await issueAuthToken(env.DB, userId, 'invite', INVITE_TTL_MS);
  const link = `${resolvePublicBaseUrl(request, env)}/login?mode=invite&token=${encodeURIComponent(token)}`;
  const what = shared ? `${shared.kind} "${shared.name.replace(/[\x00-\x1f\x7f]+/g, ' ').trim()}"` : '';
  const body = shared
    ? `${invitedBy} membagikan ${what} kepada Anda di ${app}. Klik tombol di bawah ini untuk membuat kata sandi; ${shared.kind} tersebut langsung muncul setelah Anda masuk (tautan berlaku 7 hari):`
    : `${invitedBy} mengundang Anda ke ${app}. Klik tombol di bawah ini untuk membuat kata sandi dan mulai memakai akun Anda (tautan berlaku 7 hari):`;
  const foot = 'Jika Anda tidak mengenal undangan ini, abaikan email ini.';
  await mailer.send({
    to: email,
    subject: shared ? `${invitedBy} membagikan ${what} di ${app}` : `Undangan bergabung ke ${app}`,
    text: [`Halo ${email},`, '', body, link, '', foot].join('\n'),
    html: authEmailHtml({ title: `Undangan ke ${app}`, email, body, button: 'Terima Undangan', link, foot }),
  });
}

async function allowlistPatterns(db: D1Database): Promise<string[]> {
  const { results } = await db.prepare('SELECT pattern FROM email_allowlist').all<{ pattern: string }>();
  return results.map((r) => r.pattern);
}

/**
 * Stored values from before public/private are mapped so behaviour does not change:
 * "open" -> public, "closed" -> private, "allowlist" -> public while the allowlist has entries, else private.
 */
export async function getRegistrationMode(db: D1Database): Promise<RegistrationMode> {
  const row = await db.prepare("SELECT value FROM app_settings WHERE key = 'registration_mode'").first<{ value: string }>();
  const raw = row?.value || 'allowlist';
  if (raw === 'public' || raw === 'open') return 'public';
  if (raw === 'private' || raw === 'closed') return 'private';
  return (await allowlistPatterns(db)).length > 0 ? 'public' : 'private';
}

export function googleEnabled(env: Pick<WorkerEnv, 'GOOGLE_CLIENT_ID' | 'GOOGLE_CLIENT_SECRET'>): boolean {
  return Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);
}

export async function authStatus(env: Pick<WorkerEnv, 'DB' | 'MAILER' | 'APP_NAME' | 'APP_ORG' | 'GOOGLE_CLIENT_ID' | 'GOOGLE_CLIENT_SECRET'>): Promise<{
  setup: boolean;
  registrationMode: RegistrationMode;
  allowlistActive: boolean;
  google: boolean;
  email: boolean;
  brand: { name: string; org: string | null };
}> {
  const [row, mode, patterns] = await Promise.all([
    env.DB.prepare('SELECT COUNT(*) AS count FROM users').first<{ count: number }>(),
    getRegistrationMode(env.DB),
    allowlistPatterns(env.DB),
  ]);
  return {
    setup: Number(row?.count || 0) === 0,
    registrationMode: mode,
    allowlistActive: mode === 'public' && patterns.length > 0,
    google: googleEnabled(env),
    email: Boolean(env.MAILER),
    brand: brandFromEnv(env),
  };
}

/** Throws unless a new account for this email may be created by self sign-up (password or Google). */
async function assertSelfSignupAllowed(db: D1Database, cleanEmail: string): Promise<void> {
  if ((await getRegistrationMode(db)) === 'private') {
    throw httpError(403, 'Pendaftaran hanya lewat undangan administrator.');
  }
  const patterns = await allowlistPatterns(db);
  if (patterns.length > 0 && !patterns.some((p) => emailMatchesPattern(cleanEmail, p))) {
    throw httpError(403, 'Email ini tidak terdaftar dalam izin pendaftaran. Hubungi administrator.');
  }
}

/**
 * A non-admin who shares with an email that has no account creates that account (pending), so the same
 * rules as self sign-up apply: refused while registration is private, or when the allowlist does not match.
 */
export async function assertShareInviteAllowed(db: D1Database, cleanEmail: string, actorRole: UserRole): Promise<void> {
  if (actorRole === 'admin') return;
  if ((await getRegistrationMode(db)) === 'private') {
    throw httpError(403, 'Email tersebut belum terdaftar dan pendaftaran hanya lewat undangan administrator. Minta administrator mengundangnya.');
  }
  const patterns = await allowlistPatterns(db);
  if (patterns.length > 0 && !patterns.some((p) => emailMatchesPattern(cleanEmail, p))) {
    throw httpError(403, 'Email tersebut belum terdaftar dan tidak termasuk izin pendaftaran. Minta administrator mengundangnya.');
  }
}

export async function registerUser(
  env: AuthMailEnv,
  request: Request,
  email: unknown,
  password: unknown,
): Promise<{ user: PublicUser; requiresActivation: boolean }> {
  const { DB: db } = env;
  const cleanEmail = cleanEmailInput(email);
  const cleanPassword = validatePasswordInput(password);

  const countRow = await db.prepare('SELECT COUNT(*) AS count FROM users').first<{ count: number }>();
  const isFirstUser = Number(countRow?.count || 0) === 0;

  if (isFirstUser) {
    const id = randomToken(32);
    const salt = randomHex(16);
    const passwordHash = await hashPassword(cleanPassword, salt, PBKDF2_ITERATIONS);
    const nowIso = new Date().toISOString();
    await db.batch([
      db
        .prepare(
          `INSERT INTO users (id, email, salt, password_hash, iterations, role, status, email_verified_at, blocked_at, blocked_reason, created_at)
           VALUES (?, ?, ?, ?, ?, 'admin', 'active', ?, NULL, NULL, ?)`,
        )
        .bind(id, cleanEmail, salt, passwordHash, PBKDF2_ITERATIONS, nowIso, nowIso),
      db.prepare('UPDATE projects SET owner_user_id = ? WHERE owner_user_id IS NULL').bind(id),
    ]);
    return { user: { id, email: cleanEmail, role: 'admin', status: 'active' }, requiresActivation: false };
  }

  await assertSelfSignupAllowed(db, cleanEmail);

  const existing = await db
    .prepare('SELECT id, email, role, status FROM users WHERE email = ?')
    .bind(cleanEmail)
    .first<{ id: string; email: string; role: string; status: string }>();

  const salt = randomHex(16);
  const passwordHash = await hashPassword(cleanPassword, salt, PBKDF2_ITERATIONS);
  const nowIso = new Date().toISOString();

  if (existing) {
    const st = normalizeStatus(existing.status);
    if (st === 'blocked') {
      throw httpError(403, 'Akun dengan email ini diblokir oleh administrator.');
    }
    if (st === 'active') {
      throw httpError(409, 'Email sudah terdaftar. Silakan masuk atau gunakan Lupa kata sandi.');
    }
    await db
      .prepare('UPDATE users SET salt = ?, password_hash = ?, iterations = ? WHERE id = ?')
      .bind(salt, passwordHash, PBKDF2_ITERATIONS, existing.id)
      .run();
    await sendActivationEmail(env, request, existing.id, cleanEmail);
    return { user: toPublicUser(existing), requiresActivation: true };
  }

  const id = randomToken(32);
  await db
    .prepare(
      `INSERT INTO users (id, email, salt, password_hash, iterations, role, status, email_verified_at, blocked_at, blocked_reason, created_at)
       VALUES (?, ?, ?, ?, ?, 'user', 'pending', NULL, NULL, NULL, ?)`,
    )
    .bind(id, cleanEmail, salt, passwordHash, PBKDF2_ITERATIONS, nowIso)
    .run();

  try {
    await sendActivationEmail(env, request, id, cleanEmail);
  } catch (err) {
    await db.prepare('DELETE FROM users WHERE id = ?').bind(id).run().catch(() => undefined);
    throw err;
  }

  return {
    user: { id, email: cleanEmail, role: 'user', status: 'pending' },
    requiresActivation: true,
  };
}

export async function activateUserByToken(db: D1Database, token: unknown): Promise<{ email: string }> {
  const rawToken = String(token || '').trim();
  if (!rawToken || rawToken.length > 200) throw httpError(400, 'Token aktivasi tidak valid.');
  const hash = await sha256Hex(rawToken);
  const row = await db
    .prepare(
      `SELECT t.token_hash, t.user_id, t.expires_at, t.used_at, u.email, u.status
       FROM auth_tokens t
       JOIN users u ON u.id = t.user_id
       WHERE t.token_hash = ? AND t.purpose = 'activate'`,
    )
    .bind(hash)
    .first<{ token_hash: string; user_id: string; expires_at: number; used_at: string | null; email: string; status: string }>();

  if (!row || row.used_at || Number(row.expires_at) <= Date.now()) {
    throw httpError(400, 'Tautan aktivasi tidak valid atau sudah kedaluwarsa.');
  }
  if (normalizeStatus(row.status) === 'blocked') {
    throw httpError(403, 'Akun Anda diblokir oleh administrator.');
  }

  const nowIso = new Date().toISOString();
  await db.batch([
    db
      .prepare("UPDATE users SET status = 'active', email_verified_at = COALESCE(email_verified_at, ?) WHERE id = ?")
      .bind(nowIso, row.user_id),
    db.prepare('UPDATE auth_tokens SET used_at = ? WHERE token_hash = ?').bind(nowIso, hash),
  ]);
  return { email: row.email };
}

export async function resendActivationEmail(
  env: AuthMailEnv,
  request: Request,
  email: unknown,
): Promise<void> {
  const cleanEmail = cleanEmailInput(email);
  const user = await dbUserByEmail(env.DB, cleanEmail);
  if (user && normalizeStatus(user.status) === 'pending') {
    await sendActivationEmail(env, request, user.id, user.email);
  }
}

export async function requestPasswordReset(
  env: AuthMailEnv,
  request: Request,
  email: unknown,
): Promise<void> {
  const cleanEmail = cleanEmailInput(email);
  const user = await dbUserByEmail(env.DB, cleanEmail);
  if (user && normalizeStatus(user.status) === 'active') {
    await sendPasswordResetEmail(env, request, user.id, user.email);
  }
}

export async function resetPasswordByToken(db: D1Database, token: unknown, newPassword: unknown): Promise<void> {
  const rawToken = String(token || '').trim();
  if (!rawToken || rawToken.length > 200) throw httpError(400, 'Token reset kata sandi tidak valid.');
  const validPass = validatePasswordInput(newPassword, 'Kata sandi baru');
  const hash = await sha256Hex(rawToken);

  const row = await db
    .prepare(
      `SELECT t.token_hash, t.user_id, t.expires_at, t.used_at, u.status
       FROM auth_tokens t
       JOIN users u ON u.id = t.user_id
       WHERE t.token_hash = ? AND t.purpose = 'reset_password'`,
    )
    .bind(hash)
    .first<{ token_hash: string; user_id: string; expires_at: number; used_at: string | null; status: string }>();

  if (!row || row.used_at || Number(row.expires_at) <= Date.now()) {
    throw httpError(400, 'Tautan atur ulang kata sandi tidak valid atau sudah kedaluwarsa.');
  }
  if (normalizeStatus(row.status) === 'blocked') {
    throw httpError(403, 'Akun Anda diblokir oleh administrator.');
  }

  const salt = randomHex(16);
  const passwordHash = await hashPassword(validPass, salt, PBKDF2_ITERATIONS);
  const nowIso = new Date().toISOString();
  await db.batch([
    db
      .prepare('UPDATE users SET salt = ?, password_hash = ?, iterations = ? WHERE id = ?')
      .bind(salt, passwordHash, PBKDF2_ITERATIONS, row.user_id),
    db.prepare('UPDATE auth_tokens SET used_at = ? WHERE token_hash = ?').bind(nowIso, hash),
    db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(row.user_id),
  ]);
}

async function dbUserByEmail(db: D1Database, cleanEmail: string): Promise<UserRow | null> {
  return db
    .prepare(
      'SELECT id, email, salt, password_hash, iterations, role, status, email_verified_at, blocked_at, blocked_reason, created_at FROM users WHERE email = ?',
    )
    .bind(cleanEmail)
    .first<UserRow>();
}

export async function loginUser(db: D1Database, email: unknown, password: unknown): Promise<{ token: string; user: PublicUser }> {
  const cleanEmail = String(email || '').trim().toLowerCase();
  const user = await dbUserByEmail(db, cleanEmail);
  const iters = user ? Number(user.iterations || PBKDF2_ITERATIONS) : PBKDF2_ITERATIONS;
  const candidate = await hashPassword(typeof password === 'string' && password ? password : 'x', user ? user.salt : '0'.repeat(32), iters);
  if (!user || !timingSafeEqualHex(candidate, user.password_hash)) {
    throw httpError(401, 'Email atau kata sandi salah.');
  }

  const st = normalizeStatus(user.status);
  if (st === 'blocked') {
    throw httpError(
      403,
      user.blocked_reason ? `Akun Anda diblokir: ${user.blocked_reason}` : 'Akun Anda diblokir oleh administrator.',
    );
  }
  if (st === 'pending') {
    throw httpError(403, 'Akun belum diaktivasi. Periksa email Anda atau kirim ulang tautan aktivasi.');
  }

  return { token: await createSession(db, user.id), user: toPublicUser(user) };
}

async function createSession(db: D1Database, userId: string): Promise<string> {
  const sessionToken = randomToken(32);
  const now = Date.now();
  await db.batch([
    db.prepare('DELETE FROM sessions WHERE expires_at <= ?').bind(now),
    db
      .prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)')
      .bind(await sha256Hex(sessionToken), userId, now + SESSION_TTL_MS),
  ]);
  return sessionToken;
}

/** An invited user sets a password; the invite email proves the address, so the account becomes active and signed in. */
export async function acceptInvite(db: D1Database, token: unknown, newPassword: unknown): Promise<{ token: string; user: PublicUser }> {
  const rawToken = String(token || '').trim();
  if (!rawToken || rawToken.length > 200) throw httpError(400, 'Tautan undangan tidak valid.');
  const validPass = validatePasswordInput(newPassword);
  const hash = await sha256Hex(rawToken);
  const row = await db
    .prepare(
      `SELECT t.user_id, t.expires_at, t.used_at, u.id, u.email, u.role, u.status
       FROM auth_tokens t JOIN users u ON u.id = t.user_id
       WHERE t.token_hash = ? AND t.purpose = 'invite'`,
    )
    .bind(hash)
    .first<{ user_id: string; expires_at: number; used_at: string | null; id: string; email: string; role: string; status: string }>();
  if (!row || row.used_at || Number(row.expires_at) <= Date.now()) {
    throw httpError(400, 'Tautan undangan tidak valid atau sudah kedaluwarsa. Minta administrator mengirim ulang undangan.');
  }
  if (normalizeStatus(row.status) === 'blocked') throw httpError(403, 'Akun Anda diblokir oleh administrator.');
  const salt = randomHex(16);
  const passwordHash = await hashPassword(validPass, salt, PBKDF2_ITERATIONS);
  const nowIso = new Date().toISOString();
  await db.batch([
    db
      .prepare(
        "UPDATE users SET salt = ?, password_hash = ?, iterations = ?, status = 'active', email_verified_at = COALESCE(email_verified_at, ?) WHERE id = ?",
      )
      .bind(salt, passwordHash, PBKDF2_ITERATIONS, nowIso, row.user_id),
    db.prepare('UPDATE auth_tokens SET used_at = ? WHERE token_hash = ?').bind(nowIso, hash),
  ]);
  return { token: await createSession(db, row.user_id), user: toPublicUser({ ...row, status: 'active' }) };
}

/** Inserts a user who can only get in through the invite link or Google: the stored password is random and never shown. */
export async function insertInvitedUser(db: D1Database, email: string, role: UserRole): Promise<string> {
  const id = randomToken(32);
  const salt = randomHex(16);
  const passwordHash = await hashPassword(randomToken(32), salt, PBKDF2_ITERATIONS);
  await db
    .prepare(
      `INSERT INTO users (id, email, salt, password_hash, iterations, role, status, email_verified_at, blocked_at, blocked_reason, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'pending', NULL, NULL, NULL, ?)`,
    )
    .bind(id, email, salt, passwordHash, PBKDF2_ITERATIONS, role, new Date().toISOString())
    .run();
  return id;
}

// ---- Sign in with Google (OAuth 2.0 authorization code flow) ----

interface GoogleProfile {
  email: string;
  emailVerified: boolean;
}

export function googleRedirectUri(request: Request, env: Pick<WorkerEnv, 'SHARE_PUBLIC_URL'>): string {
  return `${resolvePublicBaseUrl(request, env)}/api/auth/google/callback`;
}

function oauthStateCookie(request: Request, value: string, maxAge: number): string {
  const isHttps = new URL(request.url).protocol === 'https:' || request.headers.get('x-forwarded-proto') === 'https';
  return `${OAUTH_STATE_COOKIE}=${value}; HttpOnly; SameSite=Lax; Path=/api/auth/google; Max-Age=${maxAge}${isHttps ? '; Secure' : ''}`;
}

export function googleStart(request: Request, env: WorkerEnv): Response {
  if (!googleEnabled(env)) return jsonResponse({ error: 'Login Google belum dikonfigurasi.' }, 404);
  const state = randomToken(24);
  const params = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID!,
    redirect_uri: googleRedirectUri(request, env),
    response_type: 'code',
    scope: 'openid email',
    state,
    prompt: 'select_account',
  });
  return new Response(null, {
    status: 302,
    headers: {
      Location: `https://accounts.google.com/o/oauth2/v2/auth?${params}`,
      'Set-Cookie': oauthStateCookie(request, state, 600),
      'Cache-Control': 'no-store',
    },
  });
}

async function fetchGoogleProfile(request: Request, env: WorkerEnv, code: string, fetchImpl: typeof fetch): Promise<GoogleProfile> {
  const tokenRes = await fetchImpl('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: env.GOOGLE_CLIENT_ID!,
      client_secret: env.GOOGLE_CLIENT_SECRET!,
      redirect_uri: googleRedirectUri(request, env),
      grant_type: 'authorization_code',
    }),
  });
  const tokenJson = (await tokenRes.json().catch(() => ({}))) as { access_token?: string };
  if (!tokenRes.ok || !tokenJson.access_token) throw httpError(401, 'Login Google gagal. Coba lagi.');
  // Fetched from Google over TLS with the fresh access token, so the claims need no separate signature check.
  const infoRes = await fetchImpl('https://openidconnect.googleapis.com/v1/userinfo', {
    headers: { Authorization: `Bearer ${tokenJson.access_token}` },
  });
  const info = (await infoRes.json().catch(() => ({}))) as { email?: string; email_verified?: boolean };
  if (!infoRes.ok || !info.email) throw httpError(401, 'Login Google gagal. Coba lagi.');
  return { email: String(info.email).trim().toLowerCase(), emailVerified: info.email_verified === true };
}

/** Finds or creates the account for a verified Google email and returns a session token. */
export async function loginWithGoogleProfile(db: D1Database, profile: GoogleProfile): Promise<string> {
  if (!profile.emailVerified || !EMAIL_RE.test(profile.email)) {
    throw httpError(403, 'Email akun Google ini belum terverifikasi.');
  }
  const user = await dbUserByEmail(db, profile.email);
  const nowIso = new Date().toISOString();
  if (user) {
    const st = normalizeStatus(user.status);
    if (st === 'blocked') {
      throw httpError(403, user.blocked_reason ? `Akun Anda diblokir: ${user.blocked_reason}` : 'Akun Anda diblokir oleh administrator.');
    }
    // Google has verified the address, which is what activation or an invite would have proven.
    if (st === 'pending') {
      await db
        .prepare("UPDATE users SET status = 'active', email_verified_at = COALESCE(email_verified_at, ?) WHERE id = ?")
        .bind(nowIso, user.id)
        .run();
      await db.prepare("UPDATE auth_tokens SET used_at = ? WHERE user_id = ? AND purpose IN ('activate', 'invite') AND used_at IS NULL").bind(nowIso, user.id).run();
    }
    return createSession(db, user.id);
  }

  const countRow = await db.prepare('SELECT COUNT(*) AS count FROM users').first<{ count: number }>();
  const isFirstUser = Number(countRow?.count || 0) === 0;
  if (!isFirstUser) await assertSelfSignupAllowed(db, profile.email);
  const id = randomToken(32);
  const salt = randomHex(16);
  const passwordHash = await hashPassword(randomToken(32), salt, PBKDF2_ITERATIONS);
  const stmts = [
    db
      .prepare(
        `INSERT INTO users (id, email, salt, password_hash, iterations, role, status, email_verified_at, blocked_at, blocked_reason, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'active', ?, NULL, NULL, ?)`,
      )
      .bind(id, profile.email, salt, passwordHash, PBKDF2_ITERATIONS, isFirstUser ? 'admin' : 'user', nowIso, nowIso),
  ];
  if (isFirstUser) stmts.push(db.prepare('UPDATE projects SET owner_user_id = ? WHERE owner_user_id IS NULL').bind(id));
  await db.batch(stmts);
  return createSession(db, id);
}

export async function googleCallback(request: Request, url: URL, env: WorkerEnv, fetchImpl: typeof fetch = fetch): Promise<Response> {
  const fail = (message: string) =>
    new Response(null, {
      status: 302,
      headers: [
        ['Location', `/login?error=${encodeURIComponent(message)}`],
        ['Set-Cookie', oauthStateCookie(request, '', 0)],
        ['Cache-Control', 'no-store'],
      ],
    });
  if (!googleEnabled(env)) return fail('Login Google belum dikonfigurasi.');
  const state = url.searchParams.get('state') || '';
  const expected = getCookie(request, OAUTH_STATE_COOKIE) || '';
  if (!state || !expected || state.length !== expected.length || !timingSafeEqualHex(await sha256Hex(state), await sha256Hex(expected))) {
    return fail('Sesi login Google kedaluwarsa. Coba lagi.');
  }
  if (url.searchParams.get('error')) return fail('Login Google dibatalkan.');
  const code = url.searchParams.get('code');
  if (!code) return fail('Login Google gagal. Coba lagi.');
  if (await rateLimited(env.DB, `google:${clientIp(request)}`, 20)) return fail('Terlalu banyak percobaan. Coba lagi nanti.');
  try {
    const profile = await fetchGoogleProfile(request, env, code, fetchImpl);
    const session = await loginWithGoogleProfile(env.DB, profile);
    return new Response(null, {
      status: 302,
      headers: [
        ['Location', '/'],
        ['Set-Cookie', buildSessionCookie(request, session, 2592000)],
        ['Set-Cookie', oauthStateCookie(request, '', 0)],
        ['Cache-Control', 'no-store'],
      ],
    });
  } catch (e) {
    return fail(e instanceof Error ? e.message : 'Login Google gagal.');
  }
}

export async function sessionUser(db: D1Database, sessionToken: string | null): Promise<PublicUser | null> {
  if (!sessionToken) return null;
  const hash = await sha256Hex(sessionToken);
  const row = await db
    .prepare(
      `SELECT u.id, u.email, u.role, u.status
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.expires_at > ? AND u.status = 'active'`,
    )
    .bind(hash, Date.now())
    .first<{ id: string; email: string; role: string; status: string }>();
  return row ? toPublicUser(row) : null;
}

export async function logoutSession(db: D1Database, sessionToken: string | null): Promise<void> {
  if (!sessionToken) return;
  await db.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await sha256Hex(sessionToken)).run();
}

export async function createApiKey(db: D1Database, userId: string, name: unknown, scopes: unknown): Promise<PublicKey & { key: string }> {
  const user = await db.prepare("SELECT id FROM users WHERE id = ? AND status = 'active'").bind(userId).first<{ id: string }>();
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
      `SELECT k.id, k.user_id, k.scopes, u.email, u.role, u.status
       FROM api_keys k
       JOIN users u ON u.id = k.user_id
       WHERE k.key_hash = ? AND k.revoked_at IS NULL AND u.status = 'active'`,
    )
    .bind(hash)
    .first<{ id: string; user_id: string; scopes: string; email: string; role: string; status: string }>();
  if (!row) return null;
  await db.prepare('UPDATE api_keys SET last_used_at = ? WHERE id = ?').bind(new Date().toISOString(), row.id).run();
  return {
    user: toPublicUser({ id: row.user_id, email: row.email, role: row.role, status: row.status }),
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
    .prepare("SELECT id, email, salt, password_hash, iterations, role, status, created_at FROM users WHERE id = ? AND status = 'active'")
    .bind(userId)
    .first<UserRow>();
  if (!user) throw httpError(401, 'Login diperlukan.');
  if (typeof currentPassword !== 'string' || !currentPassword) throw httpError(400, 'Kata sandi saat ini wajib diisi.');
  const validNew = validatePasswordInput(newPassword, 'Kata sandi baru');
  const currentHash = await hashPassword(currentPassword, user.salt, Number(user.iterations || PBKDF2_ITERATIONS));
  if (!timingSafeEqualHex(currentHash, user.password_hash)) throw httpError(401, 'Kata sandi saat ini salah.');
  const salt = randomHex(16);
  const passwordHash = await hashPassword(validNew, salt, PBKDF2_ITERATIONS);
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
    if (!cred) return { response: jsonResponse({ error: 'API key tidak valid atau akun tidak aktif.' }, 401) };
    if (scope && !cred.scopes.includes(scope)) {
      return { response: jsonResponse({ error: 'API key tidak memiliki scope yang diperlukan.' }, 403) };
    }
    return { cred: { ...cred, via: 'key' } };
  }
  const user = await sessionUser(db, getCookie(request, SESSION_COOKIE));
  if (!user) return { response: jsonResponse({ error: 'Login diperlukan.' }, 401) };
  return { cred: { user, scopes: ['read', 'write', 'share'], via: 'session' } };
}

export async function requireAdmin(
  request: Request,
  db: D1Database,
): Promise<{ cred: AuthCredential } | { response: Response }> {
  const authResult = await requireAuth(request, db);
  if ('response' in authResult) return authResult;
  if (authResult.cred.via !== 'session') {
    return { response: jsonResponse({ error: 'API key tidak dapat mengakses manajemen admin.' }, 403) };
  }
  if (authResult.cred.user.role !== 'admin') {
    return { response: jsonResponse({ error: 'Hanya administrator yang dapat mengakses fitur ini.' }, 403) };
  }
  return authResult;
}

async function parseJsonBody<T>(request: Request): Promise<{ ok: true; data: T } | { ok: false; response: Response }> {
  const raw = await readBodyText(request, 16384);
  if (raw === null) return { ok: false, response: jsonResponse({ error: 'Permintaan terlalu besar.' }, 413) };
  try {
    return { ok: true, data: JSON.parse(raw || '{}') as T };
  } catch {
    return { ok: false, response: jsonResponse({ error: 'Permintaan tidak valid.' }, 400) };
  }
}

export async function handleAuthRoutes(request: Request, url: URL, env: WorkerEnv): Promise<Response | null> {
  const { DB: db } = env;
  const p = url.pathname;
  if (p === '/api/auth/status' && request.method === 'GET') {
    return jsonResponse(await authStatus(env));
  }
  if (p === '/api/auth/google/start' && request.method === 'GET') {
    return googleStart(request, env);
  }
  if (p === '/api/auth/google/callback' && request.method === 'GET') {
    return googleCallback(request, url, env);
  }
  if (p === '/api/auth/accept-invite' && request.method === 'POST') {
    if (!originOk(request)) return jsonResponse({ error: 'Asal permintaan tidak diizinkan.' }, 403);
    if (await rateLimited(env.DB, `invite:${clientIp(request)}`, 10)) {
      return jsonResponse({ error: 'Terlalu banyak percobaan. Coba lagi nanti.' }, 429);
    }
    const parsed = await parseJsonBody<{ token?: unknown; password?: unknown }>(request);
    if (!parsed.ok) return parsed.response;
    try {
      const r = await acceptInvite(db, parsed.data.token, parsed.data.password);
      return jsonResponse({ user: r.user }, 200, { 'Set-Cookie': buildSessionCookie(request, r.token, 2592000) });
    } catch (e) {
      return jsonResponse({ error: e instanceof Error ? e.message : 'Gagal menerima undangan.' }, errStatus(e) || 400);
    }
  }
  if (p === '/api/auth/me' && request.method === 'GET') {
    const user = await sessionUser(db, getCookie(request, SESSION_COOKIE));
    return user ? jsonResponse({ user }) : jsonResponse({ error: 'Belum masuk.' }, 401);
  }
  if (p === '/api/auth/register' && request.method === 'POST') {
    if (!originOk(request)) return jsonResponse({ error: 'Asal permintaan tidak diizinkan.' }, 403);
    if (await rateLimited(env.DB, `reg:${clientIp(request)}`, 15)) {
      return jsonResponse({ error: 'Terlalu banyak percobaan. Coba lagi nanti.' }, 429);
    }
    const parsed = await parseJsonBody<{ email?: unknown; password?: unknown }>(request);
    if (!parsed.ok) return parsed.response;
    try {
      const result = await registerUser(env, request, parsed.data.email, parsed.data.password);
      return jsonResponse({ ok: true, ...result });
    } catch (e) {
      return jsonResponse({ error: e instanceof Error ? e.message : 'Gagal mendaftar.' }, errStatus(e) || 400);
    }
  }
  if (p === '/api/auth/activate' && request.method === 'POST') {
    if (!originOk(request)) return jsonResponse({ error: 'Asal permintaan tidak diizinkan.' }, 403);
    const parsed = await parseJsonBody<{ token?: unknown }>(request);
    if (!parsed.ok) return parsed.response;
    try {
      const result = await activateUserByToken(db, parsed.data.token);
      return jsonResponse({ ok: true, ...result });
    } catch (e) {
      return jsonResponse({ error: e instanceof Error ? e.message : 'Aktivasi gagal.' }, errStatus(e) || 400);
    }
  }
  if (p === '/api/auth/resend-activation' && request.method === 'POST') {
    if (!originOk(request)) return jsonResponse({ error: 'Asal permintaan tidak diizinkan.' }, 403);
    if (await rateLimited(env.DB, `resend:${clientIp(request)}`, 6)) {
      return jsonResponse({ error: 'Terlalu banyak percobaan. Coba lagi nanti.' }, 429);
    }
    const parsed = await parseJsonBody<{ email?: unknown }>(request);
    if (!parsed.ok) return parsed.response;
    try {
      await resendActivationEmail(env, request, parsed.data.email);
      return jsonResponse({ ok: true, message: 'Jika email terdaftar dan menunggu aktivasi, tautan baru telah dikirim.' });
    } catch (e) {
      return jsonResponse({ error: e instanceof Error ? e.message : 'Gagal mengirim ulang email aktivasi.' }, errStatus(e) || 400);
    }
  }
  if (p === '/api/auth/forgot-password' && request.method === 'POST') {
    if (!originOk(request)) return jsonResponse({ error: 'Asal permintaan tidak diizinkan.' }, 403);
    if (await rateLimited(env.DB, `forgot:${clientIp(request)}`, 6)) {
      return jsonResponse({ error: 'Terlalu banyak percobaan. Coba lagi nanti.' }, 429);
    }
    const parsed = await parseJsonBody<{ email?: unknown }>(request);
    if (!parsed.ok) return parsed.response;
    try {
      await requestPasswordReset(env, request, parsed.data.email);
      return jsonResponse({ ok: true, message: 'Jika email terdaftar dan aktif, tautan atur ulang kata sandi telah dikirim.' });
    } catch (e) {
      return jsonResponse({ error: e instanceof Error ? e.message : 'Gagal mengirim email atur ulang kata sandi.' }, errStatus(e) || 400);
    }
  }
  if (p === '/api/auth/reset-password' && request.method === 'POST') {
    if (!originOk(request)) return jsonResponse({ error: 'Asal permintaan tidak diizinkan.' }, 403);
    const parsed = await parseJsonBody<{ token?: unknown; newPassword?: unknown }>(request);
    if (!parsed.ok) return parsed.response;
    try {
      await resetPasswordByToken(db, parsed.data.token, parsed.data.newPassword);
      return jsonResponse({ ok: true });
    } catch (e) {
      return jsonResponse({ error: e instanceof Error ? e.message : 'Gagal mengatur ulang kata sandi.' }, errStatus(e) || 400);
    }
  }
  if (p === '/api/auth/login' && request.method === 'POST') {
    if (!originOk(request)) return jsonResponse({ error: 'Asal permintaan tidak diizinkan.' }, 403);
    if (await rateLimited(env.DB, `login:${clientIp(request)}`, 10)) {
      return jsonResponse({ error: 'Terlalu banyak percobaan. Coba lagi nanti.' }, 429);
    }
    const parsed = await parseJsonBody<{ email?: unknown; password?: unknown }>(request);
    if (!parsed.ok) return parsed.response;
    try {
      const r = await loginUser(db, parsed.data.email, parsed.data.password);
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
      if (!originOk(request)) return jsonResponse({ error: 'Asal permintaan tidak diizinkan.' }, 403);
      if (!request.headers.get('content-type')?.startsWith('application/json')) {
        return jsonResponse({ error: 'Format permintaan tidak didukung.' }, 415);
      }
      const parsed = await parseJsonBody<{ name?: unknown; scopes?: unknown }>(request);
      if (!parsed.ok) return parsed.response;
      try {
        return jsonResponse(await createApiKey(db, cred.user.id, parsed.data.name, parsed.data.scopes));
      } catch (e) {
        return jsonResponse({ error: e instanceof Error ? e.message : 'Gagal membuat key.' }, errStatus(e) || 400);
      }
    }
    if (request.method === 'DELETE') {
      if (!originOk(request)) return jsonResponse({ error: 'Asal permintaan tidak diizinkan.' }, 403);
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
    const parsed = await parseJsonBody<{ currentPassword?: unknown; newPassword?: unknown }>(request);
    if (!parsed.ok) return parsed.response;
    try {
      await changeUserPassword(db, cred.user.id, parsed.data.currentPassword, parsed.data.newPassword, getCookie(request, SESSION_COOKIE));
      return jsonResponse({ ok: true });
    } catch (e) {
      return jsonResponse({ error: e instanceof Error ? e.message : 'Gagal mengubah kata sandi.' }, errStatus(e) || 400);
    }
  }
  return null;
}
