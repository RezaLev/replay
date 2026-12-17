import { spawn } from 'node:child_process';
import { readFile, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const state = path.join(root, '.share-tunnel.json');
const share = spawn(process.execPath, [path.join(root, 'scripts', 'share-server.ts')], { cwd: root, stdio: ['ignore', 'inherit', 'inherit'] });
const tunnel = spawn('cloudflared', ['tunnel', '--url', 'http://127.0.0.1:4179', '--metrics', '127.0.0.1:20241', '--no-autoupdate'], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });

let stopping = false;
let buffer = '';
let savedUrl = '';

async function cleanup(code = 0): Promise<void> {
  if (stopping) return;
  stopping = true;
  share.kill('SIGTERM');
  tunnel.kill('SIGTERM');
  try {
    const info = JSON.parse(await readFile(state, 'utf8')) as { pid?: number };
    if (info.pid === tunnel.pid) await unlink(state);
  } catch {}
  process.exitCode = code;
}

function output(chunk: Buffer, stream: NodeJS.WriteStream): void {
  const text = chunk.toString();
  stream.write(text);
  buffer = (buffer + text).slice(-8192);
  const match = buffer.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
  if (match && !stopping && match[0] !== savedUrl) {
    savedUrl = match[0];
    writeFile(state, JSON.stringify({ url: match[0], pid: tunnel.pid })).catch((e: Error) => console.error('Gagal menyimpan alamat tunnel:', e.message));
  }
}

tunnel.stdout.on('data', (c: Buffer) => output(c, process.stdout));
tunnel.stderr.on('data', (c: Buffer) => output(c, process.stderr));
share.on('error', (e: Error) => { console.error('Server share gagal:', e.message); cleanup(1); });
tunnel.on('error', (e: Error) => { console.error('Cloudflared gagal:', e.message); cleanup(1); });
share.on('exit', (code) => { if (!stopping) { console.error('Server share berhenti.'); cleanup(code || 1); } });
tunnel.on('exit', (code) => { if (!stopping) { console.error('Cloudflare Tunnel berhenti.'); cleanup(code || 1); } });
process.on('SIGINT', () => cleanup());
process.on('SIGTERM', () => cleanup());
