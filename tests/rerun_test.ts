import test from 'node:test';
import assert from 'node:assert/strict';
import { rerunCommand, RERUN_GREP_MAX } from '../shared/report/rerun.ts';
import { isAppium } from '../shared/recordingKind.ts';

test('rerunCommand: files + grep of test names, Windows paths, regex chars and quotes', () => {
  const r = rerunCommand([
    'components\\components.spec.ts › search filters the fruit list',
    'components\\components.spec.ts › Dialog › price (Rp 3.000) is it\'s ok?',
    'auth/login.spec.ts › login',
    'auth/login.spec.ts › login', // duplicate attempt
  ]);
  assert.deepEqual(r, {
    command: "npx playwright test 'components/components.spec.ts' 'auth/login.spec.ts' --grep "
      + "'search filters the fruit list$|price \\(Rp 3\\.000\\) is it.s ok\\?$|login$'",
    count: 3,
    grep: true,
  });
});

test('rerunCommand: nothing to re-run -> null; over the cap -> files only', () => {
  assert.equal(rerunCommand([]), null);
  assert.equal(rerunCommand(['  ']), null);
  const many = Array.from({ length: RERUN_GREP_MAX + 1 }, (_, i) => `a.spec.ts › t${i}`);
  assert.deepEqual(rerunCommand(many), { command: "npx playwright test 'a.spec.ts'", count: RERUN_GREP_MAX + 1, grep: false });
});

test('isAppium: only .mp4 recordings (or the flag of public pages); no video stays Playwright', () => {
  assert.equal(isAppium({ video: '/replay-files/p/r/video.mp4' }), true);
  assert.equal(isAppium({ video: '/replay-files/p/r/video.webm' }), false);
  assert.equal(isAppium({ video: null }), false);
  assert.equal(isAppium({ video: '/api/public/t/video/r', appium: true }), true);
  assert.equal(isAppium({ video: '/api/public/t/video/r', appium: false }), false);
});
