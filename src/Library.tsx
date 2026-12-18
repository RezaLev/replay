import React, { useEffect, useMemo, useRef, useState } from 'react';
import './library.css';
import { Icon } from './icons.tsx';
import Report, { ExportMenu } from './Report.tsx';
import Sidebar from './Sidebar.tsx';
import {
  formatRecordingDate as date,
  ManageDialog,
  RecordingDropdown,
  runImmediateRecordingAction,
  type ManageTarget,
  type RecordingAction,
} from './RecordingManage.tsx';
import { playerHeading } from './utils.tsx';
import type { LibraryTab } from './routes.ts';
import type { AuthUser, Project, RunSummary } from './types';

const length = (ms?: number) => {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return 'Durasi tidak tersedia';
  const seconds = Math.max(0, Math.round(ms / 1000));
  return seconds < 60 ? `${seconds} detik` : `${Math.floor(seconds / 60)} menit ${String(seconds % 60).padStart(2, '0')} detik`;
};
const relDate = (value?: string) => {
  if (!value || !Number.isFinite(Date.parse(value))) return 'Waktu tidak tersedia';
  const then = new Date(value), now = new Date();
  const day = 86400000;
  const start = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((start(now) - start(then)) / day);
  if (days <= 0) return 'Hari ini';
  if (days === 1) return 'Kemarin';
  if (days < 7) return `${days} hari lalu`;
  return date(value);
};

interface RecordingCardProps {
  run: RunSummary;
  project: Project;
  onOpen: (project: Project, run: RunSummary) => void;
  menuOpen: boolean;
  onToggleMenu: () => void;
  onCloseMenu: () => void;
  onAction: (project: Project, run: RunSummary, action: RecordingAction) => void;
}

function RecordingCard({ run, project, onOpen, menuOpen, onToggleMenu, onCloseMenu, onAction }: RecordingCardProps) {
  const status = run.status === 'passed' ? 'Lulus' : run.status === 'failed' ? 'Gagal' : run.status === 'skipped' ? 'Dilewati' : 'Tidak diketahui';
  const heading = playerHeading(run.title, project.name);
  const canManage = run.access !== 'shared' && run.access !== 'admin';
  const ownerBadge = run.access === 'shared' ? `Shared${run.ownerEmail ? ` · ${run.ownerEmail}` : ''}` : run.access === 'admin' ? (run.ownerEmail || 'Read-only') : '';

  return (
    <div className={`record-card${menuOpen ? ' menu-open' : ''}`}>
      <button className="record-card-open" disabled={run.deleted} onClick={() => onOpen(project, run)}>
        <div className="record-preview">
          {run.video && !run.deleted
            ? <video src={`${run.video}#t=0.5`} muted preload="metadata" playsInline aria-hidden="true" />
            : <div className="record-placeholder"><Icon name="library" size={32} /><span>Video tidak tersedia</span></div>}
          <span className="record-play"><Icon name="play" size={15} /></span>
          {run.shareVisibility === 'public' && <span className="record-visibility public" title={run.shareExpiresAt ? `Berlaku hingga ${date(run.shareExpiresAt)}` : 'Aktif tanpa kedaluwarsa'}>Public</span>}
          {!canManage && ownerBadge && <span className="record-visibility shared-badge" title={ownerBadge}>{run.access === 'shared' ? 'Dibagikan' : ownerBadge}</span>}
          {run.status !== 'passed' && <span className={`record-result ${run.status === 'failed' ? 'failed' : 'neutral'}`}>{status}</span>}
        </div>
        <div className="record-info">
          <h3 title={run.title}>{heading.title}</h3>
          <p className="record-project" title={heading.subtitle}><Icon name="folder" size={14} /><span>{heading.subtitle}{!canManage && run.ownerEmail ? ` · ${run.ownerEmail}` : ''}</span></p>
          <div className="record-meta">
            <span title={date(run.startedAt)}>{relDate(run.startedAt)}</span>
            <span>{length(run.duration)}</span>
          </div>
        </div>
      </button>
      {canManage && (
        <RecordingDropdown
          project={project}
          run={run}
          open={menuOpen}
          onToggle={onToggleMenu}
          onClose={onCloseMenu}
          onAction={onAction}
        />
      )}
    </div>
  );
}

function EmptyTrashDialog({ count, onClose, onDone, onNotify }: { count: number; onClose: () => void; onDone: () => Promise<void>; onNotify?: (text: string, tone?: 'ok' | 'error') => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { ref.current?.showModal(); }, []);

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
    <dialog ref={ref} className="manage-dialog" onClose={onClose} onCancel={onClose} aria-label="Kosongkan tempat sampah">
      <form onSubmit={submit} className="manage-form">
      <div className="dialog-head">
        <div><span className="eyebrow">Tempat sampah</span><h2>Kosongkan tempat sampah</h2></div>
        <button type="button" className="icon-button" onClick={onClose} aria-label="Tutup"><Icon name="close" size={16} /></button>
      </div>
      <div className="dialog-body">
          <p>Semua <strong>{count} rekaman</strong> di tempat sampah akan dihapus permanen dan tidak dapat dipulihkan.</p>
          {error && <p className="error" role="alert">{error}</p>}
          </div>
          <div className="dialog-foot">
            <button type="button" className="button secondary" onClick={onClose} disabled={pending}>Batal</button>
            <button className="button danger-button" disabled={pending}>{pending ? 'Menghapus…' : 'Kosongkan'}</button>
          </div>
        </form>
    </dialog>
  );
}

interface LibraryProps {
  projects: Project[];
  loading: boolean;
  error: string;
  onRefresh: () => Promise<void>;
  onOpen: (project: Project, run: RunSummary) => void;
  onDemo: () => void;
  onSettings: () => void;
  onAdmin?: () => void;
  onGuide?: () => void;
  onLogout: () => void;
  onAddFolder: () => void;
  onFolderAction: (action: 'rename' | 'delete' | 'share', project: Project) => void;
  onNotify?: (text: string, tone?: 'ok' | 'error') => void;
  user: AuthUser | null;
  tab: LibraryTab;
  folderId: string | null;
  onTabChange: (tab: LibraryTab) => void;
  onFolderChange: (folderId: string | null) => void;
}

export default function Library({ projects, loading, error, onRefresh, onOpen, onDemo, onSettings, onAdmin, onGuide, onLogout, onAddFolder, onFolderAction, onNotify, user, tab, folderId, onTabChange, onFolderChange }: LibraryProps) {
  const [query, setQuery] = useState('');
  const [target, setTarget] = useState<ManageTarget | null>(null);
  const [emptyTrashOpen, setEmptyTrashOpen] = useState(false);
  const [menuKey, setMenuKey] = useState<string | null>(null);
  const [actionError, setActionError] = useState('');
  const [folderView, setFolderView] = useState<'skema' | 'rekaman'>('skema');
  const selected = useMemo(() => (folderId ? projects.find(p => p.id === folderId) || null : null), [folderId, projects]);

  const entries = useMemo(
    () => projects.flatMap(project => project.runs.map(run => ({ project, run }))).sort((a, b) => (b.run.startedAt || '').localeCompare(a.run.startedAt || '')),
    [projects],
  );
  const all = entries.filter(x => !x.run.archivedAt);
  const archived = entries.filter(x => x.run.archivedAt);
  const trash = projects.flatMap(project => (project.trash || []).map(run => ({ project, run })));
  const q = query.trim().toLowerCase();
  const recordings = (tab === 'archive' ? archived : tab === 'trash' ? trash : all)
    .filter(({ project, run }) => (!selected || selected.id === project.id) && `${project.name} ${project.path} ${run.title}`.toLowerCase().includes(q))
    .sort((a, b) => (b.run.startedAt || '').localeCompare(a.run.startedAt || ''));

  const toggleView = (value: 'archive' | 'trash') => onTabChange(tab === value && !selected ? 'recordings' : value);
  const selectFolder = (project: Project) => onFolderChange(project.id);
  const showAll = () => onTabChange('recordings');

  useEffect(() => { setQuery(''); setMenuKey(null); }, [tab, folderId]);
  useEffect(() => { setFolderView('skema'); }, [folderId]);
  const skemaView = Boolean(selected) && tab === 'recordings' && folderView === 'skema';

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

  return (
    <div className="library-app">
      <Sidebar projects={projects} selected={selected} homeActive={!selected && tab === 'recordings'} onSelect={selectFolder} onShowAll={showAll} onSettings={onSettings} onAdmin={onAdmin} onGuide={onGuide} onLogout={onLogout} onAddFolder={onAddFolder} onFolderAction={onFolderAction} user={user} />
      <main className="library-main">
        <div className="library-top">
          <div>
            <p className="library-kicker">Ruang pengujian</p>
            <h1>{selected ? selected.name : 'Rekaman & folder'}</h1>
            <p className="library-subtitle">{selected ? `${selected.path || 'Folder proyek'}${selected.access && selected.access !== 'owner' && selected.ownerEmail ? ` · Pemilik: ${selected.ownerEmail} (baca-saja)` : ''}` : 'Temukan kembali setiap pengujian dan detailnya.'}</p>
          </div>
          <div className="library-top-actions">
            {!selected && tab === 'trash' && trash.length > 0 && (
              <button type="button" className="button secondary danger-text empty-trash-btn" onClick={() => setEmptyTrashOpen(true)}>Kosongkan sampah</button>
            )}
            <button type="button" className={`library-icon-btn${!selected && tab === 'archive' ? ' active' : ''}`} aria-label="Arsip" aria-pressed={!selected && tab === 'archive'} title="Arsip" onClick={() => toggleView('archive')}><Icon name="archive" size={18} /></button>
            <button type="button" className={`library-icon-btn${!selected && tab === 'trash' ? ' active' : ''}`} aria-label="Tempat sampah" aria-pressed={!selected && tab === 'trash'} title="Tempat sampah" onClick={() => toggleView('trash')}><Icon name="trash" size={18} /></button>
          </div>
        </div>
        {selected && tab === 'recordings' && (
          <div className="library-tabs-row">
            <div className="tabs library-tabs" role="tablist">
              <button type="button" role="tab" className={`tab${folderView === 'skema' ? ' active' : ''}`} aria-selected={folderView === 'skema'} onClick={() => setFolderView('skema')}>Skema</button>
              <button type="button" role="tab" className={`tab${folderView === 'rekaman' ? ' active' : ''}`} aria-selected={folderView === 'rekaman'} onClick={() => setFolderView('rekaman')}>Rekaman <span>{selected.runs.filter(r => !r.archivedAt).length}</span></button>
            </div>
            {skemaView && <ExportMenu projectId={selected.id} />}
          </div>
        )}
        {skemaView && selected ? <Report project={selected} onOpen={onOpen} /> : <>
        <div className="library-toolbar">
          <label className="library-query"><Icon name="search" size={19} /><input type="search" value={query} onChange={e => setQuery(e.target.value)} placeholder="Cari proyek atau pengujian" aria-label="Cari proyek atau pengujian" /></label>
        </div>
        {!selected && <div className="library-section-head"><div><h2>{tab === 'archive' ? 'Arsip rekaman' : tab === 'trash' ? 'Tempat sampah' : 'Semua rekaman'}</h2><p>{tab === 'archive' ? 'Rekaman yang diarsipkan dapat dipulihkan.' : tab === 'trash' ? 'Rekaman yang dihapus dapat dipulihkan ke folder asal.' : 'Rekaman terbaru dari semua proyek.'}</p></div><span>{`${recordings.length} rekaman`}</span></div>}
        {actionError && <p className="error" role="alert">{actionError}</p>}
        {loading ? <div className="library-state"><span className="spinner" /> Memuat rekaman…</div>
          : error ? <div className="library-state"><strong>Daftar belum dapat dimuat</strong><p>{error}</p><button className="button secondary" onClick={onRefresh}>Coba lagi</button></div>
            : recordings.length ? <div className="record-grid">{recordings.map(({ project, run }) => {
              const key = `${project.id}:${run.id}`;
              return <RecordingCard key={key} project={project} run={run} onOpen={onOpen} menuOpen={menuKey === key} onToggleMenu={() => setMenuKey(menuKey === key ? null : key)} onCloseMenu={() => setMenuKey(k => k === key ? null : k)} onAction={handleMenuAction} />;
            })}</div>
              : <div className="library-state"><span className="empty-icon"><Icon name={tab === 'archive' ? 'archive' : tab === 'trash' ? 'trash' : selected ? 'folder' : 'library'} size={26} /></span><strong>{q ? 'Rekaman tidak ditemukan' : selected ? 'Folder ini masih kosong' : tab === 'archive' ? 'Arsip masih kosong' : tab === 'trash' ? 'Tempat sampah kosong' : 'Belum ada rekaman'}</strong><p>{q ? 'Coba gunakan kata kunci lain.' : selected ? 'Belum ada rekaman tersimpan di folder ini.' : tab === 'archive' ? 'Rekaman yang Anda arsipkan akan muncul di sini.' : tab === 'trash' ? 'Rekaman yang ada di tempat sampah dapat dipulihkan atau dihapus permanen.' : 'Jalankan pengujian untuk menambahkan rekaman di sini.'}</p>{!q && !selected && tab === 'recordings' && <button className="button secondary" onClick={onDemo}>Lihat rekaman contoh</button>}</div>}
        </>}
      </main>
      {target && <ManageDialog key={`${target.project.id}-${target.run.id}-${target.action}`} target={target} projects={projects} onClose={() => setTarget(null)} onDone={onRefresh} onNotify={onNotify} />}
      {emptyTrashOpen && <EmptyTrashDialog count={trash.length} onClose={() => setEmptyTrashOpen(false)} onDone={onRefresh} onNotify={onNotify} />}
    </div>
  );
}
