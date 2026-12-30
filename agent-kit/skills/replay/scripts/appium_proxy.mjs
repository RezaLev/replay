// Records mobile (Android), native macOS and native Windows tests: a small HTTP proxy between the test (any language / client) and the Appium server. Every command
// is forwarded unchanged; around the ones a person would do (tap, type, swipe, back) it also asks Appium for the element's
// position, its texts and a screenshot, and it records the screen. The result is one folder per test with raw.json,
// video.mp4 and NNN.png, which collect_mobile.py turns into a Replay recording. Used by run_appium_replay.mjs.
//
// Commands the proxy answers itself (send them with execute/executeScript; only while recording, see REPLAY_RECORD):
//   replay: start  { title, file? }      a test begins (without it, the whole session is one recording)
//   replay: step   { title }             a stage of the test (Timeline step, section in the Panduan)
//   replay: expect { text }              something the test checks (Ekspektasi in the Skema)
//   replay: end    { status, error? }    passed | failed | skipped
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const ELEMENT = 'element-6066-11e4-a52e-4f735466cecf';
// Same pattern as SECRET_EL in localize.py (a test compares them).
export const SECRET = /pass(?:word|wd|code|phrase)?(?![a-z])|\bpwd|sandi|confirm|konfirmasi|\botp\b|one[\s_-]?time|\bpin\b|\bcvc\b|\bcvv\b|secret|rahasia|token|api[\s_-]?key|credential|kredensial|\bcard[\s_-]?(?:number|num\b|no\b|exp)|(?:nomor|no\.?)\s*kartu|\bcc[\s_-]?(?:number|num\b|exp|csc)/i;
const MAX_ACTIONS = 300; // pictures the server accepts per recording

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const unxml = (s) => s.replace(/&#(x?)([0-9a-f]+);/gi, (_, x, n) => String.fromCodePoint(parseInt(n, x ? 16 : 10)))
  .replace(/&(lt|gt|quot|apos|amp);/g, (_, n) => ({ lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' })[n]);

/** Texts on the screen with their boxes, from the page source (Android bounds="[x,y][x,y]", iOS and Windows x/y/width/height). */
export function screenTexts(xml) {
  const out = [];
  for (const m of String(xml || '').matchAll(/<([\w.]+)\s([^>]*)>/g)) {
    const a = Object.fromEntries([...m[2].matchAll(/([\w-]+)="([^"]*)"/g)].map((x) => [x[1], unxml(x[2])]));
    const b = /^\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]$/.exec(a.bounds || '')?.slice(1).map(Number);
    const box = b ? { x: b[0], y: b[1], w: b[2] - b[0], h: b[3] - b[1] } : a.width ? { x: +a.x, y: +a.y, w: +a.width, h: +a.height } : null;
    const text = /TextView|StaticText|^Text$/.test(a.class || m[1]) && (a.text || a.label || a.name || a.value || a.title || a.Name);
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
// The driver's own video and /screenshot show the whole screen, with notifications, other apps, and the dark "Automation
// Running" layer that macOS lays over everything while nobody touches the Mac. So mac_camera films the app's windows itself.

/** XCUIElement.ElementType numbers (the driver's `elementType`) of what people act on. */
const MAC_TYPES = { 4: 'Window', 9: 'Button', 10: 'RadioButton', 12: 'CheckBox', 14: 'PopUpButton', 15: 'ComboBox', 16: 'MenuButton', 17: 'ToolbarButton', 33: 'Slider', 40: 'Switch', 41: 'Toggle', 42: 'Link', 43: 'Image', 45: 'SearchField', 48: 'StaticText', 49: 'TextField', 50: 'SecureTextField', 51: 'DatePicker', 52: 'TextView', 54: 'MenuItem', 56: 'MenuBarItem' };
const MAC_FOREGROUND = 4; // XCUIApplication.State.runningForeground
const MAC_KEYS = [[1 << 20, 'Cmd'], [1 << 18, 'Ctrl'], [1 << 19, 'Option'], [1 << 17, 'Shift']];

/** Pressed keys { key, mods }: typed characters are a "fill" (they may be a secret), anything else is a key press. */
function keyAction(list) {
  const typed = list.filter((k) => [...k.key].length === 1 && k.mods.every((m) => m === 'Shift'));
  if (typed.length && (typed.length > 1 || typed.length === list.length)) return { kind: 'fill', value: typed.map((k) => k.key).join('') };
  return list.length ? { kind: 'key', value: list.map((k) => [...k.mods, k.key].join('+')).join(' ') } : null;
}

/** `macos: keys` */
export function readKeys(keys) {
  return keyAction([].concat(keys ?? []).map((k) => (typeof k === 'string' ? { key: k } : k || {}))
    .map((k) => ({ key: String(k.key ?? '').replace(/^XCUIKeyboardKey/, ''), mods: MAC_KEYS.filter(([flag]) => k.modifierFlags & flag).map(([, n]) => n) })));
}

/** W3C key actions (`browser.keys(...)`), or null when nothing is typed. */
export function readTyping(actions) {
  const list = [], held = new Set();
  for (const a of (actions || []).filter((x) => x.type === 'key').flatMap((x) => x.actions || [])) {
    const key = W3C_KEYS[String(a.value).charCodeAt(0)] ?? String(a.value ?? ''), mod = /^(Shift|Ctrl|Alt|Meta)$/.test(key);
    if (mod) held[a.type === 'keyDown' ? 'add' : 'delete'](key);
    else if (a.type === 'keyDown' && key) list.push({ key, mods: [...held] });
  }
  return keyAction(list);
}

// ---------- Windows (Appium NovaWindows driver) ----------
// The driver's own video and /screenshot show whatever is on the screen there. win_camera films the app's windows itself:
// the video has the whole monitor with only these windows on it, and is cut to the part they used when the test is over.

const W3C_KEYS = { 0xe003: 'Backspace', 0xe004: 'Tab', 0xe006: 'Enter', 0xe007: 'Enter', 0xe008: 'Shift', 0xe009: 'Ctrl', 0xe00a: 'Alt', 0xe00c: 'Esc', 0xe00d: 'Spasi', 0xe00e: 'Page Up', 0xe00f: 'Page Down', 0xe010: 'End', 0xe011: 'Home', 0xe012: 'Kiri', 0xe013: 'Atas', 0xe014: 'Kanan', 0xe015: 'Bawah', 0xe016: 'Insert', 0xe017: 'Delete', 0xe03d: 'Meta', 0xe050: 'Shift', 0xe051: 'Ctrl', 0xe052: 'Alt', 0xe053: 'Meta', ...Object.fromEntries([...Array(12)].map((_, i) => [0xe031 + i, `F${i + 1}`])) };
const VIRTUAL_KEYS = { 8: 'Backspace', 9: 'Tab', 13: 'Enter', 16: 'Shift', 17: 'Ctrl', 18: 'Alt', 27: 'Esc', 32: 'Spasi', 33: 'Page Up', 34: 'Page Down', 35: 'End', 36: 'Home', 37: 'Kiri', 38: 'Atas', 39: 'Kanan', 40: 'Bawah', 45: 'Insert', 46: 'Delete', 91: 'Win', 92: 'Win', 160: 'Shift', 161: 'Shift', 162: 'Ctrl', 163: 'Ctrl', 164: 'Alt', 165: 'Alt' };

/** `windows: keys` ({ text } or { virtualKeyCode }, held with down: true), or null when nothing is typed. */
export function readWinKeys(actions) {
  const list = [], held = new Set();
  for (const a of [].concat(actions ?? [])) {
    if (a?.virtualKeyCode) {
      const c = +a.virtualKeyCode, key = VIRTUAL_KEYS[c] ?? (c >= 112 && c <= 135 ? `F${c - 111}` : (c >= 48 && c <= 57) || (c >= 65 && c <= 90) ? String.fromCharCode(c) : `tombol ${c}`);
      if (/^(Shift|Ctrl|Alt|Win)$/.test(key) && a.down !== undefined) { held[a.down ? 'add' : 'delete'](key); continue; }
      if (a.down !== false) list.push({ key, mods: [...held] });
    } else if (a?.text && a.down !== false) for (const key of String(a.text)) list.push({ key, mods: [...held] });
  }
  return keyAction(list);
}

const inside = (r, b) => { const x = b.x + b.w / 2, y = b.y + b.h / 2; return x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h; };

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

/** W3C pointer actions -> { kind, from, to } or, on an element, { kind, element }; null when it is not one finger (or the
 *  mouse) doing something a person would describe. */
export function readGesture(actions) {
  const fingers = (actions || []).filter((a) => a.type === 'pointer');
  if (fingers.length !== 1) return null;
  const list = fingers[0].actions || [], downs = list.filter((a) => a.type === 'pointerDown');
  const on = list.find((a) => a.type === 'pointerMove')?.origin?.[ELEMENT];
  if (on) {
    const dragged = list.slice(list.indexOf(downs[0])).some((a) => a.type === 'pointerMove');
    const held = list.filter((a) => a.type === 'pause').reduce((n, a) => n + (a.duration || 0), 0);
    return { kind: !downs.length ? 'hover' : dragged ? 'drag' : downs.length > 1 ? 'dblclick' : downs[0].button === 2 ? 'rightclick' : held >= 500 ? 'longpress' : 'click', element: on };
  }
  let at = { x: 0, y: 0 }, from = null, to = null, held = 0;
  for (const a of list) {
    if (a.type === 'pointerMove') {
      if (typeof a.origin === 'object' && a.origin) return null; // ends on an element: position unknown here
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
 *           deviceClock?: () => Promise<number | null>, log?: (s: string) => void,
 *           camera?: { ask: (cmd: string, o?: object) => Promise<{ ok: boolean, start?: number, error?: string }> } | null }} o
 *   deviceClock: ms the device's clock is ahead of this computer's (null = unknown)
 *   camera: films the windows of a macOS or Windows app (mac_camera.mjs, win_camera.mjs). Set only after the user agreed to
 *   record this computer's screen; without it such a session is passed on but not recorded
 */
export async function startProxy({ target, outDir, udid, pause = 400, mask = true, deviceClock = async () => null, log = (s) => console.error(s), camera = null }) {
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
   *  or the app is not (known to be) in front. */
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
  /** The same for a Windows app; `screen` is the monitor it is on. Where the driver's positions start is kept in s.origin. */
  async function pcWindow(s) {
    const id = await ask(s, 'GET', '/window');
    if (!/^0x0*[1-9a-f][0-9a-f]*$/i.test(id || '')) return null;
    const [at, seen] = [boxOf(await ask(s, 'GET', '/window/rect')), await camera.ask('look', { app: { window: id } })];
    if (!seen.ok || !at) return null;
    s.app = { window: id };
    const k = Math.abs(at.w - seen.outer.w) <= 20 ? 1 : seen.outer.w / at.w; // the driver may count in scaled pixels
    s.origin = k === 1 ? { x: at.x, y: at.y, k } : { x: seen.outer.x, y: seen.outer.y, k };
    return { ...seen.rect, all: seen.windows, screen: seen.screen };
  }
  /** Looks at the app's window: the one with `s.target` in it, else the one the test works with. */
  async function look(s) {
    if (s.mac) { s.win = await macWindow(s); return; }
    const win = await pcWindow(s);
    s.win = win && s.target && !inside(win, s.target) ? { ...win, ...win.all.find((w) => inside(w, s.target)) } : win;
    if (win && s.rec) for (const w of [win, ...win.all]) if (inside(s.rec.win ?? w, w)) s.rec.used.push(w);
  }
  /** Position on the screen of an element, or null. */
  async function rectOf(s, id) {
    const b = boxOf(await ask(s, 'GET', `/element/${id}/rect`)), o = s.pc && s.origin;
    if (!s.pc || !b) return b;
    return o && b.x < 1e6 && b.y < 1e6 ? { x: o.x + b.x * o.k, y: o.y + b.y * o.k, w: b.w * o.k, h: b.h * o.k } : null;
  }
  /** Is it out of sight? Windows keeps the position of fields that were hidden or lie on another tab. */
  const hidden = async (s, id) => s.pc && /^true$/i.test(await ask(s, 'GET', `/element/${id}/attribute/IsOffscreen`));
  const samePlace = (a, b) => ['x', 'y', 'w', 'h'].every((k) => Math.abs(a[k] - b[k]) <= 2);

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
    if (s.desk) {
      s.target = null;
      for (let i = 0; i < 20 && !win; i++) { if (i) await sleep(250); await look(s); win = s.win; }
      if (!win) log(`Replay: jendela aplikasi tidak ditemukan${s.mac ? ' di depan pada layar utama' : ''}; rekaman ini tanpa video.`);
    }
    const used = win ? [win] : [];
    if (s.pc && win) win = win.screen; // what the video shows
    const options = s.ios ? { timeLimit: '1800', videoType: 'h264', videoQuality: 'medium' } : { timeLimit: '1800', bitRate: '6000000' };
    const film = s.desk && win && await camera.ask('start', { app: s.app, rect: win, file: path.join(dir, 'video.mp4') });
    const video = s.desk ? !!film?.ok : await appium('POST', `/session/${s.id}/appium/start_recording_screen`, { options }).then((r) => r.status < 400, () => false);
    if (!video && !(s.desk && !win)) log(`Replay: layar tidak bisa direkam${film?.error ? ` (${film.error})` : ''}; rekaman ini tanpa video.`);
    const now = Date.now();
    s.rec = { dir, n: 0, win, used, raw: { ...(s.desk ? { platform: s.mac ? 'mac' : 'windows', viewport: win && { w: win.w, h: win.h } } : {}), title: title || null, file: file || null, startedAt: now, recStart: video ? film?.start ?? now : null, clockOffset: clock, device: s.device, actions: [], steps: [], expects: [], masks: [], logs: [] } };
  }

  async function finish(s, { status, error }) {
    const rec = s.rec;
    if (!rec) return;
    s.rec = null;
    const raw = rec.raw;
    s.target = null;
    await trackSecrets(s, rec);
    Object.assign(raw, { status: status || null, error: error || null, endedAt: Date.now() });
    if (status === 'failed' && s.miss) { // the test failed looking for something: show the screen it was looking at
      const a = { kind: 'find', t: s.miss.t, locator: s.miss.locator, failed: true, step: raw.steps.length };
      await picture(s, rec, a);
      raw.actions.push(a);
    }
    if (raw.recStart) {
      const b64 = !s.desk && await ask(s, 'POST', '/appium/stop_recording_screen', {});
      if (s.desk) { const r = await camera.ask('stop'); if (!r.ok) log(`Replay: video layar tidak tersimpan (${r.error}).`); }
      else if (b64) writeFileSync(path.join(rec.dir, 'video.mp4'), Buffer.from(b64, 'base64'));
      else log('Replay: video layar tidak bisa diambil dari perangkat.');
    }
    if (s.pc && rec.win) raw.crop = around(rec.used, rec.win);
    if (!s.ios && !s.desk) raw.logs = appLogs(await ask(s, 'POST', '/se/log', { type: 'logcat' }), raw.startedAt);
    writeFileSync(path.join(rec.dir, 'raw.json'), JSON.stringify(raw));
  }

  /** The part of the monitor `d` these windows took up, counted from its corner. */
  function around(list, d) {
    const x = Math.max(d.x, Math.min(...list.map((w) => w.x))), y = Math.max(d.y, Math.min(...list.map((w) => w.y)));
    return { x: x - d.x, y: y - d.y, w: Math.min(d.x + d.w, Math.max(...list.map((w) => w.x + w.w))) - x, h: Math.min(d.y + d.h, Math.max(...list.map((w) => w.y + w.h))) - y };
  }

  /** The driver waits 2 seconds for an element that is no longer there; looking for it again answers at once. */
  async function stillGone(s, id) {
    const by = s.mac && s.elements.get(id), found = by && await ask(s, 'POST', '/elements', by);
    return Array.isArray(found) && !found.length;
  }

  /** Where the filled-in secret fields are now; the time since the last look is covered (see coverBetween). */
  async function trackSecrets(s, rec) {
    const boxes = [];
    if (s.desk) await look(s);
    for (const [id, last] of s.tracked) {
      const at = await stillGone(s, id) ? null : await rectOf(s, id), gone = last.hides && await hidden(s, id), box = gone ? null : at;
      const t = Date.now();
      const cover = coverBetween(last.box, gone && last.box ? at : box, s.scrolled); // hidden where it was: it did not move
      if (cover) rec.raw.masks.push({ from: last.t, to: t, box: inWindow(rec.win, cover) });
      s.tracked.set(id, { ...last, box, t });
      if (box) boxes.push(box);
    }
    s.scrolled = false;
    return boxes;
  }

  async function picture(s, rec, a, extra = []) {
    a.masks = [...(await trackSecrets(s, rec)).map((b) => inWindow(s.win, b)), ...extra];
    if (s.desk && !s.win) return; // no window to take a picture of
    const name = `${String(rec.n + 1).padStart(3, '0')}.png`, file = path.join(rec.dir, name);
    let png = null;
    if (s.desk) { if ((await camera.ask('shot', { app: s.app, rect: s.win, file })).ok) png = readFileSync(file); }
    else { const b64 = await ask(s, 'GET', '/screenshot'); png = b64 && Buffer.from(b64, 'base64'); }
    const size = png && pngSize(png);
    if (!size) return;
    // Android measures in screen pixels; iOS in points, so the picture is scale times larger
    const scale = s.ios && s.rect?.width ? size.w / (size.w > size.h === s.rect.width > s.rect.height ? s.rect.width : s.rect.height) : 1;
    a.viewport = s.desk ? { w: s.win.w, h: s.win.h } : { w: Math.round(size.w / scale), h: Math.round(size.h / scale) };
    rec.n++;
    a.image = name;
    if (!s.desk) writeFileSync(file, png);
  }

  /** What the element is and says. Every platform names these attributes differently. */
  async function describe(s, id, typing) {
    const get = async (name) => { const v = await ask(s, 'GET', `/element/${id}/attribute/${name}`); return v === 'null' ? null : v; }; // UiAutomator2 says "null"
    const box = await rectOf(s, id);
    const seen = Date.now();
    const el = s.pc
      ? { cls: await ask(s, 'GET', `/element/${id}/name`), desc: await get('Name'), text: null, hint: await get('HelpText'), id: await get('AutomationId') }
      : s.mac
      ? { cls: `XCUIElementType${MAC_TYPES[await get('elementType')] || 'Other'}`, desc: (await get('label')) || (await get('title')), text: await get('value'), hint: typing ? await get('placeholderValue') : null, id: await get('identifier') }
      : s.ios
      ? { cls: await get('type'), desc: await get('label'), text: await get('value'), hint: typing ? await get('placeholderValue') : null, id: await get('name') }
      : { cls: await get('class'), desc: await get('content-desc'), text: await get('text'), hint: await get('hint'), id: await get('resource-id') };
    el.password = s.pc ? /^true$/i.test(await get('IsPassword')) : s.ios || s.mac ? /SecureTextField/.test(el.cls || '') : (await get('password')) === 'true';
    if ((typing || (s.pc && /^(Edit|Document|ComboBox)$/.test(el.cls))) && box && !el.desc) {
      const texts = screenTexts(await ask(s, 'GET', '/source')), o = s.pc && s.origin;
      const b = o ? { x: (box.x - o.x) / o.k, y: (box.y - o.y) / o.k, w: box.w / o.k, h: box.h / o.k } : box;
      el.above = (s.desk && labelBefore(texts, b)) || labelAbove(texts, b);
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

  function pcAction(s, name, args) {
    const arg = args[0] || {}, id = (x) => x?.[ELEMENT] ?? x;
    const spot = (x, y) => (x !== undefined && y !== undefined ? { x: +x, y: +y } : null);
    if (name === 'click') {
      const element = id(arg.elementId);
      return { kind: arg.button === 'right' ? 'rightclick' : arg.times > 1 ? 'dblclick' : arg.durationMs >= 500 ? 'longpress' : 'click', element, from: element ? null : spot(arg.x, arg.y) };
    }
    if (/^(invoke|expand|collapse|select|toggle|addToSelection|removeFromSelection)$/.test(name)) return { kind: 'click', element: id(arg) };
    if (name === 'setValue') return { kind: 'fill', element: id(arg), value: String(args[1] ?? '') };
    if (name === 'hover') return { kind: 'hover', element: id(arg.endElementId ?? arg.startElementId), from: arg.endElementId || arg.startElementId ? null : spot(arg.endX, arg.endY) };
    if (name === 'clickAndDrag') return { kind: 'drag', element: id(arg.startElementId), from: arg.startElementId ? null : spot(arg.startX, arg.startY) };
    if (name === 'scroll' || name === 'scrollIntoView') return { kind: 'scroll' };
    if (name === 'keys') return typedBy(readWinKeys(arg.actions));
    if (name === 'launchApp') return { kind: 'open', value: s.program };
    return null;
  }
  const typedBy = (k) => (k?.kind === 'fill' ? { ...k, element: 'active' } : k);

  /** The action a command stands for, or null when it is not something a person does. */
  function actionOf(s, method, route, body) {
    let m;
    if (method !== 'POST') return null;
    if ((m = /^\/element\/([^/]+)\/(click|value|clear)$/.exec(route))) {
      const text = m[2] === 'value' ? body?.text ?? [].concat(body?.value ?? []).join('') : undefined;
      return { kind: { click: 'click', value: 'fill', clear: 'clear' }[m[2]], element: m[1], value: text };
    }
    if (route === '/back') return s.pc ? { kind: 'key', value: 'Alt+Kiri' } : { kind: 'back' };
    if (route === '/actions') {
      const g = readGesture(body?.actions), o = s.pc && s.origin;
      if (o) for (const k of ['from', 'to']) if (g?.[k]) g[k] = { x: o.x + g[k].x * o.k, y: o.y + g[k].y * o.k }; // counted from the window
      return g ?? (s.desk ? typedBy(readTyping(body?.actions)) : null);
    }
    if (/^\/appium\/device\/(press|long_press)_keycode$/.test(route)) return { kind: 'key', value: String(body?.keycode ?? '') };
    if (route !== '/execute/sync' && route !== '/execute') return null;
    const name = String(body?.script || '').replace(s.mac ? /^macos:\s*/ : s.pc ? /^windows:\s*/ : /^mobile:\s*/, ''), arg = [].concat(body?.args ?? [])[0] || {};
    if (name === String(body?.script || '')) return null;
    if (s.mac) return macAction(name, arg);
    if (s.pc) return pcAction(s, name, [].concat(body?.args ?? []));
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
    if (s.desk) {
      s.target = null;
      await look(s);
      if (s.win) a.viewport = { w: s.win.w, h: s.win.h };
    }
    if (a.element === 'active') a.element = (await ask(s, 'GET', '/element/active'))?.[ELEMENT];
    if (a.element) {
      a.locator = s.elements.get(a.element) || null;
      Object.assign(a, await describe(s, a.element, a.kind === 'fill'));
      if (a.kind === 'fill') a.secret = isSecret(a.el, a.locator);
    }
    // typed "somewhere" on a computer, into a field that cannot be found: it may be anything, so its value is not kept
    if (s.desk && a.kind === 'fill' && !a.el) a.secret = true;
    const onScreen = a.box; // the test's own coordinates; the pictures have the window's
    if (s.pc && s.win && onScreen && !inside(s.win, onScreen)) { // in another window of the app
      s.target = onScreen;
      await look(s);
      if (s.win) a.viewport = { w: s.win.w, h: s.win.h };
    }
    if (s.pc && rec.win && s.win) {
      if (inside(rec.win, s.win)) a.videoBox = onScreen ? inWindow(rec.win, onScreen) : null;
      else a.inVideo = false; // on another monitor
    }
    for (const k of ['box', 'from', 'to']) if (a[k]) a[k] = inWindow(s.win, a[k]);
    if (s.mac && rec.win && !(s.win && samePlace(s.win, rec.win))) a.inVideo = false; // in another window than the video's
    const hide = a.secret && mask && a.box ? [a.box] : [];
    await picture(s, rec, a, hide);
    if (a.box && a.kind !== 'clear') await sleep(Math.max(0, pause - (Date.now() - a.seen))); // the outline is drawn into the video for this long
    a.t = Date.now();
    if (a.secret && mask && a.element) s.tracked.set(a.element, { box: onScreen, t: a.seen, hides: s.pc && !(await hidden(s, a.element)) }); // an app that calls it hidden now is not believed later
    delete a.element;
    delete a.app;
    raw.actions.push(a);
    const res = await forward();
    if (res.status >= 400) { a.failed = true; try { a.error = JSON.parse(res.text).value.message; } catch { /* not W3C */ } }
    if (s.mac && a.kind === 'open' && !a.failed) s.app = action.app; // the driver now works with this app
    if (s.pc && a.kind === 'open' && !a.failed) await look(s); // the camera gets to know it
    if (s.pc && a.kind !== 'fill' && [...s.tracked.values()].some((x) => x.box)) await trackSecrets(s, rec); // a login window that closed needs no cover
    s.miss = null;
    s.scrolled ||= a.kind === 'swipe' || (s.desk && /^(scroll|drag)$/.test(a.kind));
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
          const mac = /^mac$/i.test(c.platformName || ''), pc = /^windows$/i.test(c.platformName || ''), desk = mac || pc;
          if (desk && !camera) log(`Replay: tes aplikasi ${mac ? 'macOS' : 'Windows'} tidak direkam. Jalankan dengan ${mac ? '--mac' : '--windows'} (lihat --help).`);
          const cap = (name) => c[name] ?? c[`appium:${name}`] ?? caps?.[`appium:${name}`];
          const program = pc ? path.win32.basename(String(cap('app') ?? '')).replace(/\.exe$/i, '') : null;
          const s = { id, ios, mac, pc, desk, program, app: mac ? macApp(cap('bundleId'), cap('appPath')) : null, silent: desk && !camera, elements: new Map(), tracked: new Map(), rec: null, miss: null, explicit: false,
            device: { platform: c.platformName || null, version: c.platformVersion || null, model: c.deviceModel || c.deviceName || null, app: c.appPackage || c.bundleId || program || null } };
          if (!desk) s.rect = await ask(s, 'GET', '/window/rect');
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
