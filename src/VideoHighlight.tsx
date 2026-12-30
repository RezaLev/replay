import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { GuideData, GuideStep } from '../shared/guide.ts';
import { chipPlacement, highlightAt, highlightable, highlightWindows, videoStep, viewportInVideo } from '../shared/highlight.ts';
import { Highlight } from './GuideView.tsx';

export const hasGuideMarks = (g: GuideData | null | undefined) => !!g?.steps.some(highlightable);

interface Rect { left: number; top: number; width: number; height: number }
interface Frame extends Rect { vw: number; vh: number }

const isTall = (s: GuideStep) => !!s.viewport && s.viewport.h > s.viewport.w;

/** Where the label chip goes (see chipPlacement): next to the target, never over it, inside the frame. */
function chipPos(s: GuideStep): React.CSSProperties {
  const c = chipPlacement(s);
  if (!c) return {};
  const pct = (v: number) => `${v * 100}%`;
  const v: React.CSSProperties = c.side === 'above' ? { bottom: pct(c.y), marginBottom: c.gap } : { top: pct(c.y), marginTop: c.gap };
  // a phone screen is narrow: the label may use all of it (and wrap), but never leaves the frame
  v.maxWidth = `min(${isTall(videoStep(s)) ? 100 : 70}%, calc(${pct(1 - c.x)} - 4px))`;
  return { ...v, ...(c.align === 'right' ? { right: pct(c.x) } : { left: pct(c.x) }) };
}

/**
 * Draws guide step highlights over the <video>, exactly on the displayed frame: object-fit: contain
 * letterboxing is subtracted, and the overlay covers only the part of the video frame the page's viewport
 * was recorded into (Playwright pads a screencast that does not fill the video size at the right/bottom).
 * Step time -> video time uses the same `origin` as the event offsets (shared/highlight.ts has the timing
 * rules). React state only changes when the visible step changes.
 */
export default function VideoHighlight({ videoRef, guide, origin }: { videoRef: RefObject<HTMLVideoElement | null>; guide: GuideData; origin: number }) {
  const wins = useMemo(() => highlightWindows(guide.steps, origin), [guide, origin]);
  const [frame, setFrame] = useState<Frame | null>(null);
  const [shown, setShown] = useState(-1);
  const [on, setOn] = useState(false);
  const activeRef = useRef(-1);

  useEffect(() => {
    const el = videoRef.current; if (!el) return;
    const measure = () => {
      const cw = el.clientWidth, ch = el.clientHeight, vw = el.videoWidth, vh = el.videoHeight;
      if (!cw || !ch || !vw || !vh) { setFrame(null); return; }
      const k = Math.min(cw / vw, ch / vh), width = vw * k, height = vh * k;
      const r = { left: el.offsetLeft + (cw - width) / 2, top: el.offsetTop + (ch - height) / 2, width, height, vw, vh };
      setFrame(p => p && p.vw === vw && p.vh === vh && Math.abs(p.left - r.left) < .5 && Math.abs(p.top - r.top) < .5 && Math.abs(p.width - r.width) < .5 && Math.abs(p.height - r.height) < .5 ? p : r);
    };
    const ro = new ResizeObserver(measure); ro.observe(el);
    el.addEventListener('loadedmetadata', measure); el.addEventListener('resize', measure);
    measure();
    return () => { ro.disconnect(); el.removeEventListener('loadedmetadata', measure); el.removeEventListener('resize', measure); };
  }, [videoRef]);

  useEffect(() => {
    const el = videoRef.current; if (!el) return;
    const update = () => {
      const idx = highlightAt(wins, el.currentTime);
      if (idx === activeRef.current) return;
      activeRef.current = idx;
      if (idx >= 0) { setShown(idx); setOn(true); } else setOn(false);
    };
    const hasRvfc = typeof el.requestVideoFrameCallback === 'function';
    let id = 0, running = false;
    const tick = () => { update(); if (!el.paused && !el.ended) schedule(); else running = false; };
    const schedule = () => { id = hasRvfc ? el.requestVideoFrameCallback(tick) : requestAnimationFrame(tick); };
    const start = () => { if (!running && !el.paused && !el.ended) { running = true; schedule(); } };
    const stop = () => { if (running) { if (hasRvfc) el.cancelVideoFrameCallback(id); else cancelAnimationFrame(id); running = false; } update(); };
    const evs = ['timeupdate', 'seeking', 'seeked', 'loadedmetadata'] as const;
    for (const e of evs) el.addEventListener(e, update);
    el.addEventListener('play', start); el.addEventListener('playing', start);
    el.addEventListener('pause', stop); el.addEventListener('ended', stop);
    activeRef.current = -1; update(); start();
    return () => {
      for (const e of evs) el.removeEventListener(e, update);
      el.removeEventListener('play', start); el.removeEventListener('playing', start);
      el.removeEventListener('pause', stop); el.removeEventListener('ended', stop);
      if (running) { if (hasRvfc) el.cancelVideoFrameCallback(id); else cancelAnimationFrame(id); }
    };
  }, [videoRef, wins]);

  const cur = shown >= 0 ? guide.steps[shown] : null;
  if (!frame || !cur) return null;
  const share = viewportInVideo(cur, frame.vw, frame.vh);
  const rect: Rect = { left: frame.left, top: frame.top, width: frame.width * share.w, height: frame.height * share.h };
  return <div className={`vh-layer${on ? ' on' : ''}`} style={rect} aria-hidden="true" data-step={cur.n}>
    {!cur.outline && <Highlight step={videoStep(cur)} />}
    <span className={`vh-chip${isTall(videoStep(cur)) ? ' is-tall' : ''}`} style={chipPos(cur)}><b>{cur.n}</b>{cur.text}</span>
  </div>;
}
