// Replay: customizes Playwright from the outside, so recordings need no change in the project.
// run_playwright_replay.mjs preloads it (NODE_OPTIONS=--require). In every browser context, including the ones a test
// opens itself, it (1) hides secret fields (mask_secrets.js; REPLAY_MASK=0 turns it off) and (2) outlines the element of
// each action in the recorded video for a moment before the action (REPLAY_ACTION_PAUSE ms, 0 = no outline).
// Electron apps (_electron.launch) get the same, plus their video and trace: record_electron.cjs.
// Never breaks a test: when something cannot be hooked it only warns.
const Module = require('node:module');
const path = require('node:path');

const script = path.join(__dirname, 'mask_secrets.js');
const done = Symbol.for('replay.mask');
const warn = (e) => console.error(`Replay: kolom rahasia tidak bisa ditutup di video (${String(e?.message || e).split('\n')[0]}).`);

function wrap(proto, name, after, failed = warn) {
  const original = proto?.[name];
  if (typeof original !== 'function' || original[done]) return;
  proto[name] = async function (...args) {
    const result = await original.apply(this, args);
    try { await after(result); } catch (e) { failed(e); }
    return result;
  };
  proto[name][done] = true;
}
const maskContext = async (context) => { if (process.env.REPLAY_MASK !== '0') await context.addInitScript({ path: script }); };

// The outline is Playwright's own (screencast.showActions, style.highlight since 1.64): drawn into the video, then the
// action follows. Two things are corrected first, else it misses the target: for fill/type/select/upload Playwright passes
// a box relative to the target's iframe, and it does not scroll to a target outside the screen. The action title stays
// hidden: it would show the typed value. Older or remote Playwright: no wait, the player draws the outline as before.
const pause = Number(process.env.REPLAY_ACTION_PAUSE ?? 400);
const STYLE = 'outline: 3px solid #6d3be8; outline-offset: 1px; border-radius: 5px; box-shadow: 0 0 0 8px rgba(109, 59, 232, .22); animation: none';

function outlineActions(context, page, filmed = false) {
  const impl = context._connection?.toImpl?.(page), screencast = impl?.screencast;
  const video = impl?.browserContext?._options?.recordVideo || filmed;
  if (!(pause > 0) || !video || video.showActions || !screencast?.showActions) return;
  const proto = Object.getPrototypeOf(screencast), original = proto.onBeforeInputAction;
  if (!original[done]) {
    if (original.length !== 4 || !/style/.test(String(original))) return;
    proto.onBeforeInputAction = async function (progress, target, point, box) {
      if (!this[done] || target.attribution.page !== this.page) return original.call(this, progress, target, point, box);
      if (!point && typeof target.boundingBox === 'function') {
        await target._scrollRectIntoViewIfNeeded?.(progress).catch(() => {});
        box = (await target.boundingBox(progress).catch(() => null)) || undefined;
      }
      await original.call(this, progress, target, point, box);
      // read by trace_capture.py: where the outline was, and that the action happens now. In the trace only, not in errors.
      try { target.instrumentation.onCallLog(target, progress.metadata, 'api', `replay outline ${pause} ${JSON.stringify(box || null)}`); } catch {}
    };
    proto.onBeforeInputAction[done] = true;
  }
  screencast[done] = true;
  screencast.showActions({ duration: pause, cursor: 'none', style: { title: 'display: none', highlight: STYLE } });
}
function setUp(context) {
  const outline = (page) => { try { outlineActions(context, page); } catch (e) { console.error(`Replay: outline tidak bisa digambar di video (${String(e?.message || e).split('\n')[0]}).`); } };
  context.pages().forEach(outline);
  context.on('page', outline);
  return maskContext(context);
}
const recordElectron = require('./record_electron.cjs')({ masks: process.env.REPLAY_MASK !== '0', maskScript: script, outline: (context, page) => outlineActions(context, page, true) });
const hookBrowser = (browser) => wrap(Object.getPrototypeOf(browser), 'newContext', setUp);

function hookPlaywright(lib) {
  for (const type of ['chromium', 'firefox', 'webkit']) {
    const proto = lib[type] && Object.getPrototypeOf(lib[type]);
    for (const name of ['launch', 'connect', 'connectOverCDP']) wrap(proto, name, hookBrowser);
    wrap(proto, 'launchPersistentContext', setUp);
  }
  const electron = lib._electron && Object.getPrototypeOf(lib._electron);
  if (electron) wrap(electron, 'launch', (app) => recordElectron(app, lib), (e) => console.error(`Replay: aplikasi Electron tidak bisa direkam (${String(e?.message || e).split('\n')[0]}).`));
}

if (process.env.REPLAY_RECORD) {
  const load = Module._load;
  Module._load = function (request, ...rest) {
    const lib = load.call(this, request, ...rest);
    if (/playwright/.test(request)) {
      try { if (typeof lib?.chromium?.launch === 'function') hookPlaywright(lib); } catch (e) { warn(e); }
    }
    return lib;
  };
}
