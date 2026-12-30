// Records mobile (Android) and native macOS tests: a small HTTP proxy between the test (any language / client) and the Appium server. Every command
// is forwarded unchanged; around the ones a person would do (tap, type, swipe, back) it also asks Appium for the element's
// position, its texts and a screenshot, and it records the screen. The result is one folder per test with raw.json,
// video.mp4 and NNN.png, which collect_mobile.py turns into a Replay recording. Used by run_appium_replay.mjs.
//
// Commands the proxy answers itself (send them with execute/executeScript; only while recording, see REPLAY_RECORD):
//   replay: start  { title, file? }      a test begins (without it, the whole session is one recording)
//   replay: step   { title }             a stage of the test (Timeline step, section in the Panduan)
//   replay: expect { text }              something the test checks (Ekspektasi in the Skema)
//   replay: end    { status, error? }    passed | failed | skipped
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const ELEMENT = 'element-6066-11e4-a52e-4f735466cecf';
// Same pattern as SECRET_EL in localize.py (a test compares them).
export const SECRET = /pass(?:word|wd|code|phrase)?(?![a-z])|\bpwd|sandi|confirm|konfirmasi|\botp\b|one[\s_-]?time|\bpin\b|\bcvc\b|\bcvv\b|secret|rahasia|token|api[\s_-]?key|credential|kredensial|\bcard[\s_-]?(?:number|num\b|no\b|exp)|(?:nomor|no\.?)\s*kartu|\bcc[\s_-]?(?:number|num\b|exp|csc)/i;
const MAX_ACTIONS = 300; // pictures the server accepts per recording

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const unxml = (s) => s.replace(/&#(x?)([0-9a-f]+);/gi, (_, x, n) => String.fromCodePoint(parseInt(n, x ? 16 : 10)))
  .replace(/&(lt|gt|quot|apos|amp);/g, (_, n) => ({ lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' })[n]);

/** Texts on the screen with their boxes, from the page source (Android bounds="[x,y][x,y]", iOS x/y/width/height). */
export function screenTexts(xml) {
  const out = [];
  for (const m of String(xml || '').matchAll(/<([\w.]+)\s([^>]*)>/g)) {
    const a = Object.fromEntries([...m[2].matchAll(/([\w-]+)="([^"]*)"/g)].map((x) => [x[1], unxml(x[2])]));
    const b = /^\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]$/.exec(a.bounds || '')?.slice(1).map(Number);
    const box = b ? { x: b[0], y: b[1], w: b[2] - b[0], h: b[3] - b[1] } : a.width ? { x: +a.x, y: +a.y, w: +a.width, h: +a.height } : null;
    const text = /TextView|StaticText/.test(a.class || m[1]) && (a.text || a.label || a.name || a.value || a.title);
    if (text && box) out.push({ text, box });
  }
  return out;
}

/** The label of a form field that has no name of its own: the text right above it (closer than a page heading would be). */
export function labelAbove(texts, box) {
  let best = null;
  for (const t of texts) {
    const gap = box.y - (t.box.y + t.box.h);
    if (gap < -2 || gap > box.h * 0.4 || t.box.x > box.x + box.w / 3 || t.box.x + t.box.w < box.x) continue;
    if (!best || gap < best.gap) best = { gap, text: t.text };
  }
  return best?.text ?? null;
}

/** The label of a field on a desktop form: the text left of it, on the same line. */
export function labelBefore(texts, box) {
  const middle = (b) => b.y + b.h / 2;
  return texts.filter((t) => t.box.x + t.box.w <= box.x + 2 && Math.abs(middle(t.box) - middle(box)) < box.h / 2)
    .sort((a, b) => b.box.x + b.box.w - a.box.x - a.box.w)[0]?.text ?? null;
}

// ---------- macOS (Appium Mac2 driver) ----------
// Its video and its /screenshot always show the whole main display, so both are cut to the app's window: the video by
// ffmpeg while it records, a picture before it is written. Neither can leave out something lying on top of the window.
// Written from the driver's documentation and source (5.7.1), not yet tried on a real app.

/** XCUIElement.ElementType numbers (the driver's `elementType`) of what people act on. */
const MAC_TYPES = { 4: 'Window', 9: 'Button', 10: 'RadioButton', 12: 'CheckBox', 14: 'PopUpButton', 15: 'ComboBox', 16: 'MenuButton', 17: 'ToolbarButton', 33: 'Slider', 40: 'Switch', 41: 'Toggle', 42: 'Link', 43: 'Image', 45: 'SearchField', 48: 'StaticText', 49: 'TextField', 50: 'SecureTextField', 51: 'DatePicker', 52: 'TextView', 54: 'MenuItem', 56: 'MenuBarItem' };
const MAC_FOREGROUND = 4; // XCUIApplication.State.runningForeground
const MAC_KEYS = [[1 << 20, 'Cmd'], [1 << 18, 'Ctrl'], [1 << 19, 'Option'], [1 << 17, 'Shift']];

/** ffmpeg crop of `win` out of a picture of `display` (both in points; the picture may have more pixels). */
export function cropFilter(win, display) {
  const part = (size, v, of) => `${size}*${(v / of).toFixed(6)}`;
  const even = (e) => `trunc(${e}/2)*2`;
  return `crop=${even(part('iw', win.w, display.w))}:${even(part('ih', win.h, display.h))}:${part('iw', win.x - display.x, display.w)}:${part('ih', win.y - display.y, display.h)}`;
}

/** Index of the main display among ffmpeg's avfoundation devices, from `ffmpeg -f avfoundation -list_devices true -i ""`. */
export const screenDevice = (listing) => /\[(\d+)\] Capture screen 0\b/.exec(String(listing || ''))?.[1] ?? null;

/** `macos: keys`: typed characters are a "fill" (they may be a secret), anything else is a key press. */
export function readKeys(keys) {
  const list = [].concat(keys ?? []).map((k) => (typeof k === 'string' ? { key: k } : k || {}));
  const typed = list.filter((k) => [...String(k.key ?? '')].length === 1 && !(k.modifierFlags & ~(1 << 17)));
  if (typed.length && (typed.length > 1 || typed.length === list.length)) return { kind: 'fill', value: typed.map((k) => k.key).join('') };
  const name = (k) => [...MAC_KEYS.filter(([flag]) => k.modifierFlags & flag).map(([, n]) => n), String(k.key ?? '').replace(/^XCUIKeyboardKey/, '')].join('+');
  return { kind: 'key', value: list.map(name).join(' ') };
}

/** The part of a PNG that `filter` keeps, or null. Goes through memory: the whole screen is never written to disk. */
export const cropPng = (png, filter) => {
  const r = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-i', 'pipe:0', '-vf', filter, '-frames:v', '1', '-c:v', 'png', '-f', 'image2pipe', 'pipe:1'], { input: png, maxBuffer: 256 * 1024 * 1024 });
  return r.status === 0 && r.stdout.length ? r.stdout : null;
};

/**
 * Where to cover a secret field between two looks at it (null = not on the screen). When it moved, animations and scrolling
 * may show it anywhere in between: the whole band is covered, and the whole screen when it was scrolled out of or into view.
 */
export function coverBetween(a, b, scrolled) {
  const one = a || b;
  if (!one) return null;
  if (a && b && Math.abs(a.y - b.y) <= 2 && Math.abs(a.h - b.h) <= 2) {
    const x = Math.min(a.x, b.x);
    return { x, y: Math.min(a.y, b.y), w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.h, b.h) + 2 };
  }
  if (scrolled && !(a && b)) return { x: 0, y: 0, w: 1e5, h: 1e5 };
  const y = Math.min(one.y, (b || one).y);
  return { x: 0, y, w: 1e5, h: Math.max(one.y + one.h, b ? b.y + b.h : 0) - y };
}

const pngSize = (b) => (b.length > 24 && b.readUInt32BE(0) === 0x89504e47 ? { w: b.readUInt32BE(16), h: b.readUInt32BE(20) } : null);

/** W3C touch actions -> { kind, from, to }, or null when it is not one finger doing something a person would describe. */
export function readGesture(actions) {
  const fingers = (actions || []).filter((a) => a.type === 'pointer');
  if (fingers.length !== 1) return null;
  let at = { x: 0, y: 0 }, from = null, to = null, held = 0;
  for (const a of fingers[0].actions || []) {
    if (a.type === 'pointerMove') {
      if (typeof a.origin === 'object' && a.origin) return null; // relative to an element: position unknown here
      at = a.origin === 'pointer' ? { x: at.x + a.x, y: at.y + a.y } : { x: a.x, y: a.y };
      if (from) to = at;
    } else if (a.type === 'pointerDown') from ??= at;
    else if (a.type === 'pause' && from && !to) held += a.duration || 0;
    else if (a.type === 'pointerUp') break;
  }
  if (!from) return null;
  if (to && Math.hypot(to.x - from.x, to.y - from.y) > 24) return { kind: 'swipe', from, to };
  return { kind: held >= 500 ? 'longpress' : 'click', from, to: null };
}

/**
 * @param {{ target: string, outDir: string, udid?: string, pause?: number, mask?: boolean,
 *           deviceClock?: () => Promise<number | null>, log?: (s: string) => void, screen?: string | null,
 *           crop?: (png: Buffer, filter: string) => Buffer | null }} o
 *   deviceClock: ms the device's clock is ahead of this computer's (null = unknown)
 *   screen: ffmpeg's device number of the main display. Set only after the user agreed to record this computer's screen;
 *   without it a macOS session is passed on but not recorded
 */
export async function startProxy({ target, outDir, udid, pause = 400, mask = true, deviceClock = async () => null, log = (s) => console.error(s), screen = null, crop = cropPng }) {
  const sessions = new Map();
  let recCount = 0;

  async function appium(method, url, body) {
    const res = await fetch(target + url, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, text: await res.text() };
  }
  /** Value of an extra command of our own; null when it fails (recording must never break a test). */
  async function ask(s, method, url, body) {
    try {
      const r = await appium(method, `/session/${s.id}${url}`, body);
      return r.status < 400 ? JSON.parse(r.text).value : null;
    } catch { return null; }
  }
  const boxOf = (r) => (r && r.width > 0 && r.height > 0 ? { x: r.x, y: r.y, w: r.width, h: r.height } : null);

  const macos = (s, name, arg = {}) => ask(s, 'POST', '/execute/sync', { script: `macos: ${name}`, args: [arg] });

  /** The app's window on the main display { x, y, w, h }, clipped to it, and all its open windows there. Null: no window,
   *  or the app is not (known to be) in front, so that what is there may be another app's. */
  async function macWindow(s) {
    if (!s.app || (await macos(s, 'queryAppState', s.app)) !== MAC_FOREGROUND) return null;
    s.display ??= boxOf(Object.values((await macos(s, 'listDisplays')) || {}).find((d) => d.isMain)?.rect);
    const d = s.display;
    if (!d) return null;
    const visible = ({ rect: r }) => {
      const x = Math.max(r.x, d.x), y = Math.max(r.y, d.y);
      return { x, y, w: Math.min(r.x + r.width, d.x + d.w) - x, h: Math.min(r.y + r.height, d.y + d.h) - y };
    };
    const list = ((await macos(s, 'listWindows')) || []).filter((w) => !w.isMinimized && boxOf(w.rect));
    const main = list.find((w) => w.isMain) || list.find((w) => w.isFocused) || list[0], win = main && visible(main);
    return win && win.w >= 2 && win.h >= 2 ? { ...win, all: list.map(visible) } : null;
  }
  const samePlace = (a, b) => ['x', 'y', 'w', 'h'].every((k) => Math.abs(a[k] - b[k]) <= 2);

  /** Looks where the window is now. The video keeps showing the place it was at the start: since the last look, everything
   *  is covered when the window was not there or not in front, because something else may have been. */
  async function lookAtWindow(s, rec) {
    if (!s.mac) return;
    s.win = await macWindow(s);
    const now = Date.now(), at = rec.win;
    if (!at) return;
    const ok = !!s.win?.all.some((w) => samePlace(w, at));
    if (!ok || !rec.winOk) rec.raw.masks.push({ from: rec.winAt, to: now, box: { x: 0, y: 0, w: 1e5, h: 1e5 } });
    Object.assign(rec, { winOk: ok, winAt: now });
  }
  /** Screen position -> position in the picture of a window (macOS measures from the corner of the main display). */
  const inWindow = (win, p) => (p && win ? { ...p, x: p.x - win.x, y: p.y - win.y } : p);

  async function begin(s, { title, file, explicit }) {
    if (s.rec) await finish(s, {});
    const dir = path.join(outDir, String(++recCount).padStart(3, '0'));
    mkdirSync(dir, { recursive: true });
    s.explicit ||= explicit;
    s.tracked = new Map();
    const clock = await deviceClock().catch(() => null);
    let win = null;
    if (s.mac) {
      for (let i = 0; i < 20 && !win; i++) { if (i) await sleep(250); win = await macWindow(s); }
      if (!win) log('Replay: jendela aplikasi tidak ditemukan di depan pada layar utama; rekaman ini tanpa video.');
    }
    const asked = Date.now();
    const options = s.mac ? { deviceId: screen, timeLimit: 1800, fps: 15, forceRestart: true, videoFilter: win && cropFilter(win, s.display) } : s.ios ? { timeLimit: '1800', videoType: 'h264', videoQuality: 'medium' } : { timeLimit: '1800', bitRate: '6000000' };
    const video = !(s.mac && !win) && await appium('POST', `/session/${s.id}/appium/start_recording_screen`, { options }).then((r) => r.status < 400, () => false);
    if (!video && !(s.mac && !win)) log('Replay: layar tidak bisa direkam; rekaman ini tanpa video.');
    const now = Date.now();
    s.rec = { dir, n: 0, win, winOk: true, winAt: asked, raw: { ...(s.mac ? { platform: 'mac', recAsked: asked, viewport: win && { w: win.w, h: win.h } } : {}), title: title || null, file: file || null, startedAt: now, recStart: video ? now : null, clockOffset: clock, device: s.device, actions: [], steps: [], expects: [], masks: [], logs: [] } };
  }

  async function finish(s, { status, error }) {
    const rec = s.rec;
    if (!rec) return;
    s.rec = null;
    const raw = rec.raw;
    await trackSecrets(s, rec);
    Object.assign(raw, { status: status || null, error: error || null, endedAt: Date.now() });
    if (status === 'failed' && s.miss) { // the test failed looking for something: show the screen it was looking at
      const a = { kind: 'find', t: s.miss.t, locator: s.miss.locator, failed: true, step: raw.steps.length };
      await picture(s, rec, a);
      raw.actions.push(a);
    }
    if (raw.recStart) {
      if (s.mac) raw.recStop = Date.now();
      const b64 = await ask(s, 'POST', '/appium/stop_recording_screen', {});
      if (b64) writeFileSync(path.join(rec.dir, 'video.mp4'), Buffer.from(b64, 'base64'));
      else log('Replay: video layar tidak bisa diambil dari perangkat.');
    }
    if (!s.ios && !s.mac) raw.logs = appLogs(await ask(s, 'POST', '/se/log', { type: 'logcat' }), raw.startedAt);
    writeFileSync(path.join(rec.dir, 'raw.json'), JSON.stringify(raw));
  }

  /** Where the filled-in secret fields are now; the time since the last look is covered (see coverBetween). */
  async function trackSecrets(s, rec) {
    const boxes = [];
    await lookAtWindow(s, rec);
    for (const [id, last] of s.tracked) {
      const box = boxOf(await ask(s, 'GET', `/element/${id}/rect`));
      const t = Date.now();
      const cover = coverBetween(last.box, box, s.scrolled);
      if (cover) rec.raw.masks.push({ from: last.t, to: t, box: inWindow(rec.win, cover) });
      s.tracked.set(id, { box, t });
      if (box) boxes.push(box);
    }
    s.scrolled = false;
    return boxes;
  }

  async function picture(s, rec, a, extra = []) {
    a.masks = [...(await trackSecrets(s, rec)).map((b) => inWindow(s.win, b)), ...extra];
    if (s.mac && !s.win) return; // the picture could show another app
    const b64 = await ask(s, 'GET', '/screenshot');
    if (!b64) return;
    let png = Buffer.from(b64, 'base64');
    if (s.mac) png = crop(png, cropFilter(s.win, s.display));
    const size = png && pngSize(png);
    if (!size) return;
    // Android measures in screen pixels; iOS in points, so the picture is scale times larger
    const scale = s.ios && s.rect?.width ? size.w / (size.w > size.h === s.rect.width > s.rect.height ? s.rect.width : s.rect.height) : 1;
    a.viewport = s.mac ? { w: s.win.w, h: s.win.h } : { w: Math.round(size.w / scale), h: Math.round(size.h / scale) };
    a.image = `${String(++rec.n).padStart(3, '0')}.png`;
    writeFileSync(path.join(rec.dir, a.image), png);
  }

  /** What the element is and says. Android and iOS name these attributes differently. */
  async function describe(s, id, typing) {
    const get = async (name) => { const v = await ask(s, 'GET', `/element/${id}/attribute/${name}`); return v === 'null' ? null : v; }; // UiAutomator2 says "null"
    const box = boxOf(await ask(s, 'GET', `/element/${id}/rect`));
    const seen = Date.now();
    const el = s.mac
      ? { cls: `XCUIElementType${MAC_TYPES[await get('elementType')] || 'Other'}`, desc: (await get('label')) || (await get('title')), text: await get('value'), hint: typing ? await get('placeholderValue') : null, id: await get('identifier') }
      : s.ios
      ? { cls: await get('type'), desc: await get('label'), text: await get('value'), hint: typing ? await get('placeholderValue') : null, id: await get('name') }
      : { cls: await get('class'), desc: await get('content-desc'), text: await get('text'), hint: await get('hint'), id: await get('resource-id') };
    el.password = s.ios || s.mac ? /SecureTextField/.test(el.cls || '') : (await get('password')) === 'true';
    if (typing && box && !el.desc) {
      const texts = screenTexts(await ask(s, 'GET', '/source'));
      el.above = (s.mac && labelBefore(texts, box)) || labelAbove(texts, box);
    }
    return { el, box, seen };
  }
  const isSecret = (el, locator) => el.password || [el.desc, el.hint, el.id, el.above, locator?.value].some((x) => x && SECRET.test(x));

  const macApp = (bundleId, file) => (bundleId ? { bundleId } : file ? { path: file } : null);
  function macAction(name, arg) {
    const element = arg.elementId, from = !element && arg.x !== undefined && arg.y !== undefined ? { x: +arg.x, y: +arg.y } : null;
    const kind = { click: 'click', doubleClick: 'dblclick', rightClick: 'rightclick', press: 'longpress', hover: 'hover' }[name];
    if (kind) return { kind, element, from };
    if (/^(clickAndDrag|pressAndDrag)(AndHold)?$/.test(name)) return { kind: 'drag', element: arg.sourceElementId, from: arg.startX !== undefined ? { x: +arg.startX, y: +arg.startY } : null };
    if (name === 'swipe') return { kind: 'swipe', direction: arg.direction };
    if (name === 'scroll') return { kind: 'scroll' };
    if (name === 'keys') { const k = readKeys(arg.keys); return k.kind === 'fill' ? { ...k, element: element || 'active' } : k; }
    if (name === 'launchApp' || name === 'activateApp') return { kind: 'open', value: arg.bundleId ?? path.basename(arg.path ?? ''), app: macApp(arg.bundleId, arg.path) };
    if (name === 'deepLink') return { kind: 'link', value: arg.url ?? '' };
    return null;
  }

  /** The action a command stands for, or null when it is not something a person does. */
  function actionOf(s, method, route, body) {
    let m;
    if (method !== 'POST') return null;
    if ((m = /^\/element\/([^/]+)\/(click|value|clear)$/.exec(route))) {
      const text = m[2] === 'value' ? body?.text ?? [].concat(body?.value ?? []).join('') : undefined;
      return { kind: { click: 'click', value: 'fill', clear: 'clear' }[m[2]], element: m[1], value: text };
    }
    if (route === '/back') return { kind: 'back' };
    if (route === '/actions') return readGesture(body?.actions);
    if (/^\/appium\/device\/(press|long_press)_keycode$/.test(route)) return { kind: 'key', value: String(body?.keycode ?? '') };
    if (route !== '/execute/sync' && route !== '/execute') return null;
    const name = String(body?.script || '').replace(s.mac ? /^macos:\s*/ : /^mobile:\s*/, ''), arg = [].concat(body?.args ?? [])[0] || {};
    if (name === String(body?.script || '')) return null;
    if (s.mac) return macAction(name, arg);
    const element = arg.elementId?.[ELEMENT] ?? arg.elementId ?? arg.element?.[ELEMENT] ?? arg.element;
    const from = arg.x !== undefined && arg.y !== undefined ? { x: +arg.x, y: +arg.y } : null;
    const kind = { clickGesture: 'click', tap: 'click', doubleClickGesture: 'dblclick', doubleTap: 'dblclick', longClickGesture: 'longpress', touchAndHold: 'longpress' }[name];
    if (kind) return { kind, element, from };
    if (/^(swipe|scroll|fling|flick)(Gesture)?$/.test(name)) {
      // "scroll down" moves the finger up
      const flip = { up: 'down', down: 'up', left: 'right', right: 'left' }, d = arg.direction;
      return { kind: 'swipe', direction: /^(swipe|flick)/.test(name) ? d : flip[d] ?? d };
    }
    if (name === 'pressKey') return { kind: 'key', value: String(arg.keycode ?? '') };
    if (name === 'type') return { kind: 'fill', element: 'active', value: String(arg.text ?? '') };
    if (name === 'activateApp' || name === 'launchApp') return { kind: 'open', value: arg.appId ?? arg.bundleId ?? '' };
    if (name === 'deepLink') return { kind: 'link', value: arg.url ?? '' };
    return null;
  }

  async function record(s, action, forward) {
    const rec = s.rec, raw = rec.raw;
    if (raw.actions.length >= MAX_ACTIONS) return forward();
    const a = { ...action, step: raw.steps.length };
    if (s.mac) {
      await lookAtWindow(s, rec);
      if (s.win) a.viewport = { w: s.win.w, h: s.win.h };
    }
    if (a.element === 'active') a.element = (await ask(s, 'GET', '/element/active'))?.[ELEMENT];
    if (a.element) {
      a.locator = s.elements.get(a.element) || null;
      Object.assign(a, await describe(s, a.element, a.kind === 'fill'));
      if (a.kind === 'fill') a.secret = isSecret(a.el, a.locator);
    }
    // typed "somewhere" on a Mac, into a field that cannot be found: it may be anything, so its value is not kept
    if (s.mac && a.kind === 'fill' && !a.el) a.secret = true;
    const onScreen = a.box; // the test's own coordinates; the pictures have the window's
    for (const k of ['box', 'from', 'to']) if (a[k]) a[k] = inWindow(s.win, a[k]);
    if (s.mac && rec.win && !(s.win && samePlace(s.win, rec.win))) a.inVideo = false; // in another window than the video's
    const hide = a.secret && mask && a.box ? [a.box] : [];
    await picture(s, rec, a, hide);
    if (a.box && a.kind !== 'clear') await sleep(Math.max(0, pause - (Date.now() - a.seen))); // the outline is drawn into the video for this long
    a.t = Date.now();
    if (a.secret && mask && a.element) s.tracked.set(a.element, { box: onScreen, t: a.seen });
    delete a.element;
    delete a.app;
    raw.actions.push(a);
    const res = await forward();
    if (res.status >= 400) { a.failed = true; try { a.error = JSON.parse(res.text).value.message; } catch { /* not W3C */ } }
    if (s.mac && a.kind === 'open' && !a.failed) s.app = action.app; // the driver now works with this app
    s.miss = null;
    s.scrolled ||= a.kind === 'swipe' || (s.mac && /^(scroll|drag)$/.test(a.kind));
    return res;
  }

  async function replayCommand(s, name, arg) {
    if (s.silent) return { status: 200, text: '{"value":null}' };
    if (name === 'start') await begin(s, { title: arg.title, file: arg.file, explicit: true });
    else if (name === 'step' && s.rec) s.rec.raw.steps.push({ t: Date.now(), title: String(arg.title || 'Langkah') });
    else if (name === 'expect' && s.rec) s.rec.raw.expects.push({ t: Date.now(), text: String(arg.text || '') });
    else if (name === 'end') await finish(s, { status: arg.status, error: arg.error });
    return { status: 200, text: '{"value":null}' };
  }

  async function handle(method, url, body) {
    const m = /^\/session\/([^/?]+)(\/[^?]*)?/.exec(url);
    if (!m) {
      if (method === 'POST' && url === '/session') {
        const caps = body?.capabilities?.alwaysMatch ?? (body?.capabilities ? (body.capabilities.alwaysMatch = {}) : null);
        if (caps && udid && !caps['appium:udid']) caps['appium:udid'] = udid;
        const res = await appium(method, url, body);
        if (res.status < 400) {
          const { sessionId: id, capabilities: c = {} } = JSON.parse(res.text).value;
          const ios = /ios/i.test(c.platformName || '');
          const mac = /^mac$/i.test(c.platformName || '');
          if (mac && screen === null) log('Replay: tes aplikasi macOS tidak direkam. Jalankan dengan --mac (lihat --help).');
          const cap = (name) => c[name] ?? c[`appium:${name}`] ?? caps?.[`appium:${name}`];
          const s = { id, ios, mac, app: mac ? macApp(cap('bundleId'), cap('appPath')) : null, silent: mac && screen === null, elements: new Map(), tracked: new Map(), rec: null, miss: null, explicit: false,
            device: { platform: c.platformName || null, version: c.platformVersion || null, model: c.deviceModel || c.deviceName || null, app: c.appPackage || c.bundleId || null } };
          if (!mac) s.rect = await ask(s, 'GET', '/window/rect');
          sessions.set(id, s);
        }
        return res;
      }
      return appium(method, url, body);
    }
    const s = sessions.get(m[1]), route = m[2] || '';
    const forward = () => appium(method, url, body);
    if (!s || (s.silent && !/^replay:/.test(body?.script || ''))) return forward();
    if (method === 'DELETE' && !route) {
      await finish(s, {});
      sessions.delete(s.id);
      return forward();
    }
    const own = /^replay:\s*(start|step|expect|end)$/.exec(body?.script || '');
    if (own && /^\/execute(\/sync)?$/.test(route)) return replayCommand(s, own[1], [].concat(body.args ?? [])[0] || {});
    const action = actionOf(s, method, route, body);
    const find = method === 'POST' && /\/elements?$/.test(route) && body?.using;
    if (!s.rec && !s.explicit && (action || find)) await begin(s, {});
    if (action && s.rec) return record(s, action, forward);
    const res = await forward();
    if (find) {
      const locator = { using: body.using, value: String(body.value) };
      let value = null;
      try { value = JSON.parse(res.text).value; } catch { /* not W3C */ }
      const ids = [].concat(res.status < 400 ? value ?? [] : []).map((e) => e?.[ELEMENT]).filter(Boolean);
      for (const id of ids) s.elements.set(id, locator);
      s.scrolled ||= /UiScrollable/.test(locator.value);
      s.miss = ids.length ? null : { t: Date.now(), locator };
    }
    return res;
  }

  const server = http.createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const text = Buffer.concat(chunks).toString('utf8');
      const r = await handle(req.method, req.url, text ? JSON.parse(text) : undefined);
      if (res.destroyed && req.method === 'POST' && req.url === '/session' && r.status < 400) {
        // the client stopped waiting and will ask again: nobody will use or close this session
        const { sessionId } = JSON.parse(r.text).value;
        sessions.delete(sessionId);
        await appium('DELETE', `/session/${sessionId}`);
        return;
      }
      res.writeHead(r.status, { 'content-type': 'application/json; charset=utf-8' });
      res.end(r.text);
    } catch (e) {
      res.writeHead(500, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ value: { error: 'unknown error', message: `Replay proxy: ${e?.message || e}`, stacktrace: '' } }));
    }
  });
  server.requestTimeout = 0;
  await new Promise((ok, bad) => { server.once('error', bad); server.listen(0, '127.0.0.1', ok); });
  return {
    port: server.address().port,
    /** Saves recordings whose test ended without closing its session, then stops. */
    async close() {
      for (const s of sessions.values()) {
        await finish(s, {}).catch(() => {});
        await appium('DELETE', `/session/${s.id}`).catch(() => {});
      }
      server.closeAllConnections();
      await new Promise((ok) => server.close(ok));
    },
  };
}

/** The app's own errors and console output from logcat: crashes, and console.* of React Native. */
export function appLogs(entries, since) {
  const out = [];
  for (const e of Array.isArray(entries) ? entries : []) {
    if (!(e.timestamp >= since)) continue;
    const m = /\s([VDIWEF])\s+(ReactNativeJS|AndroidRuntime)\s*:\s?(.*)$/s.exec(e.message || '');
    if (!m || (m[2] === 'AndroidRuntime' && !/[EF]/.test(m[1]))) continue;
    out.push({ t: e.timestamp, level: { E: 'error', F: 'error', W: 'warning' }[m[1]] || 'log', message: m[3].slice(0, 2000) });
    if (out.length >= 500) break;
  }
  return out;
}

// What Appium (UiAutomator2) puts on an Android device, once per device; the server's test package goes first.
const HELPERS = ['io.appium.uiautomator2.server.test', 'io.appium.uiautomator2.server', 'io.appium.settings'];
const HELPER_FILE = '/data/local/tmp/mock_apps.json';

/**
 * Remembers which Appium helpers a device already has. The returned function removes the ones that came after that and
 * reports them. A list that cannot be read never counts as "nothing there": then nothing is removed.
 * @param {(...args: string[]) => { status: number | null, stdout?: string }} adb adb for this one device
 */
export function trackHelpers(adb) {
  const present = () => {
    const r = adb('shell', 'pm', 'list', 'packages');
    const all = (r.stdout || '').split(/\r?\n/).filter((l) => l.startsWith('package:')).map((l) => l.slice(8).trim());
    return r.status === 0 && all.length ? HELPERS.filter((p) => all.includes(p)) : null;
  };
  const hasFile = () => adb('shell', 'ls', HELPER_FILE).status === 0;
  const before = present(), fileBefore = hasFile();
  return () => {
    const now = before && present();
    if (!now) return { removed: [], left: [], unknown: true };
    const added = now.filter((p) => !before.includes(p));
    for (const p of added) adb('uninstall', p);
    if (added.includes('io.appium.settings') && !fileBefore) adb('shell', 'rm', '-f', HELPER_FILE);
    const after = added.length ? present() : [];
    const left = after ? added.filter((p) => after.includes(p)) : added;
    return { removed: added.filter((p) => !left.includes(p)), left, unknown: false };
  };
}
