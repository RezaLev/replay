import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import './styles/playlist.css';
import { Icon } from './icons.tsx';
import { pref } from './pref.ts';
import { formatTime, markTall, splitTitle } from './utils.tsx';
import type { ListKind } from './routes.ts';

/**
 * Batch playlist (YouTube-style) shown in the Player: every recording of the current run's batch, in run order.
 * Two lists, picked by where the recording was opened (?daftar=batch|skema, see routes.ts): the run's batch, or the
 * folder's Skema scenarios. Only built by callers that have folder-level access (owner, admin, folder share, public
 * folder link); a recording share or a public single-recording link never gets one (main.tsx / public.tsx).
 */

export interface PlaylistItem {
  /** Unique row key (run id, or the scenario id for a catalog scenario that never ran). */
  key: string;
  /** Recording opened by the row; null = nothing to open (scenario "Belum dijalankan"). */
  runId: string | null;
  name: string;
  /** File / suite line under the name. */
  sub: string;
  status: string;
  /** Milliseconds, as stored on runs. */
  duration?: number | null;
  /** Video URL used for the lazily loaded thumbnail frame; null = no video. */
  video?: string | null;
  /** Shown greyed out, not clickable, skipped by autoplay. */
  disabled?: boolean;
}

export interface PlaylistData {
  kind: ListKind;
  title: string;
  items: PlaylistItem[];
  /** Run being played. */
  currentId: string;
  /** Link target of a row (open in new tab works); a plain click calls onOpen instead. */
  href: (runId: string) => string;
  onOpen: (runId: string) => void;
  /** Optional: first Panduan image of a run, used as its thumbnail before falling back to a video frame. */
  guideThumb?: (runId: string) => Promise<string | null>;
}

export type PlaylistBase = Pick<PlaylistData, 'kind' | 'title' | 'items' | 'currentId'>;

interface RunLike {
  id: string;
  title: string;
  status: string;
  startedAt?: string | null;
  duration?: number | null;
  batchId?: string | null;
  batchLabel?: string | null;
  archivedAt?: string | null;
  deleted?: boolean;
  video?: string | null;
}

/** Skema row as returned by /api/replay/report and /api/public/<token>/report. */
export interface SkemaScenario {
  id: string;
  runId: string;
  name: string;
  file: string;
  hasil: string;
  notRun?: boolean;
}

const shortId = (id: string) => (id.length <= 16 ? id : id.slice(0, 8));

/**
 * The batch of `currentId` from runs the viewer can already see (same folder), oldest first. `runs` arrive newest
 * first (started_at DESC, created_at DESC), so reversing before the stable sort orders ties by creation.
 * Archived/deleted runs are left out (like the Batch tab), except the one being played. null = no batch or only 1.
 */
export function buildBatchPlaylist(runs: RunLike[], currentId: string): PlaylistBase | null {
  const current = runs.find(r => r.id === currentId);
  const batchId = current?.batchId;
  if (!current || !batchId || current.deleted) return null;
  const members = [...runs].reverse().filter(r => r.batchId === batchId && !r.deleted && (!r.archivedAt || r.id === currentId));
  if (members.length < 2) return null;
  members.sort((a, b) => Number(!a.startedAt) - Number(!b.startedAt) || (a.startedAt || '').localeCompare(b.startedAt || ''));
  const label = members.find(r => r.batchLabel)?.batchLabel || `Batch ${shortId(batchId)}`;
  return {
    kind: 'batch',
    title: label,
    currentId,
    items: members.map(r => {
      const { name, context } = splitTitle(r.title);
      return { key: r.id, runId: r.id, name, sub: context.join(' › '), status: r.status, duration: r.duration ?? null, video: r.video ?? null };
    }),
  };
}

/**
 * The folder's Skema scenarios in Skema-table order; each row plays the scenario's latest run. Scenarios that were
 * never run (catalog only) or whose run is not visible are disabled. null = the current run is not one of them.
 */
export function buildSkemaPlaylist(
  scenarios: SkemaScenario[],
  runs: RunLike[],
  currentId: string,
  folderName: string,
): PlaylistBase | null {
  const byId = new Map(runs.filter(r => !r.deleted).map(r => [r.id, r]));
  const items: PlaylistItem[] = scenarios.map(s => {
    const run = !s.notRun && s.runId ? byId.get(s.runId) : undefined;
    const status = s.hasil === 'flaky' ? 'failed' : s.hasil;
    return run
      ? { key: run.id, runId: run.id, name: s.name, sub: s.file, status, duration: run.duration ?? null, video: run.video ?? null }
      : { key: `skema:${s.id}`, runId: null, name: s.name, sub: s.file, status: s.notRun ? 'skipped' : status, disabled: true };
  });
  if (items.length < 2 || !items.some(i => i.runId === currentId)) return null;
  return { kind: 'skema', title: folderName ? `Skema · ${folderName}` : 'Skema', currentId, items };
}

/* ---- settings shared across recordings (the Player remounts on every navigation) ---- */
const AUTOPLAY_KEY = 'replay.playlist.autoplay';
const LOOP_KEY = 'replay.playlist.loop';
let failedOnlyMem = false;
let collapsedMem: boolean | null = null;

/* ---- autoplay hand-off: the ended Player sets it, the next Player (same SPA) takes it once ---- */
let pendingPlay: { id: string; muted: boolean; at: number } | null = null;
export function takeAutoplay(id: string): { muted: boolean } | null {
  const p = pendingPlay;
  if (!p || p.id !== id || Date.now() - p.at > 60_000) return null;
  pendingPlay = null;
  return { muted: p.muted };
}

/** True while the next recording of the list is being opened (the Player then keeps fullscreen across the change). */
export const autoplayPending = () => !!pendingPlay && Date.now() - pendingPlay.at < 60_000;

/**
 * "Putar semua" (Batch tab): the whole list from the first row — autoplay on, "Hanya gagal" off, and the opened
 * Player starts playing (the click is the user gesture, so sound stays on).
 */
export function queuePlayAll(firstRunId: string): void {
  pref.set(AUTOPLAY_KEY, '1');
  failedOnlyMem = false;
  pendingPlay = { id: firstRunId, muted: false, at: Date.now() };
}

const guideThumbCache = new Map<string, Promise<string | null>>();
/** Memoised per key so scrolling a row out of and back into view does not refetch. */
export function cachedThumb(key: string, load: () => Promise<string | null>): Promise<string | null> {
  let p = guideThumbCache.get(key);
  if (!p) {
    p = load().catch(() => null);
    guideThumbCache.set(key, p);
  }
  return p;
}

export function useMediaQuery(query: string): boolean {
  const [match, setMatch] = useState(() => typeof matchMedia === 'function' && matchMedia(query).matches);
  useEffect(() => {
    if (typeof matchMedia !== 'function') return;
    const mq = matchMedia(query);
    const on = () => setMatch(mq.matches);
    on();
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [query]);
  return match;
}

export interface PlaylistController {
  data: PlaylistData;
  autoplay: boolean;
  loop: boolean;
  failedOnly: boolean;
  collapsed: boolean;
  setAutoplay: (v: boolean) => void;
  setLoop: (v: boolean) => void;
  setFailedOnly: (v: boolean) => void;
  setCollapsed: (v: boolean) => void;
  /** Rows shown (Hanya gagal keeps the current row so the position stays visible). */
  visible: PlaylistItem[];
  next: PlaylistItem | null;
  prev: PlaylistItem | null;
  /** Opens a row and asks its Player to start playing (and to stay in fullscreen). */
  play: (item: PlaylistItem, muted: boolean) => void;
  /** Called when the video ends: opens the next row (when autoplay is on) and asks the next Player to start playing. */
  onEnded: (muted: boolean) => void;
}

export function usePlaylist(data: PlaylistData | null | undefined, mobile: boolean): PlaylistController | null {
  const [autoplay, setAutoplayState] = useState(() => pref.get(AUTOPLAY_KEY) !== '0');
  const [loop, setLoopState] = useState(() => pref.get(LOOP_KEY) === '1');
  const [failedOnly, setFailedOnlyState] = useState(failedOnlyMem);
  const [collapsedPref, setCollapsedPref] = useState<boolean | null>(collapsedMem);
  const collapsed = collapsedPref ?? mobile;

  const visible = useMemo(
    () => (!data ? [] : failedOnly ? data.items.filter(i => i.status === 'failed' || i.runId === data.currentId) : data.items),
    [data, failedOnly],
  );
  const [prev, next] = useMemo(() => {
    const ci = visible.findIndex(i => i.runId === data?.currentId);
    const find = (dir: 1 | -1) => {
      if (!data || ci < 0) return null;
      for (let k = 1; k < visible.length; k++) {
        let idx = ci + dir * k;
        if (idx < 0 || idx >= visible.length) {
          if (!loop) break;
          idx = (idx + visible.length) % visible.length;
        }
        const item = visible[idx];
        if (item.runId && !item.disabled && item.runId !== data.currentId && (!failedOnly || item.status === 'failed')) return item;
      }
      return null;
    };
    return [find(-1), find(1)];
  }, [data, visible, loop, failedOnly]);

  if (!data) return null;
  const play = (item: PlaylistItem, muted: boolean) => {
    if (!item.runId) return;
    // Without a video there is nothing to play or to keep in fullscreen.
    pendingPlay = item.video ? { id: item.runId, muted, at: Date.now() } : null;
    data.onOpen(item.runId);
  };
  return {
    data,
    autoplay,
    loop,
    failedOnly,
    collapsed,
    setAutoplay: v => { pref.set(AUTOPLAY_KEY, v ? '1' : '0'); setAutoplayState(v); },
    setLoop: v => { pref.set(LOOP_KEY, v ? '1' : '0'); setLoopState(v); },
    setFailedOnly: v => { failedOnlyMem = v; setFailedOnlyState(v); },
    setCollapsed: v => { collapsedMem = v; setCollapsedPref(v); },
    visible,
    next,
    prev,
    play,
    onEnded: muted => { if (autoplay && next) play(next, muted); },
  };
}

function Thumb({ item, guideThumb, root }: { item: PlaylistItem; guideThumb?: PlaylistData['guideThumb']; root: React.RefObject<HTMLElement | null> }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [inView, setInView] = useState(false);
  const [img, setImg] = useState<string | null | undefined>(guideThumb && item.runId ? undefined : null);
  const [videoFailed, setVideoFailed] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el || inView) return;
    if (typeof IntersectionObserver !== 'function') { setInView(true); return; }
    const io = new IntersectionObserver(entries => {
      if (entries.some(e => e.isIntersecting)) { setInView(true); io.disconnect(); }
    }, { root: root.current, rootMargin: '80px 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, [inView, root]);

  useEffect(() => {
    if (!inView || !guideThumb || !item.runId) return;
    let live = true;
    guideThumb(item.runId).then(url => { if (live) setImg(url); }, () => { if (live) setImg(null); });
    return () => { live = false; };
  }, [inView, guideThumb, item.runId]);

  const dur = item.duration != null && Number.isFinite(item.duration) ? formatTime(Math.round(item.duration / 1000)) : null;
  let media: React.ReactNode = null;
  if (inView && img) media = <img src={img} alt="" loading="lazy" onLoad={markTall} onError={() => setImg(null)} />;
  else if (inView && img === null && item.video && !videoFailed) {
    media = <video src={`${item.video}#t=1`} preload="metadata" muted playsInline tabIndex={-1} aria-hidden="true" onLoadedMetadata={markTall} onError={() => setVideoFailed(true)} />;
  }
  return (
    <span ref={ref} className={`pl-thumb${media ? '' : ' pl-thumb-empty'}`} aria-hidden="true">
      {media || <Icon name={item.video ? 'video' : 'clapperboard'} size={16} />}
      {dur && <span className="pl-dur">{dur}</span>}
    </span>
  );
}

const BADGE: Record<string, [string, string]> = { passed: ['ok', 'Berhasil'], failed: ['bad', 'Gagal'] };
function Badge({ status, kind }: { status: string; kind: ListKind }) {
  const [tone, label] = BADGE[status] || ['muted', status === 'skipped' ? (kind === 'skema' ? 'Belum dijalankan' : 'Dilewati') : 'Tidak diketahui'];
  return <span className={`ui-badge ui-badge-${tone}`}>{label}</span>;
}

export function PlaylistPanel({ ctl, className = '', onPick }: {
  ctl: PlaylistController;
  className?: string;
  /** Replaces opening the row (fullscreen: keep playing in fullscreen). Also called for the row being played. */
  onPick?: (item: PlaylistItem) => void;
}) {
  const { data, visible, collapsed } = ctl;
  const listRef = useRef<HTMLOListElement>(null);
  const currentRef = useRef<HTMLAnchorElement>(null);
  const listId = useId();
  const position = data.items.findIndex(i => i.runId === data.currentId) + 1;
  const counts = useMemo(() => {
    const c = { passed: 0, failed: 0, skipped: 0 };
    for (const i of data.items) if (i.status === 'passed' || i.status === 'failed' || i.status === 'skipped') c[i.status]++;
    return c;
  }, [data.items]);
  const skippedLabel = data.kind === 'skema' ? 'Belum dijalankan' : 'Dilewati';
  const summary = [`Berhasil ${counts.passed}`, `Gagal ${counts.failed}`, ...(counts.skipped ? [`${skippedLabel} ${counts.skipped}`] : [])].join(' · ');
  const listName = data.kind === 'skema' ? 'Daftar skenario' : 'Playlist batch';

  // Keep the current row in view inside the list only (never scroll the page or the stage).
  useEffect(() => {
    const list = listRef.current, row = currentRef.current;
    if (collapsed || !list || !row) return;
    const top = row.getBoundingClientRect().top - list.getBoundingClientRect().top + list.scrollTop;
    const bottom = top + row.offsetHeight;
    if (top < list.scrollTop) list.scrollTop = top - 6;
    else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight + 6;
  }, [collapsed, data.currentId, visible.length]);

  return (
    <section className={`pl${collapsed ? ' collapsed' : ''} ${className}`.trim()} aria-label={listName} data-testid="playlist" data-kind={data.kind}>
      <div className="pl-head">
        <button type="button" className="pl-toggle" aria-expanded={!collapsed} aria-controls={listId} onClick={() => ctl.setCollapsed(!collapsed)}>
          <span className="pl-head-text">
            <span className="pl-title" title={data.title} data-testid="playlist-title"><Icon name={data.kind === 'skema' ? 'list-checks' : 'list-video'} size={16} />{data.title}</span>
            <span className="pl-meta"><span className="pl-pos" data-testid="playlist-position">{position} / {data.items.length}</span><span aria-hidden="true"> · </span><span data-testid="playlist-summary">{summary}</span></span>
          </span>
          <span className="pl-chev"><Icon name="chevron" size={16} /></span>
          <span className="sr-only">{collapsed ? 'Buka daftar' : 'Tutup daftar'}</span>
        </button>
        {!collapsed && (
          <div className="pl-controls">
            <button type="button" role="switch" aria-checked={ctl.autoplay} className={`pl-switch${ctl.autoplay ? ' on' : ''}`} onClick={() => ctl.setAutoplay(!ctl.autoplay)} title="Putar rekaman berikutnya saat video selesai">
              <span className="pl-switch-track" aria-hidden="true"><span className="pl-switch-dot" /></span>Putar otomatis
            </button>
            <span className="pl-controls-end">
              <button type="button" className={`pl-chip${ctl.failedOnly ? ' on' : ''}`} aria-pressed={ctl.failedOnly} onClick={() => ctl.setFailedOnly(!ctl.failedOnly)} title="Hanya tampilkan dan putar rekaman yang gagal">Hanya gagal</button>
              <button type="button" className={`pl-icon-btn${ctl.loop ? ' on' : ''}`} aria-pressed={ctl.loop} aria-label="Ulangi" title="Ulangi: setelah rekaman terakhir, kembali ke yang pertama" onClick={() => ctl.setLoop(!ctl.loop)}><Icon name="repeat" size={16} /></button>
            </span>
          </div>
        )}
        {!collapsed && ctl.autoplay && ctl.next && (
          <p className="pl-next" data-testid="playlist-next"><span>Berikutnya:</span> <strong title={ctl.next.name}>{ctl.next.name}</strong></p>
        )}
      </div>
      <ol ref={listRef} id={listId} className="pl-list" aria-label={listName} hidden={collapsed}>
        {visible.map(item => {
          const current = item.runId === data.currentId;
          const index = data.items.indexOf(item) + 1;
          const body = <>
            <span className="pl-idx rp-tabular">{current ? <><Icon name="play-fill" size={14} /><span className="sr-only">Sedang diputar, </span></> : index}</span>
            <Thumb item={item} guideThumb={data.guideThumb} root={listRef} />
            <span className="pl-text">
              <span className="pl-name" title={item.name}>{item.name}</span>
              <span className="pl-sub">{item.sub && <span className="pl-file" title={item.sub}>{item.sub}</span>}<Badge status={item.status} kind={data.kind} /></span>
            </span>
          </>;
          return (
            <li key={item.key}>
              {item.disabled || !item.runId
                ? <span className="pl-row disabled" aria-disabled="true" title="Belum ada rekaman untuk skenario ini">{body}</span>
                : <a
                    ref={current ? currentRef : undefined}
                    className={`pl-row${current ? ' current' : ''}`}
                    href={data.href(item.runId)}
                    aria-current={current ? 'true' : undefined}
                    onClick={e => {
                      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                      e.preventDefault();
                      if (onPick) onPick(item); else if (!current) data.onOpen(item.runId!);
                    }}
                  >{body}</a>}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

/** Compact list control of the Panduan view, where the playlist panel is not shown: previous, list, next. */
export function PlaylistNav({ ctl, onPick }: { ctl: PlaylistController; onPick: (item: PlaylistItem) => void }) {
  const { data, prev, next } = ctl;
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const position = data.items.findIndex(i => i.runId === data.currentId) + 1;
  const pick = (item: PlaylistItem) => { setOpen(false); if (item.runId !== data.currentId) onPick(item); };

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(false); btnRef.current?.focus(); } };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('pointerdown', onDown); document.removeEventListener('keydown', onKey); };
  }, [open]);

  return (
    <div ref={ref} className="pl-nav" role="group" aria-label="Pindah rekaman">
      <button type="button" className="ui-btn ui-btn-ghost ui-btn-icon" aria-label="Rekaman sebelumnya" title={prev ? `Rekaman sebelumnya: ${prev.name}` : 'Tidak ada rekaman sebelumnya'} disabled={!prev} onClick={() => prev && pick(prev)}><Icon name="step-back" size={16} /></button>
      <button ref={btnRef} type="button" className="ui-btn pl-nav-list" aria-label={`Daftar putar: ${data.title}, ${position} dari ${data.items.length}`} aria-expanded={open} title={data.title} onClick={() => setOpen(v => !v)}>
        <Icon name={data.kind === 'skema' ? 'list-checks' : 'list-video'} size={16} /><span className="pl-nav-title">{data.title}</span><span className="pl-pos">{position} / {data.items.length}</span>
      </button>
      <button type="button" className="ui-btn ui-btn-ghost ui-btn-icon" aria-label="Rekaman berikutnya" title={next ? `Rekaman berikutnya: ${next.name}` : 'Tidak ada rekaman berikutnya'} disabled={!next} onClick={() => next && pick(next)}><Icon name="step-forward" size={16} /></button>
      {open && <PlaylistPanel className="pl-pop" ctl={{ ...ctl, collapsed: false, setCollapsed: () => setOpen(false) }} onPick={pick} />}
    </div>
  );
}
