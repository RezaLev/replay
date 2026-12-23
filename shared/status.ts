/**
 * Map a Playwright test status to the statuses Replay stores.
 * Playwright reports 'timedOut' and 'interrupted' for runs that did not pass; those must never
 * show as "Berhasil". Missing or unrecognised values become 'unknown' (never 'passed').
 */
export type RunStatus = 'passed' | 'failed' | 'skipped' | 'unknown';

export function normalizeRunStatus(value: unknown): RunStatus {
  switch (value) {
    case 'passed':
    case 'failed':
    case 'skipped':
    case 'unknown':
      return value;
    case 'timedOut':
    case 'interrupted':
      return 'failed';
    default:
      return 'unknown';
  }
}
