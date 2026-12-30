/**
 * Test batches: the runs uploaded by one test invocation (one `collect.py` call, one CI job).
 * Uploaders send an optional batchId + batchLabel with upload init; runs without a batchId are
 * grouped under "Tanpa batch" in the UI rather than guessed from report_title.
 * Shared by the Worker/Node API (workers/lib/storage.ts), dev mode (scripts/recordings.ts) and the UI.
 */
export const BATCH_ID_RE = /^[A-Za-z0-9._:-]{1,64}$/;
export const BATCH_LABEL_MAX = 200;

/**
 * Validates the optional batch fields of an upload. Returns null when batchId is present but invalid.
 * An absent/empty batchId means "no batch" (the label is dropped too, it means nothing on its own).
 */
export function parseBatch(batchId: unknown, batchLabel: unknown): { batchId: string | null; batchLabel: string | null } | null {
  if (batchId === undefined || batchId === null || batchId === '') return { batchId: null, batchLabel: null };
  if (typeof batchId !== 'string' || !BATCH_ID_RE.test(batchId)) return null;
  const label = typeof batchLabel === 'string' ? batchLabel.trim().slice(0, BATCH_LABEL_MAX) : '';
  return { batchId, batchLabel: label || null };
}

export const INVALID_BATCH_MESSAGE = 'batchId tidak valid (maks. 64 karakter: huruf, angka, . _ : -).';

export interface BatchRunInput {
  id: string;
  title: string;
  status: string;
  startedAt?: string | null;
  duration?: number | null;
  batchId?: string | null;
  batchLabel?: string | null;
}

export interface BatchRun {
  runId: string;
  title: string;
  status: string;
  startedAt: string | null;
  duration: number | null;
}

export interface RunBatch {
  /** null = the "Tanpa batch" group (runs uploaded without a batchId). */
  batchId: string | null;
  label: string | null;
  /** Earliest start among the batch's runs. */
  startedAt: string | null;
  /**
   * Latest moment the batch is known to have been running (ISO, UTC): the latest startedAt + duration, which is not
   * necessarily the run that started last (parallel workers). Exact only when unknownEnds is 0; otherwise the batch
   * ended at this time or later. null = no run has a known end.
   */
  endedAt: string | null;
  /** Runs without a usable start or duration, so their end is unknown. */
  unknownEnds: number;
  total: number;
  passed: number;
  failed: number;
  skipped: number;
  /** Oldest first: the order the scenarios ran in. */
  runs: BatchRun[];
}

const byStart = (a: { startedAt: string | null }, b: { startedAt: string | null }) =>
  Number(!a.startedAt) - Number(!b.startedAt) || (a.startedAt || '').localeCompare(b.startedAt || '');

/** ISO timestamp -> epoch ms, null when missing or unparsable. Uploaders may send any UTC offset, so compare instants, not strings. */
const instant = (iso: string | null | undefined): number | null => {
  const ms = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(ms) ? ms : null;
};

/** End of one run in epoch ms; null when its start or duration is missing or not a usable number. */
function runEnd(start: number | null, duration: number | null | undefined): number | null {
  if (start === null || typeof duration !== 'number' || !(duration >= 0)) return null;
  const end = new Date(start + duration).getTime(); // NaN past the Date range (absurd durations)
  return Number.isFinite(end) ? end : null;
}

/** Fills endedAt/unknownEnds from the batch's runs. */
function setEnd(g: RunBatch): void {
  let known = false;
  let latest = -Infinity;
  for (const r of g.runs) {
    const start = instant(r.startedAt);
    const end = runEnd(start, r.duration);
    if (end === null) g.unknownEnds++;
    else known = true;
    // a run without a duration still proves that the batch was running when it started
    latest = Math.max(latest, end ?? start ?? -Infinity);
  }
  g.endedAt = known ? new Date(latest).toISOString() : null;
}

/** Groups already access-filtered runs by batchId: batches with failures first, then newest first; "Tanpa batch" last.
 * Runs inside a batch stay in the order they ran (the "Putar semua" order). */
export function groupBatches(runs: BatchRunInput[]): RunBatch[] {
  const groups = new Map<string | null, RunBatch>();
  for (const r of runs) {
    const key = r.batchId || null;
    let g = groups.get(key);
    if (!g) {
      g = { batchId: key, label: null, startedAt: null, endedAt: null, unknownEnds: 0, total: 0, passed: 0, failed: 0, skipped: 0, runs: [] };
      groups.set(key, g);
    }
    if (!g.label && r.batchLabel) g.label = r.batchLabel;
    const startedAt = r.startedAt || null;
    const start = instant(startedAt);
    if (start !== null && start < (instant(g.startedAt) ?? Infinity)) g.startedAt = startedAt;
    g.total++;
    if (r.status === 'passed') g.passed++;
    else if (r.status === 'failed') g.failed++;
    else if (r.status === 'skipped') g.skipped++;
    g.runs.push({ runId: r.id, title: r.title, status: r.status, startedAt, duration: r.duration ?? null });
  }
  for (const g of groups.values()) {
    g.runs.sort(byStart);
    setEnd(g);
  }
  const unbatched = groups.get(null);
  groups.delete(null);
  const batches = [...groups.values()].sort(
    (a, b) => Number(!a.failed) - Number(!b.failed) || Number(!a.startedAt) - Number(!b.startedAt) || (instant(b.startedAt) ?? 0) - (instant(a.startedAt) ?? 0),
  );
  return unbatched ? [...batches, unbatched] : batches;
}
