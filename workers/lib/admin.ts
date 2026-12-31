import type { WorkerEnv } from '../env.d.ts';
import {
  cleanEmailInput,
  clientIp,
  getRegistrationMode,
  hashPassword,
  insertInvitedUser,
  normalizeAllowlistPattern,
  normalizeRole,
  normalizeStatus,
  originOk,
  PBKDF2_ITERATIONS,
  rateLimitHealth,
  requireAdmin,
  sendActivationEmail,
  sendInviteEmail,
  validatePasswordInput,
  type UserRow,
} from './auth.ts';
import { deleteUserOwnedResources } from './storage.ts';
import { forgetTimeboxUser } from './timebox.ts';
import {
  errStatus,
  httpError,
  jsonResponse,
  randomHex,
  randomToken,
  readBodyText,
  type RegistrationMode,
  type UserRole,
  type UserStatus,
} from './types.ts';

export interface AdminUserItem {
  id: string;
  email: string;
  role: UserRole;
  status: UserStatus;
  emailVerifiedAt: string | null;
  blockedAt: string | null;
  blockedReason: string | null;
  createdAt: string;
  projectCount: number;
}

export interface AllowlistItem {
  id: string;
  pattern: string;
  note: string;
  createdAt: string;
}

const VALID_MODES = new Set<RegistrationMode>(['public', 'private']);

async function parseJson<T>(request: Request): Promise<{ ok: true; data: T } | { ok: false; response: Response }> {
  const raw = await readBodyText(request, 16384);
  if (raw === null) return { ok: false, response: jsonResponse({ error: 'Permintaan terlalu besar.' }, 413) };
  try {
    return { ok: true, data: JSON.parse(raw || '{}') as T };
  } catch {
    return { ok: false, response: jsonResponse({ error: 'Permintaan tidak valid.' }, 400) };
  }
}

function mapAdminUser(row: UserRow & { project_count?: number }): AdminUserItem {
  return {
    id: row.id,
    email: row.email,
    role: normalizeRole(row.role),
    status: normalizeStatus(row.status),
    emailVerifiedAt: row.email_verified_at || null,
    blockedAt: row.blocked_at || null,
    blockedReason: row.blocked_reason || null,
    createdAt: row.created_at,
    projectCount: Number(row.project_count || 0),
  };
}

async function countActiveAdmins(env: Pick<WorkerEnv, 'DB'>): Promise<number> {
  const row = await env.DB.prepare("SELECT COUNT(*) AS count FROM users WHERE role = 'admin' AND status = 'active'").first<{
    count: number;
  }>();
  return Number(row?.count || 0);
}

export async function listAdminUsers(env: Pick<WorkerEnv, 'DB'>): Promise<{ users: AdminUserItem[]; registrationMode: RegistrationMode }> {
  const [usersRes, mode] = await Promise.all([
    env.DB.prepare(
      `SELECT u.*, (SELECT COUNT(*) FROM projects p WHERE p.owner_user_id = u.id) AS project_count
       FROM users u
       ORDER BY u.created_at ASC`,
    ).all<UserRow & { project_count: number }>(),
    getRegistrationMode(env.DB),
  ]);
  return { users: usersRes.results.map(mapAdminUser), registrationMode: mode };
}

export async function createAdminUser(
  env: WorkerEnv,
  request: Request,
  input: { email?: unknown; password?: unknown; role?: unknown; requireActivation?: unknown; invite?: unknown },
  invitedBy = 'Administrator',
): Promise<AdminUserItem> {
  const email = cleanEmailInput(input.email);
  const role: UserRole = input.role === 'admin' ? 'admin' : 'user';

  const existing = await env.DB.prepare('SELECT id FROM users WHERE email = ?').bind(email).first<{ id: string }>();
  if (existing) throw httpError(409, 'Email sudah terdaftar.');

  if (input.invite === true) {
    // The invitee chooses their own password from the email link (or signs in with Google).
    const id = await insertInvitedUser(env.DB, email, role);
    try {
      await sendInviteEmail(env, request, id, email, invitedBy);
    } catch (err) {
      await env.DB.prepare('DELETE FROM users WHERE id = ?').bind(id).run().catch(() => undefined);
      throw err;
    }
    const row = await env.DB.prepare('SELECT created_at FROM users WHERE id = ?').bind(id).first<{ created_at: string }>();
    return {
      id,
      email,
      role,
      status: 'pending',
      emailVerifiedAt: null,
      blockedAt: null,
      blockedReason: null,
      createdAt: row?.created_at || new Date().toISOString(),
      projectCount: 0,
    };
  }

  const password = validatePasswordInput(input.password);
  const requireActivation = Boolean(input.requireActivation);

  const id = randomToken(32);
  const salt = randomHex(16);
  const passwordHash = await hashPassword(password, salt, PBKDF2_ITERATIONS);
  const nowIso = new Date().toISOString();
  const status: UserStatus = requireActivation ? 'pending' : 'active';
  const verifiedAt = requireActivation ? null : nowIso;

  await env.DB.prepare(
    `INSERT INTO users (id, email, salt, password_hash, iterations, role, status, email_verified_at, blocked_at, blocked_reason, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?)`,
  )
    .bind(id, email, salt, passwordHash, PBKDF2_ITERATIONS, role, status, verifiedAt, nowIso)
    .run();

  if (requireActivation) {
    try {
      await sendActivationEmail(env, request, id, email);
    } catch (err) {
      await env.DB.prepare('DELETE FROM users WHERE id = ?').bind(id).run().catch(() => undefined);
      throw err;
    }
  }

  return {
    id,
    email,
    role,
    status,
    emailVerifiedAt: verifiedAt,
    blockedAt: null,
    blockedReason: null,
    createdAt: nowIso,
    projectCount: 0,
  };
}

export async function updateAdminUser(
  env: WorkerEnv,
  actorId: string,
  targetId: string,
  input: { role?: unknown; status?: unknown; blockedReason?: unknown; newPassword?: unknown },
): Promise<AdminUserItem> {
  const user = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(targetId).first<UserRow>();
  if (!user) throw httpError(404, 'Pengguna tidak ditemukan.');

  const currentRole = normalizeRole(user.role);
  const currentStatus = normalizeStatus(user.status);
  const nextRole: UserRole = input.role !== undefined ? (input.role === 'admin' ? 'admin' : input.role === 'user' ? 'user' : (() => { throw httpError(400, 'Role tidak valid.'); })()) : currentRole;
  const nextStatus: UserStatus =
    input.status !== undefined
      ? input.status === 'active' || input.status === 'blocked'
        ? input.status
        : (() => {
            throw httpError(400, 'Status pengguna tidak valid.');
          })()
      : currentStatus;

  if (targetId === actorId && (nextRole !== 'admin' || nextStatus === 'blocked')) {
    throw httpError(400, 'Tidak dapat menurunkan role atau memblokir akun sendiri.');
  }

  const wasActiveAdmin = currentRole === 'admin' && currentStatus === 'active';
  const remainsActiveAdmin = nextRole === 'admin' && nextStatus === 'active';
  if (wasActiveAdmin && !remainsActiveAdmin) {
    const activeAdmins = await countActiveAdmins(env);
    if (activeAdmins <= 1) {
      throw httpError(400, 'Harus selalu ada minimal satu administrator aktif.');
    }
  }

  const nowIso = new Date().toISOString();
  const reasonText =
    typeof input.blockedReason === 'string' ? input.blockedReason.trim().slice(0, 200) || null : user.blocked_reason;
  const blockedAt = nextStatus === 'blocked' ? (currentStatus === 'blocked' && user.blocked_at ? user.blocked_at : nowIso) : null;
  const blockedReason = nextStatus === 'blocked' ? reasonText : null;
  const emailVerifiedAt = nextStatus === 'active' ? user.email_verified_at || nowIso : user.email_verified_at;

  let salt = user.salt;
  let passwordHash = user.password_hash;
  let iterations = Number(user.iterations || PBKDF2_ITERATIONS);
  let invalidateSessions = nextStatus === 'blocked';

  if (typeof input.newPassword === 'string' && input.newPassword.length > 0) {
    const validPass = validatePasswordInput(input.newPassword, 'Kata sandi baru');
    salt = randomHex(16);
    passwordHash = await hashPassword(validPass, salt, PBKDF2_ITERATIONS);
    iterations = PBKDF2_ITERATIONS;
    invalidateSessions = true;
  }

  const stmts = [
    env.DB.prepare(
      `UPDATE users
       SET role = ?, status = ?, email_verified_at = ?, blocked_at = ?, blocked_reason = ?, salt = ?, password_hash = ?, iterations = ?
       WHERE id = ?`,
    ).bind(nextRole, nextStatus, emailVerifiedAt, blockedAt, blockedReason, salt, passwordHash, iterations, targetId),
  ];
  if (invalidateSessions) {
    stmts.push(env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(targetId));
  }
  await env.DB.batch(stmts);

  const updated = await env.DB.prepare(
    `SELECT u.*, (SELECT COUNT(*) FROM projects p WHERE p.owner_user_id = u.id) AS project_count
     FROM users u
     WHERE u.id = ?`,
  )
    .bind(targetId)
    .first<UserRow & { project_count: number }>();
  return mapAdminUser(updated!);
}

export async function deleteAdminUser(env: WorkerEnv, actorId: string, targetId: string): Promise<{ ok: true }> {
  if (targetId === actorId) throw httpError(400, 'Tidak dapat menghapus akun sendiri.');
  const user = await env.DB.prepare('SELECT id, role, status FROM users WHERE id = ?')
    .bind(targetId)
    .first<{ id: string; role: string; status: string }>();
  if (!user) throw httpError(404, 'Pengguna tidak ditemukan.');

  if (normalizeRole(user.role) === 'admin' && normalizeStatus(user.status) === 'active') {
    const activeAdmins = await countActiveAdmins(env);
    if (activeAdmins <= 1) {
      throw httpError(400, 'Tidak dapat menghapus administrator aktif terakhir.');
    }
  }

  await deleteUserOwnedResources(env.DB, env.BUCKET, targetId);
  await forgetTimeboxUser(env, targetId);
  await env.DB.prepare('DELETE FROM users WHERE id = ?').bind(targetId).run();
  return { ok: true };
}

export async function handleAdminRoutes(request: Request, url: URL, env: WorkerEnv): Promise<Response | null> {
  const p = url.pathname;
  if (!p.startsWith('/api/admin/')) return null;

  if (request.method !== 'GET' && !originOk(request)) {
    return jsonResponse({ error: 'Asal permintaan tidak diizinkan.' }, 403);
  }
  const auth = await requireAdmin(request, env.DB);
  if ('response' in auth) return auth.response;
  const actorId = auth.cred.user.id;

  if (p === '/api/admin/diagnostics' && request.method === 'GET') {
    // The caller's own client-IP headers, to check what the proxy chain forwards (rate limits key on it).
    const h = request.headers;
    return jsonResponse({
      rateLimit: rateLimitHealth,
      clientIp: {
        key: clientIp(request),
        cfConnectingIp: h.get('cf-connecting-ip'),
        xForwardedFor: h.get('x-forwarded-for'),
        xRealIp: h.get('x-real-ip'),
        trueClientIp: h.get('true-client-ip'),
      },
    });
  }

  if (p === '/api/admin/users') {
    if (request.method === 'GET') {
      return jsonResponse(await listAdminUsers(env));
    }
    if (request.method === 'POST') {
      const parsed = await parseJson<{ email?: unknown; password?: unknown; role?: unknown; requireActivation?: unknown; invite?: unknown }>(request);
      if (!parsed.ok) return parsed.response;
      try {
        return jsonResponse({ ok: true, user: await createAdminUser(env, request, parsed.data, auth.cred.user.email) });
      } catch (e) {
        return jsonResponse({ error: e instanceof Error ? e.message : 'Gagal membuat pengguna.' }, errStatus(e) || 400);
      }
    }
    return jsonResponse({ error: 'Metode tidak didukung.' }, 405);
  }

  const inviteMatch = p.match(/^\/api\/admin\/users\/([^/]+)\/invite$/);
  if (inviteMatch && request.method === 'POST') {
    try {
      const target = await env.DB.prepare('SELECT id, email, status FROM users WHERE id = ?')
        .bind(decodeURIComponent(inviteMatch[1]))
        .first<{ id: string; email: string; status: string }>();
      if (!target) throw httpError(404, 'Pengguna tidak ditemukan.');
      if (normalizeStatus(target.status) !== 'pending') throw httpError(400, 'Undangan hanya untuk akun yang belum aktif.');
      await sendInviteEmail(env, request, target.id, target.email, auth.cred.user.email);
      return jsonResponse({ ok: true });
    } catch (e) {
      return jsonResponse({ error: e instanceof Error ? e.message : 'Gagal mengirim undangan.' }, errStatus(e) || 400);
    }
  }

  const userMatch = p.match(/^\/api\/admin\/users\/([^/]+)$/);
  if (userMatch) {
    const targetId = decodeURIComponent(userMatch[1]);
    if (request.method === 'PATCH') {
      const parsed = await parseJson<{ role?: unknown; status?: unknown; blockedReason?: unknown; newPassword?: unknown }>(request);
      if (!parsed.ok) return parsed.response;
      try {
        return jsonResponse({ ok: true, user: await updateAdminUser(env, actorId, targetId, parsed.data) });
      } catch (e) {
        return jsonResponse({ error: e instanceof Error ? e.message : 'Gagal memperbarui pengguna.' }, errStatus(e) || 400);
      }
    }
    if (request.method === 'DELETE') {
      try {
        return jsonResponse(await deleteAdminUser(env, actorId, targetId));
      } catch (e) {
        return jsonResponse({ error: e instanceof Error ? e.message : 'Gagal menghapus pengguna.' }, errStatus(e) || 400);
      }
    }
    return jsonResponse({ error: 'Metode tidak didukung.' }, 405);
  }

  if (p === '/api/admin/allowlist') {
    if (request.method === 'GET') {
      const [mode, { results }] = await Promise.all([
        getRegistrationMode(env.DB),
        env.DB.prepare('SELECT id, pattern, note, created_at FROM email_allowlist ORDER BY created_at DESC').all<{
          id: string;
          pattern: string;
          note: string;
          created_at: string;
        }>(),
      ]);
      const items: AllowlistItem[] = results.map((r) => ({
        id: r.id,
        pattern: r.pattern,
        note: r.note,
        createdAt: r.created_at,
      }));
      return jsonResponse({ registrationMode: mode, items });
    }
    if (request.method === 'POST') {
      const parsed = await parseJson<{ pattern?: unknown; note?: unknown }>(request);
      if (!parsed.ok) return parsed.response;
      try {
        const pattern = normalizeAllowlistPattern(parsed.data.pattern);
        const note = typeof parsed.data.note === 'string' ? parsed.data.note.trim().slice(0, 160) : '';
        const dup = await env.DB.prepare('SELECT id FROM email_allowlist WHERE pattern = ?')
          .bind(pattern)
          .first<{ id: string }>();
        if (dup) throw httpError(409, 'Pola email tersebut sudah ada di allowlist.');
        const id = randomToken(16);
        const createdAt = new Date().toISOString();
        await env.DB.prepare('INSERT INTO email_allowlist (id, pattern, note, created_by, created_at) VALUES (?, ?, ?, ?, ?)')
          .bind(id, pattern, note, actorId, createdAt)
          .run();
        return jsonResponse({ ok: true, item: { id, pattern, note, createdAt } });
      } catch (e) {
        return jsonResponse({ error: e instanceof Error ? e.message : 'Gagal menambah allowlist.' }, errStatus(e) || 400);
      }
    }
    if (request.method === 'DELETE') {
      const id = url.searchParams.get('id');
      if (!id) return jsonResponse({ error: 'Item allowlist tidak ditemukan.' }, 404);
      const existing = await env.DB.prepare('SELECT id FROM email_allowlist WHERE id = ?').bind(id).first<{ id: string }>();
      if (!existing) return jsonResponse({ error: 'Item allowlist tidak ditemukan.' }, 404);
      await env.DB.prepare('DELETE FROM email_allowlist WHERE id = ?').bind(id).run();
      return jsonResponse({ ok: true });
    }
    return jsonResponse({ error: 'Metode tidak didukung.' }, 405);
  }

  if (p === '/api/admin/settings' && request.method === 'PATCH') {
    const parsed = await parseJson<{ registrationMode?: unknown }>(request);
    if (!parsed.ok) return parsed.response;
    const mode = parsed.data.registrationMode;
    if (typeof mode !== 'string' || !VALID_MODES.has(mode as RegistrationMode)) {
      return jsonResponse({ error: 'Mode pendaftaran tidak valid.' }, 400);
    }
    await env.DB.prepare(
      `INSERT INTO app_settings (key, value, updated_at)
       VALUES ('registration_mode', ?, ?)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    )
      .bind(mode, new Date().toISOString())
      .run();
    return jsonResponse({ ok: true, registrationMode: mode });
  }

  return jsonResponse({ error: 'Endpoint admin tidak ditemukan.' }, 404);
}
