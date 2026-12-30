#!/usr/bin/env node
// Measure target-element boxes for the "Panduan langkah" guide.
//
// Newer Playwright traces (>= ~1.58) no longer store the target `box` of an action; they only
// reference a DOM snapshot ("input@call@N") in which the target carries `__playwright_target__`.
// This script re-renders such snapshots in headless Chromium (like Playwright's trace viewer does)
// and measures getBoundingClientRect() of the target in viewport coordinates.
//
// Usage: node guide_boxes.mjs <job.json> [--project-root DIR] [--deadline-ms N]
//   job.json (written by scripts/trace_capture.py):
//     { resourcesDir, resources:[{url,method,status,mono,frameref,sha1,mime}],
//       frames:{ frameId:[rawFrameSnapshot,...] },           // in trace order
//       targets:[{ id, callId, frameId, index }] }                   // index into frames[frameId]
//       target.hover: pointer action -> the mouse is moved onto the target before the screenshot (:hover styles)
//       target.frames: { iframeId: index } -> snapshots drawn inside the page's iframes; target.targetFrame: the iframe
//       that holds the target; target.after: index of the snapshot after the action (measured when the target was
//       outside the viewport at the action, e.g. fill() scrolls the page only while it focuses the field)
//     + optional imagesDir: when set, also writes a viewport screenshot of every rendered snapshot
//       (deviceScaleFactor 2, WebP encoded inside Chromium) to <imagesDir>/<id>.webp; a near-uniform (blank) render is skipped
//   raw / after: { id: box } where the target was in the recorded page (= in the video) at / after the action;
//   "boxes" may differ, because the picture is scrolled to show the target the way a person would see it.
//   stdout: {"boxes":{ id: {x,y,w,h} | null }, "raw", "after", "images":{ id: "<imagesDir>/<id>.webp" }, "prints":{ id: "<base64>" }}
//   prints: 64x36 grayscale thumbnail (row-major bytes) of each written image, so the caller can spot two steps whose
//   pictures are (nearly) the same (e.g. a navigation followed by an action on the unchanged page).
//   The screenshot is the exact moment of the action, rendered in the same page as the box, so box and image are always aligned.
// Best effort: always exits 0 with whatever was measured; diagnostics go to stderr.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

// ---------- snapshot -> HTML (port of Playwright trace viewer's SnapshotRenderer.render) ----------
const VOID = new Set(['AREA', 'BASE', 'BR', 'COL', 'COMMAND', 'EMBED', 'HR', 'IMG', 'INPUT', 'KEYGEN', 'LINK', 'MENUITEM', 'META', 'PARAM', 'SOURCE', 'TRACK', 'WBR']);
const SAFE_META = new Set(['content-type', 'content-language', 'default-style', 'x-ua-compatible']);
const CUR_SRC = '__playwright_current_src__';
const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escAttr = (s) => String(s).replace(/[&<>"']/gu, (c) => ESC[c]);
const escText = (s) => String(s).replace(/[&<]/gu, (c) => ESC[c]);
const isElement = (n) => Array.isArray(n) && typeof n[0] === 'string';
const isRef = (n) => Array.isArray(n) && Array.isArray(n[0]);

// Post-order flat list of the nodes of one snapshot; back-references `[[ago, i]]` index into it.
function nodesOf(snap) {
  if (!snap._nodes) {
    const out = [];
    const walk = (n) => {
      if (typeof n === 'string') out.push(n);
      else if (isElement(n)) {
        for (const c of n.slice(2)) walk(c);
        out.push(n);
      }
    };
    walk(snap.html);
    snap._nodes = out;
  }
  return snap._nodes;
}

/** Snapshot src of an iframe ("/snapshot/frame@id") -> the frame id its content was recorded under, else null. */
const frameIdOf = (src) => /^\/snapshot\/([^/?#]+)$/.exec(String(src))?.[1] ?? null;

/**
 * Web addresses for pages that are not on the web: an Electron app loads its window from file:// or its own scheme
 * (app://...), which a rendered http page may not load anything from. Each such origin gets a stand-in host.
 */
export function localOrigins() {
  const hosts = new Map(); // "file://" / "app://bundle" -> stand-in origin
  const split = (u) => /^(?!https?:|wss?:)([a-z][a-z0-9+.-]*:\/\/[^/?#]*)([^]*)$/i.exec(String(u));
  const toWeb = (u) => {
    const m = split(u);
    if (!m) return u;
    if (!hosts.has(m[1])) hosts.set(m[1], `http://local-${hosts.size + 1}.replay.invalid`);
    return hosts.get(m[1]) + (m[2] || '/');
  };
  return {
    toWeb,
    fromWeb: (u) => { for (const [own, web] of hosts) if (u.startsWith(`${web}/`)) return own + u.slice(web.length); return u; },
    cssToWeb: (css) => css.replace(/(url\(\s*["']?|@import\s+["'])([a-z][a-z0-9+.-]*:\/\/[^"')\s]+)/gi, (_, before, u) => before + toWeb(u)),
  };
}
const URL_ATTRS = new Set(['src', 'href', 'poster', 'xlink:href', CUR_SRC]);
const SAME_URLS = { toWeb: (u) => u, cssToWeb: (css) => css };

/** Render snapshots[index] to an HTML string (scripts dropped, web URLs untouched, others through `urls`, see
 *  localOrigins; iframes are left empty unless frameUrl(frameId) gives the URL their recorded content is served at). */
export function renderSnapshotHtml(snapshots, index, frameUrl = () => null, urls = SAME_URLS) {
  const out = [];
  const visit = (node, r, parentTag, parentAttrs) => {
    if (typeof node === 'string') {
      out.push(parentTag === 'STYLE' || parentTag === 'style' ? urls.cssToWeb(node).replace(/<\/style/gi, '<\\/style') : escText(node));
      return;
    }
    if (isRef(node)) {
      const e = r - node[0][0];
      if (e >= 0 && e <= r && snapshots[e]) {
        const list = nodesOf(snapshots[e]);
        const o = node[0][1];
        if (o >= 0 && o < list.length) visit(list[o], e, parentTag, parentAttrs);
      }
      return;
    }
    if (!isElement(node)) return;
    const [name, attrs, ...children] = node;
    const upper = name.toUpperCase();
    if (upper === 'SCRIPT') return;
    const tag = upper === 'NOSCRIPT' ? 'X-NOSCRIPT' : name;
    const entries = Object.entries(attrs || {});
    out.push('<', tag);
    const isFrame = upper === 'IFRAME' || upper === 'FRAME';
    const isImg = upper === 'IMG';
    const hasCurSrc = isImg && entries.some((e) => e[0] === CUR_SRC && e[1]); // '' = still loading: its src is the right one
    const inPicture = upper === 'SOURCE' && parentTag === 'PICTURE' && parentAttrs?.some((e) => e[0] === CUR_SRC && e[1]);
    const badMeta = upper === 'META' && entries.some((e) => e[0].toLowerCase() === 'http-equiv' && !SAFE_META.has(String(e[1]).trim().toLowerCase()));
    for (const [k, v] of entries) {
      const lk = k.toLowerCase();
      if (lk.startsWith('on')) continue;
      const inner = isFrame && lk === 'src' ? frameUrl(frameIdOf(v)) : null;
      if (inner) { out.push(' src="', escAttr(inner), '"'); continue; }
      let attr = k;
      if (isFrame && lk === 'src') attr = '__playwright_src__';
      if (isFrame && (lk === 'srcdoc' || lk === 'sandbox')) attr = `__playwright_${lk}__`;
      if (upper === 'OBJECT' && lk === 'data') attr = '__playwright_data__';
      if (upper === 'EMBED' && lk === 'src') attr = '__playwright_src__';
      if (isImg && k === CUR_SRC && hasCurSrc) attr = 'src';
      if ((lk === 'src' || lk === 'srcset') && (hasCurSrc || inPicture)) attr = '_' + attr;
      if (badMeta && (lk === 'http-equiv' || lk === 'content')) attr = '_' + k;
      const value = URL_ATTRS.has(lk) ? urls.toWeb(v) : lk === 'style' || lk === '__playwright_style_sheet_' ? urls.cssToWeb(String(v)) : v;
      out.push(' ', attr, '="', escAttr(value), '"');
    }
    out.push('>');
    for (const c of children) visit(c, r, upper, entries);
    if (!VOID.has(upper)) out.push('</', tag, '>');
  };
  const snap = snapshots[index];
  visit(snap.html, index, undefined, undefined);
  const doctype = snap.doctype?.replace(/[^a-zA-Z0-9]/g, '');
  return (doctype ? `<!DOCTYPE ${doctype}>` : '') + out.join('');
}

// ---------- runs inside the page after load (port of the viewer's injected script, minus UI chrome) ----------
function pageScript() {
  const scrollTop = [], scrollLeft = [], targets = [];
  const prepare = (root) => {
    for (const e of root.querySelectorAll('[__playwright_scroll_top_]')) scrollTop.push(e);
    for (const e of root.querySelectorAll('[__playwright_scroll_left_]')) scrollLeft.push(e);
    for (const e of root.querySelectorAll('[__playwright_value_]')) {
      if (e.type !== 'file') e.value = e.getAttribute('__playwright_value_');
      e.removeAttribute('__playwright_value_');
    }
    for (const e of root.querySelectorAll('[__playwright_checked_]')) { e.checked = e.getAttribute('__playwright_checked_') === 'true'; e.removeAttribute('__playwright_checked_'); }
    for (const e of root.querySelectorAll('[__playwright_selected_]')) { e.selected = e.getAttribute('__playwright_selected_') === 'true'; e.removeAttribute('__playwright_selected_'); }
    for (const e of root.querySelectorAll('[__playwright_popover_open_]')) { try { e.showPopover(); } catch {} e.removeAttribute('__playwright_popover_open_'); }
    for (const e of root.querySelectorAll('[__playwright_dialog_open_]')) {
      try { e.getAttribute('__playwright_dialog_open_') === 'modal' ? e.showModal() : e.show(); } catch {}
      e.removeAttribute('__playwright_dialog_open_');
    }
    for (const e of root.querySelectorAll('[__playwright_target__]')) targets.push({ el: e, v: e.getAttribute('__playwright_target__') });
    const body = root.querySelector('body[__playwright_custom_elements__]');
    if (body && window.customElements) {
      for (const n of (body.getAttribute('__playwright_custom_elements__') || '').split(',')) {
        try { window.customElements.define(n, class extends HTMLElement {}); } catch {}
      }
    }
    for (const t of root.querySelectorAll('template[__playwright_shadow_root_]')) {
      const sr = t.parentElement.attachShadow({ mode: 'open' });
      sr.appendChild(t.content);
      t.remove();
      prepare(sr);
    }
    if ('adoptedStyleSheets' in root) {
      const sheets = [...root.adoptedStyleSheets];
      for (const t of root.querySelectorAll('template[__playwright_style_sheet_]')) {
        const s = new CSSStyleSheet();
        s.replaceSync(t.getAttribute('__playwright_style_sheet_'));
        sheets.push(s);
      }
      root.adoptedStyleSheets = sheets;
    }
  };
  prepare(document);
  for (const e of scrollTop) e.scrollTop = +e.getAttribute('__playwright_scroll_top_');
  for (const e of scrollLeft) e.scrollLeft = +e.getAttribute('__playwright_scroll_left_');
  const pick = (callId) => targets.find((x) => x.v === '') || targets.find((x) => x.v === callId) || targets[0];
  const measure = (callId) => {
    const t = pick(callId);
    if (!t) return null;
    let r = t.el.getBoundingClientRect();
    // a file input is usually hidden behind a button or drop zone: that is what a person sees and uses
    if (t.el.type === 'file') for (let e = t.el.parentElement, i = 0; e && i < 4 && !(r.width > 1 && r.height > 1); e = e.parentElement, i++) r = e.getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height };
  };
  const reveal = (callId) => {
    let e = pick(callId)?.el;
    while (e && !e.getClientRects().length) e = e.parentElement;
    e?.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
  };
  // Playwright scrolls the target into view before acting, and when an element is "not stable" (e.g. a form still
  // running its entry animation) its retries force other scroll alignments, scrolling a page that a person would
  // never scroll. The snapshot records that scroll, so the render would show e.g. a login form pushed to the top.
  // Undo a recorded scroll of a container of the target whenever the target is still fully visible without it:
  // the picture then shows the page as a person sees it (and the box is measured in that same layout).
  const unscroll = (callId) => {
    const t = pick(callId);
    if (!t) return false;
    const root = document.scrollingElement || document.documentElement;
    const scrollers = [...new Set([...scrollTop, ...scrollLeft])].filter((e) => e.contains(t.el) && (e.scrollTop || e.scrollLeft));
    scrollers.sort((a, b) => (a.contains(b) ? -1 : b.contains(a) ? 1 : 0)); // outermost first
    const vw = window.innerWidth, vh = window.innerHeight;
    const inside = (r, c) => r.width > 0 && r.height > 0 && r.top >= c.top - 0.5 && r.left >= c.left - 0.5 && r.bottom <= c.bottom + 0.5 && r.right <= c.right + 0.5;
    let changed = false;
    for (const e of scrollers) {
      const prev = [e.scrollTop, e.scrollLeft];
      e.scrollTop = 0; e.scrollLeft = 0;
      const r = t.el.getBoundingClientRect();
      const view = { top: 0, left: 0, bottom: vh, right: vw };
      let ok = inside(r, view);
      if (ok && e !== root && e !== document.body) {
        const c = e.getBoundingClientRect();
        ok = inside(r, { top: Math.max(0, c.top), left: Math.max(0, c.left), bottom: Math.min(vh, c.top + e.clientHeight), right: Math.min(vw, c.left + e.clientWidth) });
      }
      if (ok) changed = true;
      else { e.scrollTop = prev[0]; e.scrollLeft = prev[1]; }
    }
    return changed;
  };
  return { measure, unscroll, reveal };
}

// ---------- resource lookup (port of SnapshotRenderer.resourceByUrl) ----------
function stripHash(u) { try { const x = new URL(u); x.hash = ''; return x.toString(); } catch { return u; } }

export function findResource(resources, snapshots, index, url, method) {
  const snap = snapshots[index];
  let same, other;
  for (const r of resources) {
    if (typeof r.mono === 'number' && r.mono >= snap.timestamp) break;
    if (r.status !== 304 && r.url === url && r.method === method) { if (r.frameref === snap.frameId) same = r; else other = r; }
  }
  // still loading when the snapshot was taken: a picture with the logo that came a moment later beats a broken image
  let res = same ?? other ?? resources.find((r) => r.url === url && r.method === method && r.status === 200);
  if (res && /^(video|audio)\//.test(res.mime || '')) {
    // media is fetched with Range requests; keep the biggest recorded chunk (normally the whole file)
    for (const r of resources) {
      if (r.url === url && r.method === method && r.sha1 && (r.size || 0) > (res.size || 0)) res = r;
    }
  }
  if (res && method.toUpperCase() === 'GET') {
    let ov = (snap.resourceOverrides || []).find((o) => o.url === url);
    if (ov?.ref) {
      const i = index - ov.ref;
      if (i >= 0 && i < snapshots.length) ov = (snapshots[i].resourceOverrides || []).find((o) => o.url === url);
    }
    if (ov?.sha1) res = { ...res, sha1: ov.sha1 };
  }
  return res;
}

// ---------- playwright resolution ----------
async function loadChromium(root) {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const bases = [...new Set([root, process.cwd(), here].filter(Boolean).map((d) => path.resolve(d)))];
  const errors = [];
  for (const base of bases) {
    const req = createRequire(path.join(base, 'package.json'));
    for (const mod of ['playwright-core', 'playwright', '@playwright/test']) {
      try {
        const chromium = req(mod).chromium;
        if (!chromium) continue;
        return await chromium.launch({ headless: true, timeout: 30000 });
      } catch (e) { errors.push(`${mod}@${base}: ${String(e.message).split('\n')[0]}`); }
    }
  }
  throw new Error('cannot launch chromium via playwright: ' + errors.slice(0, 4).join(' | '));
}

// ---------- main ----------
const WEBP_QUALITIES = [0.75, 0.6, 0.45, 0.3];
const MAX_IMAGE = 1024 * 1024; // = GUIDE_MAX_IMAGE_BYTES in shared/guide.ts

/** True when a PNG is (nearly) one flat colour: an unpainted page is no picture for a guide step. */
export async function isBlankPng(encoder, png) {
  return encoder.evaluate(async (b64) => {
    const bin = atob(b64); const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const bmp = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const w = 96, h = 54; const canvas = new OffscreenCanvas(w, h); const ctx = canvas.getContext('2d');
    ctx.drawImage(bmp, 0, 0, w, h);
    const d = ctx.getImageData(0, 0, w, h).data;
    let lo = [255, 255, 255], hi = [0, 0, 0];
    for (let i = 0; i < d.length; i += 4) for (let c = 0; c < 3; c++) { lo[c] = Math.min(lo[c], d[i + c]); hi[c] = Math.max(hi[c], d[i + c]); }
    return Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) <= 12;
  }, png.toString('base64'));
}

export const PRINT_W = 64, PRINT_H = 36;

/** 64x36 grayscale thumbnail of a PNG (Uint8 luma, row-major), base64: a cheap visual fingerprint. */
export async function pngPrint(encoder, png) {
  return encoder.evaluate(async ({ b64, w, h }) => {
    const bin = atob(b64); const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const bmp = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const canvas = new OffscreenCanvas(w, h); const ctx = canvas.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bmp, 0, 0, w, h);
    const d = ctx.getImageData(0, 0, w, h).data;
    let s = '';
    for (let i = 0; i < d.length; i += 4) s += String.fromCharCode(Math.round(0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]));
    return btoa(s);
  }, { b64: png.toString('base64'), w: PRINT_W, h: PRINT_H });
}

/** Encode a PNG as WebP inside Chromium (screenshots only support png/jpeg). Returns Buffer or null. */
async function encodeWebp(encoder, png) {
  const b64 = png.toString('base64');
  for (const q of WEBP_QUALITIES) {
    const out = await encoder.evaluate(async ({ b64, q }) => {
      const bin = atob(b64); const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const bmp = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
      const canvas = new OffscreenCanvas(bmp.width, bmp.height);
      canvas.getContext('2d').drawImage(bmp, 0, 0);
      const blob = await canvas.convertToBlob({ type: 'image/webp', quality: q });
      const buf = new Uint8Array(await blob.arrayBuffer());
      if (buf.length < 12 || String.fromCharCode(...buf.subarray(8, 12)) !== 'WEBP') return null; // browser fell back to PNG
      let s = ''; for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
      return btoa(s);
    }, { b64, q });
    if (!out) return null;
    const buf = Buffer.from(out, 'base64');
    if (buf.length <= MAX_IMAGE) return buf;
  }
  return null;
}

/**
 * Browser context for rendering one snapshot: the same viewport (snapshot's, else the recorded context's) and the same
 * layout-affecting emulation (mobile/touch, colour scheme, reduced motion, forced colours) as the page that was recorded,
 * so media queries, vh units and centring resolve as they did there. Screenshots use deviceScaleFactor 2 for sharpness
 * (layout is in CSS pixels, so the scale does not move anything).
 */
export function renderContextOptions(snap, target, screenshots) {
  const ctx = (target && typeof target.context === 'object' && target.context) || {};
  const okVp = (v) => v && Number.isFinite(v.width) && Number.isFinite(v.height) && v.width > 0 && v.height > 0;
  const vp = okVp(snap?.viewport) ? snap.viewport : okVp(ctx.viewport) ? ctx.viewport : { width: 1280, height: 720 };
  const opts = { viewport: { width: vp.width, height: vp.height }, deviceScaleFactor: screenshots ? 2 : 1, javaScriptEnabled: true, serviceWorkers: 'block' };
  if (typeof ctx.isMobile === 'boolean') opts.isMobile = ctx.isMobile;
  if (typeof ctx.hasTouch === 'boolean') opts.hasTouch = ctx.hasTouch;
  for (const k of ['colorScheme', 'reducedMotion', 'forcedColors']) if (typeof ctx[k] === 'string') opts[k] = ctx[k];
  return opts;
}

const round = (b) => b && Object.fromEntries(Object.entries(b).map(([k, n]) => [k, Math.round(n * 100) / 100]));
const FREEZE = '*,*::before,*::after{animation:none!important;transition:none!important;scroll-behavior:auto!important}';
const inView = (b, vp) => !!b && b.w > 0 && b.h > 0 && b.x + b.w / 2 > 0 && b.y + b.h / 2 > 0 && b.x + b.w / 2 < vp.width && b.y + b.h / 2 < vp.height;

async function measure(browser, job, target, resources, encoder) {
  const snaps = job.frames[target.frameId];
  const snap = snaps?.[target.index];
  if (!snap) return null;
  // iframes are served at the URL they had, so relative resources resolve; same URL twice -> in document order
  const urls = localOrigins();
  const subs = new Map(), waiting = new Map(), frameOf = new Map();
  for (const [id, index] of Object.entries(target.frames || {})) if (job.frames[id]?.[index]) subs.set(id, { snaps: job.frames[id], index });
  const frameUrl = (id) => {
    const sub = id && subs.get(id);
    if (!sub) return null;
    let u = `http://replay.invalid/frame/${encodeURIComponent(id)}`;
    const own = urls.toWeb(sub.snaps[sub.index].frameUrl || '');
    if (/^https?:/.test(own)) u = stripHash(own);
    waiting.set(u, [...(waiting.get(u) || []), id]);
    return u;
  };
  const html = renderSnapshotHtml(snaps, target.index, frameUrl, urls);
  let pageUrl = 'http://replay.invalid/';
  try { const u = new URL(urls.toWeb(snap.frameUrl)); if (u.protocol === 'http:' || u.protocol === 'https:') { u.hash = ''; pageUrl = u.toString(); } } catch {}
  const context = await browser.newContext(renderContextOptions(snap, target, !!encoder));
  try {
    const page = await context.newPage();
    let served = false;
    await page.route('**/*', async (route) => {
      const req = route.request();
      const url = stripHash(req.url());
      if (!served && req.isNavigationRequest() && req.frame() === page.mainFrame()) {
        served = true;
        return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html });
      }
      if (req.isNavigationRequest()) {
        const id = waiting.get(url)?.shift(), sub = id && subs.get(id);
        if (!sub) return route.abort();
        frameOf.set(id, req.frame());
        return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: renderSnapshotHtml(sub.snaps, sub.index, frameUrl, urls) });
      }
      if (req.resourceType() === 'script') return route.abort();
      if (url.startsWith('data:') || url.startsWith('blob:')) return route.continue();
      const own = subs.get([...frameOf].find(([, f]) => f === req.frame())?.[0]) || { snaps, index: target.index };
      const res = findResource(resources, own.snaps, own.index, urls.fromWeb(url), req.method());
      if (res?.sha1) {
        try {
          let body = fs.readFileSync(path.join(job.resourcesDir, res.sha1));
          if (urls.fromWeb(url) !== url && /css/.test(res.mime || '')) body = Buffer.from(urls.cssToWeb(body.toString('utf8')));
          const headers = { 'content-type': res.mime || 'application/octet-stream', 'access-control-allow-origin': '*', 'accept-ranges': 'bytes' };
          const range = /^video|^audio/.test(res.mime || '') && /^bytes=(\d+)-(\d*)$/.exec(req.headers()['range'] || '');
          if (range) {
            const start = +range[1], end = Math.min(range[2] ? +range[2] : body.length - 1, body.length - 1);
            headers['content-range'] = `bytes ${start}-${end}/${body.length}`;
            return route.fulfill({ status: 206, body: body.subarray(start, end + 1), headers });
          }
          return route.fulfill({ status: res.status === 206 ? 200 : res.status || 200, body, headers });
        } catch {}
      }
      return route.abort();
    });
    await page.goto(pageUrl, { waitUntil: 'load', timeout: 15000 });
    // snapshots are frozen DOM: animations would restart from their first keyframe, so measure the natural end state
    await page.addStyleTag({ content: FREEZE }).catch(() => {});
    await page.evaluate(() => document.fonts?.ready).catch(() => {});
    const api = await page.evaluateHandle(`(${pageScript.toString()})()`);
    let targetApi = api, targetFrame = null;
    for (const [id, frame] of frameOf) {
      try {
        await frame.addStyleTag({ content: FREEZE });
        const inner = await frame.evaluateHandle(`(${pageScript.toString()})()`);
        if (id === target.targetFrame) { targetApi = inner; targetFrame = frame; }
      } catch {}
    }
    // the target's box in the page's viewport (inside an iframe: moved by where the iframe's content starts)
    const measureNow = async () => {
      if (target.targetFrame && !targetFrame) return null;
      const b = await targetApi.evaluate((a, id) => a.measure(id), target.callId ?? '');
      if (!b || !targetFrame) return b;
      const el = await targetFrame.frameElement();
      const at = await el.boundingBox();
      if (!at) return null;
      const edge = await el.evaluate((e) => { const s = getComputedStyle(e); return { x: e.clientLeft + parseFloat(s.paddingLeft), y: e.clientTop + parseFloat(s.paddingTop) }; });
      return { x: b.x + at.x + edge.x, y: b.y + at.y + edge.y, w: b.w, h: b.h };
    };
    const raw = await measureNow();
    if (target.rawOnly) return { raw };
    // a scroll the automation made but a person would not need is undone (see unscroll in pageScript)
    const unscrolled = await api.evaluate((a, id) => a.unscroll(id), target.callId ?? '').catch(() => false);
    // pointer actions: put the mouse where it was (recorded point) / on the target so :hover-only controls
    // (row menus, toolbars; often display:none until hovered) show as they did, then measure the revealed target
    const hoverAt = (x, y) => page.mouse.move(x, y).catch(() => {});
    // (after an unscroll the recorded point no longer matches: the target is visible, so hover its centre below)
    if (target.hover && !unscrolled && !targetFrame && Number.isFinite(target.point?.x) && Number.isFinite(target.point?.y)) await hoverAt(target.point.x, target.point.y);
    let box = await measureNow();
    if (target.hover && box && (box.w > 0 || box.h > 0)) {
      await hoverAt(box.x + box.w / 2, box.y + box.h / 2);
      box = (await measureNow()) || box;
      // a hover-only control is measurable only now: retry the unscroll, keeping the pointer on the target
      if (!unscrolled && (await api.evaluate((a, id) => a.unscroll(id), target.callId ?? '').catch(() => false))) {
        box = (await measureNow()) || box;
        await hoverAt(box.x + box.w / 2, box.y + box.h / 2);
        box = (await measureNow()) || box;
      }
    }
    // the picture must show the target: scroll to it when the action did not (fill, select and upload do not need to)
    if (box && box.w > 0 && box.h > 0 && !inView(box, page.viewportSize())) {
      await targetApi.evaluate((a, id) => a.reveal(id), target.callId ?? '').catch(() => {});
      box = (await measureNow()) || box;
    }
    const ok = box && (box.w > 0 || box.h > 0);
    const safeId = String(target.id).replace(/[^\w.-]/g, '_');
    let image = null, print = null;
    if (encoder || process.env.GUIDE_BOXES_DEBUG_DIR) {
      // hide the text caret (blinks at a random phase); everything else is the frozen DOM as recorded
      await page.addStyleTag({ content: '*{caret-color:transparent!important}' }).catch(() => {});
      const png = await page.screenshot({ type: 'png', animations: 'disabled', caret: 'hide' }).catch(() => null);
      if (png && process.env.GUIDE_BOXES_DEBUG_DIR) fs.writeFileSync(path.join(process.env.GUIDE_BOXES_DEBUG_DIR, `${safeId}.png`), png);
      if (png && encoder && (await isBlankPng(encoder, png).catch(() => false))) {
        process.stderr.write(`guide_boxes: ${target.id}: blank render skipped\n`);
      } else if (png && encoder) {
        const webp = await encodeWebp(encoder, png).catch((e) => { process.stderr.write(`guide_boxes: ${target.id}: webp: ${String(e.message).split('\n')[0]}\n`); return null; });
        if (webp) {
          image = path.join(job.imagesDir, `${safeId}.webp`); fs.writeFileSync(image, webp);
          print = await pngPrint(encoder, png).catch(() => null);
        }
      }
    }
    return { box: ok ? round(box) : null, image, print, raw, offscreen: !!raw && !inView(raw, page.viewportSize()) };
  } finally {
    await context.close().catch(() => {});
  }
}

async function main() {
  const args = process.argv.slice(2);
  const opt = (name, dflt) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : dflt; };
  const jobPath = args.find((a) => !a.startsWith('--') && a !== opt('--project-root') && a !== opt('--deadline-ms'));
  const root = opt('--project-root', process.cwd());
  const deadline = Date.now() + Number(opt('--deadline-ms', '50000'));
  const job = JSON.parse(fs.readFileSync(jobPath, 'utf8'));
  const resources = (job.resources || []).slice().sort((a, b) => (a.mono || 0) - (b.mono || 0));
  const boxes = {}, images = {}, prints = {}, raw = {}, after = {};
  let browser, encoderCtx, encoder = null;
  try {
    browser = await loadChromium(root);
    if (job.imagesDir) {
      try {
        fs.mkdirSync(job.imagesDir, { recursive: true });
        encoderCtx = await browser.newContext();
        encoder = await encoderCtx.newPage(); // blank page used only as a canvas for WebP encoding
      } catch (e) { process.stderr.write(`guide_boxes: webp encoder unavailable: ${e.message}\n`); encoder = null; }
    }
    for (const t of job.targets) {
      if (Date.now() > deadline) { process.stderr.write('guide_boxes: deadline reached\n'); break; }
      boxes[t.id] = null;
      try {
        const m = await measure(browser, job, t, resources, encoder);
        boxes[t.id] = m.box;
        if (m.raw) raw[t.id] = round(m.raw);
        if (m.image) images[t.id] = m.image;
        if (m.image && m.print) prints[t.id] = m.print;
        if (m.offscreen && t.after?.index !== undefined) {
          const late = await measure(browser, job, { ...t, ...t.after, rawOnly: true }, resources, null);
          if (late?.raw) after[t.id] = round(late.raw);
        }
      }
      catch (e) { process.stderr.write(`guide_boxes: ${t.id}: ${String(e.message).split('\n')[0]}\n`); }
    }
  } catch (e) {
    process.stderr.write(`guide_boxes: ${e.message}\n`);
  } finally {
    await browser?.close().catch(() => {});
  }
  // wait until the pipe took everything: exiting earlier cuts the output at 64 KB (a guide of ~20 steps)
  await new Promise((done) => process.stdout.write(JSON.stringify({ boxes, images, prints, raw, after }), done));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then(() => process.exit(0), (e) => { process.stderr.write(String(e) + '\n'); process.exit(0); });
}
