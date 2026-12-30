import test from 'node:test';
import assert from 'node:assert/strict';
import { formatDateTimeWib, formatDayWib, formatRelDayTimeWib } from '../src/datetime.ts';

test('formatDateTimeWib shows the start date and clock time in WIB', () => {
  assert.equal(formatDateTimeWib('2026-12-23T01:12:03.000Z'), '23 Des 2026 · 08:12:03 WIB');
  assert.equal(formatDateTimeWib('2026-12-22T20:00:00.000Z'), '23 Des 2026 · 03:00:00 WIB'); // crosses midnight in WIB
  assert.equal(formatDateTimeWib(undefined), 'Waktu tidak tersedia');
  assert.equal(formatDateTimeWib('bukan tanggal'), 'Waktu tidak tersedia');
});

test('formatDayWib shows the calendar day in WIB', () => {
  assert.equal(formatDayWib('2026-12-22T20:00:00.000Z'), '23 Des 2026'); // crosses midnight in WIB
  assert.equal(formatDayWib(null), '—');
  assert.equal(formatDayWib('bukan tanggal'), '—');
});

test('formatRelDayTimeWib: relative WIB day + HH:MM, "—" when unknown', () => {
  const now = new Date('2026-12-23T05:00:00.000Z'); // 23 Des 12:00 WIB
  assert.equal(formatRelDayTimeWib('2026-12-23T01:12:03.000Z', now), 'Hari ini · 08:12');
  assert.equal(formatRelDayTimeWib('2026-12-22T20:00:00.000Z', now), 'Hari ini · 03:00'); // 22 Des UTC, 23 Des WIB
  assert.equal(formatRelDayTimeWib('2026-12-22T16:59:00.000Z', now), 'Kemarin · 23:59');
  assert.equal(formatRelDayTimeWib('2026-12-20T03:00:00.000Z', now), '3 hari lalu · 10:00');
  assert.equal(formatRelDayTimeWib('2026-11-02T01:05:00.000Z', now), '2 Nov 2026 · 08:05');
  assert.equal(formatRelDayTimeWib(undefined, now), '—');
  assert.equal(formatRelDayTimeWib('', now), '—');
});
