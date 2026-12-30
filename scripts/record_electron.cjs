// Replay: records Electron tests (`_electron.launch()`); loaded by record_hook.cjs.
// Playwright's `use.video` / `use.trace` do not reach an Electron app: the test opens it itself. So each app gets here what
// Playwright gives a browser context: a trace per test, and a video of every window of exactly the window's size. A video
// starts only after mask_secrets.js runs in that window. (`recordVideo` of launch() would start before it, at a guessed size.)
// The videos live as long as Playwright's trace of the test, so an app shared by several tests gives each its own video.
// Attached to the test: video "video" per window, and "electron-windows" [{ page, start, end, file }] for collect.py.
const fs = require('node:fs');
const path = require('node:path');

const say = (text) => console.error(`Replay: ${text}`);
const why = (e) => String(e?.message || e).split('\n')[0];
const within = (promise, ms) => Promise.race([promise, new Promise((_, no) => { const t = setTimeout(() => no(new Error(`tidak ada jawaban dalam ${ms / 1000} detik`)), ms); t.unref?.(); })]);
const MAX_SIDE = 1920; // px of the longest side of the video

/** Size of a window once it stays the same: Windows and Linux put the menu bar in just after the window opens, and a video keeps the size it starts with. */
async function settledSize(measure, still = 200, most = 1500) {
  let view = await measure(), since = Date.now();
  const end = since + most;
  while (Date.now() - since < still && Date.now() < end) {
    await new Promise((ok) => setTimeout(ok, 40));
    const now = await measure().catch(() => null); // null: it is loading another page
    if (!now || now.w !== view.w || now.h !== view.h) { view = now || view; since = Date.now(); }
  }
  return view;
}

/** testInfo of the running test: `test.info()` of the @playwright/test this process loaded (also when imported as ESM). */
function runningTest() {
  for (const [file, m] of Object.entries(require.cache)) {
    if (!/[\\/]playwright[\\/]/.test(file)) continue;
    let info; try { info = m?.exports?.test?.info; } catch { continue; }
    if (typeof info === 'function') { try { return info(); } catch { return null; } }
  }
  return null;
}

/** @param {{ masks: boolean, maskScript: string, outline: (context: object, page: object) => void, currentTest?: () => object | null }} o */
module.exports = function electronRecorder({ masks, maskScript, outline, currentTest = runningTest }) {
  const live = new Set(); // contexts of running apps

  /** Playwright traces "all contexts" at the start and end of a test; it leaves out Electron's. */
  function listContexts(playwright) {
    const original = playwright?._allContexts;
    if (typeof original !== 'function' || original.replay) return;
    playwright._allContexts = function () { return [...original.call(this), ...live]; };
    playwright._allContexts.replay = true;
  }

  const covered = new WeakSet();
  async function maskWindow(page) {
    if (!masks || covered.has(page)) return;
    const source = fs.readFileSync(maskScript, 'utf8');
    // the init script covers every later document; the open ones are done here
    const cover = (frame, again = 2) => within(page._wrapApiCall(() => frame.evaluate(source), { internal: true }), 5000).catch((e) => {
      if (frame.isDetached() || page.isClosed()) return;
      if (again && /context was destroyed|navigat/i.test(why(e))) return cover(frame, again - 1); // it was loading its page
      throw e;
    });
    for (const frame of page.frames()) await cover(frame);
    covered.add(page);
  }

  /** Starts the video of one window. Resolves once it shows something, so the first action is in it. */
  async function film(page, dir, n) {
    const quiet = (f, ms = 5000) => within(page._wrapApiCall(f, { internal: true }), ms);
    if (typeof page.screencast?.start !== 'function') throw new Error('butuh Playwright 1.64 ke atas');
    // all of them: a <webview> is a page of its own, but drawn inside the window that holds it
    await Promise.all(page.context().pages().map(maskWindow));
    const view = await settledSize(() => quiet(() => page.evaluate(() => ({ w: innerWidth, h: innerHeight }))));
    const k = Math.min(1, MAX_SIDE / Math.max(view.w, view.h, 1));
    const size = { width: Math.max(2, Math.round(view.w * k) & ~1), height: Math.max(2, Math.round(view.h * k) & ~1) };
    const impl = page._connection.toImpl?.(page), cast = impl?.screencast;
    // The trace may already film this window, at 800 px: film again at the size of the video, and drop the old frame.
    const resize = !!cast?._clients?.size && !impl.browserContext?._options?.recordVideo && typeof cast._startScreencast === 'function';
    if (resize) cast._stopScreencast();
    const file = path.join(dir, `electron-${n}.webm`), before = Date.now();
    const video = { page, file, start: before, artifact: null };
    await quiet(() => page.screencast.start({ path: file, size }), 15000);
    video.artifact = page.screencast._artifact;
    const recorder = cast?._clients && [...cast._clients.keys()].pop();
    if (typeof recorder?.onFrame === 'function') {
      const first = new Promise((ok) => {
        const onFrame = recorder.onFrame;
        recorder.onFrame = (frame) => { recorder.onFrame = onFrame; video.start = Math.max(before, frame.frameSwapWallTime || before); ok(); return onFrame(frame); };
      });
      if (resize) cast._startScreencast(size, 90);
      await within(first, 3000).catch(() => {});
    }
    return video;
  }

  async function endFilm(v) {
    v.end = Date.now();
    try { await within(v.page._wrapApiCall(() => v.page.screencast.stop(), { internal: true }), 20000); }
    catch (e) { // the window was closed: its video is finished, only not copied yet
      try { await within(v.artifact.saveAs(v.file), 20000); } catch { return false; }
    }
    return fs.existsSync(v.file) && fs.statSync(v.file).size > 0;
  }

  /** Ties the videos of an app to Playwright's trace of the current test (tracing.start / startChunk ... stopChunk). */
  function followTrace(context, state) {
    const t = context.tracing, real = {};
    for (const k of ['start', 'startChunk', 'stopChunk', 'stop']) real[k] = t[k].bind(t);
    const ours = (o) => o?.title !== undefined && o?.name !== undefined; // only Playwright's own calls name both
    let running = false, own = 0;
    const begin = async () => {
      running = true;
      const test = currentTest();
      if (!test) return;
      state.run = { test, films: new Map() };
      await Promise.all(context.pages().map((p) => state.film(p)));
    };
    const finish = async () => {
      running = false;
      const run = state.run;
      state.run = null;
      if (!run) return;
      const kept = [];
      for (const v of (await Promise.all(run.films.values())).filter(Boolean)) if (await endFilm(v)) kept.push(v);
      for (const v of kept) run.test.attachments.push({ name: 'video', path: v.file, contentType: 'video/webm' });
      if (kept.length) run.test.attachments.push({ name: 'electron-windows', contentType: 'application/json', body: Buffer.from(JSON.stringify(kept.map((v) => ({ page: v.page._guid, start: v.start, end: v.end, file: v.file })))) });
    };
    const skip = () => { if (!state.told) { state.told = true; say('tracing yang dipanggil tes sendiri dilewati selama merekam, karena Replay sudah merekam jejaknya.'); } };
    // An empty zip in place of the test's own trace: a test that attaches or reads the file keeps working.
    const empty = (o) => { if (o?.path) { fs.mkdirSync(path.dirname(path.resolve(o.path)), { recursive: true }); fs.writeFileSync(o.path, Buffer.concat([Buffer.from('PK\x05\x06', 'latin1'), Buffer.alloc(18)])); } };
    t.start = async (o) => { if (ours(o)) { await real.start(o); await begin(); } else if (running) skip(); else return real.start(o); };
    t.startChunk = async (o) => { if (ours(o)) { await real.startChunk(o); await begin(); } else if (running) { own++; skip(); } else return real.startChunk(o); };
    t.stopChunk = (o) => {
      if (running && own) { own--; empty(o); return Promise.resolve(); }
      const filming = running;
      const saved = (async () => {
        if (filming) await finish().catch((e) => say(`video aplikasi tidak bisa disimpan (${why(e)}).`));
        return real.stopChunk(o);
      })();
      const saving = state.saving = saved.then(() => {}, () => {}).then(() => { if (state.saving === saving) state.saving = null; });
      return saved;
    };
    // A test that runs out of time closes the app while Playwright ends the test. Neither may overtake the saving: closing
    // deletes the files being saved, and after the end nothing can be attached. (Playwright ends a test through `_wrapApiCall` of each context.)
    for (const name of ['close', '_wrapApiCall']) {
      const original = context[name]?.bind(context);
      if (original) context[name] = (...args) => (state.saving ? state.saving.then(() => original(...args)) : original(...args));
    }
    t.stop = async (o) => (running ? empty(o) : real.stop(o));
  }

  return async function onLaunch(app, playwright) {
    const context = app.context();
    const state = { run: null, count: 0, saving: null };
    let masked = null;
    state.film = (page) => {
      const run = state.run;
      if (!run || run.films.has(page) || page.isClosed()) return run?.films.get(page);
      const film_ = masked.then(() => film(page, run.test.outputPath(), ++state.count)).catch((e) => {
        if (!page.isClosed()) say(`jendela aplikasi tidak direkam (${why(e)}).`);
        return null;
      });
      run.films.set(page, film_);
      return film_;
    };
    masked = (async () => { if (masks) await context.addInitScript({ path: maskScript }); })();
    masked.catch(() => {});
    context.on('page', (page) => { try { outline(context, page); } catch { /* the player draws it */ } state.film(page); });
    for (const page of context.pages()) outline(context, page);
    // a test starts acting as soon as it has the window: hand it over once its video runs
    for (const name of ['firstWindow', 'waitForEvent']) {
      const original = app[name].bind(app);
      app[name] = async (...args) => {
        const result = await original(...args);
        if (name === 'firstWindow' || args[0] === 'window') await state.film(result);
        return result;
      };
    }
    let closed = false;
    context.on('close', () => { closed = true; live.delete(context); });
    followTrace(context, state);
    await masked;
    await Promise.all(context.pages().map(maskWindow)); // before the trace too: it takes pictures of its own
    // only now: Playwright starts the trace of the next test in every app listed here
    if (!closed) live.add(context);
    listContexts(playwright);
    await context._instrumentation?.runAfterCreateBrowserContext?.(context);
  };
};
module.exports.settledSize = settledSize;
