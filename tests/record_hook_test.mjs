// The real recording hook in a real Chromium: secret fields are drawn blurred, the values themselves are not touched.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { findPython } from '../agent-kit/skills/replay/scripts/python.mjs';

const python = findPython();
const root = fileURLToPath(new URL('..', import.meta.url));
const hook = fileURLToPath(new URL('../scripts/record_hook.cjs', import.meta.url));
const requireHook = `--require "${hook.replace(/[\\"]/g, '\\$&')}"`; // as the runner does; NODE_OPTIONS reads \ as an escape

const child = `
const { chromium } = require('@playwright/test');
(async () => {
  const browser = await chromium.launch(); const out = {};
  const context = await browser.newContext(), page = await context.newPage();
  await page.goto(process.env.APP);
  const look = async (l) => [await l.evaluate((e) => getComputedStyle(e).webkitTextSecurity + (getComputedStyle(e).textShadow === 'none' ? '' : '+blur')), await l.inputValue()];
  const pay = page.frameLocator('iframe');
  await pay.locator('#n').pressSequentially('4811111111111114'); await pay.locator('#cvv').fill('123'); await pay.locator('#nama').fill('Sari');
  for (const id of ['n', 'cvv', 'nama']) out[id] = await look(pay.locator('#' + id));
  await page.evaluate(() => { const i = document.createElement('input'); i.id = 'otp'; document.body.append(i); });
  await page.locator('#otp').fill('775533'); out.otp = await look(page.locator('#otp'));
  await page.locator('#pw').fill('Rahasia1'); await page.locator('#pw').evaluate((e) => { e.type = 'text'; }); out.pw = await look(page.locator('#pw'));
  const second = await browser.newPage(); await second.goto(process.env.APP); out.newPage = await look(second.locator('#pw'));
  await browser.close(); console.log(JSON.stringify(out));
})().catch((e) => { console.error(e); process.exit(1); });`;

// The pause and its annotation are visible in the trace-free API: time a click in a context with and without video.
const pauseChild = `
const { chromium } = require('@playwright/test');
(async () => {
  const browser = await chromium.launch(); const out = [];
  for (const options of [{ recordVideo: { dir: process.env.DIR } }, {}, { recordVideo: { dir: process.env.DIR, showActions: { duration: 1 } } }]) {
    const page = await (await browser.newContext(options)).newPage();
    await page.setContent('<button>OK</button>');
    const t = Date.now(); await page.click('button'); out.push(Date.now() - t);
  }
  await browser.close(); console.log(JSON.stringify(out));
})().catch((e) => { console.error(e); process.exit(1); });`;

test('recorded videos wait before each action; other contexts and own showActions settings do not', { timeout: 60000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hook-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = { ...process.env, DIR: dir, NODE_OPTIONS: requireHook, REPLAY_RECORD: '1', REPLAY_ACTION_PAUSE: '900' };
  const [video, plain, own] = JSON.parse((await promisify(execFile)(process.execPath, ['-e', pauseChild], { cwd: root, env })).stdout);
  assert.ok(video >= 900, `video ${video}`);
  assert.ok(plain < 900 && own < 900, `plain ${plain}, own ${own}`);
});

const outlineChild = `
const { chromium } = require('@playwright/test');
(async () => {
  const browser = await chromium.launch(), context = await browser.newContext({ viewport: { width: 640, height: 400 }, recordVideo: { dir: process.env.DIR } });
  await context.tracing.start({ snapshots: true });
  const page = await context.newPage();
  await page.route('**/*', (r) => r.fulfill({ contentType: 'text/html', body: r.request().url().includes('pay') ? '<!doctype html><body style="margin:0"><input id=n style="position:absolute;left:30px;top:30px">'
    : '<!doctype html><body style="margin:0;height:3000px"><iframe src="http://pay.test/pay" style="position:absolute;left:100px;top:50px;border:0"></iframe><input id=far style="position:absolute;left:0;top:2000px">' }));
  await page.goto('http://app.test/');
  await page.frameLocator('iframe').locator('#n').fill('4');
  await page.fill('#far', 'x');
  await context.tracing.stop({ path: process.env.DIR + '/trace.zip' });
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });`;

test('the outline is on the target: inside an iframe and below the screen; the guide knows the video has it', { timeout: 60000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hook-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = { ...process.env, DIR: dir, NODE_OPTIONS: requireHook, REPLAY_RECORD: '1', REPLAY_ACTION_PAUSE: '200' };
  await promisify(execFile)(process.execPath, ['-e', outlineChild], { cwd: root, env });
  const py = "import sys,json;sys.path.insert(0,'scripts');from pathlib import Path;import trace_capture as t;print(json.dumps(t.capture(Path(sys.argv[1]),Path('.'))['guide']['steps']))";
  const steps = JSON.parse((await promisify(execFile)(python[0], [...python.slice(1), '-B', '-c', py, path.join(dir, 'trace.zip')], { cwd: root })).stdout).filter((s) => s.action === 'fill');
  assert.deepEqual(steps.map((s) => s.outline), [200, 200]);
  const [pay, far] = steps.map((s) => s.videoBox ?? s.box);
  assert.deepEqual([pay.x, pay.y], [130, 80]);
  assert.ok(far.y > 0 && far.y < 380, `far ${far.y}`);
});

test('secret fields are blurred while recording: iframe with CSP, later fields, shown password, browser.newPage', { timeout: 90000 }, async (t) => {
  const pay = http.createServer((_, r) => { r.setHeader('content-type', 'text/html'); r.setHeader('content-security-policy', "default-src 'self'"); r.end('<label>Card number <input id=n autocomplete=cc-number></label><input id=cvv><label>Nama <input id=nama></label>'); });
  const app = http.createServer((_, r) => { r.setHeader('content-type', 'text/html'); r.end(`<input id=pw type=password><iframe src="http://localhost:${pay.address().port}/"></iframe>`); });
  await Promise.all([pay, app].map((s) => new Promise((ok) => s.listen(0, ok))));
  t.after(() => { pay.close(); app.close(); });
  const run = async (record) => {
    const env = { ...process.env, APP: `http://127.0.0.1:${app.address().port}/`, NODE_OPTIONS: requireHook, REPLAY_RECORD: record };
    return JSON.parse((await promisify(execFile)(process.execPath, ['-e', child], { cwd: root, env })).stdout);
  };
  const [on, off] = await Promise.all([run('1'), run('')]);
  assert.deepEqual(on, { n: ['square+blur', '4811111111111114'], cvv: ['square+blur', '123'], nama: ['none', 'Sari'], otp: ['square+blur', '775533'], pw: ['square+blur', 'Rahasia1'], newPage: ['disc', ''] });
  assert.deepEqual([off.n[0], off.otp[0], off.pw[0]], ['none', 'none', 'none']); // not recording: nothing changes
});
