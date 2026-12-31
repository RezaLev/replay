import type { D1Database, WorkerEnv } from '../env.d.ts';
import { COMMENT_MAX_LENGTH, type Discussion, type StepComment } from '../../shared/comments.ts';
import { mentionedEmails } from '../../shared/mentions.ts';
import { originOk, rateLimited, requireAuth } from './auth.ts';
import { assertRunReadAccess, type AccessActor } from './storage.ts';
import { errStatus, httpError, jsonResponse, randomHex, readBodyText, type ProjectWithRuns } from './types.ts';

/**
 * Replies on the steps of a recording (Diskusi). Everyone who can read the recording with a login can read and write
 * them; public links never get replies, authors or their number (workers/share.ts does not use this module).
 * Rows follow their run through foreign keys: moved with it, deleted with it, kept when it is uploaded again.
 */

const COMMENTS_PER_MINUTE = 30;
/** Keeps one recording's discussion small enough to load at once. */
export const MAX_COMMENTS_PER_RUN = 500;

interface CommentRow {
  id: string;
  step_index: number;
  author_user_id: string | null;
  author: string | null;
  body: string;
  created_at: string;
}

/** Read access to a run that exists and is not in the trash. Returns the folder owner. */
async function readableRun(db: D1Database, projectId: string, runId: string, actor: AccessActor): Promise<{ ownerId: string | null }> {
  const { project } = await assertRunReadAccess(db, projectId, runId, actor);
  const run = await db
    .prepare('SELECT id FROM runs WHERE project_id = ? AND id = ? AND deleted_at IS NULL')
    .bind(projectId, runId)
    .first<{ id: string }>();
  if (!run) throw httpError(404, 'Rekaman atau folder tidak ditemukan.');
  return { ownerId: project.owner_user_id };
}

async function commentRows(db: D1Database, projectId: string, runId: string): Promise<CommentRow[]> {
  const { results } = await db
    .prepare(
      `SELECT c.id, c.step_index, c.author_user_id, u.email AS author, c.body, c.created_at
       FROM step_comments c LEFT JOIN users u ON u.id = c.author_user_id
       WHERE c.project_id = ? AND c.run_id = ?
       ORDER BY c.step_index, c.created_at, c.id`,
    )
    .bind(projectId, runId)
    .all<CommentRow>();
  return results;
}

/**
 * People the actor may mention, without the actor. The owner gets everyone the folder or recording is shared with.
 * Anyone else gets only the owner and people who already wrote here and still have access, so the list never tells a
 * recipient who the other recipients are.
 */
async function mentionable(
  db: D1Database,
  projectId: string,
  runId: string,
  ownerId: string | null,
  actor: AccessActor,
): Promise<{ id: string; email: string }[]> {
  const { results } = await db
    .prepare(
      `SELECT p.id, p.email FROM (
         SELECT u.id, u.email, u.role,
           EXISTS (SELECT 1 FROM user_shares us WHERE us.project_id = ? AND us.shared_with_user_id = u.id
             AND (us.resource_type = 'folder' OR (us.resource_type = 'recording' AND us.run_scope = ?))) AS has_share,
           EXISTS (SELECT 1 FROM step_comments c WHERE c.project_id = ? AND c.run_id = ? AND c.author_user_id = u.id) AS wrote
         FROM users u WHERE u.id != ? AND u.status IN ('active', 'pending')
       ) p
       WHERE p.id = ? OR (p.has_share AND (p.wrote OR ? = 1)) OR (p.role = 'admin' AND p.wrote)
       ORDER BY p.email`,
    )
    .bind(projectId, runId, projectId, runId, actor.userId, ownerId, actor.userId === ownerId ? 1 : 0)
    .all<{ id: string; email: string }>();
  return results;
}

export async function listComments(db: D1Database, actor: AccessActor, projectId: string, runId: string): Promise<Discussion> {
  const { ownerId } = await readableRun(db, projectId, runId, actor);
  const [rows, mentions, people] = await Promise.all([
    commentRows(db, projectId, runId),
    db
      .prepare(
        `SELECT m.comment_id, u.email
         FROM step_comment_mentions m JOIN step_comments c ON c.id = m.comment_id JOIN users u ON u.id = m.user_id
         WHERE c.project_id = ? AND c.run_id = ? ORDER BY u.email`,
      )
      .bind(projectId, runId)
      .all<{ comment_id: string; email: string }>(),
    mentionable(db, projectId, runId, ownerId, actor),
  ]);
  const byComment = new Map<string, string[]>();
  for (const m of mentions.results) byComment.set(m.comment_id, [...(byComment.get(m.comment_id) || []), m.email]);
  return {
    items: rows.map((r) => ({
      id: r.id,
      index: Number(r.step_index),
      author: r.author,
      at: r.created_at,
      text: r.body,
      mentions: byComment.get(r.id) || [],
      canDelete: actor.userId === ownerId || r.author_user_id === actor.userId,
    })),
    people: people.map((p) => p.email),
  };
}

/** Replies for MCP get_recording, which has already checked that the caller may read the recording. */
export async function replyOutline(db: D1Database, projectId: string, runId: string) {
  return (await commentRows(db, projectId, runId)).map((r) => ({
    index: Number(r.step_index),
    author: r.author,
    time: r.created_at,
    text: r.body,
  }));
}

export async function addComment(
  db: D1Database,
  actor: AccessActor & { email: string },
  input: { projectId?: unknown; runId?: unknown; index?: unknown; text?: unknown },
): Promise<StepComment> {
  const { index } = input;
  const projectId = String(input.projectId || '');
  const runId = String(input.runId || '');
  // Control characters other than tab and newline are never typed on purpose, and Postgres refuses NUL.
  const text = typeof input.text === 'string' ? input.text.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim() : '';
  if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index > 9999) throw httpError(400, 'Langkah tidak valid.');
  if (!text) throw httpError(400, 'Balasan wajib diisi.');
  if (text.length > COMMENT_MAX_LENGTH) throw httpError(400, `Balasan maksimal ${COMMENT_MAX_LENGTH} karakter.`);
  const { ownerId } = await readableRun(db, projectId, runId, actor);
  if (await rateLimited(db, `step-comment:${actor.userId}`, COMMENTS_PER_MINUTE)) {
    throw httpError(429, 'Terlalu banyak balasan. Coba lagi sebentar lagi.');
  }
  const count = await db
    .prepare('SELECT COUNT(*) AS n FROM step_comments WHERE project_id = ? AND run_id = ?')
    .bind(projectId, runId)
    .first<{ n: number }>();
  if (Number(count?.n || 0) >= MAX_COMMENTS_PER_RUN) {
    throw httpError(409, `Rekaman ini sudah punya ${MAX_COMMENTS_PER_RUN} balasan. Hapus sebagian dulu.`);
  }

  // Only people from the actor's own list become a mention. Anyone else stays plain text without an error: an error
  // would tell a recipient whether that person has access.
  const people = await mentionable(db, projectId, runId, ownerId, actor);
  const mentions = mentionedEmails(text, people.map((p) => p.email));
  const id = randomHex(16);
  const at = new Date().toISOString();
  await db.batch([
    db
      .prepare('INSERT INTO step_comments (id, project_id, run_id, step_index, author_user_id, body, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind(id, projectId, runId, index, actor.userId, text, at),
    ...people
      .filter((p) => mentions.includes(p.email))
      .map((p) => db.prepare('INSERT INTO step_comment_mentions (comment_id, user_id) VALUES (?, ?)').bind(id, p.id)),
  ]);
  return { id, index, author: actor.email, at, text, mentions, canDelete: true };
}

/** Authors delete their own reply; the folder owner deletes any. Both need current access to the recording. */
export async function deleteComment(db: D1Database, actor: AccessActor, id: string): Promise<void> {
  const row = await db
    .prepare('SELECT project_id, run_id, author_user_id FROM step_comments WHERE id = ?')
    .bind(id)
    .first<{ project_id: string; run_id: string; author_user_id: string | null }>();
  const run = row && (await readableRun(db, row.project_id, row.run_id, actor).catch(() => null));
  if (!row || !run) throw httpError(404, 'Balasan tidak ditemukan.');
  if (run.ownerId !== actor.userId && row.author_user_id !== actor.userId) {
    throw httpError(403, 'Anda hanya dapat menghapus balasan sendiri.');
  }
  await db.prepare('DELETE FROM step_comments WHERE id = ?').bind(id).run();
}

/** Adds the replies to noteCount of the listed runs, with one query for the whole library. */
export async function withReplyCounts(db: D1Database, projects: ProjectWithRuns[], actor: AccessActor): Promise<ProjectWithRuns[]> {
  const { results } = await db
    .prepare(
      `SELECT c.project_id, c.run_id, COUNT(*) AS n
       FROM step_comments c JOIN projects p ON p.id = c.project_id
       WHERE ? = 'admin' OR p.owner_user_id = ? OR EXISTS (
         SELECT 1 FROM user_shares us WHERE us.project_id = c.project_id AND us.shared_with_user_id = ?
       )
       GROUP BY c.project_id, c.run_id`,
    )
    .bind(actor.role, actor.userId, actor.userId)
    .all<{ project_id: string; run_id: string; n: number }>();
  if (!results.length) return projects;
  const counts = new Map(results.map((r) => [`${r.project_id}/${r.run_id}`, Number(r.n)]));
  for (const p of projects) {
    for (const run of [...p.runs, ...p.trash]) run.noteCount = (run.noteCount || 0) + (counts.get(`${p.id}/${run.id}`) || 0);
  }
  return projects;
}

/** /api/replay/comments: GET and POST for a recording, DELETE ?id=. Needs a login session, not an API key. */
export async function handleCommentRoutes(request: Request, url: URL, env: WorkerEnv): Promise<Response | null> {
  if (url.pathname !== '/api/replay/comments') return null;
  if (!['GET', 'POST', 'DELETE'].includes(request.method)) return jsonResponse({ error: 'Metode tidak didukung.' }, 405);
  if (request.method !== 'GET' && !originOk(request)) return jsonResponse({ error: 'Asal permintaan tidak diizinkan.' }, 403);
  const auth = await requireAuth(request, env.DB);
  if ('response' in auth) return auth.response;
  if (auth.cred.via !== 'session') return jsonResponse({ error: 'API key tidak dapat mengakses diskusi. Pakai get_recording lewat MCP untuk membacanya.' }, 403);
  const { id: userId, role, email } = auth.cred.user;
  const actor = { userId, role, email };
  try {
    if (request.method === 'GET') {
      return jsonResponse(await listComments(env.DB, actor, url.searchParams.get('projectId') || '', url.searchParams.get('runId') || ''));
    }
    if (request.method === 'DELETE') {
      await deleteComment(env.DB, actor, url.searchParams.get('id') || '');
      return jsonResponse({ ok: true });
    }
    if (!request.headers.get('content-type')?.startsWith('application/json')) {
      return jsonResponse({ error: 'Format permintaan tidak didukung.' }, 415);
    }
    const raw = await readBodyText(request, 16384);
    if (raw === null) return jsonResponse({ error: 'Permintaan terlalu besar.' }, 413);
    let body: unknown;
    try {
      body = JSON.parse(raw || '{}');
    } catch {
      body = null;
    }
    if (!body || typeof body !== 'object') return jsonResponse({ error: 'Permintaan tidak valid.' }, 400);
    return jsonResponse({ ok: true, item: await addComment(env.DB, actor, body) });
  } catch (e) {
    return jsonResponse({ error: e instanceof Error ? e.message : 'Diskusi tidak dapat dimuat.' }, errStatus(e) || 400);
  }
}
