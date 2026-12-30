// Where a mobile test runs: an emulator, a phone over Wi-Fi or a phone on a cable. The user decides each time; only when
// they ask for it the choice is remembered, per project, in ~/.replay/preferences.json (not in the repo: it belongs to
// this computer, not to the project). Used by run_appium_replay.mjs.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const KINDS = { emulator: 'emulator', wireless: 'HP lewat Wi-Fi', usb: 'HP lewat kabel USB' };

export const preferencesFile = () => path.join(process.env.REPLAY_HOME || path.join(os.homedir(), '.replay'), 'preferences.json');

function read() {
  try {
    const all = JSON.parse(readFileSync(preferencesFile(), 'utf8'));
    return all && typeof all === 'object' && !Array.isArray(all) ? all : {};
  } catch (e) {
    if (e.code === 'ENOENT') return {};
    throw new Error(`${preferencesFile()} tidak bisa dibaca (${e.message}). Perbaiki atau hapus file itu.`);
  }
}

/** @returns {{ device: string, avd?: string } | null} */
export function savedChoice(projectRoot) {
  const choice = read().projects?.[projectRoot]?.mobile;
  return choice && Object.hasOwn(KINDS, choice.device) ? choice : null;
}

/** Remembers the choice for this project; null forgets it. Other projects and unknown settings are kept. */
export function saveChoice(projectRoot, choice) {
  const all = read(), project = { ...all.projects?.[projectRoot] };
  if (choice) project.mobile = choice;
  else delete project.mobile;
  all.projects = { ...all.projects, [projectRoot]: project };
  if (!Object.keys(project).length) delete all.projects[projectRoot];
  const file = preferencesFile(), tmp = `${file}.${process.pid}`;
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(tmp, `${JSON.stringify(all, null, 2)}\n`);
  renameSync(tmp, file);
}

/** Lines of `adb devices` with the way each device is connected. */
export function connected(adbDevices) {
  return String(adbDevices || '').split(/\r?\n/).slice(1).map((l) => /^(\S+)\s+(device|unauthorized|offline)\b/.exec(l)).filter(Boolean)
    .map(([, id, state]) => ({ id, state, kind: id.startsWith('emulator-') ? 'running-emulator' : /:\d+$|\._adb-tls-connect\._tcp/.test(id) ? 'wireless' : 'usb' }));
}

const CONNECT = {
  wireless: 'Aktifkan Opsi pengembang > Wireless debugging di HP (Wi-Fi yang sama), lalu: adb pair <ip:port pairing> <kode>, dan adb connect <ip:port utama>.',
  usb: 'Sambungkan HP dengan kabel data dan aktifkan Opsi pengembang > USB debugging.',
};

/** The choice as something to run on: { avd } or { udid }, or { error } that says what the user can do. */
export function resolveChoice({ device, avd }, avds, phones) {
  if (device === 'emulator') {
    if (avd || avds.length === 1) return { avd: avd || avds[0] };
    return { error: avds.length ? `ada beberapa emulator: ${avds.join(', ')}. Pilih dengan --avd <nama>.` : 'belum ada emulator Android di komputer ini. Cara memasangnya ada di skill replay-mobile (butuh sekitar 8,5 GB).' };
  }
  const of = phones.filter((p) => p.kind === device), ready = of.filter((p) => p.state === 'device');
  if (ready.length === 1) return { udid: ready[0].id };
  if (ready.length) return { error: `ada beberapa ${KINDS[device]}: ${ready.map((p) => p.id).join(', ')}. Pilih dengan --udid <id>.` };
  if (of.some((p) => p.state === 'unauthorized')) return { error: 'HP belum mengizinkan komputer ini. Buka kunci HP dan setujui permintaan USB debugging di layarnya.' };
  return { error: `tidak ada ${KINDS[device]} yang tersambung. ${CONNECT[device]}` };
}

/** What can be chosen right now, for the question to the user. */
export function describeChoices(avds, phones) {
  const list = (kind) => phones.filter((p) => p.kind === kind).map((p) => p.id + (p.state === 'device' ? '' : ` (${p.state === 'unauthorized' ? 'belum diizinkan di HP' : 'offline'})`)).join(', ');
  return [
    `  --device emulator   Emulator di komputer ini: ${avds.join(', ') || 'belum ada, perlu dipasang (sekitar 8,5 GB)'}`,
    `  --device wireless   HP lewat Wi-Fi: ${list('wireless') || 'belum ada yang tersambung'}`,
    `  --device usb        HP lewat kabel USB: ${list('usb') || 'belum ada yang tersambung'}`,
  ].join('\n');
}
