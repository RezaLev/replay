// Films and pictures only the windows of the tested macOS app: mac_camera.swift, compiled here (Xcode is needed for the
// tests anyway) and kept running for the length of the tests.
import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const source = fileURLToPath(new URL('./mac_camera.swift', import.meta.url));

/** Compiles the camera into `dir`. Returns the program; throws with the compiler's words. */
export function buildCamera(dir) {
  const out = path.join(dir, 'mac_camera');
  const r = spawnSync('xcrun', ['swiftc', '-O', '-parse-as-library', '-swift-version', '5', '-target', `${process.arch === 'arm64' ? 'arm64' : 'x86_64'}-apple-macos14.0`, source, '-o', out], { encoding: 'utf8', timeout: 180_000 });
  if (r.status !== 0) throw new Error((r.stderr || r.error?.message || '').split('\n').filter((l) => /error/.test(l)).slice(0, 3).join('\n') || 'swiftc gagal');
  return out;
}

/**
 * @param {string} program
 * @returns {{ ask: (cmd: string, o?: object) => Promise<{ ok: boolean, start?: number, error?: string }>, close: () => Promise<void> }}
 *   Never rejects: recording must not break a test.
 */
export function startCamera(program, args = []) {
  const child = spawn(program, args, { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true }), waiting = [];
  let gone = false;
  const ended = new Promise((ok) => {
    const end = () => { gone = true; for (const w of waiting.splice(0)) w({ ok: false, error: 'perekam layar berhenti' }); ok(); };
    child.on('error', end);
    child.on('exit', end);
  });
  child.stdin.on('error', () => {});
  createInterface({ input: child.stdout }).on('line', (line) => { let r; try { r = JSON.parse(line); } catch { return; } waiting.shift()?.(r); });
  return {
    ask: (cmd, o = {}) => new Promise((ok) => {
      if (gone) return ok({ ok: false, error: 'perekam layar berhenti' });
      const timer = setTimeout(() => child.kill('SIGKILL'), 30_000); // it hangs: `end` answers every question
      waiting.push((r) => { clearTimeout(timer); ok(r); }); // answers come in the order of the questions
      child.stdin.write(`${JSON.stringify({ cmd, ...o })}\n`);
    }),
    close: async () => { child.stdin.end(); const t = setTimeout(() => child.kill('SIGKILL'), 10_000); await ended; clearTimeout(t); },
  };
}
