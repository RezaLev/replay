import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeRunStatus } from '../shared/status.ts';

test('normalizeRunStatus never turns a non-passing Playwright status into passed', () => {
  assert.equal(normalizeRunStatus('passed'), 'passed');
  assert.equal(normalizeRunStatus('failed'), 'failed');
  assert.equal(normalizeRunStatus('skipped'), 'skipped');
  assert.equal(normalizeRunStatus('timedOut'), 'failed');
  assert.equal(normalizeRunStatus('interrupted'), 'failed');
  assert.equal(normalizeRunStatus(undefined), 'unknown');
  assert.equal(normalizeRunStatus('weird'), 'unknown');
});
