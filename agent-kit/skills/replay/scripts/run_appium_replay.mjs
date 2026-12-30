#!/usr/bin/env node
// Runs mobile, native macOS and native Windows tests (Appium, any client or language) and records them for Replay: starts an emulator if
// asked, the Appium server, the recording proxy (appium_proxy.mjs) and the test command, then stores / uploads with collect_mobile.py.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startProxy, trackHelpers } from './appium_proxy.mjs';
import { buildCamera, startCamera } from './mac_camera.mjs';
import { buildWinCamera } from './win_camera.mjs';
import { KINDS, connected, describeChoices, resolveChoice, saveChoice, savedChoice } from './device_choice.mjs';
import { PYTHON_MISSING, findPython, runPython } from './python.mjs';
import { cmdLine, killTree } from './spawn_command.mjs';

const HELP = `Pemakaian: node run_appium_replay.mjs [opsi] -- <perintah tes>
Contoh:    node run_appium_replay.mjs --title "Uji proyek baru" --device usb -- node --test e2e/

  --title "Judul"        judul pemanggilan (nama batch di Replay)
  --project-root <path>  root repo; menentukan folder di Replay (bawaan: folder saat ini)
  --device <jenis>       tempat tes berjalan: emulator, wireless (HP lewat Wi-Fi), atau usb (HP lewat kabel). Wajib dipilih
                         (atau --avd / --udid), kecuali pilihannya sudah disimpan untuk proyek ini
  --save-device          ingat pilihan perangkat ini untuk proyek ini
  --forget-device        lupakan pilihan yang disimpan
  --devices              tampilkan perangkat yang bisa dipilih dan pilihan yang disimpan, tanpa menjalankan tes
  --avd <nama>           nyalakan emulator Android ini khusus untuk tes. Mode read-only: semua perubahan dibuang saat selesai,
                         dan tes mendapat REPLAY_DISPOSABLE=1 (aman menghapus data aplikasi)
  --offline              matikan internet emulator yang dinyalakan untuk tes
  --show                 tampilkan jendela emulatornya
  --udid <id>            pakai perangkat / emulator yang sudah menyala
  --appium-url <url>     pakai server Appium yang sudah berjalan
  --pause <ms>           lama outline elemen di video sebelum tiap aksi (bawaan 400)
  --appium-log <file>    simpan log server Appium (untuk mencari sebab sesi gagal; berisi nilai yang diketik tes)
  --no-mask              jangan tutup kolom rahasia
  --keep-helpers         biarkan aplikasi pembantu Appium di perangkat; bawaan: yang dipasang oleh sesi ini dihapus lagi

Aplikasi macOS asli (driver mac2):
  --mac                  tes berjalan di Mac ini, bukan di HP. Butuh --allow-screen
  --allow-screen         pengguna setuju layar Mac ini direkam selama tes. Yang direkam hanya jendela aplikasi yang dites;
                         notifikasi dan aplikasi lain tidak ikut. Tanyakan setiap kali

Aplikasi Windows asli (driver NovaWindows; WinForms, WPF, Win32):
  --windows              tes berjalan di PC Windows ini, bukan di HP. Butuh --allow-screen, dengan arti yang sama

Perintah tes menerima REPLAY_RECORD=1 dan APPIUM_URL (juga APPIUM_HOST, APPIUM_PORT); sambungkan klien Appium ke sana.`;

function parseArgs(argv) {
  const o = { title: 'Pengujian mobile', projectRoot: process.cwd(), pause: 400, mask: true };
  const sep = argv.indexOf('--'), head = sep < 0 ? argv : argv.slice(0, sep);
  const values = { '--title': 'title', '--project-root': 'projectRoot', '--avd': 'avd', '--device': 'device', '--udid': 'udid', '--appium-url': 'appiumUrl', '--appium-log': 'appiumLog', '--pause': 'pause' };
  for (let i = 0; i < head.length; i++) {
    const a = head[i];
    if (a === '-h' || a === '--help') { console.log(HELP); process.exit(0); }
    if (a === '--offline') o.offline = true;
    else if (a === '--show') o.show = true;
    else if (a === '--no-mask') o.mask = false;
    else if (a === '--keep-helpers') o.keepHelpers = true;
    else if (a === '--mac') o.mac = true;
    else if (a === '--windows') o.windows = true;
    else if (a === '--allow-screen') o.allowScreen = true;
    else if (a === '--save-device') o.saveDevice = true;
    else if (a === '--forget-device') o.forgetDevice = true;
    else if (a === '--devices') o.listDevices = true;
    else if (values[a] && head[i + 1] !== undefined) o[values[a]] = head[++i];
    else { console.error(`Replay: opsi ${a} tidak dikenal.\n\n${HELP}`); process.exit(2); }
  }
  o.command = sep < 0 ? [] : argv.slice(sep + 1);
  o.projectRoot = path.resolve(o.projectRoot);
  if (o.device && !Object.hasOwn(KINDS, o.device)) { console.error(`Replay: --device harus salah satu dari: ${Object.keys(KINDS).join(', ')}.`); process.exit(2); }
  o.pause = Math.max(0, Number(o.pause) || 0);
  return o;
}

const opt = parseArgs(process.argv.slice(2));
const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const win = process.platform === 'win32', desktop = opt.mac || opt.windows;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
class Stop extends Error {}

/** Command started in the background; .cmd files go through cmd.exe on Windows (see spawn_command.mjs). */
function start(cmd, args, options) {
  if (win && /\.(cmd|bat)$/i.test(cmd)) return spawn(process.env.ComSpec || 'cmd.exe', cmdLine(cmd, args), { ...options, windowsVerbatimArguments: true });
  return spawn(cmd, args, options);
}

const sdk = [process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT, path.join(os.homedir(), 'Library/Android/sdk'), path.join(os.homedir(), 'Android/Sdk'), process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Android/Sdk')]
  .find((d) => d && existsSync(path.join(d, 'platform-tools')));
const adb = (args, options = {}) => spawnSync(path.join(sdk, 'platform-tools', win ? 'adb.exe' : 'adb'), args, { encoding: 'utf8', timeout: 30_000, ...options });
const devices = () => (sdk ? adb(['devices']).stdout || '' : '').split('\n').slice(1).filter((l) => /\tdevice\b/.test(l)).map((l) => l.split('\t')[0]);

const listAvds = () => (sdk ? spawnSync(path.join(sdk, 'emulator', win ? 'emulator.exe' : 'emulator'), ['-list-avds'], { encoding: 'utf8' }).stdout || '' : '').split(/\r?\n/).map((l) => l.trim()).filter((l) => /^[\w.-]+$/.test(l));

/** Settles opt.avd / opt.udid from the options or the saved choice. Without either the user has to be asked first. */
function chooseDevice() {
  if (opt.forgetDevice) {
    saveChoice(opt.projectRoot, null);
    console.error('Replay: pilihan perangkat untuk proyek ini dilupakan.');
  }
  const phones = connected(sdk ? adb(['devices']).stdout : ''), saved = savedChoice(opt.projectRoot);
  if (opt.listDevices) {
    console.log(`Perangkat untuk tes mobile:\n${describeChoices(listAvds(), phones)}\nPilihan tersimpan untuk proyek ini: ${saved ? KINDS[saved.device] + (saved.avd ? ` ${saved.avd}` : '') : 'tidak ada'}`);
    process.exit(0);
  }
  if (!opt.command.length) {
    if (!opt.forgetDevice) console.error(HELP);
    process.exit(opt.forgetDevice ? 0 : 2);
  }
  let choice = null;
  if (opt.avd) choice = { device: 'emulator', avd: opt.avd };
  else if (opt.udid) {
    const kind = connected(`\n${opt.udid}\tdevice`)[0]?.kind;
    if (Object.hasOwn(KINDS, kind)) choice = { device: kind };
  } else if (opt.device || (saved && !opt.appiumUrl)) {
    choice = opt.device ? { device: opt.device } : saved;
    const found = resolveChoice(choice, choice.device === 'emulator' ? listAvds() : [], phones);
    if (!opt.device) console.error(`Replay: memakai pilihan tersimpan: ${KINDS[choice.device]} (--forget-device untuk melupakannya).`);
    if (found.error) throw new Stop(found.error);
    Object.assign(opt, found);
    if (found.avd) choice = { device: 'emulator', avd: found.avd };
  } else if (!opt.appiumUrl) {
    throw new Stop(`perangkat untuk tes mobile belum dipilih. Tanyakan ke pengguna, lalu jalankan lagi dengan salah satu opsi ini:
${describeChoices(listAvds(), phones)}
Tambahkan --save-device hanya bila pengguna minta pilihannya diingat untuk proyek ini.`);
  }
  if (opt.saveDevice) {
    if (!choice) throw new Stop('pilihan ini tidak bisa disimpan. Pakai --save-device bersama --device, --avd, atau --udid sebuah HP.');
    saveChoice(opt.projectRoot, choice);
    console.error(`Replay: pilihan disimpan untuk proyek ini: ${KINDS[choice.device]}${choice.avd ? ` ${choice.avd}` : ''}.`);
  }
}

/** Recording a macOS app: only on a Mac with Xcode, and only when the user agreed. */
function checkMac() {
  if (process.platform !== 'darwin') throw new Stop('--mac hanya bisa dijalankan di macOS.');
  if (opt.avd || opt.udid || opt.device) throw new Stop('--mac tidak bisa dipakai bersama --avd, --udid, atau --device.');
  if (!opt.command.length) { console.error(HELP); process.exit(2); }
  if (!opt.allowScreen) {
    throw new Stop(`layar Mac ini akan direkam selama tes, jadi tanyakan dulu ke pengguna:
  - yang direkam hanya jendela aplikasi yang dites; notifikasi dan aplikasi lain tidak ikut
  - Mac ini tidak bisa dipakai selama tes: tes menggerakkan mouse dan mengetik sendiri
Bila pengguna setuju, jalankan lagi dengan --mac --allow-screen.`);
  }
  if (!opt.appiumUrl) {
    const xcode = spawnSync('xcode-select', ['-p'], { encoding: 'utf8' }).stdout?.trim();
    if (!xcode || /CommandLineTools/.test(xcode)) throw new Stop('Xcode tidak ditemukan. Driver mac2 membutuhkan Xcode lengkap (Command Line Tools saja tidak cukup).');
  }
}

/** Recording a Windows app: only on Windows, and only when the user agreed. */
function checkWindows() {
  if (!win) throw new Stop('--windows hanya bisa dijalankan di Windows.');
  if (opt.mac || opt.avd || opt.udid || opt.device) throw new Stop('--windows tidak bisa dipakai bersama --mac, --avd, --udid, atau --device.');
  if (!opt.command.length) { console.error(HELP); process.exit(2); }
  if (!opt.allowScreen) {
    throw new Stop(`layar PC ini akan direkam selama tes, jadi tanyakan dulu ke pengguna:
  - yang direkam hanya jendela aplikasi yang dites; notifikasi dan aplikasi lain tidak ikut
  - PC ini tidak bisa dipakai selama tes: tes menggerakkan mouse dan mengetik sendiri
Bila pengguna setuju, jalankan lagi dengan --windows --allow-screen.`);
  }
}

/** The program that films the windows of the tested Windows app. */
async function winCamera(dir) {
  let c;
  try { c = startCamera(buildWinCamera(dir), ['ffmpeg']); } catch (e) { throw new Stop(`perekam layar tidak bisa disiapkan. Butuh Windows 10 ke atas.\n${e.message}`); }
  const { ok, error } = await c.ask('check');
  if (ok) return c;
  await c.close();
  throw new Stop(error === 'layar'
    ? 'tidak ada layar yang bisa direkam. Buka kunci Windows, lalu jalankan perintah ini dari desktop pengguna yang sedang masuk (bukan lewat SSH atau service).'
    : `perekam layar tidak bisa dijalankan (${error}).`);
}

/** The program that films the app's window, once it may do so. */
async function macCamera(dir) {
  let c;
  try { c = startCamera(buildCamera(dir)); } catch (e) { throw new Stop(`perekam layar tidak bisa disiapkan. Butuh macOS 14 ke atas dan Xcode.\n${e.message}`); }
  const { ok, error } = await c.ask('check');
  if (ok) return c;
  await c.close();
  throw new Stop(error === 'izin'
    ? 'layar belum boleh direkam. Minta pengguna menyalakan izin untuk aplikasi tempat perintah ini berjalan (terminal, editor) di Pengaturan Sistem > Privasi & Keamanan > Perekaman Layar & Audio Sistem, lalu buka ulang aplikasi itu.'
    : `perekam layar tidak bisa dijalankan (${error}).`);
}

async function freePort(from, to, step = 1) {
  for (let p = from; p <= to; p += step) {
    const free = await new Promise((ok) => { const s = net.createServer().once('error', () => ok(false)).once('listening', () => s.close(() => ok(true))).listen(p, '127.0.0.1'); });
    if (free) return p;
  }
  throw new Stop(`tidak ada port kosong antara ${from} dan ${to}.`);
}

/** Starts the AVD read-only: the user's own data in it is neither changed nor kept from a test. */
async function startEmulator(tmp) {
  if (!sdk) throw new Stop('Android SDK tidak ditemukan. Isi ANDROID_HOME.');
  const bin = path.join(sdk, 'emulator', win ? 'emulator.exe' : 'emulator');
  const avds = listAvds();
  if (!avds.includes(opt.avd)) throw new Stop(`emulator "${opt.avd}" tidak ada. Yang tersedia: ${avds.join(', ') || '(kosong)'}.`);
  const port = await freePort(5580, 5680, 2), udid = `emulator-${port}`;
  console.error(`Replay: menyalakan emulator ${opt.avd} (read-only, ${udid}) ...`);
  let output = '';
  const child = spawn(bin, ['-avd', opt.avd, '-port', String(port), '-read-only', '-no-snapshot-save', '-no-audio', '-no-boot-anim', '-memory', '3072',
    // without a window the emulator renders on the CPU by default, slow enough for "isn't responding" dialogs
    '-gpu', process.platform === 'linux' ? 'auto' : 'host', ...(opt.show ? [] : ['-no-window'])], { cwd: tmp, stdio: ['ignore', 'pipe', 'pipe'] });
  for (const s of [child.stdout, child.stderr]) s.on('data', (d) => { output = (output + d).slice(-4000); });
  let gone = false;
  child.on('exit', () => { gone = true; });
  child.on('error', () => { gone = true; });
  emulator = { child, udid, gone: () => gone };
  const until = Date.now() + 240_000;
  while (adb(['-s', udid, 'shell', 'getprop', 'sys.boot_completed']).stdout?.trim() !== '1') {
    if (gone) throw new Stop(`emulator berhenti sebelum siap. Bila "${opt.avd}" sedang dibuka, tutup dulu atau pakai --udid.\n${output.trim().split('\n').slice(-5).join('\n')}`);
    if (Date.now() > until) throw new Stop('emulator belum siap setelah 4 menit.');
    await sleep(1000);
  }
  const shell = (...a) => adb(['-s', udid, 'shell', ...a]);
  // "booted" comes a little before apps can be installed; an install started too early can hang
  for (let i = 0; i < 30 && !(/^package:/.test(shell('pm', 'path', 'android').stdout || '') && shell('getprop', 'init.svc.bootanim').stdout?.trim() === 'stopped'); i++) await sleep(1000);
  await sleep(2000);
  shell('settings', 'put', 'global', 'hide_error_dialogs', '1');
  if (opt.offline) {
    shell('svc', 'wifi', 'disable');
    shell('svc', 'data', 'disable');
  }
  return udid;
}

/** The appium of the project (node_modules/.bin next to the tests or in the repo), else the one on the PATH. */
function findAppium() {
  const bin = path.join('node_modules', '.bin', win ? 'appium.cmd' : 'appium');
  for (let d = process.cwd(); ; d = path.dirname(d)) {
    if (existsSync(path.join(d, bin))) return { cmd: path.join(d, bin), cwd: d };
    if (d === path.dirname(d)) break;
  }
  for (const d of [opt.projectRoot, path.join(opt.projectRoot, 'e2e')]) if (existsSync(path.join(d, bin))) return { cmd: path.join(d, bin), cwd: d };
  const name = win ? 'appium.cmd' : 'appium';
  const dir = (process.env.PATH || '').split(path.delimiter).find((d) => d && existsSync(path.join(d, name)));
  return dir ? { cmd: path.join(dir, name), cwd: process.cwd() } : null;
}

async function startAppium() {
  const found = findAppium();
  if (!found) throw new Stop(`Appium tidak ditemukan. Pasang di folder tes: npm i -D ${opt.windows ? '' : 'appium '}${opt.mac ? 'appium-mac2-driver' : opt.windows ? 'appium@3 appium-novawindows-driver' : 'appium-uiautomator2-driver'}`);
  const port = await freePort(4723, 4823);
  let output = '';
  const child = start(found.cmd, ['--address', '127.0.0.1', '--port', String(port), '--log-level', opt.appiumLog ? 'warn:debug' : 'warn', ...(opt.appiumLog ? ['--log', path.resolve(opt.appiumLog), '--log-timestamp'] : [])], {
    cwd: found.cwd, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...(sdk ? { ANDROID_HOME: sdk } : {}) },
  });
  for (const s of [child.stdout, child.stderr]) s.on('data', (d) => { output = (output + d).slice(-4000); });
  let gone = false;
  child.on('exit', () => { gone = true; });
  child.on('error', (e) => { gone = true; output += e.message; });
  appium = child;
  const url = `http://127.0.0.1:${port}`;
  for (const until = Date.now() + 60_000; ;) {
    if (await fetch(`${url}/status`).then((r) => r.ok, () => false)) return url;
    if (gone || Date.now() > until) throw new Stop(`server Appium tidak mau berjalan.\n${output.trim().split('\n').slice(-6).join('\n')}`);
    await sleep(300);
  }
}

/** Ms the device's clock is ahead of ours: the video is stamped with the device's time (Android). */
async function deviceClock(udid) {
  const id = udid || (devices().length === 1 ? devices()[0] : null);
  if (!id) return null;
  let best = null;
  for (let i = 0; i < 5; i++) {
    const a = Date.now(), t = Number(adb(['-s', id, 'shell', 'date +%s%3N']).stdout?.trim()), b = Date.now();
    if (t > 1e12 && (!best || b - a < best.rt)) best = { rt: b - a, offset: t - (a + b) / 2 };
  }
  return best?.offset ?? null;
}

function run(command, env) {
  return new Promise((ok) => {
    let cmd = command[0];
    if (win && !/[\\/.]/.test(cmd) && ['npm', 'npx', 'pnpm', 'yarn'].includes(cmd)) {
      const dir = (process.env.PATH || '').split(path.delimiter).find((d) => d && existsSync(path.join(d, `${cmd}.cmd`)));
      if (dir) cmd = path.join(dir, `${cmd}.cmd`);
    }
    test = start(cmd, command.slice(1), { stdio: 'inherit', env });
    test.on('error', (e) => { console.error(`Replay: perintah tes tidak bisa dijalankan (${e.message}).`); ok(1); });
    test.on('exit', (code) => ok(code ?? 1));
  });
}

try {
  if (opt.windows) checkWindows();
  else if (opt.mac) checkMac();
  else chooseDevice();
} catch (e) {
  console.error(`Replay: ${e.message}`);
  process.exit(2);
}

if (!findPython()) { console.error(`Replay: ${PYTHON_MISSING} Tes tidak dijalankan karena hasilnya tidak bisa disimpan.`); process.exit(1); }
for (const tool of ['ffmpeg', 'ffprobe']) {
  if (spawnSync(tool, ['-version'], { stdio: 'ignore' }).status !== 0) {
    console.error(`Replay: ${tool} tidak ditemukan. Dibutuhkan untuk menutup kolom rahasia dan mengolah video. Pasang ffmpeg (macOS: brew install ffmpeg, Windows: winget install -e --id Gyan.FFmpeg, Linux: apt install ffmpeg).`);
    process.exit(1);
  }
}

let emulator = null, appium = null, proxy = null, camera = null, test = null, removeHelpers = null;
const tmp = mkdtempSync(path.join(os.tmpdir(), 'replay-mobile-'));
let exitCode = 1, interrupted = false, cleaning = null;

/** Runs once; whoever asks again waits for the same cleanup. */
const cleanup = () => (cleaning ??= cleanUp());
async function cleanUp() {
  await camera?.close();
  if (appium && appium.exitCode === null && appium.signalCode === null) {
    const ended = new Promise((ok) => appium.once('exit', ok));
    killTree(appium);
    await Promise.race([ended, sleep(5000)]);
  }
  if (removeHelpers) {
    const { removed, left, unknown } = removeHelpers();
    if (removed.length) console.error(`Replay: ${removed.length} aplikasi pembantu Appium dihapus dari perangkat (--keep-helpers untuk membiarkannya).`);
    if (left.length) console.error(`Replay: aplikasi pembantu Appium belum terhapus: ${left.join(', ')}. Hapus dengan: adb uninstall <nama>.`);
    if (unknown) console.error('Replay: daftar aplikasi di perangkat tidak terbaca, jadi aplikasi pembantu Appium tidak dihapus.');
  }
  if (emulator && !emulator.gone()) {
    adb(['-s', emulator.udid, 'emu', 'kill']);
    for (let i = 0; i < 40 && !emulator.gone(); i++) await sleep(250);
    if (!emulator.gone()) emulator.child.kill();
  }
  rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
}
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { interrupted = true; if (test) killTree(test, sig); cleanup().finally(() => process.exit(130)); });

try {
  const udid = opt.avd ? await startEmulator(tmp) : opt.udid;
  // an emulator of ours is thrown away anyway; a device that stays should be left as it was
  if (sdk && !desktop && !opt.avd && !opt.keepHelpers) {
    const online = devices(), id = udid ? online.find((d) => d === udid) : online.length === 1 ? online[0] : null;
    if (id) removeHelpers = trackHelpers((...args) => adb(['-s', id, ...args]));
    else if (!udid && online.length > 1) console.error('Replay: ada beberapa perangkat Android, jadi aplikasi pembantu Appium tidak akan dihapus setelah tes. Pilih perangkatnya dengan --udid.');
  }
  if (desktop) camera = await (opt.mac ? macCamera(tmp) : winCamera(tmp));
  const target = opt.appiumUrl?.replace(/\/$/, '') || await startAppium();
  proxy = await startProxy({ target, outDir: tmp, udid, pause: opt.pause, mask: opt.mask, camera, deviceClock: async () => (desktop ? null : deviceClock(udid)) });
  exitCode = await run(opt.command, {
    ...process.env, REPLAY_RECORD: '1', APPIUM_URL: `http://127.0.0.1:${proxy.port}`, APPIUM_HOST: '127.0.0.1', APPIUM_PORT: String(proxy.port),
    ...(emulator ? { REPLAY_DISPOSABLE: '1' } : {}),
  });
  if (interrupted) { await cleanup(); process.exit(130); }
  await proxy.close();
  const saved = readdirSync(tmp).filter((d) => existsSync(path.join(tmp, d, 'raw.json')));
  if (!saved.length) console.error('Replay: tidak ada sesi Appium yang terekam. Pastikan klien memakai APPIUM_URL (atau APPIUM_HOST + APPIUM_PORT).');
  else {
    // tests that do not say how they ended: the command's result, when that leaves no doubt
    const fallback = exitCode === 0 ? 'passed' : saved.length === 1 ? 'failed' : 'unknown';
    const res = runPython([path.join(scriptDir, 'collect_mobile.py'), tmp, opt.projectRoot, opt.title, fallback]);
    if (res.status !== 0 && exitCode === 0) exitCode = res.status ?? 1;
  }
} catch (e) {
  console.error(`Replay: ${e instanceof Stop ? e.message : e?.stack || e}`);
  exitCode = 1;
} finally {
  await cleanup();
}
process.exit(exitCode);
