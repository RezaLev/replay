#!/usr/bin/env node
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PYTHON_MISSING, findPython, runPython } from './python.mjs';
import { spawnCommand } from './spawn_command.mjs';

function parseArgs(argv) {
  let title = 'Pengujian Playwright';
  let projectRoot = process.cwd();
  let runner = 'npx playwright';
  let importCatalog = true;
  let mask = true;
  let pause = 400;
  const sep = argv.indexOf('--');
  const head = sep >= 0 ? argv.slice(0, sep) : argv;
  const pwArgs = sep >= 0 ? argv.slice(sep + 1) : [];

  for (let i = 0; i < head.length; i++) {
    const a = head[i];
    if (a === '--title' && head[i + 1]) title = head[++i];
    else if (a === '--project-root' && head[i + 1]) projectRoot = path.resolve(head[++i]);
    else if (a === '--runner' && head[i + 1]) runner = head[++i];
    else if (a === '--no-import') importCatalog = false;
    else if (a === '--no-mask') mask = false;
    else if (a === '--pause' && head[i + 1]) pause = Math.max(0, Number(head[++i]) || 0);
    else if (a === '-h' || a === '--help') {
      console.log(
        'Pemakaian: node run_playwright_replay.mjs [--title "Judul"] [--project-root /path/repo] [--runner "npx playwright"] [--no-import] [--no-mask] [--pause 400] -- [argumen playwright...]\n' +
          'Sebelum tes dijalankan, daftar SEMUA tes (playwright test --list) diimpor ke folder Replay lewat import_scenarios.py\n' +
          'agar tab Skema juga menampilkan skenario yang belum dijalankan. --no-import melewati langkah ini.\n' +
          'Kolom rahasia (nomor kartu, CVV, OTP, kata sandi, token) diblur di video dan gambar; --no-mask mematikannya.\n' +
          '--pause: lama (ms) outline elemen tampil di video sebelum tiap aksi; 0 = tanpa outline dan jeda.',
      );
      process.exit(0);
    }
  }
  return { title, projectRoot, runner, pwArgs, importCatalog, mask, pause };
}

/** Playwright args that choose the config / projects (kept for --list); test filters (files, --grep, ...) are dropped. */
function listArgs(pwArgs) {
  const keep = [];
  for (let i = 0; i < pwArgs.length; i++) {
    const a = pwArgs[i];
    if ((a === '-c' || a === '--config' || a === '--project') && pwArgs[i + 1] !== undefined) keep.push(a, pwArgs[++i]);
    else if (a.startsWith('--config=') || a.startsWith('--project=')) keep.push(a);
  }
  return keep;
}

/**
 * Import skenario: list ALL tests (no filter args, nothing runs) and send them to the folder's catalog, so the
 * Skema tab shows the scenarios this run skips as "Belum dijalankan". Never fails the test run: only warns.
 */
function importCatalogList(cmd, runnerArgs, pwArgs, tmpDir) {
  const importPy = path.join(scriptDir, 'import_scenarios.py');
  if (!existsSync(importPy)) {
    console.error('Replay: import_scenarios.py tidak ditemukan; katalog skenario dilewati.');
    return;
  }
  const listPath = path.join(tmpDir, 'list.json');
  const list = spawnCommand(cmd, [...runnerArgs, 'test', '--list', '--reporter=json', ...listArgs(pwArgs)], {
    cwd: process.cwd(),
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    timeout: 300_000,
    env: { ...process.env, PLAYWRIGHT_JSON_OUTPUT_NAME: listPath, PW_TEST_HTML_REPORT_OPEN: 'never' },
  });
  if (!existsSync(listPath) && list.stdout) writeFileSync(listPath, list.stdout);
  // A failed listing (e.g. a spec with a syntax error: exit 1, JSON with no suites + errors) must not reach the
  // import, or a replace would wipe the folder's catalog. import_scenarios.py also refuses lists with errors / 0 tests.
  if (list.error || list.status !== 0 || !existsSync(listPath)) {
    const why = list.error?.message || (list.stderr || '').trim().split('\n').slice(-3).join(' ') || `exit ${list.status}`;
    console.error(`Replay: daftar tes tidak dapat diambil (${why}); import skenario dilewati (katalog tidak diubah), tes tetap dijalankan.`);
    return;
  }
  const imp = runPython([importPy, listPath, projectRoot], { cwd: process.cwd(), stdio: 'inherit', env: process.env, timeout: 120_000 });
  if (imp.status !== 0) console.error('Replay: import skenario gagal; tes tetap dijalankan.');
}

const { title, projectRoot, runner, pwArgs, importCatalog, mask, pause } = parseArgs(process.argv.slice(2));
const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const collectPy = path.join(scriptDir, 'collect.py');
if (!existsSync(collectPy)) {
  console.error(`collect.py tidak ditemukan di ${collectPy}`);
  process.exit(1);
}
if (!findPython()) {
  console.error(`Replay: ${PYTHON_MISSING} Tes tidak dijalankan karena hasilnya tidak bisa disimpan.`);
  process.exit(1);
}

/** Env that preloads record_hook.cjs into Playwright and its workers (existing NODE_OPTIONS are kept). */
function hookEnv() {
  const env = { REPLAY_MASK: mask ? '1' : '0', REPLAY_ACTION_PAUSE: String(pause) };
  const hook = path.join(scriptDir, 'record_hook.cjs');
  if (!mask && !pause) return env;
  if (!existsSync(hook)) {
    console.error('Replay: record_hook.cjs tidak ditemukan; kolom rahasia akan terlihat di video.');
    return env;
  }
  const quoted = `"${hook.replace(/[\\"]/g, '\\$&')}"`;
  return { ...env, NODE_OPTIONS: `${process.env.NODE_OPTIONS || ''} --require ${quoted}`.trim() };
}
const recordEnv = { ...process.env, ...hookEnv() };

const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'replay-pw-'));
const reportPath = path.join(tmpDir, 'report.json');
const resultsDir = path.join(tmpDir, 'results');

let exitCode = 1;
try {
  const [cmd, ...runnerArgs] = runner.trim().split(/\s+/);
  if (importCatalog) {
    try {
      importCatalogList(cmd, runnerArgs, pwArgs, tmpDir);
    } catch (e) {
      console.error(`Replay: import skenario dilewati (${e instanceof Error ? e.message : e}).`);
    }
  }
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

  const pwRes = spawnCommand(cmd, finalPwArgs, {
    cwd: process.cwd(),
    stdio: 'inherit',
    env: {
      ...recordEnv,
      REPLAY_RECORD: '1',
      PLAYWRIGHT_JSON_OUTPUT_NAME: reportPath,
      PW_TEST_HTML_REPORT_OPEN: 'never',
    },
  });
  exitCode = pwRes.status ?? 1;
  if (pwRes.error) console.error(`Replay: Playwright tidak bisa dijalankan (${pwRes.error.message}). Periksa --runner.`);

  if (existsSync(reportPath)) {
    const colRes = runPython([collectPy, reportPath, projectRoot, title], {
      cwd: process.cwd(),
      stdio: 'inherit',
      env: process.env,
    });
    if (colRes.status !== 0 && exitCode === 0) exitCode = colRes.status ?? 1;
  } else {
    console.error('Replay: report.json tidak dihasilkan oleh Playwright.');
  }
} finally {
  rmSync(tmpDir, { recursive: true, force: true });
}

process.exit(exitCode);
