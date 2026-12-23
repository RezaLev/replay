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
//     + optional imagesDir: when set, also writes a viewport screenshot of every rendered snapshot
//       (deviceScaleFactor 2, WebP encoded inside Chromium) to <imagesDir>/<id>.webp; a near-uniform (blank) render is skipped
//   stdout: {"boxes":{ id: {x,y,w,h} | null }, "images":{ id: "<imagesDir>/<id>.webp" }}
//   The screenshot is the exact moment of the action, rendered in the same page as the box, so box and image are always aligned.
// Best effort: always exits 0 with whatever was measured; diagnostics go to stderr.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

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

/** Render snapshots[index] to an HTML string (scripts dropped, iframes left empty, URLs untouched). */
export function renderSnapshotHtml(snapshots, index) {
  const out = [];
  const visit = (node, r, parentTag, parentAttrs) => {
    if (typeof node === 'string') {
      out.push(parentTag === 'STYLE' || parentTag === 'style' ? node.replace(/<\/style/gi, '<\\/style') : escText(node));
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
    const hasCurSrc = isImg && entries.some((e) => e[0] === CUR_SRC);
    const inPicture = upper === 'SOURCE' && parentTag === 'PICTURE' && parentAttrs?.some((e) => e[0] === CUR_SRC);
    const badMeta = upper === 'META' && entries.some((e) => e[0].toLowerCase() === 'http-equiv' && !SAFE_META.has(String(e[1]).trim().toLowerCase()));
    for (const [k, v] of entries) {
      const lk = k.toLowerCase();
      if (lk.startsWith('on')) continue;
      let attr = k;
      if (isFrame && lk === 'src') attr = '__playwright_src__';
      if (isFrame && (lk === 'srcdoc' || lk === 'sandbox')) attr = `__playwright_${lk}__`;
      if (upper === 'OBJECT' && lk === 'data') attr = '__playwright_data__';
      if (upper === 'EMBED' && lk === 'src') attr = '__playwright_src__';
      if (isImg && k === CUR_SRC) attr = 'src';
      if ((lk === 'src' || lk === 'srcset') && (hasCurSrc || inPicture)) attr = '_' + attr;
      if (badMeta && (lk === 'http-equiv' || lk === 'content')) attr = '_' + k;
      out.push(' ', attr, '="', escAttr(v), '"');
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
  return (callId) => {
    const t = targets.find((x) => x.v === '') || targets.find((x) => x.v === callId) || targets[0];
    if (!t) return null;
    const r = t.el.getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height };
  };
}

// ---------- resource lookup (port of SnapshotRenderer.resourceByUrl) ----------
function stripHash(u) { try { const x = new URL(u); x.hash = ''; return x.toString(); } catch { return u; } }

function findResource(resources, snapshots, index, url, method) {
  const snap = snapshots[index];
  let same, other;
  for (const r of resources) {
    if (typeof r.mono === 'number' && r.mono >= snap.timestamp) break;
    if (r.status !== 304 && r.url === url && r.method === method) { if (r.frameref === snap.frameId) same = r; else other = r; }
  }
  let res = same ?? other;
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
  const here = path.dirname(new URL(import.meta.url).pathname);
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
const MAX_IMAGE = 512 * 1024; // = GUIDE_MAX_IMAGE_BYTES in shared/guide.ts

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

async function measure(browser, job, target, resources, encoder) {
  const snaps = job.frames[target.frameId];
  const snap = snaps?.[target.index];
  if (!snap) return null;
  const html = renderSnapshotHtml(snaps, target.index);
  let pageUrl = 'http://replay.invalid/';
  try { const u = new URL(snap.frameUrl); if (u.protocol === 'http:' || u.protocol === 'https:') { u.hash = ''; pageUrl = u.toString(); } } catch {}
  const vp = snap.viewport || { width: 1280, height: 720 };
  const context = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, deviceScaleFactor: encoder ? 2 : 1, javaScriptEnabled: true, serviceWorkers: 'block' });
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
      if (req.resourceType() === 'script') return route.abort();
      if (url.startsWith('data:') || url.startsWith('blob:')) return route.continue();
      const res = findResource(resources, snaps, target.index, url, req.method());
      if (res?.sha1) {
        try {
          const body = fs.readFileSync(path.join(job.resourcesDir, res.sha1));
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
    await page.addStyleTag({ content: '*,*::before,*::after{animation:none!important;transition:none!important;scroll-behavior:auto!important}' }).catch(() => {});
    await page.evaluate(() => document.fonts?.ready).catch(() => {});
    const measureFn = await page.evaluateHandle(`(${pageScript.toString()})()`);
    // pointer actions: put the mouse where it was (recorded point) / on the target so :hover-only controls
    // (row menus, toolbars; often display:none until hovered) show as they did, then measure the revealed target
    const hoverAt = (x, y) => page.mouse.move(x, y).catch(() => {});
    if (target.hover && Number.isFinite(target.point?.x) && Number.isFinite(target.point?.y)) await hoverAt(target.point.x, target.point.y);
    let box = await measureFn.evaluate((fn, id) => fn(id), target.callId ?? '');
    if (target.hover && box && (box.w > 0 || box.h > 0)) {
      await hoverAt(box.x + box.w / 2, box.y + box.h / 2);
      box = (await measureFn.evaluate((fn, id) => fn(id), target.callId ?? '')) || box;
    }
    const ok = box && (box.w > 0 || box.h > 0);
    const safeId = String(target.id).replace(/[^\w.-]/g, '_');
    let image = null;
    if (encoder || process.env.GUIDE_BOXES_DEBUG_DIR) {
      // hide the text caret (blinks at a random phase); everything else is the frozen DOM as recorded
      await page.addStyleTag({ content: '*{caret-color:transparent!important}' }).catch(() => {});
      const png = await page.screenshot({ type: 'png', animations: 'disabled', caret: 'hide' }).catch(() => null);
      if (png && process.env.GUIDE_BOXES_DEBUG_DIR) fs.writeFileSync(path.join(process.env.GUIDE_BOXES_DEBUG_DIR, `${safeId}.png`), png);
      if (png && encoder && (await isBlankPng(encoder, png).catch(() => false))) {
        process.stderr.write(`guide_boxes: ${target.id}: blank render skipped\n`);
      } else if (png && encoder) {
        const webp = await encodeWebp(encoder, png).catch((e) => { process.stderr.write(`guide_boxes: ${target.id}: webp: ${String(e.message).split('\n')[0]}\n`); return null; });
        if (webp) { image = path.join(job.imagesDir, `${safeId}.webp`); fs.writeFileSync(image, webp); }
      }
    }
    const r = (n) => Math.round(n * 100) / 100;
    return { box: ok ? { x: r(box.x), y: r(box.y), w: r(box.w), h: r(box.h) } : null, image };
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
  const boxes = {}, images = {};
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
        if (m.image) images[t.id] = m.image;
      }
      catch (e) { process.stderr.write(`guide_boxes: ${t.id}: ${String(e.message).split('\n')[0]}\n`); }
    }
  } catch (e) {
    process.stderr.write(`guide_boxes: ${e.message}\n`);
  } finally {
    await browser?.close().catch(() => {});
  }
  process.stdout.write(JSON.stringify({ boxes, images }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then(() => process.exit(0), (e) => { process.stderr.write(String(e) + '\n'); process.exit(0); });
}
