import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, login, test, uploadRecording } from './fixtures.ts';
import type { Browser, Page } from '@playwright/test';
import type { GuideStep } from '../shared/guide.ts';
import { chipPlacement, highlightAt, highlightFrame, highlightWindows, viewportInVideo, type HighlightWindow } from '../shared/highlight.ts';
import { highlightGeometry } from '../src/guideExport.ts';

// Calibration of the Replay Player's video highlight ("sorotan video"): record a page with solid-coloured
// targets (own context: video + trace, like REPLAY_RECORD=1), run the kit (scripts/trace_capture.py) on the
// trace, then decode the recorded video in Chromium and measure, per guide step,
//   timing:   when the target visibly changes in the video vs the highlight window the Player would show
//   position: IoU of the highlight box (mapped into the video frame) with the coloured target in the frame
// Each target turns a darker shade of its colour at the moment the action reaches it (pointerdown / input /
// pointerenter), so the change is visible in the video and findable by colour.
// HL_OUT=<dir> keeps the trace, video and measurements for inspection.

const SITE = 'http://calib.test/';

type RGB = [number, number, number];
interface Target { id: string; before: RGB; after: RGB; kind: string }
const TARGETS: Target[] = [
  { id: 'b1', before: [255, 0, 0], after: [128, 0, 0], kind: 'click' },
  { id: 'b2', before: [0, 0, 255], after: [0, 0, 128], kind: 'click (right after another)' },
  { id: 'inp', before: [255, 255, 0], after: [128, 128, 0], kind: 'fill' },
  { id: 'hov', before: [255, 128, 0], after: [128, 64, 0], kind: 'hover' },
  { id: 'open', before: [128, 0, 255], after: [64, 0, 128], kind: 'click (opens dialog)' },
  { id: 'dbtn', before: [255, 0, 255], after: [128, 0, 128], kind: 'click in animated dialog' },
  { id: 'go', before: [255, 0, 128], after: [255, 200, 0], kind: 'click (starts move)' },
  { id: 'mover', before: [0, 255, 255], after: [0, 128, 128], kind: 'click on moving element' },
  { id: 'far', before: [0, 128, 255], after: [0, 64, 128], kind: 'click below the fold (scroll)' },
  { id: 'hdr', before: [0, 255, 0], after: [0, 128, 0], kind: 'click in fixed header' },
  { id: 'gone', before: [255, 192, 203], after: [160, 255, 160], kind: 'click removes the element' },
  { id: 'nav', before: [160, 160, 255], after: [60, 60, 160], kind: 'click navigates' },
];
const rgb = (c: RGB) => `rgb(${c.join(',')})`;

const HTML = `<!doctype html><html><head><title>Kalibrasi sorotan</title><style>
*{margin:0;padding:0;box-sizing:border-box}
html,body{background:#fff}
body{height:2600px;position:relative;font:14px sans-serif}
.t{position:absolute;border:0;outline:none;display:block;appearance:none;-webkit-appearance:none;cursor:pointer;color:transparent;caret-color:transparent}
#bar{position:fixed;left:0;top:0;width:100%;height:80px;background:#fff;z-index:5}
#dlg{position:fixed;left:390px;top:200px;width:500px;height:320px;background:#ddd;opacity:0;transform:translateY(160px);transition:opacity .5s,transform .5s;visibility:hidden;z-index:6}
#dlg.on{opacity:1;transform:none;visibility:visible}
#mover{transition:left .8s ease-in-out}
#mover.moved{left:880px!important}
${TARGETS.map(t => `#${t.id}{background:${rgb(t.before)}}#${t.id}.hit{background:${rgb(t.after)}}`).join('\n')}
</style></head><body>
<div id="bar"><button class="t" id="hdr" aria-label="Header" style="left:1000px;top:10px;width:200px;height:60px"></button></div>
<button class="t" id="b1" aria-label="Satu" style="left:100px;top:150px;width:200px;height:80px"></button>
<button class="t" id="b2" aria-label="Dua" style="left:400px;top:150px;width:200px;height:80px"></button>
<input class="t" id="inp" aria-label="Isian" style="left:100px;top:300px;width:300px;height:70px">
<div class="t" id="hov" aria-label="Arahkan" style="left:500px;top:300px;width:200px;height:80px"></div>
<button class="t" id="open" aria-label="Buka" style="left:920px;top:300px;width:200px;height:80px"></button>
<button class="t" id="gone" aria-label="Hapus" style="left:500px;top:2150px;width:200px;height:80px"></button>
<a class="t" id="nav" aria-label="Lanjut" href="/next" style="left:800px;top:2150px;width:200px;height:80px"></a>
<button class="t" id="go" aria-label="Geser" style="left:100px;top:440px;width:200px;height:80px"></button>
<button class="t" id="mover" aria-label="Bergerak" style="left:200px;top:580px;width:180px;height:80px"></button>
<button class="t" id="far" aria-label="Jauh" style="left:100px;top:2000px;width:220px;height:90px"></button>
<div id="dlg" role="dialog"><button class="t" id="dbtn" aria-label="Di dialog" style="left:150px;top:120px;width:200px;height:80px"></button></div>
<script>
const hits = JSON.parse(sessionStorage.hits || '{}');
const hit = id => { if (!hits[id]) { hits[id] = performance.timeOrigin + performance.now(); sessionStorage.hits = JSON.stringify(hits); } document.getElementById(id).classList.add('hit'); };
document.getElementById('gone').addEventListener('click', e => e.currentTarget.remove());
for (const id of ['b1','b2','open','dbtn','go','mover','far','hdr','gone','nav']) document.getElementById(id).addEventListener('pointerdown', () => hit(id));
document.getElementById('inp').addEventListener('input', () => hit('inp'));
document.getElementById('hov').addEventListener('pointerenter', () => hit('hov'));
document.getElementById('open').addEventListener('click', () => document.getElementById('dlg').classList.add('on'));
document.getElementById('dbtn').addEventListener('click', () => setTimeout(() => document.getElementById('dlg').classList.remove('on'), 700));
document.getElementById('go').addEventListener('click', () => document.getElementById('mover').classList.add('moved'));
</script></body></html>`;

/** Record the calibration scenario; returns trace + video paths. */
async function record(browser: Browser, dir: string, viewport: { width: number; height: number }, video: { width: number; height: number }) {
  const ctx = await browser.newContext({ viewport, recordVideo: { dir, size: video } });
  await ctx.route(SITE + '**', r => r.fulfill({ contentType: 'text/html', body: r.request().url().endsWith('/next')
    ? '<!doctype html><title>Berikutnya</title><body style="background:#fff;font:20px sans-serif"><p>Halaman berikutnya</p><script>window.hits=sessionStorage.hits</script>' : HTML }));
  // With trace:'on' (REPLAY_RECORD=1) the runner already traces every context: replace that trace with ours.
  // (after saving ours it is restarted, so the runner can stop it when the context closes).
  let replaced = false;
  await ctx.tracing.start({ screenshots: true, snapshots: true }).catch(async (e: Error) => {
    if (!/already started/i.test(e.message)) throw e;
    replaced = true;
    await ctx.tracing.stop();
    await ctx.tracing.start({ screenshots: true, snapshots: true });
  });
  const page = await ctx.newPage();
  await page.goto(SITE);
  await page.waitForTimeout(800);
  await page.locator('#b1').click();
  await page.locator('#b2').click();
  await page.waitForTimeout(1200);
  await page.locator('#inp').fill('halo');
  await page.waitForTimeout(1200);
  await page.locator('#hov').hover();
  await page.waitForTimeout(2500);
  await page.locator('#open').click();
  await page.locator('#dbtn').click();
  await page.waitForTimeout(1500);
  await page.locator('#go').click();
  await page.locator('#mover').click();
  await page.waitForTimeout(1200);
  await page.locator('#far').click();
  await page.waitForTimeout(1200);
  await page.locator('#hdr').click();
  await page.waitForTimeout(1200);
  await page.locator('#gone').click();
  await page.waitForTimeout(1200);
  await page.locator('#nav').click();
  await page.waitForURL('**/next');
  await page.waitForTimeout(1200);
  const hits = JSON.parse(await page.evaluate(() => sessionStorage.hits || '{}')) as Record<string, number>;
  const trace = path.join(dir, 'trace.zip');
  await ctx.tracing.stop({ path: trace });
  if (replaced) await ctx.tracing.start({ screenshots: true, snapshots: true });
  const vid = page.video()!;
  await ctx.close();
  return { trace, video: await vid.path(), hits };
}

/** Run the kit's trace_capture on the trace (same code collect.py runs). */
function kit(trace: string): { steps: GuideStep[]; videoStart: string | null } {
  const py = 'import json,sys; sys.path.insert(0,sys.argv[1]); from trace_capture import capture; r=capture(sys.argv[2]); '
    + 'print(json.dumps({"steps":(r["guide"] or {}).get("steps",[]),"videoStart":r["videoStart"]}))';
  const out = execFileSync('python3', ['-c', py, path.resolve('scripts'), trace], { encoding: 'utf8', maxBuffer: 64 << 20 });
  return JSON.parse(out);
}

interface Found { x: number; y: number; w: number; h: number; n: number }
/** Decoded video in a Chromium page: seek + colour search (the Player decodes with the same engine). */
async function videoProbe(page: Page, file: string) {
  await page.route('http://probe.test/**', r => r.request().url().endsWith('.webm')
    ? r.fulfill({ contentType: 'video/webm', body: readFileSync(file) })
    : r.fulfill({ contentType: 'text/html', body: '<video muted preload="auto"></video><canvas></canvas>' }));
  await page.goto('http://probe.test/');
  // a blob URL is fully seekable (route.fulfill does not answer range requests)
  await page.evaluate(async () => { const b = await (await fetch('v.webm')).blob(); document.querySelector('video')!.src = URL.createObjectURL(b); });
  await page.waitForFunction(() => (document.querySelector('video') as HTMLVideoElement).readyState >= 2);
  const meta = await page.evaluate(() => { const v = document.querySelector('video')!; return { w: v.videoWidth, h: v.videoHeight, duration: v.duration }; });
  /** Bounding boxes (video px) of pixels within `tol` of each colour, at video time t. */
  const find = (t: number, colors: Record<string, RGB>, tol = 36) => page.evaluate(async ({ t, colors, tol }) => {
    const v = document.querySelector('video')!; const c = document.querySelector('canvas')!;
    if (Math.abs(v.currentTime - t) > 1e-4) {
      // wait for the seek *and* the new frame being presented (drawImage right after 'seeked' can still give the old one)
      const shown = new Promise<void>(r => { v.requestVideoFrameCallback(() => r()); setTimeout(r, 300); });
      const done = new Promise(r => v.addEventListener('seeked', r, { once: true }));
      v.currentTime = t; await done; await shown;
    }
    c.width = v.videoWidth; c.height = v.videoHeight;
    const g = c.getContext('2d', { willReadFrequently: true })!; g.drawImage(v, 0, 0);
    const d = g.getImageData(0, 0, c.width, c.height).data;
    const out: Record<string, { x: number; y: number; w: number; h: number; n: number } | null> = {};
    // the target = the solid block of matching pixels: longest run of rows / columns holding at least 30% of the
    // densest one (compression fringes and stray matching pixels elsewhere don't count)
    const run = (counts: Int32Array) => {
      let max = 0; for (const v of counts) if (v > max) max = v;
      let best = [0, -1], s = -1;
      for (let i = 0; i <= counts.length; i++) {
        if (i < counts.length && counts[i] >= max * 0.3 && max > 0) { if (s < 0) s = i; }
        else if (s >= 0) { if (i - s > best[1] - best[0] + 1) best = [s, i - 1]; s = -1; }
      }
      return best;
    };
    for (const [k, [r, gg, b]] of Object.entries(colors)) {
      const cols = new Int32Array(c.width), rows = new Int32Array(c.height); let n = 0;
      for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) {
        const i = (y * c.width + x) * 4;
        if (Math.abs(d[i] - r) <= tol && Math.abs(d[i + 1] - gg) <= tol && Math.abs(d[i + 2] - b) <= tol) { n++; cols[x]++; rows[y]++; }
      }
      const [x0, x1] = run(cols), [y0, y1] = run(rows);
      out[k] = n > 200 && x1 >= x0 && y1 >= y0 ? { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1, n } : null;
    }
    return out;
  }, { t, colors, tol }) as Promise<Record<string, Found | null>>;
  const cache = new Map<string, Promise<Record<string, Found | null>>>();
  const cached = (t: number, colors: Record<string, RGB>) => {
    const k = `${t.toFixed(3)} ${JSON.stringify(colors)}`;
    if (!cache.has(k)) cache.set(k, find(t, colors));
    return cache.get(k)!;
  };
  return { meta, find: cached };
}

const iou = (a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }) => {
  const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)), iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  const i = ix * iy; return i / (a.w * a.h + b.w * b.h - i);
};

export interface StepMeasure {
  id: string; kind: string; action: string;
  show: number; acted: number; hide: number;       // highlight window (video s); acted = step time
  truth: number | null;                             // video time of the DOM event (page clock), mapped with the step origin
  change: number | null;                            // first video frame where the target changed (after colour / gone)
  changeVisible: boolean;                           // this step's highlight is on at that frame
  nextGap: number;                                  // s until the next highlighted action
  iouActed: number | null; offActed: number | null; // box vs target in the frame right before the change (else at `acted`)
  ghostMs: number;                                  // time within the window where the box is not on the target (IoU < 0.5)
  windowMs: number;
}

// The Player before this calibration (kept here to report before/after on the same recording): a fixed
// [waktu - 0.15 s, waktu + 1 s] window (a later step takes over), box percentages of the whole video frame.
type Windows = (steps: GuideStep[], origin: number) => HighlightWindow[];
type Mapping = (step: GuideStep, w: number, h: number) => { x: number; y: number; w: number; h: number } | null;
const legacyWindows: Windows = (steps, origin) => {
  const raw = steps.map((s, index) => ({ s, index, t: (Date.parse(s.waktu) - origin) / 1000 }))
    .filter(x => x.s.viewport && (x.s.box || x.s.point) && Number.isFinite(x.t)).sort((a, b) => a.t - b.t);
  const w = raw.map(x => ({ index: x.index, show: x.t - 0.15, acted: x.t, hide: x.t + 1 }));
  for (let i = 0; i + 1 < w.length; i++) w[i].hide = Math.min(w[i].hide, w[i + 1].show);
  return w;
};
const legacyFrame: Mapping = (step, vw, vh) => {
  const vp = step.viewport, b = step.box;
  return vp && b ? { x: b.x * vw / vp.w, y: b.y * vh / vp.h, w: b.w * vw / vp.w, h: b.h * vh / vp.h } : null;
};
export const MODES: Record<'before' | 'after', { windows: Windows; frame: Mapping }> = {
  before: { windows: legacyWindows, frame: legacyFrame },
  after: { windows: highlightWindows, frame: highlightFrame },
};

/** Full measurement for one recording, for the old and the current Player rules. */
async function measure(browser: Browser, out: string, viewport: { width: number; height: number }, video: { width: number; height: number }) {
  const rec = await record(browser, out, viewport, video);
  const { steps, videoStart } = kit(rec.trace);
  const origin = Date.parse(videoStart || '');
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const probe = await videoProbe(page, rec.video);
  const clamp = (x: number) => Math.min(Math.max(0, x), probe.meta.duration - 0.05);
  const changes = new Map<string, number | null>(), vanished = new Map<string, boolean>();
  const result: Record<string, StepMeasure[]> = {};
  for (const [mode, rules] of Object.entries(MODES)) {
    const wins = rules.windows(steps, origin);
    const res: StepMeasure[] = result[mode] = [];
    for (const t of TARGETS) {
      const si = steps.findIndex(s => s.action !== 'goto' && ((s.text || '').includes(`#${t.id}`) || (s.text || '').includes(labelOf(t.id))));
      const w = wins.find(x => x.index === si);
      const truth = rec.hits[t.id] ? (rec.hits[t.id] - origin) / 1000 : null;
      if (si < 0 || !w) { res.push({ id: t.id, kind: t.kind, action: '-', show: NaN, acted: NaN, hide: NaN, truth, change: null, changeVisible: false, nextGap: Infinity, iouActed: null, offActed: null, ghostMs: NaN, windowMs: 0 }); continue; }
      const step = steps[si];
      const fr = rules.frame(step, probe.meta.w, probe.meta.h);
      const colors = { before: t.before, after: t.after };
      // visual change: first frame (25 fps) showing the "after" colour, or without the target when it was there before
      if (!changes.has(t.id)) {
        const acted = (Date.parse(step.waktu) - origin) / 1000, from = Math.max(0, acted - 0.3);
        const wasThere = !!(await probe.find(clamp(from), colors)).before;
        let change: number | null = null;
        for (let x = from; x <= acted + 1.5; x += 0.02) {
          const f = await probe.find(clamp(x), colors);
          if (f.after || (wasThere && !f.before)) { change = x; vanished.set(t.id, !f.after); break; }
        }
        changes.set(t.id, change);
      }
      const change = changes.get(t.id)!;
      const boxAt = async (x: number) => {
        const f = await probe.find(clamp(x), colors);
        const tg = f.after ?? f.before;
        if (!tg || !fr) return { iou: null, off: null };
        return { iou: iou(fr, tg), off: Math.hypot(fr.x - tg.x, fr.y - tg.y) };
      };
      const a = await boxAt(change === null ? w.acted : vanished.get(t.id) ? change - 0.02 : change);
      let ghost = 0;
      for (let x = w.show + 0.02; x < w.hide; x += 0.04) if (((await boxAt(x)).iou ?? 0) < 0.5) ghost += 40;
      res.push({ id: t.id, kind: t.kind, action: step.action, show: w.show, acted: w.acted, hide: w.hide, truth, change,
        // a target that disappears: the highlight must be on while it is last seen (the frame before)
        changeVisible: change !== null && highlightAt(wins, vanished.get(t.id) ? change - 0.02 : change) === si,
        nextGap: Math.min(Infinity, ...wins.filter(x => x.acted > w.acted).map(x => x.acted - w.acted)),
        iouActed: a.iou, offActed: a.off, ghostMs: ghost, windowMs: Math.round((w.hide - w.show) * 1000) });
    }
  }
  await ctx.close();
  writeFileSync(path.join(out, 'measure.json'), JSON.stringify({ videoStart, video: probe.meta, hits: rec.hits, steps, result }, null, 2));
  return result;
}

// Known, documented misses: the dialog closes 700 ms after its button is clicked (a timer the trace cannot tie
// to the action), so the end of its window shows the fading dialog.
const GHOST_OK: Record<string, number> = { dbtn: 400 };

const LABELS: Record<string, string> = { b1: 'Satu', b2: 'Dua', inp: 'Isian', hov: 'Arahkan', open: 'Buka', dbtn: 'Di dialog', go: 'Geser', mover: 'Bergerak', far: 'Jauh', hdr: 'Header', gone: 'Hapus', nav: 'Lanjut' };
const labelOf = (id: string) => LABELS[id];

const ms = (x: number | null) => x === null || !Number.isFinite(x) ? '-' : `${Math.round(x * 1000)}ms`;
const fmt = (r: StepMeasure) => `${r.id.padEnd(6)} ${r.kind.padEnd(30)} win=[${r.show.toFixed(2)}..${r.hide.toFixed(2)}] acted=${r.acted.toFixed(2)} `
  + `change-acted=${ms(r.change === null ? null : r.change - r.acted)} change-truth=${ms(r.change === null || r.truth === null ? null : r.change - r.truth)} on=${r.changeVisible ? 'Y' : 'N'} `
  + `IoU=${r.iouActed?.toFixed(2) ?? '-'} off=${r.offActed?.toFixed(1) ?? '-'}px ghost=${r.ghostMs}/${r.windowMs}ms`;

test.describe('sorotan video: presisi', () => {
  test.setTimeout(300_000);
  // Frame-timing measurement: on a busy machine a frame can land one slot late (about 1 in 4 runs with REPLAY_RECORD=1).
  test.describe.configure({ retries: 1 });

  for (const [name, viewport, video] of [
    ['viewport = ukuran video', { width: 1280, height: 720 }, { width: 1280, height: 720 }],
    ['rasio viewport ≠ rasio video', { width: 1280, height: 900 }, { width: 800, height: 450 }],
  ] as const) {
    test(name, async ({ browser }, testInfo) => {
      const out = process.env.HL_OUT ? path.resolve(process.env.HL_OUT, testInfo.titlePath.at(-1)!.replace(/\W+/g, '-')) : testInfo.outputPath('hl');
      mkdirSync(out, { recursive: true });
      const result = await measure(browser, out, viewport, video);
      for (const [mode, res] of Object.entries(result)) console.log(`\n${name} (viewport ${viewport.width}x${viewport.height}, video ${video.width}x${video.height}) — ${mode}\n` + res.map(fmt).join('\n'));
      for (const r of result.after) {
        expect.soft(r.change, `${r.id}: visual change found`).not.toBeNull();
        // two actions less than two video frames apart land their effects in the same frames: the later one wins
        if (r.nextGap >= 0.08) expect.soft(r.changeVisible, `${r.id}: highlight on when the target changes`).toBe(true);
        expect.soft(r.iouActed ?? 0, `${r.id}: IoU with the target at its change`).toBeGreaterThanOrEqual(0.8);
        // the box may still be up for a frame after an element leaves (frame slots), never for long
        expect.soft(r.ghostMs, `${r.id}: box off the target within its window`).toBeLessThanOrEqual(GHOST_OK[r.id] ?? 80);
      }
    });
  }
});

// The same recording in the real Player: the overlay must sit on the frame the browser shows, at the right moments.
test('Player: sorotan video mengikuti waktu dan posisi target di video', async ({ browser, page }, testInfo) => {
  test.setTimeout(180_000);
  const dir = testInfo.outputPath('player');
  mkdirSync(dir, { recursive: true });
  const viewport = { width: 1280, height: 900 }, video = { width: 800, height: 450 }; // padded video: the hard case
  const rec = await record(browser, dir, viewport, video);
  const { steps, videoStart } = kit(rec.trace);
  expect(videoStart).toBeTruthy();
  const origin = Date.parse(videoStart!);
  const projectName = `Sorotan ${Date.now().toString(36)}`;
  const up = await uploadRecording({ projectName, title: 'Kalibrasi sorotan', startedAt: videoStart!, videoPath: rec.video, duration: 15_000, guide: { steps: steps as unknown as Record<string, unknown>[], images: {} } });
  await login(page);
  await page.goto(`/recordings/${up.projectId}/${up.runId}`);
  const vid = page.locator('.rp-video video');
  await expect.poll(() => vid.evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThanOrEqual(1);
  const wins = highlightWindows(steps, origin);
  const seek = (t: number) => vid.evaluate(async (v: HTMLVideoElement, t: number) => {
    v.pause(); const done = new Promise(r => v.addEventListener('seeked', r, { once: true })); v.currentTime = t; await done;
  }, t);
  const layer = page.locator('.vh-layer');
  for (const id of ['hov', 'far', 'hdr', 'gone']) {
    const si = steps.findIndex(s => s.text.includes(`#${id}`));
    const step = steps[si], w = wins.find(x => x.index === si)!;
    await test.step(`langkah ${step.n} (#${id})`, async () => {
      await seek(w.acted + 0.02);
      await expect(layer).toHaveClass(/\bon\b/);
      await expect(layer).toHaveAttribute('data-step', String(step.n));
      // the box: the video's displayed frame (object-fit: contain) -> viewport share -> highlightGeometry box
      const got = await layer.locator('.gd-hl').evaluate(el => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
      const v = await vid.evaluate((el: HTMLVideoElement) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, vw: el.videoWidth, vh: el.videoHeight }; });
      const k = Math.min(v.w / v.vw, v.h / v.vh), fw = v.vw * k, fh = v.vh * k, fx = v.x + (v.w - fw) / 2, fy = v.y + (v.h - fh) / 2;
      const share = viewportInVideo(step, v.vw, v.vh), g = highlightGeometry(step).box!, vp = step.viewport!;
      const want = { x: fx + g.x / vp.w * fw * share.w, y: fy + g.y / vp.h * fh * share.h, w: g.w / vp.w * fw * share.w, h: g.h / vp.h * fh * share.h };
      for (const c of ['x', 'y', 'w', 'h'] as const) expect(Math.abs(got[c] - want[c]), `${c}: ${got[c]} vs ${want[c]}`).toBeLessThan(1.5);
      // the label chip does not cover the box
      const chip = await layer.locator('.vh-chip').evaluate(el => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
      const overlap = Math.max(0, Math.min(chip.x + chip.w, got.x + got.w) - Math.max(chip.x, got.x)) * Math.max(0, Math.min(chip.y + chip.h, got.y + got.h) - Math.max(chip.y, got.y));
      expect(overlap, `chip ${JSON.stringify(chip)} over box ${JSON.stringify(got)} (${chipPlacement(step)?.side})`).toBe(0);
    });
  }
  await test.step('target removed by its click: no box after it is gone', async () => {
    const si = steps.findIndex(s => s.text.includes('#gone'));
    const w = wins.find(x => x.index === si)!;
    expect(steps[si].boxUntil).toBeTruthy();
    await seek(w.acted + 0.5); // inside the old fixed 1 s tail
    await expect(layer).not.toHaveClass(/\bon\b/);
  });
});

