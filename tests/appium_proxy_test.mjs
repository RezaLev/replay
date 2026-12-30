// The recording proxy against a small fake Appium server: commands pass through unchanged, and what a person would do is
// written to raw.json with the element's position, texts and picture.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { appLogs, coverBetween, labelAbove, labelBefore, readGesture, readKeys, screenTexts, startProxy, trackHelpers } from '../agent-kit/skills/replay/scripts/appium_proxy.mjs';
import { buildCamera, startCamera } from '../agent-kit/skills/replay/scripts/mac_camera.mjs';

const KEY = 'element-6066-11e4-a52e-4f735466cecf';
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]), Buffer.from([0, 0, 4, 56, 0, 0, 9, 96]), Buffer.alloc(8)]);
const SOURCE = '<hierarchy><android.widget.TextView class="android.widget.TextView" text="Nama &amp; alamat" bounds="[50,520][400,590]" /></hierarchy>';
const ELEMENTS = {
  simpan: { rect: { x: 40, y: 2000, width: 1000, height: 150 }, class: 'android.widget.Button', 'content-desc': 'Simpan' },
  nama: { rect: { x: 50, y: 610, width: 900, height: 140 }, class: 'android.widget.EditText', text: 'Misal', hint: 'Misal' },
  pin: { rect: { x: 50, y: 900, width: 900, height: 140 }, class: 'android.widget.EditText', password: 'true' },
};

async function setup(t, options = {}) {
  const calls = [], elements = structuredClone(ELEMENTS);
  const server = http.createServer(async (req, res) => {
    let text = '';
    for await (const c of req) text += c;
    const body = text ? JSON.parse(text) : undefined;
    const route = req.url.replace(/^\/session\/s1/, '');
    calls.push({ method: req.method, route, body });
    const send = (value, status = 200) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify({ value })); };
    if (req.url === '/session') return send({ sessionId: 's1', capabilities: { platformName: 'Android', platformVersion: '15' } });
    if (route === '/element') return ELEMENTS[body.value] ? send({ [KEY]: body.value }) : send({ error: 'no such element', message: 'x' }, 404);
    const m = /^\/element\/(\w+)\/(rect|attribute\/(.+))$/.exec(route);
    if (m) return elements[m[1]] ? send(m[3] ? elements[m[1]][m[3]] ?? 'null' : elements[m[1]].rect) : send({ error: 'stale element reference', message: 'x' }, 404);
    if (route === '/element/simpan/click') delete elements.pin; // leaves the form
    if (route === '/screenshot') return send(PNG.toString('base64'));
    if (route === '/source') return send(SOURCE);
    if (route === '/appium/stop_recording_screen') return send(Buffer.from('mp4').toString('base64'));
    if (route === '/se/log') return send([]);
    return send(null);
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'proxy-test-'));
  const proxy = await startProxy({ target: `http://127.0.0.1:${server.address().port}`, outDir, udid: 'emulator-1', pause: 0, deviceClock: async () => -850, log: () => {}, ...options });
  t.after(async () => { await proxy.close(); server.closeAllConnections(); server.close(); fs.rmSync(outDir, { recursive: true, force: true }); });
  const send = async (method, url, body) => {
    const r = await fetch(`http://127.0.0.1:${proxy.port}${url}`, { method, body: body && JSON.stringify(body) });
    return { status: r.status, value: (await r.json()).value };
  };
  await send('POST', '/session', { capabilities: { alwaysMatch: { platformName: 'Android' } } });
  const s = (method, route, body) => send(method, `/session/s1${route}`, body);
  const find = (value) => s('POST', '/element', { using: 'accessibility id', value });
  const replay = (name, arg) => s('POST', '/execute/sync', { script: `replay: ${name}`, args: [arg] });
  const raws = () => fs.readdirSync(outDir).sort().map((d) => JSON.parse(fs.readFileSync(path.join(outDir, d, 'raw.json'), 'utf8')));
  return { calls, proxy, s, find, replay, raws, outDir };
}

test('records a reported test: steps, element texts, secret cover, result', async (t) => {
  const { calls, s, find, replay, raws, outDir } = await setup(t);
  assert.equal(calls[0].body.capabilities.alwaysMatch['appium:udid'], 'emulator-1');
  await replay('start', { title: 'Isi data', file: 'data.test.mjs' });
  await replay('step', { title: 'Isi form' });
  await find('nama');
  await s('POST', '/element/nama/value', { text: 'Budi' });
  await find('pin');
  await s('POST', '/element/pin/value', { text: '4321' });
  await find('simpan');
  assert.deepEqual(await s('POST', '/element/simpan/click', {}), { status: 200, value: null });
  await replay('expect', { text: 'Tersimpan' });
  await s('POST', '/back', {});
  await replay('end', { status: 'passed' });
  await s('DELETE', '');

  const [raw] = raws();
  assert.equal(raws().length, 1);
  assert.deepEqual([raw.title, raw.file, raw.status, raw.clockOffset], ['Isi data', 'data.test.mjs', 'passed', -850]);
  assert.deepEqual(raw.actions.map((a) => [a.kind, a.step, a.value]), [['fill', 1, 'Budi'], ['fill', 1, '4321'], ['click', 1, undefined], ['back', 1, undefined]]);
  const [nama, pin, simpan] = raw.actions;
  assert.equal(nama.el.above, 'Nama & alamat');
  assert.equal(nama.el.desc, null); // UiAutomator2 answers "null"
  assert.ok(!nama.secret && pin.secret && !simpan.secret);
  assert.deepEqual(simpan.box, { x: 40, y: 2000, w: 1000, h: 150 });
  assert.deepEqual(simpan.viewport, { w: 1080, h: 2400 });
  assert.deepEqual(pin.masks, [{ x: 50, y: 900, w: 900, h: 140 }]); // covered in the picture taken before typing already
  assert.ok(raw.masks[0].from <= pin.t && raw.masks.length >= 2);
  assert.equal(raw.masks.at(-1).box.x, 0); // the field went away with an animation: the whole band is covered
  assert.deepEqual(raw.expects.map((e) => e.text), ['Tersimpan']);
  assert.ok(fs.existsSync(path.join(outDir, '001', 'video.mp4')) && fs.existsSync(path.join(outDir, '001', '004.png')));
  assert.ok(!calls.some((c) => /replay:/.test(c.body?.script || ''))); // answered by the proxy
});

test('a failed test ends with the screen it was looking at', async (t) => {
  const { find, replay, raws } = await setup(t);
  await replay('start', { title: 'Cari' });
  assert.equal((await find('hilang')).status, 404);
  await replay('end', { status: 'failed', error: 'tidak ada' });
  const a = raws()[0].actions.at(-1);
  assert.deepEqual([a.kind, a.failed, a.locator.value, a.image], ['find', true, 'hilang', '001.png']);
});

test('without replay commands the whole session is one recording, also when it is never closed', async (t) => {
  const { s, find, raws, proxy, calls } = await setup(t);
  await find('simpan');
  await s('POST', '/element/simpan/click', {});
  await proxy.close();
  assert.deepEqual(raws().map((r) => [r.title, r.status, r.actions.length]), [[null, null, 1]]);
  assert.ok(calls.some((c) => c.method === 'DELETE'));
});

test('touch actions become taps, long presses and swipes', () => {
  const at = (...actions) => readGesture([{ type: 'pointer', actions }]);
  const move = (x, y) => ({ type: 'pointerMove', x, y }), down = { type: 'pointerDown' }, up = { type: 'pointerUp' };
  assert.equal(at(move(5, 5), down, { type: 'pause', duration: 50 }, up).kind, 'click');
  assert.equal(at(move(5, 5), down, { type: 'pause', duration: 900 }, up).kind, 'longpress');
  assert.deepEqual(at(move(5, 900), down, move(5, 100), up), { kind: 'swipe', from: { x: 5, y: 900 }, to: { x: 5, y: 100 } });
  assert.equal(at(move(5, 5)), null);
  assert.equal(readGesture([{ type: 'pointer', actions: [down] }, { type: 'pointer', actions: [down] }]), null);
  assert.equal(readGesture([{ type: 'key', actions: [] }]), null);
});

test('secret fields stay covered while they move', () => {
  const a = { x: 50, y: 900, w: 900, h: 140 };
  assert.deepEqual(coverBetween(a, { ...a, w: 850 }), { x: 50, y: 900, w: 900, h: 142 });
  assert.deepEqual(coverBetween(a, { ...a, y: 500 }), { x: 0, y: 500, w: 1e5, h: 540 });
  assert.deepEqual(coverBetween(a, null), { x: 0, y: 900, w: 1e5, h: 140 });
  assert.deepEqual(coverBetween(null, a, true), { x: 0, y: 0, w: 1e5, h: 1e5 });
  assert.equal(coverBetween(null, null, true), null);
});

test('field labels: the text right above, not a page heading; iOS source too', () => {
  const box = { x: 168, y: 273, w: 823, h: 142 };
  assert.equal(labelAbove([{ text: 'Proyek', box: { x: 47, y: 118, w: 986, h: 90 } }], box), null);
  assert.equal(labelAbove([{ text: 'Cari', box: { x: 160, y: 200, w: 100, h: 60 } }], box), 'Cari');
  assert.deepEqual(screenTexts('<XCUIElementTypeStaticText type="XCUIElementTypeStaticText" label="Email" x="16" y="80" width="60" height="20"/>'), [{ text: 'Email', box: { x: 16, y: 80, w: 60, h: 20 } }]);
});

test('logcat: only the app crashes and React Native console of this test', () => {
  const e = (timestamp, message) => ({ timestamp, message });
  assert.deepEqual(appLogs([e(1, '12-29 08:00 1 2 E ReactNativeJS: lama'), e(9, '12-29 08:00 1 2 W ReactNativeJS: hati-hati'), e(9, '12-29 08:00 1 2 E AndroidRuntime: FATAL'), e(9, '12-29 08:00 1 2 I Zygote: x')], 5),
    [{ t: 9, level: 'warning', message: 'hati-hati' }, { t: 9, level: 'error', message: 'FATAL' }]);
});

/** A device with these packages; `fail` makes the package list unreadable, `stuck` cannot be uninstalled. */
function phone(packages, { files = [], stuck = [] } = {}) {
  const d = { packages: new Set(packages), files: new Set(files), fail: false };
  d.adb = (cmd, ...a) => {
    if (cmd === 'uninstall') return stuck.includes(a[0]) ? { status: 1 } : { status: d.packages.delete(a[0]) ? 0 : 1 };
    if (a[0] === 'pm') return d.fail ? { status: 1, stdout: '' } : { status: 0, stdout: [...d.packages].map((p) => `package:${p}\r\n`).join('') };
    if (a[0] === 'ls') return { status: d.files.has(a[1]) ? 0 : 1 };
    if (a[0] === 'rm') { d.files.delete(a[2]); return { status: 0 }; }
    throw new Error(`unexpected adb ${cmd} ${a}`);
  };
  return d;
}
const SETTINGS = 'io.appium.settings', SERVER = 'io.appium.uiautomator2.server', FILE = '/data/local/tmp/mock_apps.json';

test('Appium helpers: only the ones this run installed are removed', () => {
  const clean = phone(['com.app']);
  let done = trackHelpers(clean.adb);
  for (const p of [SETTINGS, SERVER, `${SERVER}.test`, 'com.app.uji', 'io.appium.other']) clean.packages.add(p);
  clean.files.add(FILE);
  assert.equal(done().removed.length, 3);
  assert.deepEqual([...clean.packages], ['com.app', 'com.app.uji', 'io.appium.other']);
  assert.equal(clean.files.size, 0);

  const used = phone(['com.app', SETTINGS], { files: [FILE] });
  done = trackHelpers(used.adb);
  used.packages.add(SERVER);
  assert.deepEqual(done(), { removed: [SERVER], left: [], unknown: false });
  assert.deepEqual([[...used.packages], [...used.files]], [['com.app', SETTINGS], [FILE]]);
});

test('Appium helpers: nothing is removed when the package list cannot be read', () => {
  const d = phone(['com.app', SETTINGS]);
  d.fail = true;
  const done = trackHelpers(d.adb);
  d.fail = false;
  assert.deepEqual(done(), { removed: [], left: [], unknown: true });
  assert.ok(d.packages.has(SETTINGS));

  const lost = phone(['com.app']), after = trackHelpers(lost.adb);
  lost.packages.add(SETTINGS);
  lost.fail = true; // the phone went away
  assert.equal(after().unknown, true);

  const stubborn = phone(['com.app'], { stuck: [SETTINGS] }), end = trackHelpers(stubborn.adb);
  stubborn.packages.add(SETTINGS);
  assert.deepEqual(end(), { removed: [], left: [SETTINGS], unknown: false });
});

// ---------- macOS (Mac2 driver), against a stand-in for the driver and for the camera ----------
const WIN = { x: 100, y: 50, width: 800, height: 600 };
const MAC_ELEMENTS = {
  masuk: { rect: { x: 500, y: 450, width: 100, height: 30 }, elementType: '9', title: 'Masuk' },
  sandi: { rect: { x: 300, y: 250, width: 300, height: 24 }, elementType: '50' },
  kode: { rect: { x: 300, y: 300, width: 300, height: 24 }, elementType: '49' },
};
const MAC_SOURCE = '<XCUIElementTypeWindow x="100" y="50" width="800" height="600"><XCUIElementTypeStaticText value="Kode OTP" x="200" y="302" width="80" height="20"/></XCUIElementTypeWindow>';

async function mac(t, options = {}, caps = { 'appium:bundleId': 'com.uji.kas' }) {
  const calls = [], state = { front: 'com.uji.kas', windows: [{ rect: { ...WIN }, isMain: true, isMinimized: false }], active: null, gone: [] };
  const server = http.createServer(async (req, res) => {
    let text = '';
    for await (const c of req) text += c;
    const body = text ? JSON.parse(text) : undefined, route = req.url.replace(/^\/session\/m1/, '');
    calls.push({ method: req.method, route, body });
    const send = (value, status = 200) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify({ value })); };
    if (req.url === '/session') return send({ sessionId: 'm1', capabilities: { platformName: 'mac', bundleId: caps['appium:bundleId'] } });
    if (route === '/element') return MAC_ELEMENTS[body.value] ? send({ [KEY]: body.value }) : send({ error: 'no such element', message: 'x' }, 404);
    if (route === '/element/active') return state.active ? send({ [KEY]: state.active }) : send({ error: 'no such element', message: 'x' }, 404);
    const m = /^\/element\/(\w+)\/(rect|attribute\/(.+))$/.exec(route);
    if (m) return send(m[3] ? MAC_ELEMENTS[m[1]][m[3]] ?? null : MAC_ELEMENTS[m[1]].rect);
    if (route === '/screenshot') return send(PNG.toString('base64'));
    if (route === '/source') return send(MAC_SOURCE);
    if (route === '/elements') return send(MAC_ELEMENTS[body.value] && !state.gone.includes(body.value) ? [{ [KEY]: body.value }] : []);
    const arg = body?.args?.[0];
    if (body?.script === 'macos: listWindows') return send(state.windows);
    if (body?.script === 'macos: listDisplays') return send({ 1: { id: 1, isMain: true, rect: { x: 0, y: 0, width: 1600, height: 1000 }, scale: 2 }, 2: { id: 2, isMain: false, rect: { x: 1600, y: 0, width: 800, height: 600 }, scale: 1 } });
    if (body?.script === 'macos: queryAppState') return send(arg.bundleId === state.front ? 4 : 3);
    return send(null);
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'proxy-mac-')), camera = [], said = [];
  const ask = async (cmd, o) => {
    camera.push({ cmd, ...o });
    if (options.broken) return { ok: false, error: options.broken };
    if (cmd !== 'stop') fs.writeFileSync(o.file, cmd === 'shot' ? PNG : 'mp4');
    return { ok: true, ...(cmd === 'start' ? { start: Date.now() - 40.5 } : {}) };
  };
  const proxy = await startProxy({ target: `http://127.0.0.1:${server.address().port}`, outDir, pause: 0, camera: { ask }, log: (s) => said.push(s), ...options });
  t.after(async () => { await proxy.close(); server.closeAllConnections(); server.close(); fs.rmSync(outDir, { recursive: true, force: true }); });
  const send = (method, url, body) => fetch(`http://127.0.0.1:${proxy.port}${url}`, { method, body: body && JSON.stringify(body) }).then((r) => r.json());
  await send('POST', '/session', { capabilities: { alwaysMatch: { platformName: 'mac', ...caps } } });
  const run = (script, arg = {}) => send('POST', '/session/m1/execute/sync', { script, args: [arg] });
  return { calls, state, camera, said, outDir, run, find: (value) => send('POST', '/session/m1/element', { using: 'accessibility id', value }),
    s: (method, route, body) => send(method, `/session/m1${route}`, body),
    raw: () => JSON.parse(fs.readFileSync(path.join(outDir, '001', 'raw.json'), 'utf8')) };
}
const whole = (m) => m.box.w === 1e5 && m.box.h === 1e5;

test('macOS: only the window is filmed, positions count from it, a password is a secret', async (t) => {
  const { calls, camera, run, find, s, raw } = await mac(t);
  await run('replay: start', { title: 'Masuk' });
  await find('sandi');
  await s('POST', '/element/sandi/value', { text: 'Rahasia7' });
  await find('kode');
  await s('POST', '/element/kode/value', { text: '112233' });
  await find('masuk');
  await run('macos: click', { elementId: 'masuk' });
  await run('macos: click', { x: 700, y: 400 });
  await run('replay: end', { status: 'passed' });
  const r = raw(), [sandi, kode, masuk, at] = r.actions;
  assert.deepEqual([r.platform, r.viewport, r.logs], ['mac', { w: 800, h: 600 }, []]);
  assert.deepEqual(r.actions.map((a) => [a.kind, !!a.secret]), [['fill', true], ['fill', true], ['click', false], ['click', false]]);
  assert.deepEqual([kode.el.above, masuk.el.desc, masuk.el.cls], ['Kode OTP', 'Masuk', 'XCUIElementTypeButton']);
  assert.deepEqual([masuk.box, at.from, masuk.viewport], [{ x: 400, y: 400, w: 100, h: 30 }, { x: 600, y: 350 }, { w: 800, h: 600 }]);
  assert.deepEqual(sandi.masks, [{ x: 200, y: 200, w: 300, h: 24 }]);
  assert.deepEqual(masuk.masks[0], { x: 200, y: 200, w: 300, h: 24 }); // still covered in later pictures
  assert.ok(r.masks.length && r.masks.every((m) => !whole(m) && m.box.x === 200), JSON.stringify(r.masks));
  assert.deepEqual(camera.map((c) => c.cmd), ['start', 'shot', 'shot', 'shot', 'shot', 'stop']);
  for (const c of camera.slice(0, -1)) assert.deepEqual([c.app, { x: c.rect.x, y: c.rect.y, w: c.rect.w, h: c.rect.h }], [{ bundleId: 'com.uji.kas' }, { x: 100, y: 50, w: 800, h: 600 }]);
  assert.ok(r.recStart < r.startedAt && r.recStart > r.startedAt - 1000); // the first frame, not the answer
  assert.ok(!calls.some((c) => /\/se\/log|window\/rect|screenshot|recording/.test(c.route))); // the driver would show the whole screen
});

test('macOS: no picture while another app is in front; steps in a moved window are not "in the video"', async (t) => {
  const { state, run, find, raw, outDir } = await mac(t);
  await run('replay: start', { title: 'Pindah' });
  await find('masuk');
  await run('macos: click', { elementId: 'masuk' });
  state.front = 'com.lain'; // the test (or a person) switched to another app
  await run('macos: click', { elementId: 'masuk' });
  state.front = 'com.uji.kas';
  await run('macos: click', { elementId: 'masuk' });
  await run('macos: click', { elementId: 'masuk' });
  state.windows[0].rect.x = 300;
  await run('macos: click', { elementId: 'masuk' });
  await run('replay: end', { status: 'passed' });
  const { actions: a } = raw();
  assert.deepEqual(a.map((x) => !!x.image), [true, false, true, true, true]);
  assert.deepEqual([a[1].inVideo, a[2].inVideo, a[4].inVideo], [false, undefined, false]);
  assert.deepEqual(a[4].box, { x: 200, y: 400, w: 100, h: 30 }); // from the corner of the window where it is now
  assert.equal(fs.readdirSync(path.join(outDir, '001')).filter((f) => f.endsWith('.png')).length, 4);
});

test('macOS: a second window of the app keeps the video, its own steps are not "in the video"', async (t) => {
  const { state, run, find, raw } = await mac(t);
  await run('replay: start', { title: 'Dua jendela' });
  await find('masuk');
  state.windows = [{ rect: { ...WIN }, isMain: false }, { rect: { x: 450, y: 400, width: 200, height: 100 }, isMain: true }];
  await run('macos: click', { elementId: 'masuk' });
  await run('replay: end', { status: 'passed' });
  const r = raw();
  assert.ok(!r.masks.some(whole));
  assert.deepEqual([r.actions[0].inVideo, r.actions[0].box, r.actions[0].viewport], [false, { x: 50, y: 50, w: 100, h: 30 }, { w: 200, h: 100 }]);
});

test('macOS: nothing is recorded without consent, or when the app in front is unknown', { timeout: 30000 }, async (t) => {
  const no = await mac(t, { camera: null });
  await no.run('replay: start', { title: 'x' });
  await no.find('masuk');
  await no.run('macos: click', { elementId: 'masuk' });
  await no.run('replay: end', { status: 'passed' });
  assert.deepEqual(fs.readdirSync(no.outDir), []);
  assert.ok(!no.calls.some((c) => /recording|screenshot/.test(c.route) || /replay:/.test(c.body?.script || '')));
  assert.match(no.said.join(), /--mac/);

  const unknown = await mac(t, {}, {}); // a session without bundleId: the driver works with whatever is open
  await unknown.run('replay: start', { title: 'x' });
  await unknown.find('masuk');
  await unknown.run('macos: click', { elementId: 'masuk' });
  await unknown.run('replay: end', { status: 'passed' });
  assert.deepEqual(unknown.camera, []);
  assert.deepEqual([unknown.raw().recStart, unknown.raw().actions.length], [null, 1]);
});

test('macOS: a secret field that is gone is not waited for, and covered again when it is back', async (t) => {
  const { calls, state, run, find, s, raw } = await mac(t);
  await run('replay: start', { title: 'Masuk' });
  await find('sandi');
  await s('POST', '/element/sandi/value', { text: 'Rahasia7' });
  await find('masuk');
  state.gone = ['sandi']; // the next page
  const before = calls.length;
  await run('macos: click', { elementId: 'masuk' });
  assert.ok(!calls.slice(before).some((c) => c.route === '/element/sandi/rect'));
  state.gone = [];
  await run('macos: click', { elementId: 'masuk' });
  await run('replay: end', { status: 'passed' });
  assert.deepEqual(raw().actions.map((a) => a.masks.length), [1, 0, 1]);
});

test('macOS: a camera that fails leaves the test and its steps alone', async (t) => {
  const { said, run, find, raw } = await mac(t, { broken: 'jendela tidak ditemukan' });
  await run('replay: start', { title: 'x' });
  await find('masuk');
  await run('macos: click', { elementId: 'masuk' });
  await run('replay: end', { status: 'passed' });
  assert.deepEqual([raw().recStart, raw().actions.length, raw().actions[0].image], [null, 1, undefined]);
  assert.match(said.join(), /tanpa video/);
  assert.match(said.join(), /jendela tidak ditemukan/);
});

test('macOS: the camera answers in order, and a dead one does not hang the test', async () => {
  const c = startCamera(process.execPath, ['-e', `require('readline').createInterface({ input: process.stdin }).on('line', (l) => { const { cmd } = JSON.parse(l); if (cmd === 'mati') process.exit(1); console.log(JSON.stringify({ ok: true, start: cmd })); })`]);
  assert.deepEqual((await Promise.all(['a', 'b', 'c'].map((x) => c.ask(x)))).map((r) => r.start), ['a', 'b', 'c']);
  assert.equal((await c.ask('mati')).ok, false);
  assert.equal((await c.ask('a')).ok, false);
  await c.close();
  const none = startCamera('/tidak/ada');
  assert.equal((await none.ask('check')).ok, false);
  await none.close();
});

test('macOS: the camera compiles and refuses what it does not know', { skip: (process.platform !== 'darwin' || spawnSync('xcrun', ['--find', 'swiftc']).status !== 0) && 'butuh Xcode' }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kamera-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const c = startCamera(buildCamera(dir));
  assert.deepEqual(await c.ask('nanti'), { ok: false, error: 'perintah tidak dikenal' });
  assert.deepEqual(await c.ask('stop'), { ok: true });
  await c.close();
});

test('macOS: typed keys and field labels', () => {
  assert.deepEqual(readKeys(['B', 'u', 'd', 'i']), { kind: 'fill', value: 'Budi' });
  assert.deepEqual(readKeys([{ key: 'B', modifierFlags: 1 << 17 }]), { kind: 'fill', value: 'B' });
  assert.deepEqual(readKeys([{ key: 's', modifierFlags: 1 << 20 }]), { kind: 'key', value: 'Cmd+s' });
  assert.deepEqual(readKeys(['XCUIKeyboardKeyReturn']), { kind: 'key', value: 'Return' });
  const box = { x: 300, y: 300, w: 300, h: 24 };
  assert.equal(labelBefore([{ text: 'Nama', box: { x: 200, y: 302, w: 80, h: 20 } }, { text: 'Lain', box: { x: 200, y: 340, w: 80, h: 20 } }], box), 'Nama');
});
