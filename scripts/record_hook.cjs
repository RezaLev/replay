// Replay: customizes Playwright from the outside, so recordings need no change in the project.
// run_playwright_replay.mjs preloads it (NODE_OPTIONS=--require). In every browser context, including the ones a test
// opens itself, it (1) hides secret fields (mask_secrets.js; REPLAY_MASK=0 turns it off) and (2) waits a moment before
// each action of a recorded video, so the highlight of the element can be seen (REPLAY_ACTION_PAUSE ms, 0 = no wait).
// Never breaks a test: when something cannot be hooked it only warns.
const Module = require('node:module');
const path = require('node:path');

const script = path.join(__dirname, 'mask_secrets.js');
const done = Symbol.for('replay.mask');
const warn = (e) => console.error(`Replay: kolom rahasia tidak bisa ditutup di video (${String(e?.message || e).split('\n')[0]}).`);

function wrap(proto, name, after, before) {
  const original = proto?.[name];
  if (typeof original !== 'function' || original[done]) return;
  proto[name] = async function (...args) {
    if (before) args = before(args);
    const result = await original.apply(this, args);
    try { await after(result); } catch (e) { warn(e); }
    return result;
  };
  proto[name][done] = true;
}
const maskContext = async (context) => { if (process.env.REPLAY_MASK !== '0') await context.addInitScript({ path: script }); };

// Playwright's own action annotations wait `duration` before the action. Only the wait is used: the player draws the
// outline (Sorotan), so it can be switched off and does not look like part of the app. Versions without it ignore this.
const pause = Number(process.env.REPLAY_ACTION_PAUSE ?? 400);
const slowDown = (index) => (args) => {
  const options = args[index];
  if (!(pause > 0) || !options?.recordVideo || options.recordVideo.showActions) return args;
  const showActions = { duration: pause, cursor: 'none', style: { title: 'display: none' } };
  return Object.assign([...args], { [index]: { ...options, recordVideo: { ...options.recordVideo, showActions } } });
};
const hookBrowser = (browser) => wrap(Object.getPrototypeOf(browser), 'newContext', maskContext, slowDown(0));

function hookPlaywright(lib) {
  for (const type of ['chromium', 'firefox', 'webkit']) {
    const proto = lib[type] && Object.getPrototypeOf(lib[type]);
    for (const name of ['launch', 'connect', 'connectOverCDP']) wrap(proto, name, hookBrowser);
    wrap(proto, 'launchPersistentContext', maskContext, slowDown(1));
  }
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
