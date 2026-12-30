import test from 'node:test';
import assert from 'node:assert/strict';
import { findResource, localOrigins, renderSnapshotHtml, renderContextOptions, PRINT_W, PRINT_H } from '../scripts/guide_boxes.mjs';

// snapshot 0 is full; snapshot 1 re-uses its <ul> (node 7) and its <head> (node 2) via back-references.
const s0 = { snapshotName: 'before@c1', html: ['HTML', {}, ['HEAD', {}, ['STYLE', {}, 'p>a{}']], ['BODY', {}, ['UL', { class: 'l' }, ['LI', {}, 'a<b'], ['LI', {}, 'two']], ['SCRIPT', {}, 'evil()']]] };
// post-order node list of s0: 'p>a{}'(0) STYLE(1) HEAD(2) 'a<b'(3) LI(4) 'two'(5) LI(6) UL(7) ...
const s1 = { snapshotName: 'input@c2', doctype: 'html', html: ['HTML', { lang: 'id' }, [[1, 2]], ['BODY', { onclick: 'x()' }, [[1, 7]], ['INPUT', { __playwright_target__: '', value: 'v' }], ['IFRAME', { src: 'http://x/y' }], ['IMG', { __playwright_current_src__: 'http://x/i.png', src: 'p.png' }]]] };

test('renders back-references across snapshots and strips scripts/handlers', () => {
  const html = renderSnapshotHtml([s0, s1], 1);
  assert.ok(html.startsWith('<!DOCTYPE html><HTML lang="id">'));
  assert.ok(html.includes('<HEAD><STYLE>p>a{}</STYLE></HEAD>'), html);                         // head from snapshot 0
  assert.ok(html.includes('<UL class="l"><LI>a&lt;b</LI><LI>two</LI></UL>'), html);           // ul subtree from snapshot 0
  assert.ok(html.includes('<BODY>'), html);                                                    // onclick dropped
  assert.ok(html.includes('<INPUT __playwright_target__="" value="v">'), html);                // void element, no close tag
  assert.ok(html.includes('<IFRAME __playwright_src__="http://x/y"></IFRAME>'), html);        // iframe src neutralised
  assert.ok(html.includes('<IMG src="http://x/i.png" _src="p.png">'), html);                  // current src wins
  assert.ok(!html.includes('evil'));
});

test('snapshot 0 alone drops <script> and escapes text', () => {
  const html = renderSnapshotHtml([s0], 0);
  assert.ok(!html.includes('SCRIPT') && !html.includes('evil'));
  assert.ok(html.includes('a&lt;b'));
});

test('dangling back-reference is ignored instead of throwing', () => {
  const html = renderSnapshotHtml([{ html: ['DIV', {}, [[5, 0]], 'x'] }], 0);
  assert.equal(html, '<DIV>x</DIV>');
});

// ---------- end to end through headless Chromium (the renderer the capture uses) ----------
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

function runJob(frames, targets, resources = [], files = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-test-'));
  fs.mkdirSync(path.join(dir, 'res'));
  const job = { resourcesDir: path.join(dir, 'res'), imagesDir: path.join(dir, 'img'), resources, frames, targets };
  for (const [name, body] of Object.entries(files)) fs.writeFileSync(path.join(dir, 'res', name), body);
  fs.writeFileSync(path.join(dir, 'job.json'), JSON.stringify(job));
  const script = fileURLToPath(new URL('../scripts/guide_boxes.mjs', import.meta.url));
  const out = execFileSync(process.execPath, [script, path.join(dir, 'job.json'), '--deadline-ms', '60000'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  return JSON.parse(out);
}
const snap = (html) => ({ frameId: 'f', frameUrl: 'http://app.test/', viewport: { width: 400, height: 300 }, timestamp: 1, html });

test('pointer targets are hovered: a :hover-only (display:none) control is revealed, measured and shown', { timeout: 90000 }, () => {
  const css = '.row{position:absolute;left:0;top:0;width:300px;height:40px}.more{display:none;width:26px;height:26px;background:#333}.row:hover .more{display:block}';
  const html = ['HTML', {}, ['HEAD', {}, ['STYLE', {}, css]], ['BODY', {}, ['DIV', { class: 'row' }, 'Baris', ['BUTTON', { class: 'more', __playwright_target__: '' }]]]];
  const res = runJob({ f: [snap(html)] }, [{ id: 'c1', callId: 'c1', frameId: 'f', index: 0, hover: true, point: { x: 280, y: 20 } }]);
  assert.ok(res.boxes.c1 && res.boxes.c1.w === 26, JSON.stringify(res.boxes));
  assert.ok(res.images.c1);
});

test('a blank (flat) render produces no image', { timeout: 90000 }, () => {
  const html = ['HTML', {}, ['BODY', { style: 'margin:0;background:#fff' }]];
  const res = runJob({ f: [snap(html)] }, [{ id: 'g', callId: 'g', frameId: 'f', index: 0 }]);
  assert.equal(res.images.g, undefined);
});

test('render context follows the recorded page: snapshot viewport, else context viewport; mobile/touch/colour scheme', () => {
  const ctx = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: 'dark', reducedMotion: 'reduce' };
  const a = renderContextOptions({ viewport: { width: 800, height: 600 } }, { context: ctx }, true);
  assert.deepEqual(a.viewport, { width: 800, height: 600 });
  assert.equal(a.deviceScaleFactor, 2);
  assert.equal(a.isMobile, true); assert.equal(a.hasTouch, true); assert.equal(a.colorScheme, 'dark'); assert.equal(a.reducedMotion, 'reduce');
  assert.deepEqual(renderContextOptions({}, { context: ctx }, false).viewport, { width: 390, height: 844 });
  const plain = renderContextOptions({}, {}, false);
  assert.deepEqual(plain.viewport, { width: 1280, height: 720 });
  assert.equal(plain.deviceScaleFactor, 1);
  assert.ok(!('isMobile' in plain) && !('colorScheme' in plain));
});

test('100vh / centring and prefers-color-scheme resolve against the recorded context; identical renders give identical prints', { timeout: 90000 }, () => {
  // a login-like page: full-height flex column, form centred vertically (as src/styles/auth.css does)
  const css = 'html,body{margin:0}main{min-height:100vh;display:flex;flex-direction:column;justify-content:center;background:#fff}'
    + 'form{height:100px;background:#333}@media (prefers-color-scheme: dark){main{background:#000}}';
  const html = ['HTML', {}, ['HEAD', {}, ['STYLE', {}, css]], ['BODY', {}, ['MAIN', {}, ['FORM', { __playwright_target__: '' }]]]];
  const noVp = { frameId: 'f', frameUrl: 'http://app.test/login', timestamp: 1, doctype: 'html', html };  // snapshot without viewport
  const ctx = { viewport: { width: 500, height: 900 }, colorScheme: 'dark' };
  const res = runJob({ f: [noVp] }, [{ id: 'a', callId: 'a', frameId: 'f', index: 0, context: ctx }, { id: 'b', callId: 'b', frameId: 'f', index: 0, context: ctx }]);
  assert.deepEqual(res.boxes.a, { x: 0, y: 400, w: 500, h: 100 });  // (900 - 100) / 2: centred in the recorded 900px viewport
  assert.ok(res.prints.a && res.prints.b, JSON.stringify(Object.keys(res)));
  const print = Buffer.from(res.prints.a, 'base64');
  assert.equal(print.length, PRINT_W * PRINT_H);
  assert.equal(res.prints.a, res.prints.b);
  assert.ok(print[0] < 30, `dark scheme background expected, got luma ${print[0]}`);
});

test('a scroll the automation made is undone when the target is visible without it; a needed scroll is kept', { timeout: 90000 }, () => {
  // Playwright's actionability retries ("element is not stable") scroll the page; the snapshot records scrollTop on <html>
  const css = 'html,body{margin:0}.top{height:300px;background:#eee}.tall{height:2000px;background:#ccc}button{display:block;width:100px;height:40px}';
  const page = (scroll, before) => ['HTML', { __playwright_scroll_top_: String(scroll) }, ['HEAD', {}, ['STYLE', {}, css]],
    ['BODY', {}, ...(before ? [['DIV', { class: 'tall' }]] : [['DIV', { class: 'top' }]]), ['BUTTON', { __playwright_target__: '' }, 'Masuk'], ['DIV', { class: 'tall' }]]];
  const at = (html) => ({ frameId: 'f', frameUrl: 'http://app.test/', viewport: { width: 400, height: 600 }, timestamp: 1, doctype: 'html', html });
  const res = runJob({ f: [at(page(188, false)), at(page(1900, true))] }, [
    { id: 'visible', callId: 'visible', frameId: 'f', index: 0, hover: true, point: { x: 50, y: 132 } },
    { id: 'needed', callId: 'needed', frameId: 'f', index: 1 },
  ]);
  assert.deepEqual(res.boxes.visible, { x: 0, y: 300, w: 100, h: 40 }); // page shown unscrolled: button where a person sees it
  assert.deepEqual(res.boxes.needed, { x: 0, y: 100, w: 100, h: 40 });  // 2000 - 1900: the scroll was needed, kept
});

test('an iframe is drawn with its recorded content and its target is measured in page coordinates', { timeout: 90000 }, () => {
  const main = ['HTML', {}, ['BODY', { style: 'margin:0' }, ['P', { style: 'margin:0;height:50px' }, 'Toko'],
    ['IFRAME', { src: '/snapshot/frame@pay', style: 'display:block;border:5px solid #333;margin-left:20px;width:300px;height:150px' }]]];
  const pay = { ...snap(['HTML', {}, ['BODY', { style: 'margin:0' }, ['INPUT', { __playwright_target__: '', style: 'position:absolute;left:10px;top:30px;width:100px;height:20px;box-sizing:border-box;background:#000' }]]]), frameId: 'frame@pay', frameUrl: 'http://pay.test/form' };
  const t = { callId: 'c', frameId: 'f', index: 0, targetFrame: 'frame@pay' };
  const res = runJob({ f: [snap(main)], 'frame@pay': [pay] }, [{ ...t, id: 'with', frames: { 'frame@pay': 0 } }, { ...t, id: 'without', frames: {} }]);
  assert.deepEqual(res.boxes.with, { x: 35, y: 85, w: 100, h: 20 });
  assert.equal(res.boxes.without, null);              // no recorded content: no box rather than a wrong one
  assert.notEqual(res.prints.with, res.prints.without); // the field is in the picture
});

test('a target below the screen is scrolled into the picture; where the video had it is kept apart', { timeout: 90000 }, () => {
  const page = (scroll) => ['HTML', { __playwright_scroll_top_: scroll }, ['BODY', { style: 'margin:0;height:2000px' }, 'Isi',
    ['INPUT', { __playwright_target__: 'c', style: 'position:absolute;left:0;top:900px;width:100px;height:20px;box-sizing:border-box' }]]];
  const res = runJob({ f: ['0', '800'].map((y) => ({ ...snap(page(y)), doctype: 'html' })) }, [{ id: 'c', callId: 'c', frameId: 'f', index: 0, after: { index: 1 } }]);
  assert.equal(res.raw.c.y, 900);
  assert.equal(res.after.c.y, 100);
  assert.ok(res.boxes.c.y >= 0 && res.boxes.c.y + 20 <= 300, JSON.stringify(res.boxes.c));
});

test('output larger than a pipe buffer (64 KB) arrives whole', { timeout: 90000 }, () => {
  const html = ['HTML', {}, ['BODY', {}, ['BUTTON', { __playwright_target__: '' }, 'OK']]];
  const targets = Array.from({ length: 24 }, (_, i) => ({ id: `${i}-${'x'.repeat(180)}`, callId: 'c', frameId: 'f', index: 0 }));
  const res = runJob({ f: [snap(html)] }, targets);
  assert.equal(Object.keys(res.images).length, 24);
  assert.ok(JSON.stringify(res).length > 65536, `${JSON.stringify(res).length}`);
});

test('an image that finished loading after the snapshot is still drawn; an earlier one wins', () => {
  const r = (mono, sha1, status = 200) => ({ url: 'http://x/logo.svg', method: 'GET', status, mono, frameref: 'f', sha1 });
  const at = (list) => findResource(list, [{ frameId: 'f', timestamp: 100 }], 0, 'http://x/logo.svg', 'GET')?.sha1;
  assert.equal(at([r(120, 'later')]), 'later');
  assert.equal(at([r(90, 'before'), r(120, 'later')]), 'before');
  assert.equal(at([r(120, 'failed', 404)]), undefined);
});

test('an image still loading at the snapshot (empty current src) keeps its own src', () => {
  const img = (cur) => renderSnapshotHtml([{ html: ['IMG', { __playwright_current_src__: cur, src: 'logo.svg' }] }], 0);
  assert.match(img(''), / src="logo\.svg"/);
  assert.doesNotMatch(img(''), / src=""/);
  assert.match(img('http://x/big.svg'), / src="http:\/\/x\/big\.svg"/);
});

test('desktop pages: file:// and own schemes get a stand-in web address and back; web addresses stay', () => {
  const u = localOrigins();
  const page = u.toWeb('file:///Users/sari/kas/index.html'), css = u.toWeb('app://kas/a.css');
  assert.equal(page, 'http://local-1.replay.invalid/Users/sari/kas/index.html');
  assert.equal(css, 'http://local-2.replay.invalid/a.css');
  assert.equal(new URL('../b.png', page).href, u.toWeb('file:///Users/sari/b.png'));
  assert.deepEqual([u.fromWeb(page), u.fromWeb(css)], ['file:///Users/sari/kas/index.html', 'app://kas/a.css']);
  for (const same of ['http://x/y', 'https://x/y', 'data:image/png;base64,AA', 'a.css', '#x']) assert.equal(u.toWeb(same), same);
  assert.equal(u.cssToWeb('a{background:url("app://kas/i.png")}b{background:url(https://x/i.png)}'), 'a{background:url("http://local-2.replay.invalid/i.png")}b{background:url(https://x/i.png)}');
});

test('desktop pages: the picture of a file:// page has its own stylesheet', { timeout: 90000 }, () => {
  const html = ['HTML', {}, ['HEAD', {}, ['LINK', { rel: 'stylesheet', href: 'gaya.css' }]], ['BODY', {}, ['BUTTON', { id: 'b', __playwright_target__: '' }, 'OK']]];
  const frame = { ...snap(html), frameUrl: 'file:///kas/index.html' };
  const css = { url: 'file:///kas/gaya.css', method: 'GET', status: 200, mime: 'text/css', sha1: 'gaya.css', time: 0, frameId: 'f' };
  const res = runJob({ f: [frame] }, [{ id: 'c1', callId: 'c1', frameId: 'f', index: 0 }], [css], { 'gaya.css': '#b{position:absolute;left:33px;top:44px;width:123px;height:45px}' });
  assert.deepEqual(res.boxes.c1, { x: 33, y: 44, w: 123, h: 45 });
});
