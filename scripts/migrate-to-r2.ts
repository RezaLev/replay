import { readdir, readFile, stat, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { presignR2PutUrl, type R2S3Credentials } from '../workers/lib/sigv4.ts';
import type { ProjectMeta, RunRecord } from './types.ts';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const recordingsDir = process.env.REPLAY_RECORDINGS_DIR || path.join(rootDir, 'recordings');
const authFile = process.env.REPLAY_AUTH_FILE || path.join(rootDir, 'data', 'auth.json');

const ID_RE = /^[a-f0-9]{16}$/;
const RUN_RE = /^[a-f0-9]{20}$/;

function sqlLiteral(val: string | number | null | undefined): string {
  if (val === null || val === undefined) return 'NULL';
  if (typeof val === 'number') return Number.isFinite(val) ? String(val) : 'NULL';
  return `'${String(val).replace(/'/g, "''")}'`;
}

export interface MigrationPlan {
  sql: string;
  uploads: { key: string; filePath: string; contentType: string; bytes: number }[];
  counts: { users: number; sessions: number; keys: number; projects: number; runs: number; shares: number };
  warnings: string[];
}

export async function buildMigrationPlan(recRoot = recordingsDir, authPath = authFile): Promise<MigrationPlan> {
  const stmts: string[] = [];
  const uploads: MigrationPlan['uploads'] = [];
  const warnings: string[] = [];
  const counts = { users: 0, sessions: 0, keys: 0, projects: 0, runs: 0, shares: 0 };

  // 1. Auth DB
  try {
    const auth = JSON.parse(await readFile(authPath, 'utf8')) as {
      users?: { id: string; email: string; salt: string; passwordHash: string; iterations?: number; createdAt: string }[];
      sessions?: { tokenHash: string; userId: string; expiresAt: number }[];
      keys?: {
        id: string;
        userId: string;
        name: string;
        prefix: string;
        keyHash: string;
        scopes: string[];
        lastUsedAt: string | null;
        revokedAt: string | null;
        createdAt: string;
      }[];
    };
    for (const u of auth.users || []) {
      const iters = Number(u.iterations || 210000);
      if (iters > 100000) {
        warnings.push(
          `User "${u.email}" masih memakai PBKDF2 ${iters} iterasi (batas Cloudflare Workers WebCrypto: 100000). Login ulang sekali di dev server lokal sebelum migrasi agar hash otomatis diperbarui ke 100000.`,
        );
      }
      stmts.push(
        `INSERT OR REPLACE INTO users (id, email, salt, password_hash, iterations, created_at) VALUES (${[
          sqlLiteral(u.id),
          sqlLiteral(u.email),
          sqlLiteral(u.salt),
          sqlLiteral(u.passwordHash),
          sqlLiteral(iters),
          sqlLiteral(u.createdAt),
        ].join(', ')});`,
      );
      counts.users++;
    }
    const now = Date.now();
    for (const s of auth.sessions || []) {
      if (s.expiresAt <= now) continue;
      stmts.push(
        `INSERT OR REPLACE INTO sessions (token_hash, user_id, expires_at) VALUES (${[
          sqlLiteral(s.tokenHash),
          sqlLiteral(s.userId),
          sqlLiteral(s.expiresAt),
        ].join(', ')});`,
      );
      counts.sessions++;
    }
    for (const k of auth.keys || []) {
      stmts.push(
        `INSERT OR REPLACE INTO api_keys (id, user_id, name, prefix, key_hash, scopes, last_used_at, revoked_at, created_at) VALUES (${[
          sqlLiteral(k.id),
          sqlLiteral(k.userId),
          sqlLiteral(k.name),
          sqlLiteral(k.prefix),
          sqlLiteral(k.keyHash),
          sqlLiteral(JSON.stringify(k.scopes || [])),
          sqlLiteral(k.lastUsedAt),
          sqlLiteral(k.revokedAt),
          sqlLiteral(k.createdAt),
        ].join(', ')});`,
      );
      counts.keys++;
    }
  } catch (e) {
    if ((e as { code?: string }).code !== 'ENOENT') throw e;
  }

  // 2. Projects + active runs + legacy .trash runs
  const nowIso = new Date().toISOString();
  const collectRun = async (projectId: string, runId: string, dir: string, deletedAt: string | null) => {
    const runPath = path.join(dir, 'run.json');
    let record: RunRecord;
    try {
      record = JSON.parse(await readFile(runPath, 'utf8')) as RunRecord;
    } catch {
      return;
    }
    const runStat = await stat(runPath);
    uploads.push({
      key: `recordings/${projectId}/${runId}/run.json`,
      filePath: runPath,
      contentType: 'application/json; charset=utf-8',
      bytes: runStat.size,
    });

    let videoExt: 'webm' | 'mp4' | null = null;
    let videoKey: string | null = null;
    let videoBytes = 0;
    if (record.video?.endsWith('.mp4')) videoExt = 'mp4';
    else if (record.video?.endsWith('.webm')) videoExt = 'webm';
    if (videoExt) {
      const vPath = path.join(dir, `video.${videoExt}`);
      try {
        const vStat = await stat(vPath);
        if (vStat.isFile()) {
          videoKey = `recordings/${projectId}/${runId}/video.${videoExt}`;
          videoBytes = vStat.size;
          uploads.push({
            key: videoKey,
            filePath: vPath,
            contentType: videoExt === 'mp4' ? 'video/mp4' : 'video/webm',
            bytes: vStat.size,
          });
        }
      } catch {}
    }

    const eventCount = Array.isArray(record.events) ? record.events.length : 0;
    const noteCount = record.annotations ? Object.keys(record.annotations).length : 0;
    const annotationsJson = record.annotations ? JSON.stringify(record.annotations) : null;
    stmts.push(
      `INSERT OR REPLACE INTO runs (project_id, id, title, report_title, batch_id, batch_label, status, started_at, duration, approximate, video_start, video_key, video_ext, video_bytes, event_count, note_count, annotations, archived_at, deleted_at, created_at) VALUES (${[
        sqlLiteral(projectId),
        sqlLiteral(runId),
        sqlLiteral(record.title || runId),
        sqlLiteral(record.reportTitle ?? null),
        sqlLiteral(record.batchId ?? null),
        sqlLiteral(record.batchLabel ?? null),
        sqlLiteral(record.status || 'unknown'),
        sqlLiteral(record.startedAt ?? null),
        sqlLiteral(record.duration ?? null),
        record.approximate ? 1 : 0,
        sqlLiteral(record.videoStart ?? null),
        sqlLiteral(videoKey),
        sqlLiteral(videoExt),
        videoBytes,
        eventCount,
        noteCount,
        sqlLiteral(annotationsJson),
        sqlLiteral(record.archivedAt ?? null),
        sqlLiteral(deletedAt),
        sqlLiteral(record.startedAt || nowIso),
      ].join(', ')});`,
    );
    counts.runs++;

    if (!deletedAt && record.share?.visibility === 'public' && record.share.tokenHash) {
      stmts.push(
        `INSERT OR REPLACE INTO shares (token_hash, project_id, run_id, visibility, expires_at, created_at) VALUES (${[
          sqlLiteral(record.share.tokenHash),
          sqlLiteral(projectId),
          sqlLiteral(runId),
          sqlLiteral('public'),
          sqlLiteral(record.share.expiresAt ?? null),
          sqlLiteral(nowIso),
        ].join(', ')});`,
      );
      counts.shares++;
    }
  };

  for (const projectId of await readdir(recRoot).catch(() => [] as string[])) {
    if (!ID_RE.test(projectId)) continue;
    const projDir = path.join(recRoot, projectId);
    let project: ProjectMeta;
    try {
      project = JSON.parse(await readFile(path.join(projDir, 'project.json'), 'utf8')) as ProjectMeta;
    } catch {
      continue;
    }
    stmts.push(
      `INSERT OR REPLACE INTO projects (id, name, path, created_at) VALUES (${[
        sqlLiteral(project.id || projectId),
        sqlLiteral(project.name || projectId),
        sqlLiteral(project.path || ''),
        sqlLiteral(nowIso),
      ].join(', ')});`,
    );
    counts.projects++;

    for (const runId of await readdir(projDir).catch(() => [] as string[])) {
      if (RUN_RE.test(runId)) await collectRun(projectId, runId, path.join(projDir, runId), null);
    }
    const trashProjDir = path.join(recRoot, '.trash', projectId);
    for (const runId of await readdir(trashProjDir).catch(() => [] as string[])) {
      if (RUN_RE.test(runId)) await collectRun(projectId, runId, path.join(trashProjDir, runId), nowIso);
    }
  }

  return { sql: `${stmts.join('\n')}\n`, uploads, counts, warnings };
}

async function uploadToR2(creds: R2S3Credentials, uploads: MigrationPlan['uploads']): Promise<void> {
  for (let i = 0; i < uploads.length; i++) {
    const item = uploads[i];
    const url = await presignR2PutUrl(creds, item.key, 600);
    const body = await readFile(item.filePath);
    const res = await fetch(url, {
      method: 'PUT',
      headers: { 'Content-Type': item.contentType },
      body,
    });
    if (!res.ok) {
      throw new Error(`Upload R2 gagal (${res.status}) untuk ${item.key}: ${await res.text()}`);
    }
    console.log(`[${i + 1}/${uploads.length}] Uploaded ${item.key} (${item.bytes} bytes)`);
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const sqlOnly = args.includes('--sql-only');
  const outIdx = args.indexOf('--sql-out');
  const sqlOut = outIdx >= 0 && args[outIdx + 1] ? path.resolve(args[outIdx + 1]) : path.join(rootDir, 'workers', 'seed.sql');

  const plan = await buildMigrationPlan();
  const totalBytes = plan.uploads.reduce((acc, u) => acc + u.bytes, 0);
  console.log(
    `Migration plan: ${plan.counts.users} user, ${plan.counts.keys} API key, ${plan.counts.projects} folder, ${plan.counts.runs} rekaman, ${plan.counts.shares} share link, ${plan.uploads.length} objek R2 (${(totalBytes / 1024 / 1024).toFixed(2)} MB).`,
  );
  for (const w of plan.warnings) console.warn(`PERINGATAN: ${w}`);

  if (dryRun) return;

  await mkdir(path.dirname(sqlOut), { recursive: true });
  await writeFile(sqlOut, plan.sql, 'utf8');
  console.log(`SQL D1 tersimpan ke ${path.relative(rootDir, sqlOut)}`);

  if (!sqlOnly) {
    const accountId = process.env.R2_ACCOUNT_ID || '';
    const bucketName = process.env.R2_BUCKET_NAME || '';
    const accessKeyId = process.env.R2_ACCESS_KEY_ID || '';
    const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY || '';
    if (!accountId || !bucketName || !accessKeyId || !secretAccessKey) {
      console.log('Lewati upload R2 (set R2_ACCOUNT_ID, R2_BUCKET_NAME, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY untuk mengunggah objek).');
    } else {
      await uploadToR2({ accountId, bucketName, accessKeyId, secretAccessKey }, plan.uploads);
    }
  }

  console.log('\nLangkah berikutnya di terminal saat wrangler sudah siap:');
  console.log('  wrangler d1 execute replay-db --remote --file=workers/schema.sql');
  console.log(`  wrangler d1 execute replay-db --remote --file=${path.relative(rootDir, sqlOut)}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
