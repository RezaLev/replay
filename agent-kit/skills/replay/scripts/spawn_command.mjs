// spawnSync for commands such as npx, pnpm and yarn. On Windows those are .cmd files, which Node cannot start directly
// (ENOENT / EINVAL): they go through cmd.exe, with every argument escaped so that | & % " ( ) and spaces arrive unchanged.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

const META = /([()\][%!^"`<>&|;, *?])/g;
const caret = (s) => s.replace(META, '^$1');
/** Quoted for the C runtime, then escaped twice: cmd.exe reads the line once, and the .cmd file reads its %* again. */
const escapeArg = (s) => caret(caret(`"${String(s).replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`));

/** Arguments for cmd.exe that run a .cmd/.bat file (use with windowsVerbatimArguments). */
export const cmdLine = (file, args) => ['/d', '/s', '/c', `"${[caret(path.win32.normalize(file)), ...args.map(escapeArg)].join(' ')}"`];

/** Full path of a command the way Windows finds it (PATH + PATHEXT), or null. */
function findOnWindows(cmd) {
  const exts = (process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean);
  const names = exts.some((e) => cmd.toLowerCase().endsWith(e.toLowerCase())) ? [cmd] : exts.map((e) => cmd + e);
  const dirs = /[\\/]/.test(cmd) ? [''] : (process.env.PATH || '').split(';').filter(Boolean);
  for (const dir of dirs) for (const name of names) if (existsSync(path.join(dir, name))) return path.resolve(dir, name);
  return null;
}

export function spawnCommand(cmd, args, options) {
  const file = process.platform === 'win32' ? findOnWindows(cmd) : null;
  if (!file) return spawnSync(cmd, args, options);
  if (!/\.(cmd|bat)$/i.test(file)) return spawnSync(file, args, options);
  return spawnSync(process.env.ComSpec || 'cmd.exe', cmdLine(file, args), { ...options, windowsVerbatimArguments: true });
}

/** Stops a command started in the background. On Windows a .cmd file runs in cmd.exe, and stopping that alone leaves the
 *  program it started (such as the Appium server) running forever: the whole tree is stopped there. */
export function killTree(child, signal) {
  if (process.platform !== 'win32' || !child.pid) return void child.kill(signal);
  if (child.exitCode !== null || child.signalCode !== null) return;
  if (spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore', windowsHide: true }).status !== 0) child.kill(signal);
}
