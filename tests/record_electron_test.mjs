// The Electron recorder against a stand-in for Playwright's app, windows and tracing: what is started in which order, and
// what reaches the test. (Real apps are recorded by hand: Electron is not a dependency of this repo.)
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const electronRecorder = createRequire(import.meta.url)('../scripts/record_electron.cjs');
const { settledSize } = electronRecorder;
const maskScript = fileURLToPath(new URL('../scripts/mask_secrets.js', import.meta.url));
const OURS = { name: 'x', title: 'tes' }; // how Playwright itself starts a trace

function setup(t, { masks = true, maskFails = false, loading = 0, shared } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'electron-test-')), log = [], said = [];
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  t.mock.method(console, 'error', (s) => said.push(s));
  const context = new EventEmitter(), open = [], playwright = shared?.playwright || { _allContexts: () => ['web'] };
  Object.assign(context, {
    pages: () => open, addInitScript: async () => { log.push('init'); },
    tracing: Object.fromEntries(['start', 'startChunk', 'stopChunk', 'stop'].map((k) => [k, async () => { log.push(`trace ${k}`); }])),
    _instrumentation: { runAfterCreateBrowserContext: async () => { log.push('announced'); await context.tracing.start(OURS); } },
  });
  const addWindow = (name) => {
    let file, closed = false;
    const frame = { isDetached: () => false, evaluate: async () => { log.push(`mask ${name}`); if (maskFails) throw new Error('CSP'); if (loading-- > 0) throw new Error('Execution context was destroyed, most likely because of a navigation'); } };
    const page = {
      _guid: name, context: () => context, frames: () => [frame], isClosed: () => closed, close: () => { closed = true; },
      _wrapApiCall: (f) => f(), _connection: {}, evaluate: async () => ({ w: 801, h: 601 }),
      screencast: { start: async (o) => { file = o.path; log.push(`film ${name} ${o.size.width}x${o.size.height}`); }, stop: async () => { log.push(`cut ${name}`); fs.writeFileSync(file, 'webm'); } },
    };
    open.push(page);
    context.emit('page', page);
    return page;
  };
  const app = { context: () => context, firstWindow: async () => open[0], waitForEvent: async () => open.at(-1) };
  let info = null;
  const newTest = (name) => (info = { attachments: [], outputPath: (f = '') => { const d = path.join(dir, name); fs.mkdirSync(d, { recursive: true }); return path.join(d, f); } });
  const record = shared?.record || electronRecorder({ masks, maskScript, outline: () => {}, currentTest: () => info });
  const launch = () => record(app, playwright);
  return { record, dir, log, said, context, app, playwright, addWindow, newTest, launch };
}
const windows = (info) => JSON.parse(info.attachments.find((a) => a.name === 'electron-windows').body);

test('a window is masked before the trace and the video start; the test gets it once it is filmed', async (t) => {
  const { log, context, app, playwright, addWindow, newTest, launch } = setup(t);
  addWindow('utama');
  const info = newTest('a');
  await launch();
  await app.firstWindow();
  assert.deepEqual(log, ['init', 'mask utama', 'announced', 'trace start', 'film utama 800x600']);
  assert.deepEqual(playwright._allContexts(), ['web', context]); // Playwright traces it like a browser
  addWindow('setelan');
  await app.waitForEvent('window');
  assert.ok(log.indexOf('mask setelan') < log.indexOf('film setelan 800x600'));
  await context.tracing.stopChunk({ path: 'x' });
  assert.equal(info.attachments.filter((a) => a.name === 'video').length, 2);
  assert.deepEqual(windows(info).map((w) => [w.page, path.basename(w.file), w.end >= w.start]), [['utama', 'electron-1.webm', true], ['setelan', 'electron-2.webm', true]]);
  assert.equal(log.at(-1), 'trace stopChunk');
  context.emit('close');
  assert.deepEqual(playwright._allContexts(), ['web']);
});

test('a window that cannot be masked is not filmed, and the test goes on', async (t) => {
  const { log, said, app, context, addWindow, newTest, launch } = setup(t, { maskFails: true });
  const info = newTest('a');
  await launch();
  const page = addWindow('utama');
  assert.equal(await app.firstWindow(), page);
  await context.tracing.stopChunk({});
  assert.ok(!log.some((l) => l.startsWith('film')));
  assert.deepEqual(info.attachments, []);
  assert.match(said.join(), /tidak direkam \(CSP\)/);

  const early = setup(t, { maskFails: true }); // open before the recorder: no trace of it either
  early.addWindow('utama');
  early.newTest('b');
  await assert.rejects(early.launch(), /CSP/);
  assert.ok(!early.log.includes('announced'));

  const first = setup(t); // nor of the next test's trace, when another app already runs
  first.newTest('c');
  await first.launch();
  const second = setup(t, { maskFails: true, shared: first });
  second.addWindow('utama');
  await assert.rejects(second.launch(), /CSP/);
  assert.deepEqual(first.playwright._allContexts(), ['web', first.context]);
});

test('a window that is still loading its page is masked again, then filmed', async (t) => {
  const { log, said, app, addWindow, newTest, launch } = setup(t, { loading: 1 });
  addWindow('utama');
  newTest('a');
  await launch();
  await app.firstWindow();
  assert.deepEqual(log, ['init', 'mask utama', 'mask utama', 'announced', 'trace start', 'film utama 800x600']);
  assert.deepEqual(said, []);
});

test('--no-mask films without the mask script', async (t) => {
  const { log, app, addWindow, newTest, launch } = setup(t, { masks: false });
  addWindow('utama');
  newTest('a');
  await launch();
  await app.firstWindow();
  assert.deepEqual(log, ['announced', 'trace start', 'film utama 800x600']);
});

test('an app shared by two tests gives each its own video', async (t) => {
  const { context, app, addWindow, newTest, launch } = setup(t);
  addWindow('utama');
  const one = newTest('satu');
  await launch();
  await app.firstWindow();
  await context.tracing.stopChunk({});
  const two = newTest('dua');
  await context.tracing.startChunk(OURS);
  await context.tracing.stopChunk({});
  const [a, b] = [windows(one)[0], windows(two)[0]];
  assert.ok(a.file !== b.file && a.file.includes('satu') && b.file.includes('dua') && b.start >= a.end);
});

test("the test's own tracing steps aside for ours and still leaves a readable file", async (t) => {
  const { dir, log, said, context, app, addWindow, newTest, launch } = setup(t);
  addWindow('utama');
  newTest('a');
  await launch();
  await app.firstWindow();
  const file = path.join(dir, 'sendiri', 'trace.zip');
  await context.tracing.start({ screenshots: true });
  await context.tracing.stop({ path: file });
  assert.equal(fs.readFileSync(file).subarray(0, 4).toString('latin1'), 'PK\x05\x06');
  assert.equal(fs.statSync(file).size, 22);
  assert.equal(log.filter((l) => l.startsWith('trace')).length, 1); // only Playwright's start
  assert.equal(said.filter((s) => /tracing/.test(s)).length, 1);
});

test('a test that closes its app while Playwright ends the test does not lose the video', async (t) => {
  const { log, context, app, addWindow, newTest, launch } = setup(t);
  context.close = async () => { log.push('closed'); };
  context._wrapApiCall = async (f) => f();
  addWindow('utama');
  const info = newTest('a');
  await launch();
  await app.firstWindow();
  await Promise.all([context.tracing.stopChunk({}), context.close(), context._wrapApiCall(() => { log.push('test ended'); })]);
  assert.deepEqual(log.slice(-4, -2), ['cut utama', 'trace stopChunk']);
  assert.deepEqual(log.slice(-2).sort(), ['closed', 'test ended']);
  assert.equal(info.attachments[0].name, 'video');
});

test('the video takes the size of the window after its menu bar is in, not the one it opens with', async () => {
  const began = Date.now(), sizes = (after) => async () => ({ w: 992, h: Date.now() - began < after ? 673 : 648 });
  assert.deepEqual(await settledSize(sizes(100)), { w: 992, h: 648 });
});

test('a window that keeps changing size, or is loading another page, does not hold the test up', async () => {
  let h = 600; const began = Date.now();
  assert.ok((await settledSize(async () => ({ w: 800, h: h++ }), 200, 300)).h > 600);
  let n = 0;
  assert.deepEqual(await settledSize(async () => { if (n++) throw new Error('Execution context was destroyed'); return { w: 800, h: 600 }; }, 200, 300), { w: 800, h: 600 });
  assert.ok(Date.now() - began < 2000);
});
