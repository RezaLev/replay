import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useDebounced } from './useDebounced.ts';
import { stamp, sanitize, formatTimeMs, clock, displayJson, Dialog } from './utils.tsx';
import type { ReplayEvent } from './types';
import { PageTitle } from './TopBar.tsx';
import { Icon } from './icons.tsx';
import { pref } from './pref.ts';
import GuideView, { type GuideImageUrl } from './GuideView.tsx';
import VideoHighlight, { hasGuideMarks } from './VideoHighlight.tsx';
import type { GuideData, GuideStep } from '../shared/guide.ts';
import { PlaylistPanel, takeAutoplay, useMediaQuery, usePlaylist, type PlaylistData } from './Playlist.tsx';

export interface PlayerProps {
  title: string;
  subtitle: string;
  status?: string;
  demo?: boolean;
  projectPill?: string;
  savedLabel?: string;
  backLabel?: string;
  onBack?: (() => void) | null;
  topbar?: boolean;
  events?: ReplayEvent[];
  videoSrc?: string | null;
  videoStart?: string | null;
  approximate?: boolean;
  annotations?: Record<string, string>;
  onAnnotate?: ((index: number, note: string) => Promise<void>) | null;
  headingActions?: React.ReactNode;
  /** Panduan langkah (Tango-style guide); the Video | Panduan toggle only appears when present. */
  guide?: GuideData | null;
  guideImageUrl?: GuideImageUrl;
  /** Descriptions for Panduan steps (by step index); editable only when onGuideNote is given. */
  guideNotes?: Record<string, string>;
  onGuideNote?: ((index: number, note: string) => Promise<void>) | null;
  /** Batch playlist; only passed for viewers with folder-level access (never for recording shares / single-recording links). */
  playlist?: PlaylistData | null;
}

const RATES = [0.1, 0.25, 0.5, 0.75, 1, 1.5, 2];
const RATE_KEY = 'replay.playbackRate';
const FRAME = 1 / 25;
const EPS = 0.001;
const storedRate = (): number => {
  const v = Number(pref.get(RATE_KEY)); return RATES.includes(v) ? v : 1;
};
const VIEW_KEY = 'replay.playerView';
type View = 'video' | 'guide';
const initialView = (): View => {
  if (/^#panduan$/.test(location.hash)) return 'guide';
  if (/^#(t|step)=/.test(location.hash)) return 'video';
  return pref.get(VIEW_KEY) === 'guide' ? 'guide' : 'video';
};
const HL_KEY = 'replay.videoHighlights';
const storedHl = (): boolean => pref.get(HL_KEY) !== '0';
const rateLabel = (r: number) => `${r}×`;

export default function Player({
  title,
  subtitle,
  projectPill,
  status,
  backLabel = 'Kembali ke perpustakaan',
  onBack = null,
  topbar = false,
  events: rawEvents = [],
  videoSrc = null,
  videoStart = null,
  approximate = false,
  annotations = {},
  onAnnotate = null,
  headingActions = null,
  guide = null,
  guideImageUrl = () => '',
  guideNotes = {},
  onGuideNote = null,
  playlist = null,
}: PlayerProps) {
  const [mode, setMode] = useState<View>(initialView);
  const view: View = guide && mode === 'guide' ? 'guide' : 'video';
  const viewRef = useRef<View>(view);
  viewRef.current = view;
  const [tab, setTab] = useState<'network' | 'console'>('network');
  const [query, setQuery] = useState('');
  const debouncedQuery = useDebounced(query);
  const [errorsOnly, setErrorsOnly] = useState(false);
  const [now, setNow] = useState(0);
  const [rate, setRate] = useState<number>(storedRate);
  const [pinned, setPinned] = useState<{ i: number; at: number } | null>(null);
  const [duration, setDuration] = useState<number | null>(null);
  const [selected, setSelected] = useState<ReplayEvent | null>(null);
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const [openNote, setOpenNote] = useState<number | null>(null);
  const [noteDraft, setNoteDraft] = useState('');
  const [noteSaving, setNoteSaving] = useState(false);
  const [noteError, setNoteError] = useState('');
  const [hl, setHl] = useState<boolean>(storedHl);
  const toggleHl = () => setHl(v => { pref.set(HL_KEY, v ? '0' : '1'); return !v; });
  const videoRef = useRef<HTMLVideoElement>(null);
  const mobile = useMediaQuery('(max-width: 900px)');
  const pl = usePlaylist(playlist, mobile);
  const stepRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const activeRef = useRef(-1);
  const keyRef = useRef<(e: KeyboardEvent) => void>(() => {});

  const events = useMemo(() => (sanitize(rawEvents) as ReplayEvent[]).filter(e => e && Number.isFinite(stamp(e))).sort((a, b) => stamp(a) - stamp(b)), [rawEvents]);
  const steps = useMemo(() => events.filter(e => typeof e.langkah === 'string'), [events]);
  const network = useMemo(() => events.filter(e => e.metode && e.url), [events]);
  const consoleEntries = useMemo(() => events.filter(e => e.type === 'console' || e.jenis === 'console'), [events]);
  const parsedVideoStart = videoStart ? Date.parse(videoStart) : NaN;
  const origin = Number.isFinite(parsedVideoStart) ? parsedVideoStart : steps.length ? stamp(steps[0]) : events.length ? stamp(events[0]) : 0;
  const offset = (e: ReplayEvent) => Math.max(0, (stamp(e) - origin) / 1000);
  const noteMap = useMemo<Record<number, string>>(() => Object.fromEntries(Object.entries(annotations || {}).map(([k, v]) => [Number(k), v])), [annotations]);

  // Opened by playlist autoplay: keep the muted state of the previous video and try to play; when the browser's
  // autoplay policy refuses, the recording simply stays paused.
  const autoStart = (el: HTMLVideoElement) => {
    const go = playlist && takeAutoplay(playlist.currentId);
    if (!go || viewRef.current !== 'video') return;
    el.muted = go.muted;
    try { el.play()?.catch(() => {}); } catch { /* not playable */ }
  };

  const isErrorEvent = (e: ReplayEvent) => e.metode ? (e.status ?? 0) >= 400 : e.level === 'error';

  const seekStep = (i: number) => {
    const item = steps[i]; if (!item) return;
    const el = videoRef.current;
    let at = offset(item);
    if (el) { if (Number.isFinite(el.duration)) at = Math.min(at, Math.max(0, el.duration - .1)); el.currentTime = at; el.focus(); }
    setNow(at); setPinned({ i, at });
    history.replaceState(null, '', `#step=${i + 1}`);
  };

  // Step navigation shared by the [ ] shortcuts and the caption buttons; moves by index from the active (or pinned) step.
  const stepBy = (dir: 1 | -1) => {
    const next = activeRef.current + dir;
    if (next >= 0 && next < steps.length) seekStep(next);
  };

  const changeView = (v: View) => {
    setMode(v);
    if (v === 'guide') videoRef.current?.pause();
    pref.set(VIEW_KEY, v);
    history.replaceState(null, '', v === 'guide' ? '#panduan' : location.pathname + location.search);
  };

  // "Lihat di video": step.waktu is on the same clock as events[].waktu, so it maps through the same origin as offset().
  const seekGuideStep = (g: GuideStep) => {
    const t = Date.parse(g.waktu);
    setMode('video');
    pref.set(VIEW_KEY, 'video');
    if (!Number.isFinite(t)) { history.replaceState(null, '', location.pathname + location.search); return; }
    const el = videoRef.current;
    let at = Math.max(0, (t - origin) / 1000);
    if (el && Number.isFinite(el.duration)) at = Math.min(at, Math.max(0, el.duration - .1));
    if (el) el.currentTime = at;
    setNow(at); setPinned(null);
    history.replaceState(null, '', `#t=${Math.round(at)}`);
    requestAnimationFrame(() => { el?.scrollIntoView({ block: 'nearest' }); el?.focus(); });
  };

  const applyHash = () => {
    const m = /^#(t|step)=(.+)$/.exec(location.hash); if (!m) return;
    setMode('video');
    const v = decodeURIComponent(m[2]);
    if (m[1] === 't') {
      const sec = Number(v); const el = videoRef.current;
      if (Number.isFinite(sec) && el && el.readyState >= 1) el.currentTime = sec;
    } else {
      const idx = Number(v); if (Number.isInteger(idx) && idx >= 1 && idx <= steps.length) seekStep(idx - 1);
    }
  };

  const seekTime = (sec: number) => {
    const el = videoRef.current; if (!el) return;
    const max = Number.isFinite(el.duration) ? Math.max(0, el.duration - .1) : Infinity;
    el.currentTime = Math.max(0, Math.min(sec, max));
    setNow(el.currentTime); setPinned(null);
    history.replaceState(null, '', `#t=${Math.round(el.currentTime)}`);
  };

  const seek = (e: ReplayEvent) => {
    const el = videoRef.current; if (!el) return;
    el.currentTime = Number.isFinite(el.duration) ? Math.min(offset(e), Math.max(0, el.duration - .1)) : offset(e); el.focus();
    setNow(el.currentTime); setPinned(null);
    history.replaceState(null, '', `#t=${Math.round(el.currentTime)}`);
  };

  const stepFrame = (dir: 1 | -1) => {
    const el = videoRef.current; if (!el) return;
    el.pause();
    const max = Number.isFinite(el.duration) ? el.duration : Infinity;
    el.currentTime = Math.max(0, Math.min(el.currentTime + dir * FRAME, max));
    setNow(el.currentTime); setPinned(null);
  };

  const changeRate = (r: number) => {
    setRate(r);
    pref.set(RATE_KEY, String(r));
    const el = videoRef.current; if (el) { el.defaultPlaybackRate = r; el.playbackRate = r; }
  };
  const stepRate = (dir: 1 | -1) => {
    const idx = RATES.indexOf(rate); const base = idx >= 0 ? idx : RATES.findIndex(r => r >= rate);
    const next = Math.max(0, Math.min(RATES.length - 1, (base < 0 ? RATES.length - 1 : base) + dir));
    changeRate(RATES[next]);
  };

  // Time-based active step: last step at or before `now`. A pinned step wins while `now` stays inside its window
  // (from its own offset up to the next step with a strictly greater offset), so equal-ms steps stay distinguishable.
  let activeStep = -1;
  steps.forEach((e, i) => { if (offset(e) <= now + EPS) activeStep = i; });
  let pinValid = false;
  if (pinned && steps[pinned.i]) {
    const po = offset(steps[pinned.i]);
    const nxt = steps.find(e => offset(e) > po + EPS);
    pinValid = now >= Math.min(po, pinned.at) - EPS && (!nxt || now < offset(nxt) - EPS);
    if (pinValid) activeStep = pinned.i;
  }
  activeRef.current = activeStep;
  const current = tab === 'network' ? network : consoleEntries;
  const errorCount = current.filter(isErrorEvent).length;
  const visible = current.filter(e => (!errorsOnly || isErrorEvent(e)) && JSON.stringify(e).toLowerCase().includes(debouncedQuery.toLowerCase()));

  const lastOffset = events.length ? offset(events[events.length - 1]) : 0;
  const total = duration && Number.isFinite(duration) && duration > 0 ? duration : Math.max(lastOffset, 1);
  const pct = (sec: number) => `${Math.max(0, Math.min(100, (sec / total) * 100))}%`;
  const errorMarks = useMemo(() => [...network, ...consoleEntries].filter(isErrorEvent), [network, consoleEntries]);
  const stepHasError = useMemo(() => steps.map((s, i) => {
    const from = stamp(s), to = i + 1 < steps.length ? stamp(steps[i + 1]) : Infinity;
    return errorMarks.some(e => stamp(e) >= from && stamp(e) < to);
  }), [steps, errorMarks]);
  let nearest = -1;
  if (videoSrc) { let best = Infinity; visible.forEach((e, i) => { const d = Math.abs(offset(e) - now); if (d < best) { best = d; nearest = i; } }); }
  const onTrack = (e: React.MouseEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect(); if (!r.width) return;
    seekTime(((e.clientX - r.left) / r.width) * total);
  };

  async function saveNote(i: number) {
    if (!onAnnotate || noteSaving) return;
    setNoteSaving(true); setNoteError('');
    try { await onAnnotate(i, noteDraft); setOpenNote(null); }
    catch (e) { setNoteError(e instanceof Error ? e.message : 'Catatan gagal disimpan.'); }
    finally { setNoteSaving(false); }
  }

  useEffect(() => { applyHash(); }, [steps.length]);

  useEffect(() => { if (pinned && !pinValid) setPinned(null); });

  // Per-frame clock while playing (timeupdate only fires ~4 Hz).
  useEffect(() => {
    const el = videoRef.current; if (!el) return;
    const hasRvfc = typeof (el as Partial<HTMLVideoElement>).requestVideoFrameCallback === 'function';
    let id = 0, running = false;
    const schedule = () => { id = hasRvfc ? el.requestVideoFrameCallback(tick) : requestAnimationFrame(tick); };
    const cancel = () => { if (hasRvfc) el.cancelVideoFrameCallback(id); else cancelAnimationFrame(id); running = false; };
    function tick() {
      setNow(el!.currentTime);
      if (!el!.paused && !el!.ended) schedule(); else running = false;
    }
    const start = () => { if (!running && !el.paused && !el.ended) { running = true; schedule(); } };
    const stop = () => { if (running) cancel(); setNow(el.currentTime); };
    const onRate = () => {
      setRate(el.playbackRate);
      if (el.readyState >= 1) pref.set(RATE_KEY, String(el.playbackRate));
    };
    el.addEventListener('play', start); el.addEventListener('playing', start);
    el.addEventListener('pause', stop); el.addEventListener('ended', stop);
    el.addEventListener('seeked', stop); el.addEventListener('ratechange', onRate);
    start();
    return () => {
      if (running) cancel();
      el.removeEventListener('play', start); el.removeEventListener('playing', start);
      el.removeEventListener('pause', stop); el.removeEventListener('ended', stop);
      el.removeEventListener('seeked', stop); el.removeEventListener('ratechange', onRate);
    };
  }, [videoSrc]);

  useEffect(() => {
    const el = stepRefs.current[activeStep];
    const list = el?.closest('.rp-steps-list');
    if (!el || !(list instanceof HTMLElement) || activeStep < 0) return;
    // Scroll only the steps list, never the page/stage (keeps the video in view during playback).
    const top = el.getBoundingClientRect().top - list.getBoundingClientRect().top + list.scrollTop;
    const bottom = top + el.offsetHeight;
    if (top < list.scrollTop) list.scrollTop = top - 8;
    else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight + 8;
  }, [activeStep]);

  keyRef.current = (e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey || selected || viewRef.current !== 'video') return;
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.tagName === 'VIDEO' || t.isContentEditable)) return;
    const el = videoRef.current; if (!el || !el.duration) return;
    const clamp = (v: number) => Math.max(0, Math.min(v, el.duration - .1));
    if (e.key === ' ' || e.key === 'k' || e.key === 'K') { e.preventDefault(); el.paused ? el.play() : el.pause(); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); el.currentTime = clamp(el.currentTime - 5); setNow(el.currentTime); setPinned(null); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); el.currentTime = clamp(el.currentTime + 5); setNow(el.currentTime); setPinned(null); }
    else if (e.key === '[' || e.key === ']') { e.preventDefault(); stepBy(e.key === ']' ? 1 : -1); }
    else if (e.key === ',' || e.key === '.') { e.preventDefault(); stepFrame(e.key === '.' ? 1 : -1); }
    else if (e.key === '<' || e.key === '>') { e.preventDefault(); stepRate(e.key === '>' ? 1 : -1); }
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => keyRef.current(e);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const statusBadge = status === 'passed' ? <span className="ui-badge ui-badge-ok">Berhasil</span> : status === 'failed' ? <span className="ui-badge ui-badge-bad">Gagal</span> : status === 'skipped' ? <span className="ui-badge ui-badge-muted">Dilewati</span> : null;
  const consoleErrors = consoleEntries.filter(isErrorEvent).length;
  const poster = (item: ReplayEvent) => { let path = item.url || item.message || item.pesan || 'Pesan console'; try { const u = new URL(path); path = u.pathname + u.search; } catch { } return path; };

  const inspector = <aside className="rp-inspector" aria-label="Inspektur">
        <div className="ui-tabs rp-tabs" role="tablist">{([['network', 'Network', network.length, errorMarks.length - consoleErrors], ['console', 'Console', consoleEntries.length, consoleErrors]] as const).map(([key, label, count, errs]) => <button key={key} type="button" role="tab" aria-selected={tab === key} className={tab === key ? 'on' : ''} onClick={() => setTab(key)}>{label} <span aria-hidden="true" className={`ui-count${key === 'console' && errs > 0 ? ' rp-count-bad' : ''}`}>{count}</span></button>)}</div>
        <div className="rp-filter"><input type="search" className="ui-input" placeholder={tab === 'network' ? 'Cari request atau status…' : 'Cari pesan console…'} aria-label="Cari aktivitas" value={query} onChange={e => setQuery(e.target.value)} /><button type="button" className={`ui-btn rp-err-btn${errorsOnly ? ' active' : ''}`} aria-pressed={errorsOnly} onClick={() => setErrorsOnly(v => !v)}>Error{errorCount > 0 ? ` (${errorCount})` : ''}</button></div>
        <div className="rp-logs" aria-live="polite">{visible.length ? visible.map((item, i) => { const path = poster(item); const bad = isErrorEvent(item); return <div className={`rp-log${videoSrc && offset(item) < now ? ' past' : ''}${i === nearest ? ' near' : ''}${bad ? ' bad' : ''}`} key={`${stamp(item)}-${i}`}><button type="button" className="rp-log-seek" disabled={!videoSrc} onClick={() => seek(item)} aria-label={`Arahkan video ke ${clock(item)} WIB: ${path}`}><span className={`rp-method rp-m-${item.metode || item.level || 'LOG'}`}>{item.metode || item.level || 'LOG'}</span><span className="rp-path" title={path}>{path}</span>{tab === 'network' && <span className={`rp-status${(item.status ?? 0) >= 400 ? ' bad' : ''}`}>{item.status || '—'}</span>}<span className="rp-log-time">{formatTimeMs(offset(item))}</span></button><button type="button" className="rp-log-view" aria-label={`Lihat detail ${item.metode || 'console'}: ${path}`} title="Lihat detail" onClick={() => { setCopiedField(null); setSelected(item); }}><Icon name="eye" size={17} /></button></div>; }) : <div className="rp-empty">{query || errorsOnly ? 'Tidak ada aktivitas yang cocok.' : tab === 'console' ? 'Log console tidak direkam pada sesi ini.' : 'Tidak ada data network yang terekam pada sesi ini.'}</div>}</div>
        <div className="rp-foot">
          <p>Klik baris untuk menuju waktu terkait, atau ikon mata untuk detail.</p>
          <ul className="rp-keys" aria-label="Pintasan keyboard">
            <li><kbd>Spasi</kbd>putar/jeda</li>
            <li><kbd>← →</kbd>5 dtk</li>
            <li><kbd>[ ]</kbd>langkah</li>
            <li><kbd>, .</kbd>frame</li>
            <li><kbd>&lt; &gt;</kbd>kecepatan</li>
          </ul>
        </div>
      </aside>;
  const dialog = <Dialog open={!!selected} onClose={() => setSelected(null)} label={selected?.metode ? 'Detail network' : 'Detail console'} title={selected ? (selected.metode ? `${selected.metode} ${selected.status || ''}` : (selected.level || 'Console')) : 'Aktivitas'}>{selected && <div className="dialog-body rp-detail"><div className="rp-detail-line"><strong>{selected.metode}</strong><span>{selected.url}</span><span className={`rp-status${(selected.status ?? 0) >= 400 ? ' bad' : ''}`}>{selected.status || '—'}</span></div>{(selected.metode ? [['Waktu', `${clock(selected)} WIB`], ['Request payload', selected.payload], ['Response body', selected.response]] : [['Waktu', `${clock(selected)} WIB`], ['Pesan', selected.message || selected.pesan || selected]]).map(([label, value]) => { const key = String(label); const text = displayJson(value); return <React.Fragment key={key}><div className="rp-detail-label-row"><span className="rp-detail-label">{key}</span>{key !== 'Waktu' && value != null && <button type="button" className="rp-detail-copy" onClick={async () => { try { await navigator.clipboard.writeText(text); setCopiedField(key); } catch { setCopiedField(null); } }}>{copiedField === key ? 'Tersalin' : 'Salin'}</button>}</div><pre>{text}</pre></React.Fragment>; })}</div>}</Dialog>;
  const header = topbar && <PageTitle compact back={onBack || undefined} backLabel={backLabel} title={title} badge={statusBadge} subtitle={subtitle} actions={headingActions} />;
  const body = <>
    {header}
    {guide && <div className="rp-viewbar">
      <div className="rp-viewtabs" role="radiogroup" aria-label="Tampilan rekaman">
        {([['video', 'Video', 'clapperboard'], ['guide', 'Panduan', 'list-checks']] as const).map(([key, label, icon]) => <button key={key} type="button" role="radio" aria-checked={view === key} className={view === key ? 'on' : ''} onClick={() => changeView(key)}><Icon name={icon} size={16} />{label}{key === 'guide' && <em>{guide.steps.length}</em>}</button>)}
      </div>
      {view === 'video' && videoSrc && hasGuideMarks(guide) && <button type="button" className={`vh-toggle${hl ? ' on' : ''}`} aria-pressed={hl} title="Tampilkan sorotan langkah di atas video" onClick={toggleHl}><Icon name="eye" size={16} />Sorotan</button>}
    </div>}
    {guide && view === 'guide' && <GuideView guide={guide} imageUrl={guideImageUrl} onSeekVideo={seekGuideStep} notes={guideNotes} onNote={onGuideNote} exportMeta={{ title, project: projectPill || undefined, sourceUrl: `${location.origin}${location.pathname}#panduan` }} />}
    <div className={`rp${topbar ? ' rp-standalone' : ''}${view === 'guide' ? ' rp-off' : ''}`}>
      <section className="rp-stage" aria-label="Rekaman">
        <div className="rp-stage-inner">
        <div className="rp-video">{videoSrc && guide && hl && view === 'video' && <VideoHighlight videoRef={videoRef} guide={guide} origin={origin} />}{videoSrc ? <video ref={videoRef} controls preload="metadata" playsInline src={videoSrc} onLoadedMetadata={e => { const el = e.currentTarget; setDuration(el.duration); el.defaultPlaybackRate = rate; el.playbackRate = rate; applyHash(); autoStart(el); }} onTimeUpdate={e => setNow(e.currentTarget.currentTime)} onEnded={e => pl?.onEnded(e.currentTarget.muted)} /> : <div className="rp-video-empty"><strong>Video tidak tersedia</strong><span>Video tidak tersedia untuk pengujian ini.</span></div>}</div>
        {videoSrc && <div className="rp-timeline">
          <div className="rp-tl-time"><span className="rp-tabular">{formatTimeMs(now)}</span><span className="rp-tl-sep">/</span><span className="rp-tabular rp-tl-total">{duration == null ? '--:--.---' : formatTimeMs(duration)}</span>
            <span className="rp-tl-ctl">
              <button type="button" className="rp-caption-btn rp-frame-btn" aria-label="Mundur 1 frame" title="Mundur 1 frame (,)" onClick={() => stepFrame(-1)}><Icon name="back" size={16} /></button>
              <button type="button" className="rp-caption-btn rp-frame-btn" aria-label="Maju 1 frame" title="Maju 1 frame (.)" onClick={() => stepFrame(1)}><Icon name="chevron" size={16} /></button>
              <select className="ui-input rp-rate" aria-label="Kecepatan putar" title="Kecepatan putar (< >)" value={rate} onChange={e => changeRate(Number(e.target.value))}>{(RATES.includes(rate) ? RATES : [...RATES, rate].sort((x, y) => x - y)).map(r => <option key={r} value={r}>{rateLabel(r)}</option>)}</select>
            </span></div>
          <div className="rp-track" role="slider" tabIndex={0} aria-label="Timeline rekaman" aria-valuemin={0} aria-valuemax={Math.round(total)} aria-valuenow={Math.round(now)} aria-valuetext={`${formatTimeMs(now)} dari ${formatTimeMs(total)}`} onClick={onTrack}>
            <div className="rp-track-fill" style={{ width: pct(now) }} />
            {network.map((e, i) => (e.status ?? 0) >= 400 ? null : <span key={`n${i}`} className="rp-mark rp-mark-net" style={{ left: pct(offset(e)) }} />)}
            {steps.map((e, i) => <span key={`s${i}`} className="rp-tick" style={{ left: pct(offset(e)) }} title={`${i + 1}. ${e.langkah}`} />)}
            {errorMarks.map((e, i) => <span key={`e${i}`} className="rp-mark rp-mark-err" style={{ left: pct(offset(e)) }} title={`Error: ${poster(e)}`} />)}
            <div className="rp-playhead" style={{ left: pct(now) }} />
          </div>
          <div className="rp-legend"><span><i className="rp-lg rp-lg-step" />Langkah</span><span><i className="rp-lg rp-lg-net" />Request</span><span><i className="rp-lg rp-lg-err" />Error</span></div>
        </div>}
        {videoSrc && steps.length > 0 && <div className="rp-caption">
          <span className="rp-caption-text" aria-live="polite"><strong>Langkah {activeStep >= 0 ? activeStep + 1 : '–'} dari {steps.length}</strong>{activeStep >= 0 && <><span className="rp-caption-sep" aria-hidden="true"> · </span><span className="rp-caption-title">{steps[activeStep].langkah}</span></>}</span>
          <span className="rp-caption-nav">
            <button type="button" className="rp-caption-btn" aria-label="Langkah sebelumnya" title="Langkah sebelumnya ([)" disabled={activeStep <= 0} onClick={() => stepBy(-1)}><Icon name="back" size={16} /></button>
            <button type="button" className="rp-caption-btn" aria-label="Langkah berikutnya" title="Langkah berikutnya (])" disabled={activeStep >= steps.length - 1} onClick={() => stepBy(1)}><Icon name="chevron" size={16} /></button>
          </span>
        </div>}
      {pl && mobile && <PlaylistPanel ctl={pl} className="pl-inline" />}
      <section className="rp-steps" aria-label="Langkah">
        <div className="rp-pane-head"><h2>Langkah</h2><span className="rp-count">{steps.length}</span></div>
        {approximate && <p className="rp-approx">Waktu pada video bersifat perkiraan.</p>}
        <div className={`rp-steps-list${onAnnotate ? ' can-note' : ''}`}>{steps.length ? steps.map((item, i) => { const note = noteMap[i]; const open = openNote === i; return <div className="rp-step-item" key={`${stamp(item)}-${i}`}><button type="button" className={`rp-step${i === activeStep ? ' active' : ''}${note && !open ? ' has-note' : ''}`} aria-current={i === activeStep ? 'step' : undefined} disabled={!videoSrc || item.inVideo === false} title={item.inVideo === false ? 'Terjadi di jendela browser lain yang tidak ada di video' : undefined} ref={el => { stepRefs.current[i] = el; }} onClick={() => seekStep(i)}><span className="rp-step-num">{i + 1}</span><span className="rp-step-main"><span className="rp-step-line"><span className="rp-step-name" title={item.langkah}>{item.langkah}</span><span className="rp-step-flag">{stepHasError[i] && <span className="rp-step-err" title="Ada error pada langkah ini"><span className="rp-err-dot" aria-hidden="true" />Error</span>}</span><span className="rp-step-time" title={`Pukul ${clock(item)} WIB`}>{formatTimeMs(offset(item))}</span></span>{note && !open && <span className="rp-step-note">{note}</span>}</span></button>{onAnnotate && <button type="button" className={`rp-note-toggle${note ? ' has-note' : ''}`} aria-label={note ? `Edit catatan langkah ${i + 1}` : `Tambah catatan langkah ${i + 1}`} aria-expanded={open} onClick={() => { setNoteError(''); setNoteDraft(note || ''); setOpenNote(open ? null : i); }}><Icon name="edit" size={15} /></button>}{open && onAnnotate && <div className="rp-note-edit"><textarea className="ui-input" rows={2} maxLength={2000} autoFocus value={noteDraft} placeholder="Catatan untuk langkah ini…" onChange={e => setNoteDraft(e.target.value)} onKeyDown={e => { if (e.key === 'Escape') setOpenNote(null); else if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); saveNote(i); } }} />{noteError && <p className="rp-note-error">{noteError}</p>}<div className="rp-note-actions"><button type="button" className="ui-btn" disabled={noteSaving} onClick={() => setOpenNote(null)}>Batal</button><button type="button" className="ui-btn ui-btn-primary" disabled={noteSaving} onClick={() => saveNote(i)}>{noteSaving ? 'Menyimpan…' : 'Simpan'}</button></div></div>}</div>; }) : <div className="rp-empty">Belum ada langkah dalam rekaman ini.</div>}</div>
      </section>
        </div>
      </section>
      {pl && !mobile ? <div className="rp-side"><PlaylistPanel ctl={pl} />{inspector}</div> : inspector}
    </div>
    {dialog}
  </>;
  return topbar ? <div className="rp-page">{body}</div> : body;
}
