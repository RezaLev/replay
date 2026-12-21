import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { GuideData, GuideStep } from '../shared/guide.ts';
import { Highlight } from './GuideView.tsx';

const LEAD = 0.15;   // seconds before the step time
const TAIL = 1.0;    // seconds after the step time

export const hasGuideMarks = (g: GuideData | null | undefined) => !!g?.steps.some(s => s.viewport && (s.box || s.point));

interface Timed { step: GuideStep; t: number }
interface Rect { left: number; top: number; width: number; height: number }

/** Where the label chip goes: above the target when there is room, else below; anchored left/right so it stays in the frame. */
function chipPos(s: GuideStep): React.CSSProperties {
  const vp = s.viewport!;
  const b = s.box ?? (s.point ? { x: s.point.x, y: s.point.y, w: 0, h: 0 } : null);
  if (!b) return {};
  const cx = (b.x + b.w / 2) / vp.w;
  const top = b.y / vp.h, bottom = (b.y + b.h) / vp.h;
  const pad = s.box ? 0 : 0.04;
  const v: React.CSSProperties = top > 0.14 ? { bottom: `${(1 - top + pad) * 100}%`, marginBottom: 8 } : { top: `${Math.min(bottom + pad, 0.95) * 100}%`, marginTop: 8 };
  const h: React.CSSProperties = cx > 0.5 ? { right: `${Math.max(0, 1 - (b.x + b.w) / vp.w) * 100}%` } : { left: `${Math.max(0, b.x / vp.w) * 100}%` };
  return { ...v, ...h };
}

/**
 * Draws guide step highlights over the <video>, exactly on the displayed frame
 * (object-fit: contain letterboxing is subtracted). Step time -> video time uses the
 * same `origin` as the event offsets. React state only changes when the visible step changes.
 */
export default function VideoHighlight({ videoRef, guide, origin }: { videoRef: RefObject<HTMLVideoElement | null>; guide: GuideData; origin: number }) {
  const timed = useMemo<Timed[]>(() => guide.steps
    .filter(s => s.viewport && (s.box || s.point))
    .map(s => ({ step: s, t: (Date.parse(s.waktu) - origin) / 1000 }))
    .filter(x => Number.isFinite(x.t))
    .sort((a, b) => a.t - b.t), [guide, origin]);
  const [rect, setRect] = useState<Rect | null>(null);
  const [shown, setShown] = useState(-1);
  const [on, setOn] = useState(false);
  const activeRef = useRef(-1);

  useEffect(() => {
    const el = videoRef.current; if (!el) return;
    const measure = () => {
      const cw = el.clientWidth, ch = el.clientHeight, vw = el.videoWidth, vh = el.videoHeight;
      if (!cw || !ch || !vw || !vh) { setRect(null); return; }
      const k = Math.min(cw / vw, ch / vh), width = vw * k, height = vh * k;
      const r = { left: el.offsetLeft + (cw - width) / 2, top: el.offsetTop + (ch - height) / 2, width, height };
      setRect(p => p && Math.abs(p.left - r.left) < .5 && Math.abs(p.top - r.top) < .5 && Math.abs(p.width - r.width) < .5 && Math.abs(p.height - r.height) < .5 ? p : r);
    };
    const ro = new ResizeObserver(measure); ro.observe(el);
    el.addEventListener('loadedmetadata', measure); el.addEventListener('resize', measure);
    measure();
    return () => { ro.disconnect(); el.removeEventListener('loadedmetadata', measure); el.removeEventListener('resize', measure); };
  }, [videoRef]);

  useEffect(() => {
    const el = videoRef.current; if (!el) return;
    const update = () => {
      const c = el.currentTime;
      let idx = -1;
      for (let i = 0; i < timed.length; i++) { if (timed[i].t - LEAD > c) break; if (c <= timed[i].t + TAIL) idx = i; }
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
    update(); start();
    return () => {
      for (const e of evs) el.removeEventListener(e, update);
      el.removeEventListener('play', start); el.removeEventListener('playing', start);
      el.removeEventListener('pause', stop); el.removeEventListener('ended', stop);
      if (running) { if (hasRvfc) el.cancelVideoFrameCallback(id); else cancelAnimationFrame(id); }
    };
  }, [videoRef, timed]);

  const cur = shown >= 0 ? timed[shown]?.step : null;
  if (!rect || !cur) return null;
  return <div className={`vh-layer${on ? ' on' : ''}`} style={rect} aria-hidden="true">
    <Highlight step={cur} />
    <span className="vh-chip" style={chipPos(cur)}><b>{cur.n}</b>{cur.text}</span>
  </div>;
}
