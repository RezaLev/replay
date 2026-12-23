import test from 'node:test';
import assert from 'node:assert/strict';
import { renderSnapshotHtml } from '../scripts/guide_boxes.mjs';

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

function runJob(frames, targets) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-test-'));
  fs.mkdirSync(path.join(dir, 'res'));
  const job = { resourcesDir: path.join(dir, 'res'), imagesDir: path.join(dir, 'img'), resources: [], frames, targets };
  fs.writeFileSync(path.join(dir, 'job.json'), JSON.stringify(job));
  const script = new URL('../scripts/guide_boxes.mjs', import.meta.url).pathname;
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
