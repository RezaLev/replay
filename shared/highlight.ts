/**
 * Video highlight ("sorotan video") timing + geometry, shared by src/VideoHighlight.tsx and the
 * calibration e2e (e2e/highlight-precision.spec.ts, which measures both against recorded videos).
 *
 * Timing (video seconds; origin = wall-clock ms of video time 0, i.e. the run's videoStart):
 *   step.waktu    = the moment the action reached the page ("performing click action"), so the visible effect
 *                   (pressed state, typed value) shows in the video ~20-60 ms later (next frame at 25 fps).
 *   step.boxFrom  = optional: first frame in which the target is where the box is (it was scrolled into view,
 *                   was moving or appearing); before it the video still shows it elsewhere.
 *   step.outline  = optional: the video itself shows the outline, this many ms before waktu; the player adds the label.
 *   step.boxUntil = optional: first frame without the target (the action removed it / loaded a new page).
 * Old recordings without boxFrom/boxUntil keep the plain LEAD/TAIL window around waktu.
 *
 * Geometry: Playwright's video is the page screencast scaled to fit the video size *without upscaling*,
 * drawn at the top-left and padded with grey on the right/bottom (ffmpeg pad=W:H:0:0). `step.frame` is the
 * screencast frame size (px) the viewport was captured at, so the viewport covers frame.w x frame.h of the
 * video; without it (older kits) the same rule is applied with a device scale factor of 1.
 */
import type { GuideStep } from './guide.ts';

export const LEAD = 0.15;  // s the box shows before the action (where the pointer is about to go)
export const TAIL = 1.0;   // s it stays after the action
export const HOLD = 0.1;   // s a step keeps the highlight after its action before the next step may take over,
                           // so that its visible effect (one or two frames later) is shown with it
export const SLACK = 0.04; // s: ffmpeg resamples the screencast to 25 fps, so a frame can land up to one 40 ms slot
                           // away from the moment it was painted

export interface HighlightWindow { index: number; show: number; acted: number; hide: number }

const sec = (iso: string | null | undefined, origin: number): number | null => {
  if (!iso) return null;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? (t - origin) / 1000 : null;
};

/** The step with its marks where the video shows them (the guide picture may be scrolled differently, see videoBox). */
export function videoStep(s: GuideStep): GuideStep {
  const b = s.videoBox;
  if (b === undefined) return s;
  return { ...s, viewport: s.videoViewport ?? s.viewport, box: b, point: b && s.point ? { x: b.x + b.w / 2, y: b.y + b.h / 2 } : null, videoBox: undefined };
}

/** Steps that can be highlighted in the video: in the video's page, with a viewport and a box or point. */
export const highlightable = (step: GuideStep) => {
  const s = videoStep(step);
  return s.inVideo !== false && !!s.viewport && !!(s.box || s.point);
};

/**
 * When each step's highlight is on, in video seconds; windows never overlap (sorted by time) and empty
 * ones are left out.
 */
export function highlightWindows(steps: GuideStep[], origin: number): HighlightWindow[] {
  const raw = steps
    .map((s, index) => ({ index, s, t: sec(s.waktu, origin) }))
    .filter((x): x is { index: number; s: GuideStep; t: number } => highlightable(x.s) && x.t !== null)
    .sort((a, b) => a.t - b.t);
  const wins = raw.map((x, i) => {
    const outline = x.s.outline ? x.s.outline / 1000 : 0; // drawn in the video: the label comes and goes with it
    let show = x.t - (outline || LEAD);
    const from = sec(x.s.boxFrom, origin);
    if (from !== null) show = Math.max(show, from - SLACK);
    // the previous action's effect shows a frame or two after it: let it be seen with its own highlight
    const prev = raw[i - 1];
    if (prev && !outline) show = Math.max(show, Math.min(prev.t + HOLD, x.t));
    let hide = x.t + TAIL;
    const until = sec(x.s.boxUntil, origin);
    if (until !== null) hide = Math.min(hide, until + SLACK);
    return { index: x.index, show, acted: x.t, hide };
  });
  for (let i = 0; i + 1 < wins.length; i++) wins[i].hide = Math.min(wins[i].hide, wins[i + 1].show);
  // a target that came into place only at boxFrom needs a frame there: when the next step takes over sooner the video
  // still shows the old scroll position, and the box would point at the wrong thing
  return wins.filter(w => {
    const from = sec(steps[w.index].boxFrom, origin);
    return w.hide > w.show && (from === null || w.hide >= from + SLACK);
  });
}

/** Index (into guide.steps) of the step whose highlight is on at video time c, or -1. */
export function highlightAt(wins: HighlightWindow[], c: number): number {
  for (const w of wins) if (c >= w.show && c < w.hide) return w.index;
  return -1;
}

/** Share (0..1) of the video frame's width/height the step's viewport covers, anchored at the top-left. */
export function viewportInVideo(step: GuideStep, videoW: number, videoH: number): { w: number; h: number } {
  if (!videoW || !videoH) return { w: 1, h: 1 };
  const f = step.frame;
  if (f && f.w > 0 && f.h > 0) return { w: Math.min(1, f.w / videoW), h: Math.min(1, f.h / videoH) };
  const vp = videoStep(step).viewport;
  if (!vp) return { w: 1, h: 1 };
  const k = Math.min(1, videoW / vp.w, videoH / vp.h);
  // within a pixel of the whole frame: treat as exact (Playwright rounds sizes down to even numbers)
  const w = (vp.w * k) / videoW, h = (vp.h * k) / videoH;
  return { w: w > 1 - 2 / videoW ? 1 : w, h: h > 1 - 2 / videoH ? 1 : h };
}

/** Element box of a step in video pixels (frame videoW x videoH), or null. */
export function highlightFrame(step: GuideStep, videoW: number, videoH: number): { x: number; y: number; w: number; h: number } | null {
  const { viewport: vp, box: b } = videoStep(step);
  if (!vp || !b) return null;
  const share = viewportInVideo(step, videoW, videoH);
  const kx = (videoW * share.w) / vp.w, ky = (videoH * share.h) / vp.h;
  return { x: b.x * kx, y: b.y * ky, w: b.w * kx, h: b.h * ky };
}

/** Clearance (CSS px of the overlay) between the label chip and the box / click-point ring it labels. */
export const CHIP_GAP = 8;
export const CHIP_RING_GAP = 32; // the ring (VideoHighlight .gd-ring) reaches ~28 px around the point

/**
 * Label chip placement as fractions of the viewport + a pixel gap, never over the target: above it when there
 * is room (top share > 0.14), else below it, else (target as tall as the frame) inside its top edge;
 * left-aligned with it, or right-aligned in the right half.
 */
export function chipPlacement(original: GuideStep): { side: 'above' | 'below' | 'inside'; y: number; gap: number; align: 'left' | 'right'; x: number } | null {
  const step = videoStep(original), vp = step.viewport;
  const b = step.box ?? (step.point ? { x: step.point.x, y: step.point.y, w: 0, h: 0 } : null);
  if (!vp || !b) return null;
  const gap = step.box ? CHIP_GAP : CHIP_RING_GAP;
  const top = b.y / vp.h, bottom = (b.y + b.h) / vp.h, cx = (b.x + b.w / 2) / vp.w;
  // y: share of the height from the top ('below' / 'inside') or from the bottom ('above')
  const side = top > 0.14 ? 'above' : bottom < 0.9 ? 'below' : 'inside'; // 'inside': the target fills the height
  return {
    side,
    y: side === 'above' ? Math.max(0, 1 - top) : side === 'below' ? bottom : Math.max(0, top),
    gap,
    align: cx > 0.5 ? 'right' : 'left',
    x: cx > 0.5 ? Math.max(0, 1 - (b.x + b.w) / vp.w) : Math.max(0, b.x / vp.w),
  };
}
