/**
 * Default order of recording lists: by status (failed, unknown, skipped, passed), then by created time,
 * newest first (when Replay received the recording; start time when that is missing).
 * The API returns runs in this order (dev mode, Worker and Node server); the UI's "Terbaru" uses the same
 * rule so lists merged from several folders keep it. SQL equivalent: RUN_ORDER_SQL (runs aliased as r).
 */
import { normalizeRunStatus } from './status.ts';

const RANK: Record<string, number> = { failed: 0, unknown: 1, skipped: 2, passed: 3 };

export const RUN_ORDER_SQL = `CASE r.status WHEN 'failed' THEN 0 WHEN 'unknown' THEN 1 WHEN 'skipped' THEN 2 ELSE 3 END, r.created_at DESC`;

type Orderable = { status?: string; createdAt?: string | null; startedAt?: string | null };

export function byStatusThenCreated(a: Orderable, b: Orderable) {
  const at = (x: Orderable) => x.createdAt || x.startedAt || '';
  return RANK[normalizeRunStatus(a.status)] - RANK[normalizeRunStatus(b.status)] || at(b).localeCompare(at(a));
}
