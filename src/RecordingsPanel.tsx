import React, { useEffect, useMemo, useRef, useState } from 'react';
import './styles/library.css';
import { Icon, type IconName } from './icons.tsx';
import { pref } from './pref.ts';
import { LIBRARY_SEARCH_ID } from './librarySearch.ts';
import { useDebounced } from './useDebounced.ts';
import { formatDateTimeWib, formatRelDayTimeWib, formatTime, markTall, playerHeading, splitTitle, StatusBadge } from './utils.tsx';
import type { Project, RunSummary } from './types';
import { byStatusThenCreated } from '../shared/runOrder.ts';
import { percentText } from '../shared/percent.ts';

// Shared recordings view (summary strip, status filter, search, sort, cards/list). Used by the signed-in Library and by the
// read-only public folder viewer. It has no management code: the per-row menu is injected through `renderMenu`.

const date = (value?: string) => {
  if (!value || !Number.isFinite(Date.parse(value))) return 'Waktu tidak tersedia';
  return new Intl.DateTimeFormat('id-ID', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(value));
};

type StatusFilter = 'all' | 'passed' | 'failed';
type SortKey = 'newest' | 'oldest' | 'duration';
type ViewMode = 'cards' | 'list';
const VIEW_KEY = 'replay.libraryView';
const readView = (): ViewMode => {
  return pref.get(VIEW_KEY) === 'list' ? 'list' : 'cards';
};
export interface Entry { project: Project; run: RunSummary }

const hasDuration = (ms?: number): ms is number => typeof ms === 'number' && Number.isFinite(ms);
const shortLength = (ms?: number) => (hasDuration(ms) ? formatTime(Math.round(ms / 1000)) : '—');
const longLength = (ms?: number) => {
  if (!hasDuration(ms)) return 'Durasi tidak tersedia';
  const seconds = Math.max(0, Math.round(ms / 1000));
  return seconds < 60 ? `${seconds} detik` : `${Math.floor(seconds / 60)} menit ${String(seconds % 60).padStart(2, '0')} detik`;
};
interface RecordingRowProps {
  run: RunSummary;
  project: Project;
  showOwner: boolean;
  onOpen: (project: Project, run: RunSummary) => void;
  menuOpen: boolean;
  /** Owner management menu (omitted in read-only views). */
  menu?: React.ReactNode;
}

function RecordingRow({ run, project, showOwner, onOpen, menuOpen, menu }: RecordingRowProps) {
  const heading = playerHeading(run.title, project.name);
  const canManage = run.access !== 'shared' && run.access !== 'admin';
  const open = () => { if (!run.deleted) onOpen(project, run); };
  const owner = run.ownerEmail || '';
  return (
    <tr
      className={`lib-row${menuOpen ? ' menu-open' : ''}${run.deleted ? ' is-deleted' : ''}`}
      aria-disabled={run.deleted || undefined}
      onClick={open}
    >
      <td className="lib-col-thumb">
        <span className="lib-thumb">
          {run.video && !run.deleted
            ? <video src={`${run.video}#t=0.5`} muted preload="metadata" playsInline aria-hidden="true" onLoadedMetadata={markTall} />
            : <Icon name="library" size={16} />}
        </span>
      </td>
      <td className="lib-col-title">
        <button type="button" className="lib-open" disabled={run.deleted} tabIndex={run.deleted ? -1 : undefined} aria-label={`Buka rekaman ${run.title}`}>
          <span className="lib-title" title={run.title}>{heading.title}</span>
        </button>
        {heading.subtitle && <span className="lib-sub" title={heading.subtitle}>{heading.subtitle}</span>}
        {!canManage && owner && <span className="lib-by" title={owner}>· {owner}</span>}
      </td>
      <td className="lib-col-status"><StatusBadge status={run.status} /></td>
      <td className="lib-col-folder">
        <span className="lib-folder">
          <span className="lib-folder-name" title={project.name}>{project.name}</span>
          {run.access === 'shared' && <span className="ui-badge ui-badge-muted ui-badge-nodot" title={owner ? `Dibagikan oleh ${owner}` : 'Dibagikan'}>Dibagikan</span>}
          {run.access === 'admin' && <span className="ui-badge ui-badge-muted ui-badge-nodot" title="Hanya dapat dilihat (baca-saja)">Baca-saja</span>}
          {run.shareVisibility === 'public' && <span className="ui-badge ui-badge-accent ui-badge-nodot" title={run.shareExpiresAt ? `Berlaku hingga ${date(run.shareExpiresAt)}` : 'Aktif tanpa kedaluwarsa'}>Publik</span>}
        </span>
      </td>
      {!run.deleted && <td className="ui-num">{run.eventCount ?? '—'}</td>}
      {!run.deleted && <td className="ui-num">{run.noteCount ? run.noteCount : ''}</td>}
      <td className="ui-num" title={longLength(run.duration)}>{shortLength(run.duration)}</td>
      {showOwner && (
        <td>
          {run.access !== 'owner' && run.access && owner
            ? <span className="lib-owner" title={run.access === 'shared' ? `Dibagikan oleh ${owner}` : `${owner} (baca-saja)`}><span className="ui-avatar">{owner.charAt(0)}</span></span>
            : null}
        </td>
      )}
      <td className="lib-col-time" title={run.startedAt ? formatDateTimeWib(run.startedAt) : undefined}>{formatRelDayTimeWib(run.startedAt)}</td>
      <td className="lib-col-actions" onClick={e => e.stopPropagation()} onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') e.stopPropagation(); }}>
        {menu}
      </td>
    </tr>
  );
}

const HOVER_DELAY_MS = 600;
const canHoverPreview = () =>
  typeof matchMedia === 'function' && matchMedia('(hover: hover) and (pointer: fine)').matches && !matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * Card thumbnail that plays the recording muted after the pointer rests on the card for a moment (like YouTube):
 * progress bar at the bottom, remaining time in the duration badge; leaving the card stops it and shows the still again.
 * Off for touch screens and reduced motion.
 */
function CardThumb({ run, hovered }: { run: RunSummary; hovered: boolean }) {
  const ref = useRef<HTMLVideoElement>(null);
  const timer = useRef<number | undefined>(undefined);
  const [playing, setPlaying] = useState(false);
  const [progress, setProgress] = useState(0);
  const [left, setLeft] = useState<number | null>(null);
  const hasVideo = Boolean(run.video && !run.deleted);

  const stop = () => {
    window.clearTimeout(timer.current);
    const el = ref.current;
    if (el) { el.pause(); try { el.currentTime = 0.5; } catch { /* not seekable yet */ } }
    setPlaying(false); setProgress(0); setLeft(null);
  };
  const start = () => {
    if (!hasVideo || !canHoverPreview()) return;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      const el = ref.current;
      if (!el) return;
      el.muted = true;
      try { el.currentTime = 0; } catch { /* not seekable yet */ }
      el.play()?.then(() => setPlaying(true), () => setPlaying(false));
    }, HOVER_DELAY_MS);
  };
  useEffect(() => { if (hovered) start(); else stop(); }, [hovered]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const onTime = () => {
    const el = ref.current;
    if (!el || !playing || !Number.isFinite(el.duration) || el.duration <= 0) return;
    setProgress(Math.min(1, el.currentTime / el.duration));
    setLeft(Math.max(0, Math.ceil(el.duration - el.currentTime)));
  };

  return (
    <div className={`lib-card-thumb${playing ? ' is-previewing' : ''}`} data-testid="card-thumb">
      {hasVideo
        ? <video ref={ref} src={`${run.video}#t=0.5`} muted loop preload="metadata" playsInline aria-hidden="true" onLoadedMetadata={markTall} onTimeUpdate={onTime} />
        : null}
      <span className="lib-card-play" aria-hidden="true"><Icon name="play" size={18} /></span>
      {hasDuration(run.duration) && (
        <span className="lib-card-dur" title={longLength(run.duration)}>{playing && left !== null ? formatTime(left) : shortLength(run.duration)}</span>
      )}
      {playing && <span className="lib-card-progress" aria-hidden="true"><i style={{ transform: `scaleX(${progress})` }} /></span>}
    </div>
  );
}

function RecordingCard({ run, project, onOpen, menuOpen, menu }: RecordingRowProps) {
  const heading = playerHeading(run.title, project.name);
  const { name, context } = splitTitle(heading.title);
  const suite = context.join(' › ');
  const owner = run.ownerEmail || '';
  const [hovered, setHovered] = useState(false);
  return (
    <article className={`lib-card${menuOpen ? ' menu-open' : ''}${run.deleted ? ' is-deleted' : ''}`} onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)}>
      <CardThumb run={run} hovered={hovered && !menuOpen} />
      {menu && !run.deleted && <div className="lib-card-menu">{menu}</div>}
      <div className="lib-card-body">
        <button type="button" className="lib-open lib-card-open" disabled={run.deleted} tabIndex={run.deleted ? -1 : undefined} aria-label={`Buka rekaman ${run.title}`} onClick={() => { if (!run.deleted) onOpen(project, run); }}>
          {suite && <span className="lib-card-suite" title={suite}>{suite}</span>}
          <span className="lib-card-title" title={run.title}>{name}</span>
        </button>
        <span className="lib-card-sub" title={heading.subtitle || project.name}><Icon name="file-code" size={14} /><span>{heading.subtitle || project.name}</span></span>
        <div className="lib-card-meta">
          <span className="lib-card-who">
            {owner && <span className="ui-avatar" title={run.access === 'shared' ? `Dibagikan oleh ${owner}` : owner}>{owner.charAt(0)}</span>}
            <span className="lib-card-date" title={run.startedAt ? formatDateTimeWib(run.startedAt) : undefined}>{formatRelDayTimeWib(run.startedAt)}</span>
          </span>
          <span className="lib-card-badges">
            <StatusBadge status={run.status} />
            {run.access === 'shared' && <span className="ui-badge ui-badge-muted ui-badge-nodot" title={owner ? `Dibagikan oleh ${owner}` : 'Dibagikan'}>Dibagikan</span>}
            {run.access === 'admin' && <span className="ui-badge ui-badge-muted ui-badge-nodot" title="Hanya dapat dilihat (baca-saja)">Baca-saja</span>}
            {run.shareVisibility === 'public' && <span className="ui-badge ui-badge-accent ui-badge-nodot" title={run.shareExpiresAt ? `Berlaku hingga ${date(run.shareExpiresAt)}` : 'Aktif tanpa kedaluwarsa'}>Publik</span>}
          </span>
        </div>
        {run.deleted && menu}
      </div>
    </article>
  );
}

export interface MenuControl { open: boolean; toggle: () => void; close: () => void }

interface RecordingsPanelProps {
  /** Recordings in scope (tab / folder already applied). The panel does search, status filter and sort itself. */
  entries: Entry[];
  loading?: boolean;
  error?: string;
  onRefresh?: () => void;
  onOpen: (project: Project, run: RunSummary) => void;
  renderMenu?: (project: Project, run: RunSummary, menu: MenuControl) => React.ReactNode;
  /** Changes when the scope changes (tab / folder): resets search and filter. */
  resetKey: string;
  notice?: string;
  emptyIcon: IconName;
  emptyTitle: string;
  emptyText: string;
  /** Library root only: onboarding card in the grid and the demo button in the empty state. */
  isRoot?: boolean;
  onGuide?: () => void;
  onDemo?: () => void;
}

export default function RecordingsPanel({ entries, loading, error, onRefresh, onOpen, renderMenu, resetKey, notice, emptyIcon, emptyTitle, emptyText, isRoot, onGuide, onDemo }: RecordingsPanelProps) {
  const [query, setQuery] = useState('');
  const debouncedQuery = useDebounced(query);
  const [menuKey, setMenuKey] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [sort, setSort] = useState<SortKey>('newest');
  const [viewMode, setViewMode] = useState<ViewMode>(readView);
  const changeViewMode = () => {
    const next: ViewMode = viewMode === 'cards' ? 'list' : 'cards';
    setViewMode(next);
    pref.set(VIEW_KEY, next);
  };
  useEffect(() => { setQuery(''); setMenuKey(null); setStatusFilter('all'); }, [resetKey]);

  const q = debouncedQuery.trim().toLowerCase();
  const byNewest = (a: Entry, b: Entry) => (b.run.startedAt || '').localeCompare(a.run.startedAt || '');
  const view = useMemo(() => [...entries].sort(byNewest), [entries]);
  const searched = view.filter(({ project, run }) => `${project.name} ${project.path} ${run.title}`.toLowerCase().includes(q));
  const counts = {
    all: searched.length,
    passed: searched.filter(x => x.run.status === 'passed').length,
    failed: searched.filter(x => x.run.status === 'failed').length,
  };
  const recordings = searched
    .filter(x => statusFilter === 'all' || x.run.status === statusFilter)
    .sort((a, b) => sort === 'oldest' ? -byNewest(a, b) : sort === 'duration' ? (b.run.duration ?? -1) - (a.run.duration ?? -1) : byStatusThenCreated(a.run, b.run)); // "Terbaru" = API order: by status, then newest created

  const stats = useMemo(() => {
    const passed = view.filter(x => x.run.status === 'passed').length;
    const failed = view.filter(x => x.run.status === 'failed').length;
    const judged = passed + failed;
    const durs = view.map(x => x.run.duration).filter(hasDuration);
    return {
      total: view.length,
      rate: judged ? (passed / judged) * 100 : null,
      failed,
      avg: durs.length ? durs.reduce((a, b) => a + b, 0) / durs.length : null,
      last10: view.slice(0, 10).reverse().map(x => x.run.status),
    };
  }, [view]);

  const showOwner = recordings.some(x => x.run.access && x.run.access !== 'owner');
  const trashView = recordings.some(x => x.run.deleted); // the row buttons take the room of two columns
  const filtered = Boolean(q) || statusFilter !== 'all';
  const filters: [StatusFilter, string][] = [['all', 'Semua'], ['passed', 'Berhasil'], ['failed', 'Gagal']];
  const rowProps = ({ project, run }: Entry) => {
    const key = `${project.id}:${run.id}`;
    const ctl: MenuControl = { open: menuKey === key, toggle: () => setMenuKey(menuKey === key ? null : key), close: () => setMenuKey(k => k === key ? null : k) };
    return { key, project, run, showOwner, onOpen, menuOpen: ctl.open, menu: renderMenu?.(project, run, ctl) };
  };

  return (
    <>
      {!loading && !error && view.length > 0 && (
        <section className="lib-strip" aria-label="Ringkasan">
          <div>
            <span className="lib-strip-icon tone-primary" aria-hidden="true"><Icon name="video" size={19} /></span>
            <span className="lib-strip-text"><span>Rekaman</span><strong>{stats.total}</strong></span>
          </div>
          <div>
            <span className="lib-strip-icon tone-ok" aria-hidden="true"><Icon name="circle-check" size={19} /></span>
            <span className="lib-strip-text">
              <span>Tingkat keberhasilan</span>
              <span className="lib-strip-value">
                <strong>{stats.rate === null ? '—' : percentText(stats.rate)}</strong>
                <span className="lib-spark" aria-hidden="true">{stats.last10.map((st, i) => <i key={i} className={st === 'passed' ? 'ok' : st === 'failed' ? 'bad' : ''} />)}</span>
              </span>
            </span>
          </div>
          <div>
            <span className="lib-strip-icon tone-bad" aria-hidden="true"><Icon name="circle-x" size={19} /></span>
            <span className="lib-strip-text"><span>Gagal</span><strong className={stats.failed ? 'bad' : ''}>{stats.failed}</strong></span>
          </div>
          <div>
            <span className="lib-strip-icon tone-warn" aria-hidden="true"><Icon name="timer" size={19} /></span>
            <span className="lib-strip-text"><span>Rata-rata durasi</span><strong>{stats.avg === null ? '—' : shortLength(stats.avg)}</strong></span>
          </div>
        </section>
      )}
      <div className="lib-toolbar">
        <div className="ui-seg" role="group" aria-label="Filter status">
          {filters.map(([key, label]) => (
            <button key={key} type="button" aria-pressed={statusFilter === key} onClick={() => setStatusFilter(key)}>{label} <em>{counts[key]}</em></button>
          ))}
        </div>
        <label className="lib-search">
          <Icon name="search" size={15} />
          <input id={LIBRARY_SEARCH_ID} className="ui-input" type="search" value={query} onChange={e => setQuery(e.target.value)} placeholder="Cari proyek atau pengujian" aria-label="Cari proyek atau pengujian" />
        </label>
        <label className="lib-sort">
          <span className="sr-only">Urutkan</span>
          <select className="ui-input" value={sort} onChange={e => setSort(e.target.value as SortKey)} aria-label="Urutkan">
            <option value="newest">Terbaru</option>
            <option value="oldest">Terlama</option>
            <option value="duration">Durasi</option>
          </select>
        </label>
        <button type="button" className="lib-viewtoggle" onClick={changeViewMode} aria-label={`Tampilan: ${viewMode === 'cards' ? 'Kartu' : 'Daftar'}. Ganti ke ${viewMode === 'cards' ? 'daftar' : 'kartu'}`} title={`Ganti ke tampilan ${viewMode === 'cards' ? 'daftar' : 'kartu'}`}>
          <span className={viewMode === 'cards' ? 'on' : ''}><Icon name="grid" size={16} /></span>
          <span className={viewMode === 'list' ? 'on' : ''}><Icon name="list" size={16} /></span>
        </button>
      </div>
      {notice && <p className="ui-callout ui-callout-bad lib-alert" role="alert">{notice}</p>}
      {loading ? <div className={`lib-skeleton${viewMode === 'cards' ? ' lib-skeleton-cards' : ''}`} aria-busy="true" aria-label="Memuat rekaman">{Array.from({ length: 6 }, (_, i) => <span key={i} className="ui-skeleton" />)}</div>
        : error ? <div className="ui-empty lib-state"><strong>Daftar belum dapat dimuat</strong><p>{error}</p>{onRefresh && <button type="button" className="ui-btn" onClick={onRefresh}>Coba lagi</button>}</div>
          : recordings.length && viewMode === 'cards' ? (
            <div className="lib-grid">
              {recordings.map(entry => { const { key, ...p } = rowProps(entry); return <RecordingCard key={key} {...p} />; })}
              {onGuide && isRoot && !filtered && recordings.length < 6 && (
                <div className="lib-onboard">
                  <span className="lib-empty-icon" aria-hidden="true"><Icon name="sparkles" size={22} /></span>
                  <strong>Rekam test berikutnya</strong>
                  <p>Hubungkan AI agent atau pipeline CI Anda — rekaman baru akan muncul di sini otomatis.</p>
                  <button type="button" className="ui-btn" onClick={onGuide}><Icon name="book-open" size={16} />Buka panduan</button>
                </div>
              )}
            </div>
          ) : recordings.length ? (
            <table className="ui-table lib-table">
              <thead>
                <tr>
                  <th className="lib-col-thumb"><span className="sr-only">Pratinjau</span></th>
                  <th>Skenario</th>
                  <th>Status</th>
                  <th className="lib-col-folder">Folder</th>
                  {!trashView && <th className="ui-num">Event</th>}
                  {!trashView && <th className="ui-num">Catatan</th>}
                  <th className="ui-num">Durasi</th>
                  {showOwner && <th>Pemilik</th>}
                  <th>Waktu</th>
                  <th className="lib-col-actions"><span className="sr-only">Aksi</span></th>
                </tr>
              </thead>
              <tbody>
                {recordings.map(entry => { const { key, ...p } = rowProps(entry); return <RecordingRow key={key} {...p} />; })}
              </tbody>
            </table>
          ) : (
            <div className="ui-empty lib-state">
              <span className="lib-empty-icon"><Icon name={emptyIcon} size={22} /></span>
              <strong>{filtered ? 'Rekaman tidak ditemukan' : emptyTitle}</strong>
              <p>{filtered ? 'Coba gunakan kata kunci atau filter lain.' : emptyText}</p>
              {!filtered && isRoot && onDemo && <button type="button" className="ui-btn" onClick={onDemo}>Lihat rekaman contoh</button>}
            </div>
          )}
    </>
  );
}
