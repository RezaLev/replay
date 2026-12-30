import test from 'node:test';
import assert from 'node:assert/strict';
import { byStatusThenCreated, RUN_ORDER_SQL } from '../shared/runOrder.ts';

test('byStatusThenCreated: failed, unknown, skipped, passed; newest created first inside each status', () => {
  const runs = [
    { id: 'pass-old', status: 'passed', createdAt: '2026-12-30T01:00:00Z', startedAt: '2026-12-30T05:00:00Z' },
    { id: 'pass-new', status: 'passed', createdAt: '2026-12-30T03:00:00Z', startedAt: '2026-12-30T00:00:00Z' },
    { id: 'fail-old', status: 'failed', createdAt: '2026-12-30T00:00:00Z' },
    { id: 'timeout', status: 'timedOut', createdAt: '2026-12-30T02:00:00Z' },
    { id: 'skip', status: 'skipped', createdAt: '2026-12-29T00:00:00Z' },
    { id: 'unknown', status: 'weird', startedAt: '2026-12-28T00:00:00Z' }, // no createdAt: falls back to start time
  ];
  assert.deepEqual(runs.sort(byStatusThenCreated).map((r) => r.id), ['timeout', 'fail-old', 'unknown', 'skip', 'pass-new', 'pass-old']);
});

test('RUN_ORDER_SQL orders by status rank, then created_at newest first', () => {
  assert.match(RUN_ORDER_SQL, /^CASE r\.status WHEN 'failed' THEN 0 .* END, r\.created_at DESC$/);
});
