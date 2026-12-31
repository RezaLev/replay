import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { buildTrends, median, ratePercent, weekBounds, type TrendRun } from '../shared/trends.ts';

const TZ0 = process.env.TZ;
const useZone = (tz: string) => { process.env.TZ = tz; };
afterEach(() => { if (TZ0 === undefined) delete process.env.TZ; else process.env.TZ = TZ0; });

let n = 0;
const run = (startedAt: string | null | undefined, status = 'passed', extra: Partial<TrendRun> = {}): TrendRun =>
  ({ id: `r${++n}`, title: 'a.spec.ts › Suite › Tes', status, startedAt, duration: 1000, ...extra });
const local = (ms: number) => { const d = new Date(ms); return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()} ${d.getDay()} ${d.getHours()}:${d.getMinutes()}`; };
const counts = (runs: TrendRun[], now: string) => buildTrends(runs, new Date(now)).weeks.map((w) => w.total);
/** One passed run per duration, a minute apart, oldest first. */
const passes = (durations: Array<number | null | undefined>, title = 'a.spec.ts › Tes', day = '2026-12-29'): TrendRun[] =>
  durations.map((duration, i) => run(`${day}T01:${String(i).padStart(2, '0')}:00Z`, 'passed', { title, duration }));
const NOW = '2026-12-31T05:00:00Z';

test('weeks start on Monday 00:00 local time, across a year change', () => {
  useZone('Asia/Jakarta');
  // 2026-12-28 is a Monday; Sunday 2027-01-03 still belongs to its week
  for (const now of ['2026-12-27T17:00:00Z', '2026-12-31T05:00:00Z', '2027-01-03T16:59:59Z']) {
    const b = weekBounds(new Date(now));
    assert.equal(b.length, 13);
    assert.equal(local(b[0]), '2026-10-12 1 0:0');
    assert.equal(local(b[11]), '2026-12-28 1 0:0');
    assert.equal(local(b[12]), '2027-1-4 1 0:0');
  }
  assert.equal(local(weekBounds(new Date('2026-12-27T16:59:59Z'))[11]), '2026-12-21 1 0:0');
  assert.equal(local(weekBounds(new Date('2027-01-03T17:00:00Z'))[11]), '2027-1-4 1 0:0');
});

test('a run on either side of Monday midnight lands in its own week, whatever UTC offset it carries', () => {
  useZone('Asia/Jakarta');
  const runs = [
    run('2026-12-27T23:59:59+07:00'), // Sunday
    run('2026-12-28T00:00:00+07:00'), // Monday
    run('2026-12-27T17:00:00Z'), // the same instant
    run('2026-12-28T01:30:00+09:00'), // reads as Monday, is Sunday 23:30 in Jakarta
    run('2027-01-03T23:59:59+07:00'), // Sunday after New Year
  ];
  assert.deepEqual(counts(runs, NOW).slice(-2), [2, 3]);
});

test('the same run falls in another week for a viewer in another time zone', () => {
  const runs = [run('2026-12-27T20:00:00Z')]; // Sunday in New York, Monday in Jakarta
  useZone('Asia/Jakarta');
  assert.deepEqual(counts(runs, NOW).slice(-2), [0, 1]);
  useZone('America/New_York');
  assert.deepEqual(counts(runs, NOW).slice(-2), [1, 0]);
});

test('weeks with a clock change keep Monday midnight', () => {
  useZone('America/New_York'); // clocks go back on Sunday 2026-11-01
  const b = weekBounds(new Date('2026-12-31T12:00:00Z'));
  assert.ok(b.every((ms) => / 1 0:0$/.test(local(ms))));
  const lengths = b.slice(1).map((ms, i) => (ms - b[i]) / 3600_000);
  assert.deepEqual([...new Set(lengths)].sort(), [168, 169]);
});

test('12 weeks, only the last one is current; older and far-future runs and unusable starts are left out', () => {
  useZone('Asia/Jakarta');
  const runs = [
    run('2026-10-11T23:59:59+07:00', 'failed'), run('2026-10-12T00:00:00+07:00', 'failed'),
    run('2027-01-04T00:00:00+07:00', 'failed'), run(null, 'failed'), run(undefined, 'failed'), run('', 'failed'), run('kemarin', 'failed'),
  ];
  const t = buildTrends(runs, new Date(NOW));
  assert.deepEqual(t.weeks.map((w) => w.total), [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual(t.weeks.map((w) => w.current), [...Array(11).fill(false), true]);
  assert.equal(t.failing[0].failed, 1);
  assert.equal(t.total, 1);
});

test('gap, 0% and skipped/unknown attempts', () => {
  useZone('Asia/Jakarta');
  const t = buildTrends([
    run('2026-12-08T03:00:00Z', 'skipped'), run('2026-12-08T03:00:00Z', 'unknown'), // only uncounted attempts: a gap
    run('2026-12-15T03:00:00Z', 'failed'), run('2026-12-15T04:00:00Z', 'skipped'),
    run('2026-12-29T03:00:00Z'), run('2026-12-29T04:00:00Z', 'failed'), run('2026-12-29T05:00:00Z'), run('2026-12-29T05:00:00Z', 'skipped'),
  ], new Date(NOW));
  assert.deepEqual(t.weeks.slice(-4).map((w) => [w.rate, w.passed, w.total]), [[null, 0, 0], [0, 0, 1], [null, 0, 0], [67, 2, 3]]);
  assert.deepEqual([t.failing[0].failed, t.failing[0].attempts], [2, 4]);
});

test('no runs at all', () => {
  const t = buildTrends([], new Date(NOW));
  assert.deepEqual([t.weeks.length, t.total, t.failing, t.slower, t.comparable], [12, 0, [], [], 0]);
  assert.ok(t.weeks.every((w) => w.rate === null));
});

test('ratePercent: 100% and 0% are never the result of rounding', () => {
  assert.deepEqual([ratePercent(999, 1000), ratePercent(1, 1000), ratePercent(5, 5), ratePercent(0, 5), ratePercent(1, 2)], [99, 1, 100, 0, 50]);
});

test('failing tests: top 5 by number of failures, newest failure by instant', () => {
  useZone('Asia/Jakarta');
  const runs: TrendRun[] = [];
  for (let i = 1; i <= 6; i++) for (let k = 0; k < i; k++) runs.push(run(`2026-12-29T0${k}:00:00Z`, 'failed', { title: `t${i}` }));
  runs.push(run('2026-12-29T09:00:00Z', 'passed', { title: 'selalu lulus' }));
  assert.deepEqual(buildTrends(runs, new Date(NOW)).failing.map((f) => [f.title, f.failed]), [['t6', 6], ['t5', 5], ['t4', 4], ['t3', 3], ['t2', 2]]);

  const newest = run('2026-12-29T23:00:00-05:00', 'failed'); // 04:00Z on the 30th, although the string sorts first
  const t = buildTrends([run('2026-12-30T01:00:00Z', 'failed'), newest, run('2026-12-30T10:00:00+07:00', 'failed'), run('2026-12-30T09:00:00Z')], new Date(NOW));
  assert.deepEqual(t.failing, [{ title: newest.title, failed: 3, attempts: 4, lastFailedAt: newest.startedAt, lastFailedRunId: newest.id }]);
});

test('median', () => {
  assert.deepEqual([median([3]), median([10, 1, 9]), median([4, 1, 3, 2]), median([100, 20, 3])], [3, 9, 2.5, 20]);
});

test('slower: median of the newest 5 against the 5 before, older runs ignored, any input order', () => {
  const runs = passes([90_000, 90_000, 4000, 5000, 6000, 5000, 60_000, 8000, 7000, 9000, 8000, 1000]);
  for (const list of [runs, [...runs].reverse()]) {
    assert.deepEqual(buildTrends(list, new Date(NOW)).slower, [{ title: 'a.spec.ts › Tes', before: 5000, after: 8000, increase: 0.6 }]);
  }
});

test('slower: needs 5 newest and at least 3 before them', () => {
  const seven = buildTrends(passes([1000, 1000, 9000, 9000, 9000, 9000, 9000]), new Date(NOW));
  assert.deepEqual([seven.comparable, seven.slower.length], [0, 0]);
  const eight = buildTrends(passes([1000, 1000, 1000, 9000, 9000, 9000, 9000, 9000]), new Date(NOW));
  assert.deepEqual([eight.comparable, eight.slower.length], [1, 1]);
});

test('slower: failed, skipped and untimed runs are not used', () => {
  const runs = passes([2000, 2000, 2000, null, undefined, 0, NaN, 2000, 2000, 2000, 2000, 2000]);
  for (const status of ['failed', 'skipped', 'unknown']) for (let i = 0; i < 5; i++) runs.push(run(`2026-12-30T0${i}:00:00Z`, status, { title: 'a.spec.ts › Tes', duration: 90_000 }));
  const t = buildTrends(runs, new Date(NOW));
  assert.deepEqual([t.comparable, t.slower], [1, []]);
});

test('slower: both thresholds, 20% and 1 second, inclusive', () => {
  const slow = (before: number, after: number) => buildTrends(passes([...Array(5).fill(before), ...Array(5).fill(after)]), new Date(NOW)).slower.length;
  assert.equal(slow(5000, 6000), 1); // exactly 20% and 1 s
  assert.equal(slow(35_000, 42_000), 1); // exactly 20%
  assert.equal(slow(5000, 5999), 0); // under 1 s
  assert.equal(slow(1000, 1999), 0); // +100% but under 1 s
  assert.equal(slow(10_000, 11_999), 0); // under 20%
  assert.equal(slow(8000, 5000), 0); // faster
});

test('slower: top 5 by percentage; tests that no longer run are left out', () => {
  const runs = [1.3, 2, 1.5, 3, 1.4, 1.1, 2.5].flatMap((f) => passes([...Array(5).fill(10_000), ...Array(5).fill(10_000 * f)], `x${f}`));
  runs.push(...passes([...Array(5).fill(1000), ...Array(5).fill(90_000)], 'lama', '2026-08-03'));
  const t = buildTrends(runs, new Date(NOW));
  assert.deepEqual(t.slower.map((s) => s.title), ['x3', 'x2.5', 'x2', 'x1.5', 'x1.4']);
  assert.equal(t.comparable, 7);
});

test('thousands of runs stay fast', () => {
  const start = Date.parse('2026-10-01T00:00:00Z');
  const runs = Array.from({ length: 20_000 }, (_, i) =>
    run(new Date(start + i * 390_000).toISOString(), i % 7 ? 'passed' : 'failed', { title: `t${i % 300}`, duration: 1000 + (i % 900) }));
  const t0 = performance.now();
  const t = buildTrends(runs, new Date(NOW));
  assert.ok(performance.now() - t0 < 1000);
  assert.ok(t.total > 10_000);
  assert.equal(t.comparable, 300);
});
