/**
 * Test history ("Riwayat pengujian"): every attempt of one scenario. A scenario is a run title
 * within one folder (project), the same grouping buildReport uses.
 * Shared by the Worker/Node API (workers/lib/storage.ts), dev mode (scripts/recordings.ts) and the UI.
 */
export const HISTORY_LIMIT = 100;

export interface HistoryAttempt {
  runId: string;
  status: string;
  startedAt: string | null;
  /** Milliseconds, like RunSummary.duration. */
  duration: number | null;
  /** The run the history was requested for. */
  current: boolean;
}

export interface RunHistory {
  projectId: string;
  runId: string;
  title: string;
  /** All readable, non-deleted attempts; `attempts` holds at most HISTORY_LIMIT of them. */
  total: number;
  passed: number;
  failed: number;
  /** Newest first. */
  attempts: HistoryAttempt[];
}

interface AttemptInput {
  id: string;
  status: string;
  startedAt?: string | null;
  createdAt?: string | null;
  duration?: number | null;
}

/** Builds the response from an unsorted, already access-filtered list (dev mode). */
export function buildRunHistory(projectId: string, runId: string, title: string, runs: AttemptInput[]): RunHistory {
  const sorted = [...runs].sort(
    (a, b) =>
      Number(!a.startedAt) - Number(!b.startedAt) ||
      (b.startedAt || '').localeCompare(a.startedAt || '') ||
      (b.createdAt || '').localeCompare(a.createdAt || ''),
  );
  return {
    projectId,
    runId,
    title,
    total: runs.length,
    passed: runs.filter((r) => r.status === 'passed').length,
    failed: runs.filter((r) => r.status === 'failed').length,
    attempts: sorted.slice(0, HISTORY_LIMIT).map((r) => toAttempt(r, runId)),
  };
}

export function toAttempt(r: AttemptInput, currentRunId: string): HistoryAttempt {
  return {
    runId: r.id,
    status: r.status,
    startedAt: r.startedAt || null,
    duration: r.duration === null || r.duration === undefined ? null : Number(r.duration),
    current: r.id === currentRunId,
  };
}
