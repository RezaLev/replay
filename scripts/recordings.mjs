import { readFile, writeFile, rename, mkdir, access, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes, createHash } from 'node:crypto';

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'recordings');
const ID = /^[a-f0-9]{16}$/, RUN = /^[a-f0-9]{20}$/;
export const validIds = (projectId, runId) => ID.test(projectId || '') && RUN.test(runId || '');

let libraryCache = { at: 0, data: null };
export function invalidateLibrary() { libraryCache.at = 0; }

export async function library() {
  if (libraryCache.data && Date.now() - libraryCache.at < 1500) return libraryCache.data;
  const projects = [];
  for (const id of await readdir(root).catch(() => [])) {
    if (!ID.test(id)) continue;
    try {
      const project = JSON.parse(await readFile(path.join(root, id, 'project.json'), 'utf8'));
      const runs = [];
      for (const run of await readdir(path.join(root, id))) {
        if (!RUN.test(run)) continue;
        try {
          const { events, share, ...summary } = JSON.parse(await readFile(path.join(root, id, run, 'run.json'), 'utf8'));
          runs.push({ ...summary, eventCount: Array.isArray(events) ? events.length : 0, noteCount: summary.annotations ? Object.keys(summary.annotations).length : 0, shareVisibility: share?.visibility === 'public' ? 'public' : 'private', shareExpiresAt: share?.expiresAt || null });
        } catch {}
      }
      runs.sort((a, b) => (b.startedAt || '').localeCompare(a.startedAt || ''));
      const trash = [];
      for (const run of await readdir(path.join(root, '.trash', id)).catch(() => [])) {
        if (!RUN.test(run)) continue;
        try { const { events, share, ...summary } = JSON.parse(await readFile(path.join(root, '.trash', id, run, 'run.json'), 'utf8')); trash.push({ ...summary, deleted: true }); } catch {}
      }
      projects.push({ ...project, runs, trash });
    } catch {}
  }
  const sorted = projects.sort((a, b) => a.name.localeCompare(b.name));
  libraryCache = { at: Date.now(), data: sorted };
  return sorted;
}

export async function readRun(projectId, runId, { trash = false } = {}) {
  const dir = trash ? path.join(root, '.trash', projectId, runId) : path.join(root, projectId, runId);
  const record = JSON.parse(await readFile(path.join(dir, 'run.json'), 'utf8'));
  if (record.id !== runId || record.projectId !== projectId) throw Object.assign(new Error('Identitas rekaman tidak sesuai.'), { status: 409 });
  return { record, dir };
}

export async function writeRun(dir, record) {
  const tmp = path.join(dir, `.run-${process.pid}-${Date.now()}.tmp`);
  await writeFile(tmp, JSON.stringify(record, null, 2));
  await rename(tmp, path.join(dir, 'run.json'));
}

export async function shareBaseUrl() {
  let base = '';
  try { base = (await readFile(path.join(root, '..', '.share-public-url'), 'utf8')).trim(); } catch {}
  if (/^https:\/\/[a-z0-9.-]+\.workers\.dev$/.test(base)) return base;
  try {
    const tunnel = JSON.parse(await readFile(path.join(root, '..', '.share-tunnel.json'), 'utf8'));
    if (!/^https:\/\/[a-z0-9-]+\.trycloudflare\.com$/.test(tunnel.url) || !Number.isInteger(tunnel.pid)) throw 0;
    process.kill(tunnel.pid, 0);
    const ready = await fetch('http://127.0.0.1:20241/ready', { signal: AbortSignal.timeout(2000) });
    if (!ready.ok) throw 0;
    return tunnel.url;
  } catch { throw Object.assign(new Error('Server berbagi belum terhubung. Jalankan npm run share terlebih dahulu.'), { status: 503 }); }
}

const PERIODS = { '1d': 86400000, '7d': 604800000, '30d': 2592000000, never: null };
export async function createShareLink(record, expiresIn = '7d') {
  if (record.archivedAt) throw Object.assign(new Error('Pulihkan rekaman dari arsip sebelum membagikannya.'), { status: 409 });
  if (!Object.hasOwn(PERIODS, expiresIn)) throw Object.assign(new Error('Masa berlaku tidak valid.'), { status: 400 });
  const token = randomBytes(32).toString('base64url');
  record.share = { visibility: 'public', tokenHash: createHash('sha256').update(token).digest('hex'), expiresAt: PERIODS[expiresIn] === null ? null : new Date(Date.now() + PERIODS[expiresIn]).toISOString() };
  return { link: `${await shareBaseUrl()}/s/${token}`, expiresAt: record.share.expiresAt };
}
