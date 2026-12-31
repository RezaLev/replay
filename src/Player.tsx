import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useDebounced } from './useDebounced.ts';
import { stamp, sanitize, formatTimeMs, clock, displayJson, Dialog } from './utils.tsx';
import type { ReplayEvent } from './types';
import { PageTitle } from './TopBar.tsx';
import { Icon } from './icons.tsx';
import { pref } from './pref.ts';
import GuideView, { clearPendingZoom, type GuideImageUrl, type GuideRecordings } from './GuideView.tsx';
import { hasGuideMarks } from './VideoHighlight.tsx';
import VideoPlayer, { type TimelineMark, type VideoPlayerHandle } from './VideoPlayer.tsx';
import type { GuideData, GuideStep } from '../shared/guide.ts';
import { eventKind, orderedEvents, type FailureAnalysis } from '../shared/failureAnalysis.ts';
import FailureAnalysisPanel, { AnalysisPrompt, type EvidenceRow } from './FailureAnalysisPanel.tsx';
import { PlaylistNav, PlaylistPanel, takeAutoplay, useMediaQuery, usePlaylist, type PlaylistData, type PlaylistItem } from './Playlist.tsx';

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
  /** Native-app (Appium) recording: no Network/Console panel; Langkah takes its place. */
  appium?: boolean;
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
  /** Suspected cause written by an AI agent (never passed on public pages). */
  analysis?: FailureAnalysis | null;
  onDeleteAnalysis?: (() => Promise<void>) | null;
  /** Copies the prompt that asks the user's agent for an analysis; only for failed recordings the user may write to. */
  onCopyAnalysisPrompt?: (() => void) | null;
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

/** Short label of a network/console entry: path of the URL, or the message. */
const poster = (item: ReplayEvent) => { let path = item.url || item.message || item.pesan || 'Pesan console'; try { const u = new URL(path); path = u.pathname + u.search; } catch { } return path; };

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
  appium = false,
  videoStart = null,
  approximate = false,
  annotations = {},
  onAnnotate = null,
  headingActions = null,
  guide = null,
  guideImageUrl = () => '',
  guideNotes = {},
  onGuideNote = null,
  analysis = null,
  onDeleteAnalysis = null,
  onCopyAnalysisPrompt = null,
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
  const hasMarks = hasGuideMarks(guide);
  const videoRef = useRef<HTMLVideoElement>(null);
  const playerRef = useRef<VideoPlayerHandle>(null);
  const mobile = useMediaQuery('(max-width: 900px)');
  const wide = useMediaQuery('(min-width: 1200px)');
  const pl = usePlaylist(playlist, mobile);
  const stepRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const activeRef = useRef(-1);
  const keyRef = useRef<(e: KeyboardEvent) => void>(() => {});

  const ordered = useMemo(() => orderedEvents(sanitize(rawEvents) as ReplayEvent[]).filter(e => Number.isFinite(e.at)), [rawEvents]);
  const events = useMemo(() => ordered.map(e => e.item), [ordered]);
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
    if (el) { if (Number.isFinite(el.duration)) at = Math.min(at, Math.max(0, el.duration - .1)); el.currentTime = at; playerRef.current?.focus(); }
    setNow(at); setPinned({ i, at });
    history.replaceState(null, '', `#step=${i + 1}`);
  };

  // Step navigation of the ← → (and [ ]) shortcuts; moves by index from the active (or pinned) step.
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
    requestAnimationFrame(() => { el?.scrollIntoView({ block: 'nearest' }); playerRef.current?.focus(); });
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
    el.currentTime = Number.isFinite(el.duration) ? Math.min(offset(e), Math.max(0, el.duration - .1)) : offset(e); playerRef.current?.focus();
    setNow(el.currentTime); setPinned(null);
    history.replaceState(null, '', `#t=${Math.round(el.currentTime)}`);
  };

  // Evidence of the AI analysis: show the step at its moment, or the request / log line in its tab.
  const [jump, setJump] = useState<{ item: ReplayEvent } | null>(null);
  const jumpRowRef = useRef<HTMLDivElement>(null);
  const jumpTo = (item: ReplayEvent) => {
    setMode('video'); setQuery(''); setErrorsOnly(false);
    if (eventKind(item) !== 'step') setTab(eventKind(item) === 'request' ? 'network' : 'console');
    setJump({ item }); // a new object each time, so the same evidence can be clicked again
  };
  const evidenceRows = useMemo<EvidenceRow[]>(() => (analysis?.evidence || []).map(({ event, note }) => {
    const item = ordered.find(e => e.event === event)?.item;
    const kind = eventKind(item);
    if (!item || !kind) return { note, item: null, tag: '', label: '', time: '' };
    const step = steps.indexOf(item);
    return { note, item, time: formatTimeMs(offset(item)), bad: kind !== 'step' && isErrorEvent(item),
      ...(kind === 'step' ? { tag: `Langkah ${step + 1}`, label: item.langkah! } : { tag: kind === 'request' ? `${item.metode} ${item.status || ''}`.trim() : `Console ${item.level || ''}`.trim(), label: poster(item) }) };
  }), [analysis, ordered, steps, origin]);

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
  const visible = current.filter(e => (!errorsOnly || isErrorEvent(e)) && JSON.stringify(e).toLowerCase().includes(query && debouncedQuery.toLowerCase()));

  const lastOffset = events.length ? offset(events[events.length - 1]) : 0;
  const total = duration && Number.isFinite(duration) && duration > 0 ? duration : Math.max(lastOffset, 1);
  const errorMarks = useMemo(() => [...network, ...consoleEntries].filter(isErrorEvent), [network, consoleEntries]);
  const marks = useMemo<TimelineMark[]>(() => [
    ...network.filter(e => !isErrorEvent(e)).map(e => ({ kind: 'net' as const, at: offset(e), label: `${e.metode} ${poster(e)}` })),
    ...steps.map((e, i) => ({ kind: 'step' as const, at: offset(e), label: `${i + 1}. ${e.langkah}`, step: i })),
    ...errorMarks.map(e => ({ kind: 'err' as const, at: offset(e), label: e.metode ? `${e.status} ${e.metode} ${poster(e)}` : poster(e) })),
  ], [network, steps, errorMarks, origin]);
  const stepHasError = useMemo(() => steps.map((s, i) => {
    const from = stamp(s), to = i + 1 < steps.length ? stamp(steps[i + 1]) : Infinity;
    return errorMarks.some(e => stamp(e) >= from && stamp(e) < to);
  }), [steps, errorMarks]);
  let nearest = -1;
  if (videoSrc) { let best = Infinity; visible.forEach((e, i) => { const d = Math.abs(offset(e) - now); if (d < best) { best = d; nearest = i; } }); }
  async function saveNote(i: number) {
    if (!onAnnotate || noteSaving) return;
    setNoteSaving(true); setNoteError('');
    try { await onAnnotate(i, noteDraft); setOpenNote(null); }
    catch (e) { setNoteError(e instanceof Error ? e.message : 'Catatan gagal disimpan.'); }
    finally { setNoteSaving(false); }
  }

  useEffect(clearPendingZoom, []);

  // Runs after the tab, filter and view changes of jumpTo are on screen.
  useEffect(() => {
    if (!jump) return;
    const step = steps.indexOf(jump.item);
    if (step >= 0 && jump.item.inVideo !== false) seekStep(step); else if (step < 0) seek(jump.item);
    const shownInVideo = step >= 0 && videoSrc && jump.item.inVideo !== false;
    (shownInVideo ? videoRef.current : step >= 0 ? stepRefs.current[step] : jumpRowRef.current)?.scrollIntoView({ block: 'nearest' });
  }, [jump]);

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
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
    // Space on a focused button activates that button.
    if (e.key === ' ' && t?.closest('button, summary')) return;
    const el = videoRef.current; if (!el || !el.duration) return;
    if (e.key === ' ' || e.key === 'k' || e.key === 'K') { e.preventDefault(); el.paused ? el.play() : el.pause(); }
    else if (e.key === 'ArrowLeft' || e.key === '[') { e.preventDefault(); stepBy(-1); }
    else if (e.key === 'ArrowRight' || e.key === ']') { e.preventDefault(); stepBy(1); }
    else if (e.key === ',' || e.key === '.') { e.preventDefault(); stepFrame(e.key === '.' ? 1 : -1); }
    else if (e.key === '<' || e.key === '>') { e.preventDefault(); stepRate(e.key === '>' ? 1 : -1); }
    else if (e.key === 'f' || e.key === 'F') { e.preventDefault(); playerRef.current?.toggleFull(); }
    else if ((e.key === 'h' || e.key === 'H') && hasMarks) { e.preventDefault(); toggleHl(); }
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => keyRef.current(e);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const statusBadge = status === 'passed' ? <span className="ui-badge ui-badge-ok">Berhasil</span> : status === 'failed' ? <span className="ui-badge ui-badge-bad">Gagal</span> : status === 'skipped' ? <span className="ui-badge ui-badge-muted">Dilewati</span> : null;
  const consoleErrors = consoleEntries.filter(isErrorEvent).length;

  const keys = <ul className="rp-keys" aria-label="Pintasan keyboard">
    <li><kbd>Spasi</kbd>putar/jeda</li>
    <li><kbd>← →</kbd>langkah</li>
    <li><kbd>, .</kbd>frame</li>
    <li><kbd>&lt; &gt;</kbd>kecepatan</li>
    <li><kbd>F</kbd>layar penuh</li>
    {hasMarks && <li><kbd>H</kbd>sorotan</li>}
  </ul>;
  const inspector = <aside className="rp-inspector" aria-label="Inspektur">
        <div className="ui-tabs rp-tabs" role="tablist">{([['network', 'Network', network.length, errorMarks.length - consoleErrors], ['console', 'Console', consoleEntries.length, consoleErrors]] as const).map(([key, label, count, errs]) => <button key={key} type="button" role="tab" aria-selected={tab === key} className={tab === key ? 'on' : ''} onClick={() => setTab(key)}>{label} <span aria-hidden="true" className={`ui-count${key === 'console' && errs > 0 ? ' rp-count-bad' : ''}`}>{count}</span></button>)}</div>
        <div className="rp-filter"><input type="search" className="ui-input" placeholder={tab === 'network' ? 'Cari request atau status…' : 'Cari pesan console…'} aria-label="Cari aktivitas" value={query} onChange={e => setQuery(e.target.value)} /><button type="button" className={`ui-btn rp-err-btn${errorsOnly ? ' active' : ''}`} aria-pressed={errorsOnly} onClick={() => setErrorsOnly(v => !v)}>Error{errorCount > 0 ? ` (${errorCount})` : ''}</button></div>
        <div className="rp-logs" aria-live="polite">{visible.length ? visible.map((item, i) => { const path = poster(item); const bad = isErrorEvent(item); return <div ref={item === jump?.item ? jumpRowRef : undefined} aria-current={item === jump?.item || undefined} className={`rp-log${item === jump?.item ? ' is-evidence' : ''}${videoSrc && offset(item) < now ? ' past' : ''}${i === nearest ? ' near' : ''}${bad ? ' bad' : ''}`} key={`${stamp(item)}-${i}`}><button type="button" className="rp-log-seek" disabled={!videoSrc} onClick={() => seek(item)} aria-label={`Arahkan video ke ${clock(item)} WIB: ${path}`}><span className={`rp-method rp-m-${item.metode || item.level || 'LOG'}`}>{item.metode || item.level || 'LOG'}</span><span className="rp-path" title={path}>{path}</span>{tab === 'network' && <span className={`rp-status${(item.status ?? 0) >= 400 ? ' bad' : ''}`}>{item.status || '—'}</span>}<span className="rp-log-time">{formatTimeMs(offset(item))}</span></button><button type="button" className="rp-log-view" aria-label={`Lihat detail ${item.metode || 'console'}: ${path}`} title="Lihat detail" onClick={() => { setCopiedField(null); setSelected(item); }}><Icon name="eye" size={17} /></button></div>; }) : <div className="rp-empty">{query || errorsOnly ? 'Tidak ada aktivitas yang cocok.' : tab === 'console' ? 'Log console tidak direkam pada sesi ini.' : 'Tidak ada data network yang terekam pada sesi ini.'}</div>}</div>
        <div className="rp-foot">
          <p>Klik baris untuk menuju waktu terkait, atau ikon mata untuk detail.</p>
          {keys}
        </div>
      </aside>;
  const stepList = <section className="rp-steps" aria-label="Langkah">
        <div className="rp-pane-head"><h2>Langkah</h2><span className="rp-count">{steps.length}</span></div>
        {approximate && <p className="rp-approx">Waktu pada video bersifat perkiraan.</p>}
        <div className={`rp-steps-list${onAnnotate ? ' can-note' : ''}`}>{steps.length ? steps.map((item, i) => { const note = noteMap[i]; const open = openNote === i; return <div className="rp-step-item" key={`${stamp(item)}-${i}`}><button type="button" className={`rp-step${item === jump?.item && item.inVideo === false ? ' is-evidence' : ''}${i === activeStep ? ' active' : ''}${note && !open ? ' has-note' : ''}`} aria-current={i === activeStep ? 'step' : undefined} disabled={!videoSrc || item.inVideo === false} title={item.inVideo === false ? 'Terjadi di jendela browser lain yang tidak ada di video' : undefined} ref={el => { stepRefs.current[i] = el; }} onClick={() => seekStep(i)}><span className="rp-step-num">{i + 1}</span><span className="rp-step-main"><span className="rp-step-line"><span className="rp-step-name" title={item.langkah}>{item.langkah}</span><span className="rp-step-flag">{stepHasError[i] && <span className="rp-step-err" title="Ada error pada langkah ini"><span className="rp-err-dot" aria-hidden="true" />Error</span>}</span><span className="rp-step-time" title={`Pukul ${clock(item)} WIB`}>{formatTimeMs(offset(item))}</span></span>{note && !open && <span className="rp-step-note">{note}</span>}</span></button>{onAnnotate && <button type="button" className={`rp-note-toggle${note ? ' has-note' : ''}`} aria-label={note ? `Edit catatan langkah ${i + 1}` : `Tambah catatan langkah ${i + 1}`} aria-expanded={open} onClick={() => { setNoteError(''); setNoteDraft(note || ''); setOpenNote(open ? null : i); }}><Icon name="edit" size={15} /></button>}{open && onAnnotate && <div className="rp-note-edit"><textarea className="ui-input" rows={2} maxLength={2000} autoFocus value={noteDraft} placeholder="Catatan untuk langkah ini…" onChange={e => setNoteDraft(e.target.value)} onKeyDown={e => { if (e.key === 'Escape') setOpenNote(null); else if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); saveNote(i); } }} />{noteError && <p className="rp-note-error">{noteError}</p>}<div className="rp-note-actions"><button type="button" className="ui-btn" disabled={noteSaving} onClick={() => setOpenNote(null)}>Batal</button><button type="button" className="ui-btn ui-btn-primary" disabled={noteSaving} onClick={() => saveNote(i)}>{noteSaving ? 'Menyimpan…' : 'Simpan'}</button></div></div>}</div>; }) : <div className="rp-empty">Belum ada langkah dalam rekaman ini.</div>}</div>
        {appium && <div className="rp-foot">{keys}</div>}
      </section>;
  const side = appium ? stepList : inspector;
  // Wide: top of the right column. Narrower: under the video. Never above the video, so it stays on the first screen.
  const analysisBox = analysis
    ? <FailureAnalysisPanel analysis={analysis} evidence={evidenceRows} defaultOpen={view === 'video' && !mobile && !(pl && wide)} onJump={jumpTo} onDelete={onDeleteAnalysis} />
    : status === 'failed' && onCopyAnalysisPrompt ? <AnalysisPrompt onCopy={onCopyAnalysisPrompt} /> : null;
  const dialog = <Dialog open={!!selected} onClose={() => setSelected(null)} label={selected?.metode ? 'Detail network' : 'Detail console'} title={selected ? (selected.metode ? `${selected.metode} ${selected.status || ''}` : (selected.level || 'Console')) : 'Aktivitas'}>{selected && <div className="dialog-body rp-detail"><div className="rp-detail-line"><strong>{selected.metode}</strong><span>{selected.url}</span><span className={`rp-status${(selected.status ?? 0) >= 400 ? ' bad' : ''}`}>{selected.status || '—'}</span></div>{(selected.metode ? [['Waktu', `${clock(selected)} WIB`], ['Request payload', selected.payload], ['Response body', selected.response]] : [['Waktu', `${clock(selected)} WIB`], ['Pesan', selected.message || selected.pesan || selected]]).map(([label, value]) => { const key = String(label); const text = displayJson(value); return <React.Fragment key={key}><div className="rp-detail-label-row"><span className="rp-detail-label">{key}</span>{key !== 'Waktu' && value != null && <button type="button" className="rp-detail-copy" onClick={async () => { try { await navigator.clipboard.writeText(text); setCopiedField(key); } catch { setCopiedField(null); } }}>{copiedField === key ? 'Tersalin' : 'Salin'}</button>}</div><pre>{text}</pre></React.Fragment>; })}</div>}</Dialog>;
  // The next recording opens in Panduan too (also when this one was opened by a #panduan link).
  const openInGuide = (runId: string) => { pref.set(VIEW_KEY, 'guide'); pl?.data.onOpen(runId); };
  const at = pl ? pl.data.items.findIndex(i => i.runId === pl.data.currentId) : -1;
  const target = (item?: PlaylistItem | null) => (item?.runId ? { id: item.runId, name: item.name } : null);
  const recordings: GuideRecordings | null = pl && at >= 0
    ? { currentId: pl.data.currentId, name: pl.data.items[at].name, position: at + 1, total: pl.data.items.length, prev: target(pl.prev), next: target(pl.next), onOpen: openInGuide }
    : null;
  const header = topbar && <PageTitle compact back={onBack || undefined} backLabel={backLabel} title={title} badge={statusBadge} subtitle={subtitle} actions={headingActions} />;
  const body = <>
    {header}
    {guide && <div className="rp-viewbar">
      <div className="rp-viewtabs" role="radiogroup" aria-label="Tampilan rekaman">
        {([['video', 'Video', 'clapperboard'], ['guide', 'Panduan', 'list-checks']] as const).map(([key, label, icon]) => <button key={key} type="button" role="radio" aria-checked={view === key} className={view === key ? 'on' : ''} onClick={() => changeView(key)}><Icon name={icon} size={16} />{label}{key === 'guide' && <em>{guide.steps.length}</em>}</button>)}
      </div>
      {pl && view === 'guide' && <PlaylistNav ctl={pl} onPick={item => openInGuide(item.runId!)} />}
    </div>}
    {view === 'guide' && analysisBox && <div className="fa-guide">{analysisBox}</div>}
    {guide && view === 'guide' && <GuideView guide={guide} imageUrl={guideImageUrl} onSeekVideo={seekGuideStep} notes={guideNotes} onNote={onGuideNote} exportMeta={{ title, project: projectPill || undefined, sourceUrl: `${location.origin}${location.pathname}#panduan` }} recordings={recordings} />}
    <div className={`rp${topbar ? ' rp-standalone' : ''}${view === 'guide' ? ' rp-off' : ''}`}>
      <section className="rp-stage" aria-label="Rekaman">
        <div className="rp-stage-inner">
        {videoSrc ? <VideoPlayer
          ref={playerRef}
          videoRef={videoRef}
          src={videoSrc}
          title={title}
          active={view === 'video'}
          guide={hasMarks ? guide : null}
          origin={origin}
          highlight={hl}
          onToggleHighlight={toggleHl}
          now={now}
          duration={duration}
          total={total}
          marks={marks}
          noNetwork={appium}
          steps={steps}
          activeStep={activeStep}
          onStep={seekStep}
          onSeek={seekTime}
          rate={rate}
          rates={RATES}
          onRate={changeRate}
          onLoadedMetadata={el => { setDuration(el.duration); el.defaultPlaybackRate = rate; el.playbackRate = rate; applyHash(); autoStart(el); }}
          onTime={setNow}
          playlist={pl}
        /> : <div className="rp-video"><div className="rp-video-empty"><strong>Video tidak tersedia</strong><span>Video tidak tersedia untuk pengujian ini.</span></div></div>}
      {!wide && view === 'video' && analysisBox}
      {pl && mobile && <PlaylistPanel ctl={pl} className="pl-inline" />}
      {!appium && stepList}
        </div>
      </section>
      {(pl && !mobile) || (wide && analysisBox) ? <div className="rp-side">{wide && view === 'video' && analysisBox}{pl && <PlaylistPanel ctl={pl} />}{side}</div> : side}
    </div>
    {dialog}
  </>;
  return topbar ? <div className="rp-page">{body}</div> : body;
}
