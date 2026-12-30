// run_playwright_replay.mjs starts npx/pnpm/yarn through spawn_command.mjs: every argument must arrive unchanged,
// on Windows also through a .cmd file in a folder with spaces.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { cmdLine, killTree, spawnCommand } from '../agent-kit/skills/replay/scripts/spawn_command.mjs';
import { findPython, runPython } from '../agent-kit/skills/replay/scripts/python.mjs';

const ARGS = ['test', '--grep', 'masuk|bayar & "kirim" (x) %PATH% ^ !a!', 'C:\\tes saya\\', 'a\\"b', '', '--project=Mobile Safari', 'kartu – ✓'];
const win = process.platform === 'win32';

function shim(dir) {
  fs.writeFileSync(path.join(dir, 'show.cjs'), 'process.stdout.write(JSON.stringify(process.argv.slice(2))); process.exit(7);');
  const file = path.join(dir, win ? 'alat.cmd' : 'alat');
  fs.writeFileSync(file, win ? `@echo off\r\n"${process.execPath}" "%~dp0show.cjs" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${dir}/show.cjs" "$@"\n`, { mode: 0o755 });
  return file;
}

test('arguments and exit code pass through a command file unchanged', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'alat uji (1) '));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const res = spawnCommand(shim(dir), ARGS, { encoding: 'utf8' });
  assert.equal(res.status, 7, res.stderr || String(res.error));
  assert.deepEqual(JSON.parse(res.stdout), ARGS);
});

test('commands are found on PATH; an unknown one reports an error', () => {
  assert.match(spawnCommand('npx', ['--version'], { encoding: 'utf8' }).stdout, /^\d+\./);
  assert.ok(spawnCommand('perintah-yang-tidak-ada', [], {}).error);
});

test('python is found and speaks UTF-8', () => {
  assert.ok(findPython());
  assert.equal(runPython(['-c', 'print("kartu › ✓")'], { stdio: 'pipe', encoding: 'utf8' }).stdout.trim(), 'kartu › ✓');
});

test('stopping a command file also stops the program it started', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'alat uji (2) '));
  fs.writeFileSync(path.join(dir, 'server.cjs'), 'console.log(process.pid); setInterval(() => {}, 1000);');
  const file = path.join(dir, win ? 'server.cmd' : 'server');
  fs.writeFileSync(file, win ? `@echo off\r\n"${process.execPath}" "%~dp0server.cjs" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${dir}/server.cjs"\n`, { mode: 0o755 });
  const child = win ? spawn(process.env.ComSpec || 'cmd.exe', cmdLine(file, []), { windowsVerbatimArguments: true }) : spawn(file);
  const pid = Number(await new Promise((ok) => child.stdout.once('data', (d) => ok(String(d)))));
  const alive = () => { try { process.kill(pid, 0); return true; } catch { return false; } };
  t.after(() => { if (alive()) process.kill(pid, 'SIGKILL'); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); });
  assert.ok(alive());
  const ended = new Promise((ok) => child.once('exit', ok));
  killTree(child);
  await ended;
  for (let i = 0; i < 50 && alive(); i++) await new Promise((ok) => setTimeout(ok, 100));
  assert.equal(alive(), false);
});
