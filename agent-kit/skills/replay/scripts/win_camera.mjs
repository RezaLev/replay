// Films and pictures only the windows of the tested Windows app: win_camera.cs, compiled here with the C# compiler that
// comes with Windows (.NET Framework 4), so nothing has to be installed. startCamera of mac_camera.mjs runs it.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const source = fileURLToPath(new URL('./win_camera.cs', import.meta.url));

/** Compiles the camera into `dir`. Returns the program; throws with the compiler's words. */
export function buildWinCamera(dir) {
  const net = path.join(process.env.SystemRoot || 'C:\\Windows', 'Microsoft.NET');
  const csc = ['Framework64', 'FrameworkArm64', 'Framework'].map((d) => path.join(net, d, 'v4.0.30319', 'csc.exe')).find((f) => existsSync(f));
  if (!csc) throw new Error('csc.exe dari .NET Framework 4 tidak ditemukan');
  const out = path.join(dir, 'win_camera.exe');
  const r = spawnSync(csc, ['/nologo', '/optimize', '/warn:0', '/target:exe', '/r:System.Drawing.dll', '/r:System.Web.Extensions.dll', `/out:${out}`, source], { encoding: 'utf8', timeout: 120_000, windowsHide: true });
  if (r.status !== 0) throw new Error((r.stdout || r.stderr || r.error?.message || '').split('\n').filter((l) => /error/i.test(l)).slice(0, 3).join('\n') || 'csc gagal');
  return out;
}
