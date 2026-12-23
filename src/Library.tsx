import React, { useEffect, useMemo, useState } from 'react';
import './styles/library.css';
import { Icon } from './icons.tsx';
import Report, { ExportMenu } from './Report.tsx';
import Batches from './Batches.tsx';
import { groupBatches } from '../shared/batch.ts';
import {
  formatRecordingDate as date,
  ManageDialog,
  RecordingDropdown,
  runImmediateRecordingAction,
  type ManageTarget,
  type RecordingAction,
} from './RecordingManage.tsx';
import { PageTitle } from './TopBar.tsx';
import { pref } from './pref.ts';
import UiDialog from './UiDialog.tsx';
import HistoryModal from './HistoryModal.tsx';
import { LIBRARY_SEARCH_ID } from './librarySearch.ts';
import { useDebounced } from './useDebounced.ts';
import { formatDateTimeWib, formatRelDayTimeWib, formatTime, playerHeading, splitTitle, StatusBadge } from './utils.tsx';
import type { LibraryTab } from './routes.ts';
import type { Project, RunSummary } from './types';

type StatusFilter = 'all' | 'passed' | 'failed';
type SortKey = 'newest' | 'oldest' | 'duration';
type ViewMode = 'cards' | 'list';
const VIEW_KEY = 'replay.libraryView';
const readView = (): ViewMode => {
  return pref.get(VIEW_KEY) === 'list' ? 'list' : 'cards';
};
interface Entry { project: Project; run: RunSummary }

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
  onToggleMenu: () => void;
  onCloseMenu: () => void;
  onAction: (project: Project, run: RunSummary, action: RecordingAction) => void;
  onLog: (project: Project, run: RunSummary) => void;
}

function RecordingRow({ run, project, showOwner, onOpen, menuOpen, onToggleMenu, onCloseMenu, onAction, onLog }: RecordingRowProps) {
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
            ? <video src={`${run.video}#t=0.5`} muted preload="metadata" playsInline aria-hidden="true" />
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
      <td className="ui-num">{run.eventCount ?? '—'}</td>
      <td className="ui-num">{run.noteCount ? run.noteCount : ''}</td>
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
        {canManage
          ? <RecordingDropdown project={project} run={run} open={menuOpen} onToggle={onToggleMenu} onClose={onCloseMenu} onAction={onAction} onLog={() => onLog(project, run)} />
          : !run.deleted && <LogButton title={run.title} onClick={() => onLog(project, run)} />}
      </td>
    </tr>
  );
}

function LogButton({ title, onClick }: { title: string; onClick: () => void }) {
  return (
    <button type="button" className="ui-btn ui-btn-ghost ui-btn-icon record-manage lib-log-btn" aria-label={`Log pengujian ${title}`} title="Riwayat pengujian" onClick={e => { e.stopPropagation(); onClick(); }}>
      <Icon name="history" size={16} />
    </button>
  );
}

function RecordingCard({ run, project, onOpen, menuOpen, onToggleMenu, onCloseMenu, onAction, onLog }: RecordingRowProps) {
  const heading = playerHeading(run.title, project.name);
  const { name, context } = splitTitle(heading.title);
  const suite = context.join(' › ');
  const canManage = run.access !== 'shared' && run.access !== 'admin';
  const owner = run.ownerEmail || '';
  return (
    <article className={`lib-card${menuOpen ? ' menu-open' : ''}${run.deleted ? ' is-deleted' : ''}`}>
      <div className="lib-card-thumb">
        {run.video && !run.deleted
          ? <video src={`${run.video}#t=0.5`} muted preload="metadata" playsInline aria-hidden="true" />
          : null}
        <span className="lib-card-play" aria-hidden="true"><Icon name="play" size={18} /></span>
        {hasDuration(run.duration) && <span className="lib-card-dur" title={longLength(run.duration)}>{shortLength(run.duration)}</span>}
      </div>
      {(canManage || !run.deleted) && (
        <div className="lib-card-menu">
          {canManage
            ? <RecordingDropdown project={project} run={run} open={menuOpen} onToggle={onToggleMenu} onClose={onCloseMenu} onAction={onAction} onLog={() => onLog(project, run)} />
            : <LogButton title={run.title} onClick={() => onLog(project, run)} />}
        </div>
      )}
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
      </div>
    </article>
  );
}

function EmptyTrashDialog({ count, onClose, onDone, onNotify }: { count: number; onClose: () => void; onDone: () => Promise<void>; onNotify?: (text: string, tone?: 'ok' | 'error') => void }) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setPending(true);
    setError('');
    try {
      const r = await fetch('/api/replay/recordings/action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'empty-trash' }),
      });
      const d = await r.json();
      if (!r.ok) throw Error(d.error || 'Gagal mengosongkan tempat sampah.');
      await onDone();
      onNotify?.('Tempat sampah dikosongkan.');
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal mengosongkan tempat sampah.');
    } finally {
      setPending(false);
    }
  }

  return (
    <UiDialog className="ui-dialog" onClose={onClose} aria-label="Kosongkan tempat sampah">
      <form onSubmit={submit}>
        <div className="ui-dialog-head">
          <div><span className="ui-dialog-eyebrow">Tempat sampah</span><h2>Kosongkan tempat sampah</h2></div>
          <button type="button" className="ui-btn ui-btn-ghost ui-btn-icon" onClick={onClose} aria-label="Tutup"><Icon name="close" size={16} /></button>
        </div>
        <div className="ui-dialog-body">
          <p className="ui-dialog-text">Semua <strong>{count} rekaman</strong> di tempat sampah akan dihapus permanen dan tidak dapat dipulihkan.</p>
          {error && <p className="ui-callout ui-callout-bad" role="alert">{error}</p>}
        </div>
        <div className="ui-dialog-foot">
          <button type="button" className="ui-btn" onClick={onClose} disabled={pending}>Batal</button>
          <button className="ui-btn ui-btn-primary ui-btn-danger" disabled={pending}>{pending ? 'Menghapus…' : 'Kosongkan'}</button>
        </div>
      </form>
    </UiDialog>
  );
}

interface LibraryProps {
  projects: Project[];
  loading: boolean;
  error: string;
  onRefresh: () => Promise<void>;
  onOpen: (project: Project, run: RunSummary) => void;
  onDemo: () => void;
  onGuide?: () => void;
  onAddFolder?: () => void;
  onNotify?: (text: string, tone?: 'ok' | 'error') => void;
  tab: LibraryTab;
  folderId: string | null;
  onTabChange: (tab: LibraryTab) => void;
  onFolderChange: (folderId: string | null) => void;
  /** Opens a run by id (from the "Log" / Riwayat pengujian modal). */
  onOpenRun: (projectId: string, runId: string) => void;
}

export default function Library({ projects, loading, error, onRefresh, onOpen, onDemo, onGuide, onAddFolder, onNotify, tab, folderId, onTabChange, onOpenRun }: LibraryProps) {
  const [query, setQuery] = useState('');
  const debouncedQuery = useDebounced(query);
  const [target, setTarget] = useState<ManageTarget | null>(null);
  const [emptyTrashOpen, setEmptyTrashOpen] = useState(false);
  const [menuKey, setMenuKey] = useState<string | null>(null);
  const [actionError, setActionError] = useState('');
  const [logTarget, setLogTarget] = useState<{ projectId: string; runId: string } | null>(null);
  const openLog = (project: Project, run: RunSummary) => { setMenuKey(null); setLogTarget({ projectId: project.id, runId: run.id }); };
  const [folderView, setFolderView] = useState<'skema' | 'rekaman' | 'batch'>('skema');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [sort, setSort] = useState<SortKey>('newest');
  const [viewMode, setViewMode] = useState<ViewMode>(readView);
  const changeViewMode = () => {
    const next: ViewMode = viewMode === 'cards' ? 'list' : 'cards';
    setViewMode(next);
    pref.set(VIEW_KEY, next);
  };
  const selected = useMemo(() => (folderId ? projects.find(p => p.id === folderId) || null : null), [folderId, projects]);

  const entries = useMemo<Entry[]>(
    () => projects.flatMap(project => project.runs.map(run => ({ project, run }))),
    [projects],
  );
  const all = entries.filter(x => !x.run.archivedAt);
  const archived = entries.filter(x => x.run.archivedAt);
  const trash: Entry[] = projects.flatMap(project => (project.trash || []).map(run => ({ project, run })));
  const q = debouncedQuery.trim().toLowerCase();
  const byNewest = (a: Entry, b: Entry) => (b.run.startedAt || '').localeCompare(a.run.startedAt || '');
  const view = (tab === 'archive' ? archived : tab === 'trash' ? trash : all)
    .filter(({ project }) => !selected || selected.id === project.id)
    .sort(byNewest);
  const searched = view.filter(({ project, run }) => `${project.name} ${project.path} ${run.title}`.toLowerCase().includes(q));
  const counts = {
    all: searched.length,
    passed: searched.filter(x => x.run.status === 'passed').length,
    failed: searched.filter(x => x.run.status === 'failed').length,
  };
  const recordings = searched
    .filter(x => statusFilter === 'all' || x.run.status === statusFilter)
    .sort((a, b) => sort === 'oldest' ? -byNewest(a, b) : sort === 'duration' ? (b.run.duration ?? -1) - (a.run.duration ?? -1) : byNewest(a, b));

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

  const toggleView = (value: 'archive' | 'trash') => onTabChange(tab === value && !selected ? 'recordings' : value);

  useEffect(() => { setQuery(''); setMenuKey(null); setStatusFilter('all'); }, [tab, folderId]);
  useEffect(() => { setFolderView('skema'); }, [folderId]);
  const skemaView = Boolean(selected) && tab === 'recordings' && folderView === 'skema';
  const batchView = Boolean(selected) && tab === 'recordings' && folderView === 'batch';
  // Grouped from the library payload, which is already access-filtered (recording-only shares see only their runs).
  const batches = useMemo(() => groupBatches(selected ? selected.runs.filter(r => !r.archivedAt) : []), [selected]);
  const showOwner = recordings.some(x => x.run.access && x.run.access !== 'owner');

  async function handleMenuAction(project: Project, run: RunSummary, action: RecordingAction) {
    setMenuKey(null);
    setActionError('');
    if (action === 'archive' || action === 'unarchive' || action === 'restore') {
      const err = await runImmediateRecordingAction(project, run, action, onRefresh, onNotify);
      if (err) setActionError(err);
      return;
    }
    setTarget({ project, run, action });
  }

  const pageTitle = selected ? selected.name : tab === 'archive' ? 'Arsip rekaman' : tab === 'trash' ? 'Tempat sampah' : 'Semua rekaman';
  const readOnlyFolder = Boolean(selected && selected.access && selected.access !== 'owner');
  const pageSub = selected
    ? `${selected.path || 'Folder proyek'}${readOnlyFolder && selected.ownerEmail ? ` · Pemilik: ${selected.ownerEmail}` : ''}`
    : tab === 'archive' ? 'Rekaman yang diarsipkan dapat dipulihkan.' : tab === 'trash' ? 'Rekaman yang dihapus dapat dipulihkan ke folder asal.' : 'Hasil pengujian end-to-end dari seluruh folder Anda.';

  const actions = (
    <>
      {selected && skemaView && <ExportMenu projectId={selected.id} />}
      {!selected && tab === 'trash' && trash.length > 0 && (
        <button type="button" className="ui-btn ui-btn-danger" onClick={() => setEmptyTrashOpen(true)}>Kosongkan sampah</button>
      )}
      <button type="button" className={`ui-btn ui-btn-icon lib-toggle${!selected && tab === 'archive' ? ' on' : ''}`} aria-label="Arsip" aria-pressed={!selected && tab === 'archive'} title="Arsip" onClick={() => toggleView('archive')}><Icon name="archive" size={16} /></button>
      <button type="button" className={`ui-btn ui-btn-icon lib-toggle${!selected && tab === 'trash' ? ' on' : ''}`} aria-label="Tempat sampah" aria-pressed={!selected && tab === 'trash'} title="Tempat sampah" onClick={() => toggleView('trash')}><Icon name="trash" size={16} /></button>
      {onAddFolder && <button type="button" className="ui-btn ui-btn-primary lib-newfolder" onClick={onAddFolder}><Icon name="folder-plus" size={16} />Folder baru</button>}
    </>
  );

  const emptyTitle = q || statusFilter !== 'all' ? 'Rekaman tidak ditemukan' : selected ? 'Folder ini masih kosong' : tab === 'archive' ? 'Arsip masih kosong' : tab === 'trash' ? 'Tempat sampah kosong' : 'Belum ada rekaman';
  const emptyText = q || statusFilter !== 'all' ? 'Coba gunakan kata kunci atau filter lain.' : selected ? 'Belum ada rekaman tersimpan di folder ini.' : tab === 'archive' ? 'Rekaman yang Anda arsipkan akan muncul di sini.' : tab === 'trash' ? 'Rekaman yang ada di tempat sampah dapat dipulihkan atau dihapus permanen.' : 'Jalankan pengujian untuk menambahkan rekaman di sini.';

  const filters: [StatusFilter, string][] = [['all', 'Semua'], ['passed', 'Lulus'], ['failed', 'Gagal']];

  return (
    <>
      <main className="lib-main">
        <PageTitle title={pageTitle} subtitle={pageSub} actions={actions} badge={readOnlyFolder ? <span className="ui-badge ui-badge-muted ui-badge-nodot">Baca-saja</span> : undefined} />
        {selected && tab === 'recordings' && (
          <div className="ui-tabs lib-tabs" role="tablist">
            <button type="button" role="tab" aria-selected={folderView === 'rekaman'} onClick={() => setFolderView('rekaman')}>Rekaman <span className="ui-count" aria-hidden="true">{selected.runs.filter(r => !r.archivedAt).length}</span></button>
            <button type="button" role="tab" aria-selected={folderView === 'skema'} onClick={() => setFolderView('skema')}>Skema</button>
            <button type="button" role="tab" aria-selected={folderView === 'batch'} onClick={() => setFolderView('batch')}>Batch <span className="ui-count" aria-hidden="true">{batches.filter(b => b.batchId).length}</span></button>
          </div>
        )}
        {skemaView && selected ? <Report project={selected} onOpen={onOpen} onLog={run => openLog(selected, run)} /> : batchView && selected ? <Batches project={selected} batches={batches} onOpen={onOpen} /> : <>
          {!loading && !error && view.length > 0 && (
            <section className="lib-strip" aria-label="Ringkasan">
              <div>
                <span className="lib-strip-icon tone-primary" aria-hidden="true"><Icon name="video" size={19} /></span>
                <span className="lib-strip-text"><span>Rekaman</span><strong>{stats.total}</strong></span>
              </div>
              <div>
                <span className="lib-strip-icon tone-ok" aria-hidden="true"><Icon name="circle-check" size={19} /></span>
                <span className="lib-strip-text">
                  <span>Tingkat lulus</span>
                  <span className="lib-strip-value">
                    <strong>{stats.rate === null ? '—' : `${stats.rate.toFixed(1).replace('.', ',')}%`}</strong>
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
          {actionError && <p className="ui-callout ui-callout-bad lib-alert" role="alert">{actionError}</p>}
          {loading ? <div className={`lib-skeleton${viewMode === 'cards' ? ' lib-skeleton-cards' : ''}`} aria-busy="true" aria-label="Memuat rekaman">{Array.from({ length: 6 }, (_, i) => <span key={i} className="ui-skeleton" />)}</div>
            : error ? <div className="ui-empty lib-state"><strong>Daftar belum dapat dimuat</strong><p>{error}</p><button type="button" className="ui-btn" onClick={onRefresh}>Coba lagi</button></div>
              : recordings.length && viewMode === 'cards' ? (
                <div className="lib-grid">
                  {recordings.map(({ project, run }) => {
                    const key = `${project.id}:${run.id}`;
                    return <RecordingCard key={key} project={project} run={run} showOwner={showOwner} onOpen={onOpen} menuOpen={menuKey === key} onToggleMenu={() => setMenuKey(menuKey === key ? null : key)} onCloseMenu={() => setMenuKey(k => k === key ? null : k)} onAction={handleMenuAction} onLog={openLog} />;
                  })}
                  {onGuide && tab === 'recordings' && !selected && !q && statusFilter === 'all' && recordings.length < 6 && (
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
                      <th>Folder</th>
                      <th className="ui-num">Event</th>
                      <th className="ui-num">Catatan</th>
                      <th className="ui-num">Durasi</th>
                      {showOwner && <th>Pemilik</th>}
                      <th>Waktu</th>
                      <th className="lib-col-actions"><span className="sr-only">Aksi</span></th>
                    </tr>
                  </thead>
                  <tbody>
                    {recordings.map(({ project, run }) => {
                      const key = `${project.id}:${run.id}`;
                      return <RecordingRow key={key} project={project} run={run} showOwner={showOwner} onOpen={onOpen} menuOpen={menuKey === key} onToggleMenu={() => setMenuKey(menuKey === key ? null : key)} onCloseMenu={() => setMenuKey(k => k === key ? null : k)} onAction={handleMenuAction} onLog={openLog} />;
                    })}
                  </tbody>
                </table>
              ) : (
                <div className="ui-empty lib-state">
                  <span className="lib-empty-icon"><Icon name={tab === 'archive' ? 'archive' : tab === 'trash' ? 'trash' : selected ? 'folder' : 'library'} size={22} /></span>
                  <strong>{emptyTitle}</strong>
                  <p>{emptyText}</p>
                  {!q && statusFilter === 'all' && !selected && tab === 'recordings' && <button type="button" className="ui-btn" onClick={onDemo}>Lihat rekaman contoh</button>}
                </div>
              )}
        </>}
      </main>
      {target && <ManageDialog key={`${target.project.id}-${target.run.id}-${target.action}`} target={target} projects={projects} onClose={() => setTarget(null)} onDone={onRefresh} onNotify={onNotify} />}
      {logTarget && (
        <HistoryModal
          key={`${logTarget.projectId}-${logTarget.runId}`}
          projectId={logTarget.projectId}
          runId={logTarget.runId}
          markCurrent={false}
          onClose={() => setLogTarget(null)}
          onOpenRun={onOpenRun}
        />
      )}
      {emptyTrashOpen && <EmptyTrashDialog count={trash.length} onClose={() => setEmptyTrashOpen(false)} onDone={onRefresh} onNotify={onNotify} />}
    </>
  );
}
