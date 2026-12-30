import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { connected, resolveChoice, saveChoice, savedChoice } from '../agent-kit/skills/replay/scripts/device_choice.mjs';

const RUNNER = fileURLToPath(new URL('../agent-kit/skills/replay/scripts/run_appium_replay.mjs', import.meta.url));
const LIST = 'List of devices attached\nemulator-5554\tdevice\nvofe8\tdevice\n10.0.0.5:38807\tdevice\nadb-vofe8-x1._adb-tls-connect._tcp\toffline\nR58\tunauthorized\n\n';

test('adb devices: emulator, Wi-Fi and cable are told apart', () => {
  assert.deepEqual(connected(LIST).map((d) => [d.id, d.kind, d.state]), [
    ['emulator-5554', 'running-emulator', 'device'], ['vofe8', 'usb', 'device'], ['10.0.0.5:38807', 'wireless', 'device'],
    ['adb-vofe8-x1._adb-tls-connect._tcp', 'wireless', 'offline'], ['R58', 'usb', 'unauthorized'],
  ]);
});

test('a choice becomes one device, or says what is missing', () => {
  const phones = connected(LIST);
  assert.deepEqual(resolveChoice({ device: 'usb' }, [], phones), { udid: 'vofe8' });
  assert.deepEqual(resolveChoice({ device: 'wireless' }, [], phones), { udid: '10.0.0.5:38807' });
  assert.deepEqual(resolveChoice({ device: 'emulator' }, ['buku'], phones), { avd: 'buku' });
  assert.deepEqual(resolveChoice({ device: 'emulator', avd: 'b' }, ['a', 'b'], []), { avd: 'b' });
  assert.match(resolveChoice({ device: 'emulator' }, ['a', 'b'], []).error, /--avd/);
  assert.match(resolveChoice({ device: 'emulator' }, [], []).error, /belum ada emulator/);
  assert.match(resolveChoice({ device: 'usb' }, [], []).error, /kabel data/);
  assert.match(resolveChoice({ device: 'usb' }, [], phones.slice(4)).error, /belum mengizinkan/);
  assert.match(resolveChoice({ device: 'usb' }, [], [...phones, { id: 'x', kind: 'usb', state: 'device' }]).error, /--udid/);
});

test('the choice is kept per project and other settings survive', () => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'replay-home-')), before = process.env.REPLAY_HOME;
  process.env.REPLAY_HOME = path.join(home, 'baru');
  try {
    assert.equal(savedChoice('/a'), null);
    saveChoice('/a', { device: 'usb' });
    saveChoice('/b', { device: 'emulator', avd: 'buku' });
    saveChoice('/a', null);
    assert.equal(savedChoice('/a'), null);
    assert.deepEqual(savedChoice('/b'), { device: 'emulator', avd: 'buku' });
    const file = path.join(process.env.REPLAY_HOME, 'preferences.json');
    writeFileSync(file, JSON.stringify({ tema: 'gelap', projects: { '/b': { lain: 1, mobile: { device: 'satelit' } } } }));
    assert.equal(savedChoice('/b'), null); // unknown kind: ask again
    saveChoice('/b', { device: 'wireless' });
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { tema: 'gelap', projects: { '/b': { lain: 1, mobile: { device: 'wireless' } } } });
    writeFileSync(file, '{rusak');
    assert.throws(() => saveChoice('/b', null), /tidak bisa dibaca/); // never overwrite a file we do not understand
    assert.equal(readFileSync(file, 'utf8'), '{rusak');
  } finally {
    if (before === undefined) delete process.env.REPLAY_HOME; else process.env.REPLAY_HOME = before;
    rmSync(home, { recursive: true, force: true });
  }
});

test('runner: no tests until a device is chosen; remembered only on request', { skip: process.platform === 'win32' && 'fake SDK is a shell script' }, () => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'replay-sdk-')), mark = path.join(home, 'ran');
  try {
    for (const [dir, name, out] of [['platform-tools', 'adb', 'List of devices attached\\nvofe8\\tdevice\\n'], ['emulator', 'emulator', 'INFO    | Storing crashdata\\nbuku\\nlain\\n']]) {
      mkdirSync(path.join(home, dir));
      writeFileSync(path.join(home, dir, name), `#!/bin/sh\nprintf '${out}'\n`);
      chmodSync(path.join(home, dir, name), 0o755);
    }
    // PATH without ffmpeg: a run that gets past the choice stops at the next check instead of starting Appium
    const run = (...args) => {
      const r = spawnSync(process.execPath, [RUNNER, '--project-root', home, ...args], { encoding: 'utf8', env: { HOME: home, REPLAY_HOME: home, ANDROID_HOME: home, PATH: home } });
      return { code: r.status, text: r.stdout + r.stderr };
    };
    const tests = ['--', process.execPath, '-e', `require('fs').writeFileSync(${JSON.stringify(mark)}, '')`], prefs = path.join(home, 'preferences.json');
    let r = run(...tests);
    assert.equal(r.code, 2);
    assert.match(r.text, /belum dipilih.*Tanyakan ke pengguna/);
    assert.match(r.text, /emulator .*: buku, lain\n.*wireless .*belum ada yang tersambung\n.*usb .*vofe8/);
    assert.match(run('--device', 'emulator', ...tests).text, /beberapa emulator: buku, lain/);
    assert.match(run('--device', 'wireless', '--save-device', ...tests).text, /tidak ada HP lewat Wi-Fi/);
    assert.equal(run('--device', 'laptop', ...tests).code, 2);
    run('--device', 'usb', ...tests);
    assert.equal(existsSync(prefs), false); // nothing remembered so far
    assert.match(run('--device', 'usb', '--save-device', ...tests).text, /pilihan disimpan.*kabel USB/);
    r = run(...tests);
    assert.match(r.text, /memakai pilihan tersimpan: HP lewat kabel USB/);
    assert.doesNotMatch(r.text, /belum dipilih/);
    assert.match(run('--avd', 'buku', '--save-device', ...tests).text, /disimpan.*emulator buku/);
    assert.match(run('--devices').text, /tersimpan untuk proyek ini: emulator buku/);
    assert.equal(run('--forget-device').code, 0);
    assert.match(run(...tests).text, /belum dipilih/);
    assert.equal(existsSync(mark), false);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('--mac asks for consent before it records the screen, and never goes near a phone', () => {
  const run = (...args) => {
    const r = spawnSync(process.execPath, [RUNNER, '--mac', ...args], { encoding: 'utf8', env: { PATH: '' } });
    assert.equal(r.status, 2);
    return r.stderr;
  };
  if (process.platform !== 'darwin') return assert.match(run('--', 'true'), /hanya bisa dijalankan di macOS/);
  assert.match(run('--', 'true'), /tanyakan dulu ke pengguna[^]*belum diuji di aplikasi sungguhan[^]*--allow-screen/);
  assert.match(run('--udid', 'x', '--allow-screen', '--', 'true'), /tidak bisa dipakai bersama/);
  assert.match(run('--allow-screen', '--', 'true'), /Xcode tidak ditemukan/); // no xcode-select on this PATH
});
