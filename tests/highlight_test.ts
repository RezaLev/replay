import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanGuide, type GuideStep } from '../shared/guide.ts';
import { HOLD, LEAD, SLACK, TAIL, chipPlacement, highlightAt, highlightFrame, highlightWindows, viewportInVideo } from '../shared/highlight.ts';

const T0 = Date.parse('2026-12-23T10:00:00.000Z');
const at = (s: number) => new Date(T0 + s * 1000).toISOString();
const step = (n: number, t: number, extra: Partial<GuideStep> = {}): GuideStep => ({
  n, text: `Langkah ${n}`, action: 'click', waktu: at(t), url: null, pageTitle: null, image: null,
  viewport: { w: 1280, h: 720 }, box: { x: 100, y: 200, w: 200, h: 80 }, point: { x: 200, y: 240 }, ...extra,
});
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);

test('old recordings: LEAD before / TAIL after the step time', () => {
  const [w] = highlightWindows([step(1, 5)], T0);
  near(w.show, 5 - LEAD); near(w.acted, 5); near(w.hide, 5 + TAIL);
  assert.equal(highlightAt([w], 5 - LEAD - 0.01), -1);
  assert.equal(highlightAt([w], 5.5), 0);
});

test('two actions in quick succession: the first keeps the highlight until its effect can show', () => {
  const wins = highlightWindows([step(1, 1), step(2, 1.05), step(3, 3)], T0);
  assert.equal(wins.length, 3);
  near(wins[0].hide, 1.05); near(wins[1].show, 1.05);          // next action comes before HOLD: hand over at it
  near(wins[1].hide, 1.05 + TAIL); assert.ok(wins[1].hide <= wins[2].show); // never overlapping
  assert.equal(highlightAt(wins, 1.02), 0);
  assert.equal(highlightAt(wins, 1.06), 1);
  const spaced = highlightWindows([step(1, 1), step(2, 1.2)], T0);
  near(spaced[0].hide, 1 + HOLD); near(spaced[1].show, 1 + HOLD); // the second one's lead is shortened
});

test('boxFrom / boxUntil narrow the window to the frames that show the target there', () => {
  const [w] = highlightWindows([step(1, 5, { boxFrom: at(5.03), boxUntil: at(5.2) })], T0);
  near(w.show, 5.03 - SLACK); near(w.hide, 5.2 + SLACK);
  // boxFrom earlier than the usual lead changes nothing
  const [v] = highlightWindows([step(1, 5, { boxFrom: at(4) })], T0);
  near(v.show, 5 - LEAD);
});

test('steps in another window, without marks or with a bad time are not highlighted', () => {
  const wins = highlightWindows([step(1, 1, { inVideo: false }), step(2, 2, { box: null, point: null }), step(3, 3, { waktu: '' }), step(4, 4)], T0);
  assert.deepEqual(wins.map(w => w.index), [3]);
});

test('viewport position in the video frame (Playwright pads, never stretches or upscales)', () => {
  const s = step(1, 1, { viewport: { w: 1280, h: 900 } });
  assert.deepEqual(viewportInVideo({ ...s, frame: { w: 640, h: 450 } }, 800, 450), { w: 0.8, h: 1 });
  assert.deepEqual(viewportInVideo(s, 800, 450), { w: 0.8, h: 1 });                 // no frame: same rule, scale factor 1
  assert.deepEqual(viewportInVideo(step(1, 1), 800, 450), { w: 1, h: 1 });          // same aspect: fills the video
  assert.deepEqual(viewportInVideo(step(1, 1, { viewport: { w: 640, h: 360 } }), 1280, 720), { w: 0.5, h: 0.5 }); // smaller viewport: not upscaled
  assert.deepEqual(viewportInVideo(step(1, 1, { viewport: { w: 1281, h: 721 } }), 1280, 720), { w: 1, h: 1 });    // rounding to even px
  const b = highlightFrame({ ...s, frame: { w: 640, h: 450 } }, 800, 450)!;
  assert.deepEqual(b, { x: 50, y: 100, w: 100, h: 40 });
});

test('label chip never covers its target', () => {
  assert.deepEqual(chipPlacement(step(1, 1)), { side: 'above', y: 1 - 200 / 720, gap: 8, align: 'left', x: 100 / 1280 });
  const top = chipPlacement(step(1, 1, { box: { x: 1000, y: 10, w: 200, h: 60 } }))!;
  assert.equal(top.side, 'below'); near(top.y, 70 / 720); assert.equal(top.align, 'right');
  const ring = chipPlacement(step(1, 1, { box: null, point: { x: 50, y: 30 } }))!;
  assert.equal(ring.side, 'below'); assert.ok(ring.gap >= 28); // clear of the 22 px ring + its 6 px halo
  assert.equal(chipPlacement(step(1, 1, { box: { x: 0, y: 0, w: 300, h: 720 } }))!.side, 'inside');
});

test('cleanGuide keeps valid frame / boxFrom / boxUntil and drops bad ones', () => {
  const g = cleanGuide({ steps: [
    { text: 'a', action: 'click', waktu: at(1), frame: { w: 640, h: 450 }, boxFrom: at(1.02), boxUntil: at(1.2) },
    { text: 'b', action: 'click', frame: { w: 0, h: 450 }, boxFrom: 'kemarin', boxUntil: 5, extra: 'x' },
  ] })!;
  assert.deepEqual(g.steps[0].frame, { w: 640, h: 450 }); assert.equal(g.steps[0].boxFrom, at(1.02)); assert.equal(g.steps[0].boxUntil, at(1.2));
  for (const k of ['frame', 'boxFrom', 'boxUntil', 'extra']) assert.equal(k in g.steps[1], false, k);
});

test('videoBox: the video marks the target where the video shows it, the picture keeps its own box', () => {
  const moved = step(1, 5, { videoBox: { x: 100, y: 500, w: 200, h: 80 } });
  assert.equal(highlightFrame(moved, 1280, 720)!.y, 500);
  near(chipPlacement(moved)!.y, 1 - 500 / 720);
  assert.equal(moved.box!.y, 200);
  assert.deepEqual(highlightWindows([step(1, 5, { videoBox: null })], T0), []); // the video never shows it
  const kept = cleanGuide({ v: 1, steps: [moved, step(2, 6, { videoBox: null }), step(3, 7)] })!.steps;
  assert.deepEqual(kept[0].videoBox, moved.videoBox);
  assert.equal(kept[1].videoBox, null);
  assert.ok(!('videoBox' in kept[2]));
});

test('a late target is only marked when the video had time to show it', () => {
  const late = step(1, 5, { boxFrom: at(5.02) });
  assert.deepEqual(highlightWindows([late, step(2, 5.03)], T0).map(w => w.index), [1]);
  assert.deepEqual(highlightWindows([late, step(2, 5.5)], T0).map(w => w.index), [0, 1]);
  // a plain step keeps its highlight however soon the next one comes
  assert.deepEqual(highlightWindows([step(1, 5), step(2, 5.03)], T0).map(w => w.index), [0, 1]);
});

test('outline drawn in the video: the label comes with it, also right after another step', () => {
  const o = (n: number, t: number) => step(n, t, { outline: 400 });
  const wins = highlightWindows([o(1, 5), o(2, 5.41)], T0);
  near(wins[0].show, 4.6); near(wins[0].hide, 5.01); near(wins[1].show, 5.01);
  const kept = cleanGuide({ v: 1, steps: [o(1, 5), step(2, 6, { outline: -1 })] })!.steps;
  assert.equal(kept[0].outline, 400);
  assert.ok(!('outline' in kept[1]));
});

test('videoViewport: a video with more than the picture (all windows of a Windows app)', () => {
  const s = step(1, 5, { viewport: { w: 400, h: 200 }, box: { x: 50, y: 50, w: 200, h: 24 }, videoBox: { x: 900, y: 700, w: 200, h: 24 }, videoViewport: { w: 1200, h: 800 } });
  assert.deepEqual(highlightFrame(s, 600, 400), { x: 450, y: 350, w: 100, h: 12 });
  assert.deepEqual(cleanGuide({ v: 1, steps: [s] })!.steps[0].videoViewport, { w: 1200, h: 800 });
});
