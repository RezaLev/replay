import React, { memo, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import './styles/video-player.css';
import { Icon } from './icons.tsx';
import { pref } from './pref.ts';
import { PlaylistPanel, autoplayPending, type PlaylistController, type PlaylistItem } from './Playlist.tsx';
import VideoHighlight from './VideoHighlight.tsx';
import { formatTimeMs } from './utils.tsx';
import type { ReplayEvent } from './types';
import type { GuideData } from '../shared/guide.ts';

// The Player's own video controls, over the bottom of the video like YouTube: one timeline (seek bar + step/request/error
// marks) and one control row. Shown while paused or when the pointer moves over the video; hidden while playing.

export type MarkKind = 'step' | 'net' | 'err';
export interface TimelineMark { kind: MarkKind; at: number; label: string; /** Index in the step list. */ step?: number }
export interface VideoPlayerHandle { focus: () => void; toggleFull: () => void }

interface VideoPlayerProps {
  ref?: React.Ref<VideoPlayerHandle>;
  videoRef: RefObject<HTMLVideoElement | null>;
  src: string;
  /** Shown top left in fullscreen, together with the controls. */
  title: string;
  /** False while the Panduan view is shown (the player stays mounted but hidden). */
  active: boolean;
  /** Guide with drawable boxes, or null: no Sorotan button. */
  guide: GuideData | null;
  origin: number;
  highlight: boolean;
  onToggleHighlight: () => void;
  now: number;
  duration: number | null;
  /** Length of the timeline in seconds (falls back to the last event while the duration is unknown). */
  total: number;
  marks: TimelineMark[];
  /** Native-app recording: no Request marks to toggle. */
  noNetwork?: boolean;
  steps: ReplayEvent[];
  activeStep: number;
  onStep: (i: number) => void;
  onSeek: (sec: number) => void;
  rate: number;
  rates: number[];
  onRate: (r: number) => void;
  onLoadedMetadata: (el: HTMLVideoElement) => void;
  onTime: (sec: number) => void;
  /** The list this recording was opened from; null = no previous/next video and no list button. */
  playlist: PlaylistController | null;
}

const KINDS: { kind: MarkKind; label: string }[] = [
  { kind: 'step', label: 'Langkah' },
  { kind: 'net', label: 'Request' },
  { kind: 'err', label: 'Error' },
];
const HIDDEN_KEY = 'replay.timelineHidden';
const readHidden = (): Set<MarkKind> => new Set((pref.get(HIDDEN_KEY) || '').split(',').filter((k): k is MarkKind => KINDS.some(x => x.kind === k)));
/** Pointer distance (px) within which a mark is named in the tooltip and a click lands exactly on it. */
const SNAP_PX = 5;
const IDLE_MS = 2500;

/** Set when a playlist moves on while in fullscreen, so the next recording opens in fullscreen too. */
let carryFull = false;

const Marks = memo(function Marks({ marks, total }: { marks: TimelineMark[]; total: number }) {
  return <>{marks.map((m, i) => <span key={i} className={`vp-mark vp-mark-${m.kind}`} style={{ left: `${Math.min(100, (m.at / total) * 100)}%` }} />)}</>;
});

function hasAudio(el: HTMLVideoElement): boolean {
  const v = el as HTMLVideoElement & { mozHasAudio?: boolean; webkitAudioDecodedByteCount?: number; audioTracks?: { length: number } };
  return !!v.mozHasAudio || !!v.webkitAudioDecodedByteCount || !!v.audioTracks?.length;
}

export default function VideoPlayer(p: VideoPlayerProps) {
  const { videoRef, src, total, marks, onSeek, onStep, playlist: pl } = p;
  const shellRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLSpanElement>(null);
  const [playing, setPlaying] = useState(false);
  const [started, setStarted] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [failed, setFailed] = useState(false);
  const [audio, setAudio] = useState(false);
  const [muted, setMuted] = useState(false);
  const [buffered, setBuffered] = useState<[number, number][]>([]);
  const [hidden, setHidden] = useState(readHidden);
  const [full, setFull] = useState(() => carryFull);
  const [idle, setIdle] = useState(false);
  const [listOpen, setListOpen] = useState(false);
  const showList = full && listOpen && !!pl;
  const [covering, setCovering] = useState(false);
  const [hover, setHover] = useState<{ x: number; width: number } | null>(null);
  const [scrub, setScrub] = useState<number | null>(null);
  const drag = useRef<{ id: number; x: number; moved: boolean; resume: boolean } | null>(null);
  const pendingSeek = useRef<number | null>(null);
  const idleTimer = useRef<number | undefined>(undefined);
  const wokeByTouch = useRef(false);

  const shown = useMemo(() => marks.filter(m => !hidden.has(m.kind)), [marks, hidden]);
  const counts = useMemo(() => ({ step: 0, net: 0, err: 0, ...Object.fromEntries(KINDS.map(k => [k.kind, marks.filter(m => m.kind === k.kind).length])) }), [marks]);
  const at = scrub ?? p.now;
  const pct = (sec: number) => `${Math.max(0, Math.min(100, (sec / total) * 100))}%`;

  const toggleKind = (k: MarkKind) => setHidden(prev => {
    const next = new Set(prev);
    if (!next.delete(k)) next.add(k);
    pref.set(HIDDEN_KEY, [...next].join(','));
    return next;
  });

  const togglePlay = () => {
    const el = videoRef.current; if (!el) return;
    if (el.paused || el.ended) el.play()?.catch(() => {}); else el.pause();
  };

  /** Previous/next video and rows of the fullscreen list: start playing, and stay in fullscreen if we are in it. */
  const playItem = (item: PlaylistItem) => {
    if (item.runId === pl?.data.currentId) { setListOpen(false); return; }
    carryFull = full;
    pl?.play(item, !!videoRef.current?.muted);
  };

  /* ---- video state ---- */
  useEffect(() => {
    const el = videoRef.current; if (!el) return;
    const sync = () => { setPlaying(!el.paused && !el.ended); if (!el.paused) setStarted(true); };
    const ready = () => { setWaiting(false); setFailed(false); };
    const stall = () => setWaiting(true);
    const progress = () => setBuffered(Array.from({ length: el.buffered.length }, (_, i) => [el.buffered.start(i), el.buffered.end(i)]));
    const volume = () => setMuted(el.muted || el.volume === 0);
    const time = () => { if (hasAudio(el)) setAudio(true); progress(); };
    const error = () => { setFailed(true); setWaiting(false); };
    // While scrubbing, one seek is in flight at a time; the latest position wins.
    const seeked = () => {
      setWaiting(false);
      const next = pendingSeek.current; pendingSeek.current = null;
      if (next !== null) el.currentTime = next;
    };
    const on: [string, () => void][] = [
      ['play', sync], ['playing', sync], ['pause', sync], ['ended', sync], ['playing', ready], ['canplay', ready], ['waiting', stall],
      ['progress', progress], ['loadedmetadata', progress], ['timeupdate', time], ['volumechange', volume], ['seeked', seeked], ['error', error],
    ];
    for (const [type, fn] of on) el.addEventListener(type, fn);
    sync(); volume(); progress();
    if (el.error) error();
    return () => { for (const [type, fn] of on) el.removeEventListener(type, fn); };
  }, [videoRef, src]);

  /* ---- fullscreen ----
     The player fills the window by CSS and the whole document goes fullscreen (not the <video>), so highlights and
     controls stay, and a playlist can open the next recording without leaving fullscreen. Browsers without the
     Fullscreen API for pages (iPhone) still get the window-filling player. */
  const enterFull = () => { setListOpen(false); setFull(true); document.documentElement.requestFullscreen?.()?.catch(() => {}); };
  const exitFull = () => { setFull(false); if (document.fullscreenElement) document.exitFullscreen().catch(() => {}); };
  const toggleFull = () => (full ? exitFull() : enterFull());

  /** Pointer gone or resting: controls hide while playing, and also while paused if they cover the highlighted element. */
  const rest = useCallback(() => {
    const box = shellRef.current?.querySelector('.vh-layer.on .gd-hl')?.getBoundingClientRect();
    const track = trackRef.current?.getBoundingClientRect();
    const name = titleRef.current?.getBoundingClientRect();
    setCovering(!!box && ((!!track && box.bottom > track.top) || (!!name && box.top < name.bottom && box.left < name.right)));
    setIdle(true);
  }, []);
  const wake = useCallback(() => {
    setIdle(false);
    window.clearTimeout(idleTimer.current);
    // A mouse resting on the controls keeps them open (touch leaves a stale :hover, so only where hover is real).
    idleTimer.current = window.setTimeout(() => {
      if (window.matchMedia('(hover: hover)').matches && barRef.current?.matches(':hover')) wake(); else rest();
    }, IDLE_MS);
  }, [rest]);

  useImperativeHandle(p.ref, () => ({ focus: () => shellRef.current?.focus(), toggleFull }));

  useEffect(() => {
    carryFull = false;
    return () => {
      window.clearTimeout(idleTimer.current);
      if (autoplayPending()) return; // the playlist is opening the next recording
      carryFull = false;
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    };
  }, []);

  // Starting playback, jumping while paused and using the keyboard show the controls for a moment.
  useEffect(() => { if (playing) wake(); }, [playing, wake]);
  useEffect(() => { if (!playing) wake(); }, [playing, p.now, wake]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (!(e.target as HTMLElement | null)?.closest?.('input, textarea')) wake(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [wake]);

  // Without the Fullscreen API Escape reaches the page: it closes the list first, then the player.
  const onEscape = useRef(() => {});
  onEscape.current = () => { if (showList) setListOpen(false); else setFull(false); };

  useLayoutEffect(() => {
    if (!full) return;
    const shell = shellRef.current;
    document.documentElement.classList.add('vp-lock');
    if (!shell?.contains(document.activeElement)) shell?.focus();
    const onChange = () => { if (!document.fullscreenElement) setFull(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !document.fullscreenElement) onEscape.current(); };
    // The page behind the player is covered: keep keyboard focus inside.
    const onFocus = (e: FocusEvent) => { if (shell && !shell.contains(e.target as Node)) shell.focus(); };
    document.addEventListener('fullscreenchange', onChange);
    window.addEventListener('keydown', onKey);
    document.addEventListener('focusin', onFocus);
    return () => {
      document.documentElement.classList.remove('vp-lock');
      document.removeEventListener('fullscreenchange', onChange);
      window.removeEventListener('keydown', onKey);
      document.removeEventListener('focusin', onFocus);
    };
  }, [full]);

  /* ---- timeline: click, drag, hover ---- */
  const locate = (clientX: number) => {
    const r = trackRef.current!.getBoundingClientRect();
    const x = Math.max(0, Math.min(r.width, clientX - r.left));
    return { x, width: r.width, sec: r.width ? (x / r.width) * total : 0 };
  };
  /** Marks under the pointer, nearest first; steps before errors before requests at the same distance. */
  const near = (x: number, width: number) => shown
    .map(m => ({ m, d: Math.abs((Math.min(m.at, total) / total) * width - x) }))
    .filter(v => v.d <= SNAP_PX)
    .sort((a, b) => Math.round(a.d) - Math.round(b.d) || 'step err net'.indexOf(a.m.kind) - 'step err net'.indexOf(b.m.kind))
    .map(v => v.m);

  const scrubTo = (sec: number) => {
    setScrub(sec);
    const el = videoRef.current; if (!el || el.readyState < 1) return;
    const target = Math.min(sec, Math.max(0, (Number.isFinite(el.duration) ? el.duration : total) - .1));
    if (el.seeking) pendingSeek.current = target; else el.currentTime = target;
  };
  const onDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const el = videoRef.current; if (!el) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { id: e.pointerId, x: e.clientX, moved: false, resume: !el.paused && !el.ended };
    const l = locate(e.clientX);
    setHover({ x: l.x, width: l.width });
  };
  const onMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const l = locate(e.clientX);
    const d = drag.current;
    if (d || e.pointerType !== 'touch') setHover({ x: l.x, width: l.width });
    if (!d || d.id !== e.pointerId) return;
    if (!d.moved && Math.abs(e.clientX - d.x) < 4) return;
    if (!d.moved) { d.moved = true; videoRef.current?.pause(); }
    scrubTo(l.sec);
  };
  const onUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current; if (!d || d.id !== e.pointerId) return;
    drag.current = null; pendingSeek.current = null;
    setScrub(null);
    if (e.pointerType === 'touch') setHover(null);
    if (e.type === 'pointercancel' && !d.moved) return;
    const l = locate(e.clientX);
    const hit = d.moved ? undefined : near(l.x, l.width)[0];
    if (hit?.step !== undefined) onStep(hit.step); else onSeek(hit ? hit.at : l.sec);
    if (d.moved && d.resume) videoRef.current?.play()?.catch(() => {});
  };

  const hoverMarks = hover ? near(hover.x, hover.width) : [];
  const hoverSec = hover ? (scrub === null && hoverMarks[0] ? hoverMarks[0].at : (hover.x / (hover.width || 1)) * total) : 0;
  const controlsHidden = idle && !showList && (playing || covering) && scrub === null && !hover;
  const step = p.activeStep >= 0 ? p.steps[p.activeStep] : null;
  const rates = p.rates.includes(p.rate) ? p.rates : [...p.rates, p.rate].sort((x, y) => x - y);

  return <div
    ref={shellRef}
    className={`vp${full ? ' is-full' : ''}${controlsHidden ? ' is-idle' : ''}`}
    role="region"
    aria-label="Pemutar video"
    tabIndex={-1}
    onPointerMove={e => { if (e.pointerType !== 'touch') wake(); }}
    onPointerLeave={e => { if (e.pointerType !== 'touch') rest(); }}
    onPointerDownCapture={e => { wokeByTouch.current = e.pointerType === 'touch' && controlsHidden; wake(); }}
  >
    <div className="rp-video vp-frame">
      {p.guide && p.highlight && p.active && <VideoHighlight videoRef={videoRef} guide={p.guide} origin={p.origin} />}
      <video
        ref={videoRef}
        preload="metadata"
        playsInline
        src={src}
        onClick={() => { if (wokeByTouch.current) { wokeByTouch.current = false; return; } if (showList) setListOpen(false); else togglePlay(); shellRef.current?.focus({ preventScroll: true }); }}
        onDoubleClick={toggleFull}
        onLoadedMetadata={e => p.onLoadedMetadata(e.currentTarget)}
        onTimeUpdate={e => p.onTime(e.currentTarget.currentTime)}
        onEnded={e => { carryFull = full; pl?.onEnded(e.currentTarget.muted); }}
      />
      {failed ? <div className="vp-error" role="alert">
        <strong>Video gagal dimuat</strong>
        <button type="button" className="ui-btn" onClick={() => { setFailed(false); videoRef.current?.load(); }}>Coba lagi</button>
      </div>
        : waiting && playing ? <span className="vp-spinner" aria-hidden="true" />
          : !started && p.now < .05 && <span className="vp-big" aria-hidden="true"><Icon name="play-fill" size={34} /></span>}
    </div>

    {full && <div className="vp-title"><span ref={titleRef} title={p.title}>{p.title}</span></div>}

    {/* A mouse click on a control hands focus back to the player, so Space keeps meaning play/pause. */}
    <div ref={barRef} className="vp-bar" onClick={e => { if (e.detail > 0 && (e.target as HTMLElement).closest('button')) shellRef.current?.focus({ preventScroll: true }); }}>
      <div
        ref={trackRef}
        className={`vp-track${scrub !== null ? ' is-scrubbing' : ''}`}
        role="slider"
        tabIndex={0}
        aria-label="Timeline rekaman"
        aria-valuemin={0}
        aria-valuemax={Math.round(total)}
        aria-valuenow={Math.round(at)}
        aria-valuetext={`${formatTimeMs(at)} dari ${formatTimeMs(total)}`}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
        onPointerLeave={() => { if (!drag.current) setHover(null); }}
        onKeyDown={e => { if (e.key === 'Home' || e.key === 'End') { e.preventDefault(); onSeek(e.key === 'Home' ? 0 : total); } }}
      >
        <div className="vp-rail">
          {buffered.map(([a, b], i) => <span key={i} className="vp-buffered" style={{ left: pct(a), width: pct(b - a) }} />)}
          <span className="vp-fill" style={{ width: pct(at) }} />
        </div>
        <Marks marks={shown} total={total} />
        {hover && <span className="vp-ghost" style={{ left: hover.x }} />}
        <span className="vp-head" style={{ left: pct(at) }} />
        {hover && <div className="vp-tip" aria-hidden="true" style={{ '--x': `${hover.x}px`, '--w': `${hover.width}px` } as React.CSSProperties}>
          <b>{formatTimeMs(hoverSec)}</b>
          {hoverMarks.slice(0, 3).map((m, i) => <span key={i}><i className={`vp-dot vp-dot-${m.kind}`} /><span>{m.label}</span></span>)}
          {hoverMarks.length > 3 && <small>+{hoverMarks.length - 3} lainnya</small>}
        </div>}
      </div>

      <div className="vp-controls">
        {pl && <button type="button" className="vp-btn" aria-label="Video sebelumnya" title={pl.prev ? `Video sebelumnya: ${pl.prev.name}` : 'Tidak ada video sebelumnya'} disabled={!pl.prev} onClick={() => pl.prev && playItem(pl.prev)}><Icon name="step-back" size={18} /></button>}
        <button type="button" className="vp-btn vp-play" aria-label={playing ? 'Jeda' : 'Putar'} title={`${playing ? 'Jeda' : 'Putar'} (Spasi)`} onClick={togglePlay}><Icon name={playing ? 'pause' : 'play-fill'} size={20} /></button>
        {pl && <button type="button" className="vp-btn" aria-label="Video berikutnya" title={pl.next ? `Video berikutnya: ${pl.next.name}` : 'Tidak ada video berikutnya'} disabled={!pl.next} onClick={() => pl.next && playItem(pl.next)}><Icon name="step-forward" size={18} /></button>}
        <span className="vp-time"><strong>{formatTimeMs(at)}</strong><span className="vp-total"> / {p.duration == null ? '--:--.---' : formatTimeMs(p.duration)}</span></span>
        <span className="vp-caption" aria-live="polite" title={step?.langkah}>
          {p.steps.length > 0 && <><strong>Langkah {p.activeStep >= 0 ? p.activeStep + 1 : '–'} dari {p.steps.length}</strong>{step && <><span aria-hidden="true"> · </span>{step.langkah}</>}</>}
        </span>
        <span className="vp-legend" role="group" aria-label="Penanda di timeline">
          {KINDS.filter(k => !(p.noNetwork && k.kind === 'net')).map(k => <button key={k.kind} type="button" aria-label={k.label} aria-pressed={!hidden.has(k.kind)} title={`${hidden.has(k.kind) ? 'Tampilkan' : 'Sembunyikan'} penanda ${k.label} (${counts[k.kind]})`} onClick={() => toggleKind(k.kind)}>
            <i className={`vp-dot vp-dot-${k.kind}`} /><span>{k.label}</span><em>{counts[k.kind]}</em>
          </button>)}
        </span>
        <select className="vp-rate" aria-label="Kecepatan putar" title="Kecepatan putar (< >)" value={p.rate} onChange={e => { p.onRate(Number(e.target.value)); shellRef.current?.focus({ preventScroll: true }); }}>{rates.map(r => <option key={r} value={r}>{r}×</option>)}</select>
        {p.guide && <button type="button" className="vp-btn vp-hl" aria-label="Sorotan" aria-pressed={p.highlight} title="Sorotan langkah di atas video (H)" onClick={p.onToggleHighlight}><Icon name={p.highlight ? 'eye' : 'eye-off'} size={17} /><span>Sorotan</span></button>}
        {audio && <button type="button" className="vp-btn" aria-label={muted ? 'Nyalakan suara' : 'Matikan suara'} title={muted ? 'Nyalakan suara' : 'Matikan suara'} onClick={() => { const el = videoRef.current; if (el) { if (muted && el.volume === 0) el.volume = 1; el.muted = !muted; } }}><Icon name={muted ? 'volume-off' : 'volume'} size={18} /></button>}
        {full && pl && <button type="button" className="vp-btn vp-list-btn" aria-label="Daftar putar" aria-expanded={showList} title={showList ? 'Tutup daftar putar' : 'Buka daftar putar'} onClick={() => setListOpen(v => !v)}><Icon name="list-video" size={18} /></button>}
        <button type="button" className="vp-btn" aria-label={full ? 'Keluar dari layar penuh' : 'Layar penuh'} title={`${full ? 'Keluar dari layar penuh' : 'Layar penuh'} (F)`} onClick={toggleFull}><Icon name={full ? 'minimize' : 'maximize'} size={18} /></button>
      </div>
    </div>
    {showList && <PlaylistPanel className="vp-list" ctl={{ ...pl, collapsed: false, setCollapsed: () => setListOpen(false) }} onPick={playItem} />}
  </div>;
}
