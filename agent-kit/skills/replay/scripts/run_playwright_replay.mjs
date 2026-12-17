#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

function parseArgs(argv) {
  let title = 'Pengujian Playwright';
  let projectRoot = process.cwd();
  let runner = 'npx playwright';
  const sep = argv.indexOf('--');
  const head = sep >= 0 ? argv.slice(0, sep) : argv;
  const pwArgs = sep >= 0 ? argv.slice(sep + 1) : [];

  for (let i = 0; i < head.length; i++) {
    const a = head[i];
    if (a === '--title' && head[i + 1]) title = head[++i];
    else if (a === '--project-root' && head[i + 1]) projectRoot = path.resolve(head[++i]);
    else if (a === '--runner' && head[i + 1]) runner = head[++i];
    else if (a === '-h' || a === '--help') {
      console.log(
        'Pemakaian: node run_playwright_replay.mjs [--title "Judul"] [--project-root /path/repo] [--runner "npx playwright"] -- [argumen playwright...]',
      );
      process.exit(0);
    }
  }
  return { title, projectRoot, runner, pwArgs };
}

const { title, projectRoot, runner, pwArgs } = parseArgs(process.argv.slice(2));
const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const collectPy = path.join(scriptDir, 'collect.py');
if (!existsSync(collectPy)) {
  console.error(`collect.py tidak ditemukan di ${collectPy}`);
  process.exit(1);
}

const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'replay-pw-'));
const reportPath = path.join(tmpDir, 'report.json');
const resultsDir = path.join(tmpDir, 'results');

let exitCode = 1;
try {
  const [cmd, ...runnerArgs] = runner.trim().split(/\s+/);
  const hasTraceFlag = pwArgs.some((a) => a === '--trace' || a.startsWith('--trace='));
  const hasReporterFlag = pwArgs.some((a) => a === '--reporter' || a.startsWith('--reporter='));
  const hasOutputFlag = pwArgs.some((a) => a === '--output' || a.startsWith('--output='));

  const finalPwArgs = [
    ...runnerArgs,
    'test',
    ...(hasTraceFlag ? [] : ['--trace=on']),
    ...(hasReporterFlag ? [] : ['--reporter=json']),
    ...(hasOutputFlag ? [] : [`--output=${resultsDir}`]),
    ...pwArgs,
  ];

  const pwRes = spawnSync(cmd, finalPwArgs, {
    cwd: process.cwd(),
    stdio: 'inherit',
    env: {
      ...process.env,
      REPLAY_RECORD: '1',
      PLAYWRIGHT_JSON_OUTPUT_NAME: reportPath,
      PW_TEST_HTML_REPORT_OPEN: 'never',
    },
  });
  exitCode = pwRes.status ?? 1;

  if (existsSync(reportPath)) {
    const colRes = spawnSync('python3', [collectPy, reportPath, projectRoot, title], {
      cwd: process.cwd(),
      stdio: 'inherit',
      env: process.env,
    });
    if (colRes.status && exitCode === 0) exitCode = colRes.status;
  } else {
    console.error('Replay: report.json tidak dihasilkan oleh Playwright.');
  }
} finally {
  rmSync(tmpDir, { recursive: true, force: true });
}

process.exit(exitCode);
