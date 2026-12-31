import type { D1Database, EmailMessage, WorkerEnv } from '../env.d.ts';
import { groupBatches, type RunBatch } from '../../shared/batch.ts';
import { cleanEmailInput, escapeHtml, originOk, rateLimited, requireAuth } from './auth.ts';
import { brandFromEnv } from './mailer.ts';
import { assertProjectWriteAccess, type AccessActor } from './storage.ts';
import { errStatus, httpError, jsonResponse, randomToken, readBodyText, sha256Hex } from './types.ts';

/**
 * "Notifikasi email": one email per recipient when a test batch with failures is finished.
 * commitUpload keeps notify_batches.last_activity, sweepBatchEmails (Worker cron / Node timer) does the rest.
 */
export const MAX_NOTIFY_RECIPIENTS = 20;
const SETTINGS_CHANGES_PER_MINUTE = 30;
const QUIET_MS = 10 * 60 * 1000;
/** A batch that could not be mailed for this long (server or mailer down) is dropped, not mailed late. */
const MAX_AGE_MS = 24 * 60 * 60 * 1000;
/** Wait before the 2nd and 3rd attempt of an email the mail server refused; after that it is given up. */
export const RETRY_DELAYS_MS = [5 * 60 * 1000, 30 * 60 * 1000];
const UNSUB_TTL_MS = 365 * 24 * 60 * 60 * 1000;
const LISTED_FAILURES = 10;
/** Work per sweep. Small by default: a Worker invocation on the free plan may run 50 queries. */
const SWEEP_BATCHES = 3;
const SWEEP_EMAILS = 8;

const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
/** Stricter than EMAIL_RE: mailers read `x<a@b.c>` or `a,b@c.d` as address syntax, which would get around an opt-out. */
const ADDRESS_RE = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/;

type NotifyDb = Pick<WorkerEnv, 'DB'>;
type SweepEnv = Pick<WorkerEnv, 'DB' | 'MAILER' | 'SHARE_PUBLIC_URL' | 'APP_NAME' | 'APP_ORG' | 'BATCH_EMAIL_QUIET_MS'>;

// ---- Recipients ----

export interface NotifyRecipient {
  email: string;
  /** user: has a Replay account (login link). outside: gets the folder's public link and an unsubscribe link. */
  kind: 'user' | 'outside';
  /** Only "active" recipients are mailed. */
  state: 'active' | 'no-access' | 'unsubscribed';
}

/** Recipients with their state now: accounts, folder shares and opt-outs change after an address was added. */
async function readRecipients(db: D1Database, projectId: string): Promise<NotifyRecipient[]> {
  const { results } = await db
    .prepare(
      `SELECT r.email, r.user_id, u.status, u.role, o.email AS optout,
              CASE WHEN u.id = p.owner_user_id OR us.id IS NOT NULL THEN 1 ELSE 0 END AS member
       FROM notify_recipients r
       JOIN projects p ON p.id = r.project_id
       LEFT JOIN users u ON u.email = r.email
       LEFT JOIN user_shares us ON us.resource_type = 'folder' AND us.project_id = r.project_id AND us.shared_with_user_id = u.id
       LEFT JOIN notify_optouts o ON o.project_id = r.project_id AND o.email = r.email
       WHERE r.project_id = ?
       ORDER BY r.created_at, r.email`,
    )
    .bind(projectId)
    .all<{ email: string; user_id: string | null; status: string | null; role: string | null; optout: string | null; member: number }>();
  return results.map((r) => {
    // A pending account proves nothing about the address yet: it stays an outside address until it is activated.
    const kind = r.user_id || (r.status && r.status !== 'pending') ? 'user' : 'outside';
    const access = r.status === 'active' && (Number(r.member) === 1 || r.role === 'admin');
    return { email: r.email, kind, state: r.optout ? 'unsubscribed' : kind === 'user' && !access ? 'no-access' : 'active' };
  });
}

export interface NotifySuggestion {
  email: string;
  kind: 'user' | 'outside';
  /** false: a Replay account that has to get the folder shared first. */
  access: boolean;
}

/**
 * Addresses the owner can pick instead of typing them: accounts that already see something of theirs, and outside
 * addresses they mail from another folder. Only an admin, who can list all accounts anyway, is offered the others.
 */
async function readSuggestions(db: D1Database, projectId: string, actor: AccessActor): Promise<NotifySuggestion[]> {
  const optedOut = (email: string) => `EXISTS (SELECT 1 FROM notify_optouts o WHERE o.project_id = ? AND o.email = ${email})`;
  const [users, outside] = await Promise.all([
    db
      .prepare(
        `SELECT s.email, s.access FROM (
           SELECT u.email,
             CASE WHEN u.id = ? OR u.role = 'admin' OR EXISTS (
               SELECT 1 FROM user_shares f WHERE f.resource_type = 'folder' AND f.project_id = ? AND f.shared_with_user_id = u.id
             ) THEN 1 ELSE 0 END AS access
           FROM users u
           WHERE u.status = 'active' AND NOT ${optedOut('u.email')} AND (? = 1 OR u.id = ? OR EXISTS (
             SELECT 1 FROM user_shares k JOIN projects mine ON mine.id = k.project_id
             WHERE k.shared_with_user_id = u.id AND mine.owner_user_id = ?
           ))
         ) s ORDER BY s.access DESC, s.email LIMIT 300`,
      )
      .bind(actor.userId, projectId, projectId, actor.role === 'admin' ? 1 : 0, actor.userId, actor.userId)
      .all<{ email: string; access: number }>(),
    db
      .prepare(
        `SELECT DISTINCT r.email FROM notify_recipients r
         JOIN projects mine ON mine.id = r.project_id AND mine.owner_user_id = ?
         LEFT JOIN users u ON u.email = r.email
         WHERE (u.id IS NULL OR u.status = 'pending') AND NOT ${optedOut('r.email')}
         ORDER BY r.email LIMIT 100`,
      )
      .bind(actor.userId, projectId)
      .all<{ email: string }>(),
  ]);
  const accounts = users.results.map((u): NotifySuggestion => ({ email: u.email, kind: 'user', access: Number(u.access) === 1 }));
  return [
    ...accounts.filter((a) => a.access),
    ...outside.results.map((r): NotifySuggestion => ({ email: r.email, kind: 'outside', access: true })),
    ...accounts.filter((a) => !a.access),
  ];
}

export async function notifySettings(env: Pick<WorkerEnv, 'DB' | 'MAILER'>, projectId: string, actor: AccessActor) {
  await assertProjectWriteAccess(env.DB, projectId, actor);
  const setting = await env.DB.prepare('SELECT enabled FROM folder_notify WHERE project_id = ?').bind(projectId).first<{ enabled: number }>();
  return {
    available: Boolean(env.MAILER),
    enabled: Number(setting?.enabled || 0) === 1,
    max: MAX_NOTIFY_RECIPIENTS,
    recipients: await readRecipients(env.DB, projectId),
  };
}

async function setEnabled(db: D1Database, projectId: string, enabled: boolean): Promise<void> {
  const now = Date.now();
  const iso = new Date(now).toISOString();
  if (enabled) {
    // Switching on again when it is already on keeps enabled_since, so a running batch is not forgotten.
    await db
      .prepare(
        `INSERT INTO folder_notify (project_id, enabled, enabled_since, updated_at) VALUES (?, 1, ?, ?)
         ON CONFLICT (project_id) DO UPDATE SET
           enabled_since = CASE WHEN folder_notify.enabled = 1 THEN folder_notify.enabled_since ELSE excluded.enabled_since END,
           enabled = 1,
           updated_at = excluded.updated_at`,
      )
      .bind(projectId, now, iso)
      .run();
    return;
  }
  await db.batch([
    db.prepare('UPDATE folder_notify SET enabled = 0, updated_at = ? WHERE project_id = ?').bind(iso, projectId),
    db.prepare('DELETE FROM notify_deliveries WHERE project_id = ?').bind(projectId),
  ]);
}

async function addRecipient(db: D1Database, projectId: string, rawEmail: unknown): Promise<NotifyRecipient> {
  const email = cleanEmailInput(rawEmail);
  if (!ADDRESS_RE.test(email)) throw httpError(400, 'Email tidak valid.');
  const account = await db
    .prepare(
      `SELECT u.id FROM users u JOIN projects p ON p.id = ?
       WHERE u.email = ? AND u.status <> 'pending'`,
    )
    .bind(projectId, email)
    .first<{ id: string }>();
  if (account) {
    const access = await db
      .prepare(
        `SELECT u.id FROM users u
         WHERE u.id = ? AND u.status = 'active' AND (
           u.role = 'admin'
           OR EXISTS (SELECT 1 FROM projects p WHERE p.id = ? AND p.owner_user_id = u.id)
           OR EXISTS (SELECT 1 FROM user_shares s WHERE s.resource_type = 'folder' AND s.project_id = ? AND s.shared_with_user_id = u.id))`,
      )
      .bind(account.id, projectId, projectId)
      .first<{ id: string }>();
    if (!access) throw httpError(400, 'Pengguna Replay ini belum punya akses ke folder. Bagikan foldernya dulu, lalu tambahkan lagi.');
  }
  await db
    .prepare(
      `INSERT INTO notify_recipients (project_id, email, user_id, created_at)
       SELECT ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM notify_recipients WHERE project_id = ?) < ${MAX_NOTIFY_RECIPIENTS}
       ON CONFLICT (project_id, email) DO NOTHING`,
    )
    .bind(projectId, email, account?.id ?? null, new Date().toISOString(), projectId)
    .run();
  const added = (await readRecipients(db, projectId)).find((r) => r.email === email);
  if (!added) throw httpError(400, `Maksimal ${MAX_NOTIFY_RECIPIENTS} penerima per folder.`);
  return added;
}

/** /api/replay/notify: GET ?projectId= and POST { projectId, action: enable | disable | add | remove, email }. Folder owner only. */
export async function handleNotifyRoutes(request: Request, url: URL, env: WorkerEnv): Promise<Response | null> {
  if (url.pathname !== '/api/replay/notify') return null;
  if (request.method !== 'GET' && request.method !== 'POST') return jsonResponse({ error: 'Metode tidak didukung.' }, 405);
  const auth = await requireAuth(request, env.DB, request.method === 'GET' ? 'read' : 'share');
  if ('response' in auth) return auth.response;
  const { user } = auth.cred;
  const actor: AccessActor = { userId: user.id, role: user.role };
  try {
    if (request.method === 'GET') {
      const projectId = url.searchParams.get('projectId') || '';
      const settings = await notifySettings(env, projectId, actor); // refuses anyone but the owner
      return jsonResponse({ ...settings, suggestions: await readSuggestions(env.DB, projectId, actor) });
    }

    if (!originOk(request)) return jsonResponse({ error: 'Asal permintaan tidak diizinkan.' }, 403);
    const raw = await readBodyText(request, 16384);
    if (raw === null) return jsonResponse({ error: 'Permintaan terlalu besar.' }, 413);
    const body = JSON.parse(raw || '{}') as { projectId?: unknown; action?: unknown; email?: unknown } | null;
    const projectId = typeof body?.projectId === 'string' ? body.projectId : '';
    const action = body?.action;
    await assertProjectWriteAccess(env.DB, projectId, actor);
    if (await rateLimited(env.DB, `notify-settings:${user.id}`, SETTINGS_CHANGES_PER_MINUTE)) {
      throw httpError(429, 'Terlalu banyak perubahan. Coba lagi sebentar lagi.');
    }
    if ((action === 'enable' || action === 'add') && !env.MAILER) {
      throw httpError(503, 'Layanan email belum dikonfigurasi oleh administrator.');
    }
    let added: NotifyRecipient | undefined;
    if (action === 'enable' || action === 'disable') await setEnabled(env.DB, projectId, action === 'enable');
    else if (action === 'add') added = await addRecipient(env.DB, projectId, body?.email);
    else if (action === 'remove') {
      await env.DB.prepare('DELETE FROM notify_recipients WHERE project_id = ? AND email = ?')
        .bind(projectId, String(body?.email || '').trim().toLowerCase())
        .run();
    } else throw httpError(400, 'Aksi tidak dikenal.');
    return jsonResponse({ ...(await notifySettings(env, projectId, actor)), ...(added ? { added } : {}) });
  } catch (e) {
    const message = e instanceof SyntaxError ? 'Permintaan tidak valid.' : e instanceof Error ? e.message : 'Pengaturan notifikasi gagal.';
    return jsonResponse({ error: message }, errStatus(e) || 400);
  }
}

// ---- Unsubscribe (public page /unsubscribe/<token>) ----

async function lookupUnsubToken(db: D1Database, token: string): Promise<{ projectId: string; folder: string; email: string } | null> {
  if (!TOKEN_RE.test(token)) return null;
  const row = await db
    .prepare(
      `SELECT t.project_id, t.email, p.name FROM notify_unsub_tokens t JOIN projects p ON p.id = t.project_id
       WHERE t.token_hash = ? AND t.expires_at > ?`,
    )
    .bind(await sha256Hex(token), Date.now())
    .first<{ project_id: string; email: string; name: string }>();
  return row ? { projectId: row.project_id, folder: row.name, email: row.email } : null;
}

/** What the confirmation page shows; changes nothing. */
export async function unsubscribeInfo({ DB: db }: NotifyDb, token: string): Promise<{ folder: string; email: string; unsubscribed: boolean } | null> {
  const found = await lookupUnsubToken(db, token);
  if (!found) return null;
  const optout = await db
    .prepare('SELECT email FROM notify_optouts WHERE project_id = ? AND email = ?')
    .bind(found.projectId, found.email)
    .first<{ email: string }>();
  return { folder: found.folder, email: found.email, unsubscribed: Boolean(optout) };
}

export async function unsubscribe({ DB: db }: NotifyDb, token: string): Promise<boolean> {
  const found = await lookupUnsubToken(db, token);
  if (!found) return false;
  await db
    .prepare('INSERT INTO notify_optouts (project_id, email, created_at) VALUES (?, ?, ?) ON CONFLICT (project_id, email) DO NOTHING')
    .bind(found.projectId, found.email, new Date().toISOString())
    .run();
  return true;
}

// ---- Email ----

/** One line of plain text: names come from users and test files, and end up in the subject header. */
const oneLine = (text: string) =>
  text.replace(/[\x00-\x1f\x7f-\x9f\u2028\u2029]+/g, ' ').replace(/[\u202a-\u202e\u2066-\u2069]/g, '').trim();

interface BatchEmail {
  to: string;
  app: string;
  folder: string;
  ownerEmail: string;
  batch: RunBatch;
  /** null: no usable link (public link off or expired, or SHARE_PUBLIC_URL not configured). */
  link: string | null;
  outside: boolean;
  unsubscribeUrl: string | null;
}

export function batchEmail(mail: BatchEmail): EmailMessage {
  const { batch, link, outside, unsubscribeUrl } = mail;
  const folder = oneLine(mail.folder);
  const label = oneLine(batch.label || '') || `Batch ${batch.batchId}`;
  const failed = batch.runs.filter((r) => r.status === 'failed').map((r) => oneLine(r.title));
  const listed = failed.slice(0, LISTED_FAILURES);
  const more = failed.length - listed.length;
  const title = `${batch.failed} tes gagal di folder "${folder}"`;
  const counts = `Berhasil ${batch.passed} · Gagal ${batch.failed}${batch.skipped ? ` · Dilewati ${batch.skipped}` : ''}`;
  const moreText = more > 0 ? `dan ${more} tes gagal lainnya` : '';
  const button = outside ? 'Buka Folder' : 'Buka di Replay';
  const noLink = outside
    ? 'Tautan ke folder ini sedang tidak tersedia. Hubungi pemilik folder bila Anda perlu melihat hasilnya.'
    : `Masuk ke ${mail.app} untuk melihat hasilnya.`;
  const why = outside
    ? `Email ini dikirim karena ${mail.ownerEmail} menambahkan alamat Anda sebagai penerima notifikasi folder ini.`
    : 'Email ini dikirim karena pemilik folder menambahkan Anda sebagai penerima notifikasi.';
  const stop = !outside ? '' : unsubscribeUrl ? 'Berhenti menerima email ini' : 'Untuk berhenti menerima email ini, hubungi pemilik folder.';

  const e = escapeHtml;
  const html = `<div style="font-family:system-ui,-apple-system,sans-serif;max-width:520px;line-height:1.5;color:#1b1f3a">
      <h2 style="margin:0 0 12px">${e(title)}</h2>
      <p>Halo <strong>${e(mail.to)}</strong>,</p>
      <p>Pengujian <strong>${e(label)}</strong> sudah selesai dan ada tes yang gagal.</p>
      <p><strong>${e(counts)}</strong></p>
      <ul style="margin:0 0 16px;padding-left:20px">${listed.map((t) => `<li>${e(t)}</li>`).join('')}${moreText ? `<li style="color:#64748b">${e(moreText)}</li>` : ''}</ul>
      ${
        link
          ? `<p style="margin:20px 0"><a href="${e(link)}" style="display:inline-block;padding:10px 18px;border-radius:8px;background:#4f46e5;color:#fff;text-decoration:none;font-weight:600">${button}</a></p>
      <p style="font-size:13px;color:#64748b">Atau salin tautan: <br><a href="${e(link)}">${e(link)}</a></p>`
          : `<p style="font-size:13px;color:#64748b">${e(noLink)}</p>`
      }
      <p style="font-size:12px;color:#94a3b8">${e(why)}${unsubscribeUrl ? ` <a href="${e(unsubscribeUrl)}" style="color:#64748b">${stop}</a>` : stop ? ` ${stop}` : ''}</p>
    </div>`;
  const text = [
    `Halo ${mail.to},`,
    '',
    `Pengujian ${label} di folder "${folder}" sudah selesai dan ada tes yang gagal.`,
    counts,
    '',
    ...listed.map((t) => `- ${t}`),
    ...(moreText ? [`- ${moreText}`] : []),
    '',
    link || noLink,
    '',
    why,
    ...(stop ? [unsubscribeUrl ? `${stop}: ${unsubscribeUrl}` : stop] : []),
  ].join('\n');
  return {
    to: mail.to,
    subject: `${oneLine(mail.app)}: ${title}`,
    text,
    html,
    ...(unsubscribeUrl
      ? { headers: { 'List-Unsubscribe': `<${unsubscribeUrl}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } }
      : {}),
  };
}

// ---- Sweep ----

/** The batch as the Batch tab shows it: runs in the trash or the archive do not count. */
async function readBatch(db: D1Database, projectId: string, batchId: string): Promise<RunBatch | null> {
  const { results } = await db
    .prepare(
      `SELECT id, title, status, started_at, duration, batch_id, batch_label FROM runs
       WHERE project_id = ? AND batch_id = ? AND deleted_at IS NULL AND archived_at IS NULL`,
    )
    .bind(projectId, batchId)
    .all<{ id: string; title: string; status: string; started_at: string | null; duration: number | null; batch_id: string; batch_label: string | null }>();
  const [batch] = groupBatches(
    results.map((r) => ({ id: r.id, title: r.title, status: r.status, startedAt: r.started_at, duration: r.duration, batchId: r.batch_id, batchLabel: r.batch_label })),
  );
  return batch ?? null;
}

/** Folder facts an email needs; null when the setting is off or the owner's account is not active. */
async function readFolder(db: D1Database, projectId: string, now: number) {
  const row = await db
    .prepare(
      `SELECT p.name, u.email AS owner_email, l.token, l.expires_at
       FROM folder_notify s
       JOIN projects p ON p.id = s.project_id
       JOIN users u ON u.id = p.owner_user_id
       LEFT JOIN project_public_links l ON l.project_id = p.id
       WHERE s.project_id = ? AND s.enabled = 1 AND u.status = 'active'`,
    )
    .bind(projectId)
    .first<{ name: string; owner_email: string; token: string | null; expires_at: string | null }>();
  if (!row) return null;
  const live = row.token && (!row.expires_at || Date.parse(row.expires_at) > now);
  return { name: row.name, ownerEmail: row.owner_email, publicToken: live ? row.token : null };
}

/**
 * Finds finished batches and queues one email per recipient. A batch is finished when its last recording is older
 * than the quiet time and no valid upload session belongs to it. The conditional UPDATE lets exactly one sweep
 * (of any process) claim it, and only when nothing arrived since it was read; the claim is never released.
 */
async function claimFinishedBatches(env: SweepEnv, now: number, limit: number): Promise<void> {
  const { DB: db } = env;
  const quiet = Number(env.BATCH_EMAIL_QUIET_MS) > 0 ? Number(env.BATCH_EMAIL_QUIET_MS) : QUIET_MS;
  const uploading = 'EXISTS (SELECT 1 FROM pending_uploads u WHERE u.project_id = notify_batches.project_id AND u.batch_id = notify_batches.batch_id AND u.expires_at > ?)';
  const { results } = await db
    .prepare(
      `SELECT notify_batches.project_id, notify_batches.batch_id, notify_batches.last_activity
       FROM notify_batches JOIN folder_notify s ON s.project_id = notify_batches.project_id
       WHERE notify_batches.claim_id IS NULL AND notify_batches.last_activity <= ? AND notify_batches.last_activity > ?
         AND s.enabled = 1 AND notify_batches.last_activity >= s.enabled_since AND NOT ${uploading}
       ORDER BY notify_batches.last_activity LIMIT ?`,
    )
    .bind(now - quiet, now - MAX_AGE_MS, now, limit)
    .all<{ project_id: string; batch_id: string; last_activity: number }>();
  for (const b of results) {
    try {
      if (!(await readBatch(db, b.project_id, b.batch_id))?.failed) {
        // Nothing to report. Forgotten rather than claimed: a failure that still arrives in this batch is reported.
        await db
          .prepare('DELETE FROM notify_batches WHERE project_id = ? AND batch_id = ? AND claim_id IS NULL AND last_activity = ?')
          .bind(b.project_id, b.batch_id, b.last_activity)
          .run();
        continue;
      }
      const claimId = randomToken(16);
      await db.batch([
        db
          .prepare(
            `UPDATE notify_batches SET claim_id = ?, claimed_at = ?
             WHERE project_id = ? AND batch_id = ? AND claim_id IS NULL AND last_activity = ? AND NOT ${uploading}`,
          )
          .bind(claimId, now, b.project_id, b.batch_id, b.last_activity, now),
        db
          .prepare(
            `INSERT INTO notify_deliveries (project_id, batch_id, email, attempts, next_attempt_at, created_at)
             SELECT b.project_id, b.batch_id, r.email, 0, b.claimed_at, b.claimed_at
             FROM notify_batches b JOIN notify_recipients r ON r.project_id = b.project_id
             WHERE b.project_id = ? AND b.batch_id = ? AND b.claim_id = ?`,
          )
          .bind(b.project_id, b.batch_id, claimId),
      ]);
    } catch (err) {
      console.error(`sweepBatchEmails: batch ${b.project_id}/${b.batch_id} left for the next sweep`, err);
    }
  }
}

export interface BatchEmailSweepOptions {
  now?: number;
  /** Finished batches looked at in this sweep. */
  batches?: number;
  /** Emails tried in this sweep; the rest waits for the next one. */
  emails?: number;
}

/**
 * Mails every recipient of finished batches with failures. An attempt is claimed in the database before sending, so
 * overlapping sweeps never send the same email twice. A refused email is tried at most 3 times; when the process
 * dies while sending, that one email is not tried again, because it may have gone out.
 */
export async function sweepBatchEmails(env: SweepEnv, opts: BatchEmailSweepOptions = {}): Promise<{ sent: number; failed: number }> {
  const { DB: db, MAILER: mailer } = env;
  const now = opts.now ?? Date.now();
  const result = { sent: 0, failed: 0 };
  await db.batch([
    db.prepare('DELETE FROM notify_batches WHERE claim_id IS NULL AND last_activity <= ?').bind(now - MAX_AGE_MS),
    db.prepare('DELETE FROM notify_deliveries WHERE created_at <= ?').bind(now - MAX_AGE_MS),
    db.prepare('DELETE FROM notify_unsub_tokens WHERE expires_at <= ?').bind(now),
  ]);
  if (!mailer) return result;
  await claimFinishedBatches(env, now, opts.batches ?? SWEEP_BATCHES);

  const { results: due } = await db
    .prepare(
      `SELECT project_id, batch_id, email, attempts FROM notify_deliveries WHERE next_attempt_at <= ?
       ORDER BY next_attempt_at, project_id, batch_id, email LIMIT ?`,
    )
    .bind(now, opts.emails ?? SWEEP_EMAILS)
    .all<{ project_id: string; batch_id: string; email: string; attempts: number }>();

  const configured = (env.SHARE_PUBLIC_URL || '').trim().replace(/\/+$/, '');
  const base = /^https?:\/\/.+/.test(configured) ? configured : null;
  const app = brandFromEnv(env).name;
  const load = async (projectId: string, batchId: string) => {
    const [folder, batch, recipients] = await Promise.all([readFolder(db, projectId, now), readBatch(db, projectId, batchId), readRecipients(db, projectId)]);
    return { folder, batch, recipients };
  };
  const loaded = new Map<string, Awaited<ReturnType<typeof load>>>();

  for (const d of due) {
    const key = [d.project_id, d.batch_id, d.email];
    const where = 'WHERE project_id = ? AND batch_id = ? AND email = ?';
    try {
      const cacheKey = `${d.project_id}/${d.batch_id}`;
      const ctx = loaded.get(cacheKey) ?? (await load(d.project_id, d.batch_id));
      loaded.set(cacheKey, ctx);
      const recipient = ctx.recipients.find((r) => r.email === d.email);
      // Checked again for every attempt: the recipient may have lost access or unsubscribed, the failures may be in the trash.
      if (!ctx.folder || !ctx.batch?.failed || recipient?.state !== 'active') {
        await db.prepare(`DELETE FROM notify_deliveries ${where}`).bind(...key).run();
        continue;
      }
      const attempts = Number(d.attempts) + 1;
      const claim = await db
        .prepare(`UPDATE notify_deliveries SET attempts = ?, next_attempt_at = NULL ${where} AND attempts = ? AND next_attempt_at <= ?`)
        .bind(attempts, ...key, attempts - 1, now)
        .run();
      if (claim.meta?.changes !== 1) continue; // another sweep has it

      try {
        const outside = recipient.kind === 'outside';
        let unsubscribeUrl: string | null = null;
        if (outside && base) {
          const token = randomToken(32);
          await db
            .prepare('INSERT INTO notify_unsub_tokens (token_hash, project_id, email, expires_at, created_at) VALUES (?, ?, ?, ?, ?)')
            .bind(await sha256Hex(token), d.project_id, d.email, now + UNSUB_TTL_MS, new Date(now).toISOString())
            .run();
          unsubscribeUrl = `${base}/unsubscribe/${token}`;
        }
        const path = outside ? ctx.folder.publicToken && `/p/${ctx.folder.publicToken}` : `/folders/${d.project_id}`;
        await mailer.send(
          batchEmail({ to: d.email, app, folder: ctx.folder.name, ownerEmail: ctx.folder.ownerEmail, batch: ctx.batch, link: base && path ? base + path : null, outside, unsubscribeUrl }),
        );
      } catch (err) {
        result.failed++;
        const delay = RETRY_DELAYS_MS[attempts - 1];
        console.error(`sweepBatchEmails: attempt ${attempts} failed for batch ${cacheKey}${delay ? '' : ', giving up'}:`, err);
        if (delay) await db.prepare(`UPDATE notify_deliveries SET next_attempt_at = ? ${where}`).bind(now + delay, ...key).run();
        else await db.prepare(`DELETE FROM notify_deliveries ${where}`).bind(...key).run();
        continue;
      }
      result.sent++;
      await db.prepare(`DELETE FROM notify_deliveries ${where}`).bind(...key).run();
    } catch (err) {
      console.error(`sweepBatchEmails: delivery for batch ${d.project_id}/${d.batch_id} skipped`, err);
    }
  }
  return result;
}
