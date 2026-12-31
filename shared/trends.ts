/**
 * Folder trends ("Tren" tab): success rate per week, the tests that fail most often and the tests that are getting
 * slower. Pure and computed in the browser from the library payload, like shared/batch.ts. A test is a run title
 * within one folder, the same grouping the Skema tab and Riwayat pengujian use.
 */
export const TREND_WEEKS = 12;
export const TREND_TOP = 5;
/** Getting slower: the newest passed runs against the ones just before them. */
export const SLOW_GROUP = 5;
export const SLOW_GROUP_MIN = 3;
export const SLOW_MIN_RATIO = 0.2;
export const SLOW_MIN_MS = 1000;

export interface TrendRun {
  id: string;
  title: string;
  status: string;
  startedAt?: string | null;
  /** Milliseconds, like RunSummary.duration. */
  duration?: number | null;
}

export interface TrendWeek {
  /** Monday 00:00 local time, epoch ms. */
  start: number;
  /** Next Monday 00:00 local time (exclusive), epoch ms. */
  end: number;
  passed: number;
  /** Passed + failed; skipped and unknown attempts do not count. */
  total: number;
  /** Whole percent; null = no results that week (a gap, not 0%). */
  rate: number | null;
  /** The week that is still running. */
  current: boolean;
}

export interface FailingTest {
  title: string;
  failed: number;
  /** Passed + failed. */
  attempts: number;
  lastFailedAt: string;
  lastFailedRunId: string;
}

export interface SlowerTest {
  title: string;
  /** Median duration in ms. */
  before: number;
  after: number;
  /** (after - before) / before. */
  increase: number;
}

export interface Trends {
  /** Oldest first, always TREND_WEEKS long. */
  weeks: TrendWeek[];
  /** Passed + failed over all weeks. */
  total: number;
  failing: FailingTest[];
  slower: SlowerTest[];
  /** Tests with enough passed runs to compare: 0 means "too little data", not "nothing got slower". */
  comparable: number;
}

/** Whole percent, but 100 only when nothing failed and 0 only when nothing passed. */
export function ratePercent(passed: number, total: number): number {
  const pct = Math.round((passed / total) * 100);
  return passed < total && pct === 100 ? 99 : passed > 0 && pct === 0 ? 1 : pct;
}

export function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/** Week starts (Monday 00:00, local time) of the last `count` weeks plus the end of the current one, oldest first. */
export function weekBounds(now: Date, count = TREND_WEEKS): number[] {
  const monday = now.getDate() - ((now.getDay() + 6) % 7);
  // calendar arithmetic, not 7 * 24 h: a week with a clock change is shorter or longer
  return Array.from({ length: count + 1 }, (_, i) => new Date(now.getFullYear(), now.getMonth(), monday + (i - count + 1) * 7).getTime());
}

interface Timed { run: TrendRun; at: number }

/** Compares one test's passed, timed runs (any order). null = too few runs to compare. */
function compareDurations(passed: Timed[]): { before: number; after: number } | null {
  if (passed.length < SLOW_GROUP + SLOW_GROUP_MIN) return null;
  const ms = [...passed].sort((a, b) => b.at - a.at).slice(0, SLOW_GROUP * 2).map((x) => x.run.duration as number);
  return { after: median(ms.slice(0, SLOW_GROUP)), before: median(ms.slice(SLOW_GROUP)) };
}

/** `runs` must already be access-filtered, without archived or trashed runs. Weeks follow the local time zone. */
export function buildTrends(runs: TrendRun[], now: Date = new Date()): Trends {
  const bounds = weekBounds(now);
  const windowStart = bounds[0];
  const windowEnd = bounds[TREND_WEEKS];
  const weeks: TrendWeek[] = bounds.slice(0, -1).map((start, i) => ({
    start, end: bounds[i + 1], passed: 0, total: 0, rate: null, current: i === TREND_WEEKS - 1,
  }));
  const failing = new Map<string, FailingTest & { at: number }>();
  const timed = new Map<string, Timed[]>();

  for (const run of runs) {
    if (run.status !== 'passed' && run.status !== 'failed') continue;
    // uploaders may send any UTC offset: compare instants, not strings
    const at = run.startedAt ? Date.parse(run.startedAt) : NaN;
    if (!(at < windowEnd)) continue; // no usable start, or a clock that is weeks ahead
    const ok = run.status === 'passed';

    if (ok && typeof run.duration === 'number' && run.duration > 0 && Number.isFinite(run.duration)) {
      const list = timed.get(run.title);
      if (list) list.push({ run, at });
      else timed.set(run.title, [{ run, at }]);
    }

    if (at < windowStart) continue;
    const week = weeks[bounds.findIndex((b) => at < b) - 1];
    week.total++;
    if (ok) week.passed++;
    let test = failing.get(run.title);
    if (!test) failing.set(run.title, (test = { title: run.title, failed: 0, attempts: 0, lastFailedAt: '', lastFailedRunId: '', at: -Infinity }));
    test.attempts++;
    if (!ok) {
      test.failed++;
      if (at > test.at) Object.assign(test, { at, lastFailedAt: run.startedAt, lastFailedRunId: run.id });
    }
  }
  for (const w of weeks) if (w.total) w.rate = ratePercent(w.passed, w.total);

  let comparable = 0;
  const slower: SlowerTest[] = [];
  for (const [title, passed] of timed) {
    if (!passed.some((x) => x.at >= windowStart)) continue; // not run any more: old news
    const d = compareDurations(passed);
    if (!d) continue;
    comparable++;
    const extra = d.after - d.before;
    const increase = extra / d.before;
    if (extra >= SLOW_MIN_MS && increase >= SLOW_MIN_RATIO) slower.push({ title, ...d, increase });
  }

  return {
    weeks,
    total: weeks.reduce((n, w) => n + w.total, 0),
    failing: [...failing.values()]
      .filter((t) => t.failed)
      .sort((a, b) => b.failed - a.failed || a.attempts - b.attempts || b.at - a.at)
      .slice(0, TREND_TOP)
      .map(({ at: _at, ...t }) => t),
    slower: slower.sort((a, b) => b.increase - a.increase).slice(0, TREND_TOP),
    comparable,
  };
}
