/**
 * Cuts the blank page at the start of a recorded clip, in place. Playwright starts recording before the
 * first paint, so a looping clip would flash white on every round. Needs ffmpeg. Safe to run twice.
 *
 *   node scripts/trim_blank_start.ts public/getting-started/*.webm
 */
import { execFileSync } from 'node:child_process';
import { renameSync, rmSync } from 'node:fs';
import path from 'node:path';

/** A frame counts as painted once it has dark text; the blank page is plain white, then canvas grey. */
const DARK = 50;
/** Skip the fade-in and loading placeholders right after the first paint. */
const SETTLE = 0.7;

export function trimBlankStart(file: string, settle = SETTLE): number {
  const log = execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-vf', 'signalstats,metadata=print:key=lavfi.signalstats.YMIN:file=-', '-f', 'null', '-'], { encoding: 'utf8', maxBuffer: 1 << 26 });
  const frames = [...log.matchAll(/pts_time:([\d.]+)\s+lavfi\.signalstats\.YMIN=([\d.]+)/g)];
  const first = frames.find(f => Number(f[2]) < DARK);
  if (!first) throw Error(`${file}: tidak ada frame yang berisi.`);
  if (Number(first[1]) === 0) return 0;
  const start = Number(first[1]) + settle;
  const tmp = `${file}.trim.webm`;
  try {
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-ss', start.toFixed(2), '-i', file, '-an', '-c:v', 'libvpx-vp9', '-crf', '30', '-b:v', '0', '-row-mt', '1', tmp]);
    renameSync(tmp, file);
  } finally { rmSync(tmp, { force: true }); }
  return start;
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  for (const file of process.argv.slice(2)) console.log(`${file}: ${trimBlankStart(file).toFixed(2)} dtk dipotong`);
}
