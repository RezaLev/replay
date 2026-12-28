#!/usr/bin/env node
// Finds and runs Python 3.9+. On Windows it is usually called `python` or `py -3`, and `python3` may be a Microsoft Store
// shortcut that only prints a message, so each candidate is really started before it is used.
// Usage: node python.mjs <script.py> [args...]   (used by run_playwright_replay.mjs and the npm scripts of the Replay repo)
import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const CANDIDATES = process.platform === 'win32' ? [['python'], ['py', '-3'], ['python3']] : [['python3'], ['python']];
export const PYTHON_MISSING = 'Python 3.9 ke atas tidak ditemukan. Pasang dari https://www.python.org/downloads/ (di Windows centang "Add python.exe to PATH"), lalu buka terminal baru.';

let found;
/** Command + leading args of a working Python 3.9+, or null. */
export function findPython() {
  found ??= CANDIDATES.find(([cmd, ...args]) =>
    spawnSync(cmd, [...args, '-c', 'import sys; sys.exit(sys.version_info < (3, 9))'], { stdio: 'ignore', timeout: 30_000 }).status === 0) ?? null;
  return found;
}

/** spawnSync of Python; its files and output are UTF-8 on Windows too. */
export function runPython(args, options = {}) {
  const python = findPython();
  if (!python) throw new Error(PYTHON_MISSING);
  return spawnSync(python[0], [...python.slice(1), ...args], { stdio: 'inherit', ...options, env: { ...(options.env ?? process.env), PYTHONUTF8: '1' } });
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  if (!findPython()) { console.error(PYTHON_MISSING); process.exit(1); }
  process.exit(runPython(process.argv.slice(2)).status ?? 1);
}
