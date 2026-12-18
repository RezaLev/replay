import React, { useEffect, useMemo, useRef, useState } from 'react';
import './library.css';
import { Icon, type IconName } from './icons.tsx';
import Sidebar from './Sidebar.tsx';
import type { LibraryTab } from './routes.ts';
import type { AuthUser, Project, RunSummary } from './types';

type RecordingDialogAction = 'share' | 'rename' | 'move' | 'delete' | 'purge';
type RecordingAction = RecordingDialogAction | 'archive' | 'unarchive' | 'restore';

interface ManageTarget {
  project: Project;
  run: RunSummary;
  action: RecordingDialogAction;
}

type MenuItem =
  | ['sep']
  | [RecordingAction, string, IconName, boolean?, string?];

const date = (value?: string) => {
  if (!value || !Number.isFinite(Date.parse(value))) return 'Waktu tidak tersedia';
  return new Intl.DateTimeFormat('id-ID', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(value));
};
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
  const wrapRef = useRef<HTMLDivElement>(null);
  const [openUp, setOpenUp] = useState(false);

  useEffect(() => {
    if (!menuOpen) return;
    const rect = wrapRef.current?.getBoundingClientRect();
    if (rect) setOpenUp(rect.bottom + 240 > window.innerHeight && rect.top > 240);
    const onDown = (e: PointerEvent) => { if (!wrapRef.current?.contains(e.target as Node)) onCloseMenu(); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onCloseMenu(); };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('pointerdown', onDown); document.removeEventListener('keydown', onKey); };
  }, [menuOpen, onCloseMenu]);

  const items: MenuItem[] = run.deleted
    ? [['restore', 'Pulihkan', 'restore'], ['sep'], ['purge', 'Hapus permanen', 'trash', true]]
    : [
        ['share', 'Bagikan', 'share', false, run.shareVisibility === 'public' ? 'Public' : undefined],
        ['rename', 'Ubah nama', 'edit'],
        ['move', 'Pindahkan ke folder', 'folder'],
        [run.archivedAt ? 'unarchive' : 'archive', run.archivedAt ? 'Keluarkan dari arsip' : 'Arsipkan', 'archive'],
        ['sep'],
        ['delete', 'Hapus rekaman', 'trash', true],
      ];

  return (
    <div className={`record-card${menuOpen ? ' menu-open' : ''}`}>
      <button className="record-card-open" disabled={run.deleted} onClick={() => onOpen(project, run)}>
        <div className="record-preview">
          {run.video && !run.deleted
            ? <video src={`${run.video}#t=0.5`} muted preload="metadata" playsInline aria-hidden="true" />
            : <div className="record-placeholder"><Icon name="library" size={32} /><span>Video tidak tersedia</span></div>}
          <span className="record-play"><Icon name="play" size={15} /></span>
          {run.shareVisibility === 'public' && <span className="record-visibility public" title={run.shareExpiresAt ? `Berlaku hingga ${date(run.shareExpiresAt)}` : 'Aktif tanpa kedaluwarsa'}>Public</span>}
          {run.status !== 'passed' && <span className={`record-result ${run.status === 'failed' ? 'failed' : 'neutral'}`}>{status}</span>}
        </div>
        <div className="record-info">
          <h3 title={run.title}>{run.title}</h3>
          <p className="record-project"><Icon name="folder" size={14} />{project.name}</p>
          <div className="record-meta">
            <span title={date(run.startedAt)}>{relDate(run.startedAt)}</span>
            <span>{length(run.duration)}</span>
          </div>
        </div>
      </button>
      <div className="record-menu-wrap" ref={wrapRef}>
        <button type="button" className={`record-manage${menuOpen ? ' open' : ''}`} aria-label={`Kelola rekaman ${run.title}`} aria-expanded={menuOpen} aria-haspopup="menu" title="Kelola rekaman" onClick={onToggleMenu}>⋯</button>
        {menuOpen && <div className={`record-dropdown${openUp ? ' up' : ''}`} role="menu">
          {items.map((item, i) => item[0] === 'sep'
            ? <div key={`sep-${i}`} className="record-menu-sep" role="separator" />
            : <button key={item[0]} type="button" role="menuitem" className={item[3] ? 'danger' : ''} onClick={() => onAction(project, run, item[0])}>
                <Icon name={item[2]} size={15} />
                <span>{item[1]}</span>
                {item[4] && <small className="record-menu-tag">{item[4]}</small>}
              </button>)}
        </div>}
      </div>
    </div>
  );
}

interface ManageDialogProps {
  target: ManageTarget;
  projects: Project[];
  onClose: () => void;
  onDone: () => Promise<void>;
  onNotify?: (text: string, tone?: 'ok' | 'error') => void;
}

function ManageDialog({ target, projects, onClose, onDone, onNotify }: ManageDialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const action = target.action;
  const [title, setTitle] = useState(target.run.title);
  const [destination, setDestination] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [visibility, setVisibility] = useState<'public' | 'private'>(target.run.shareVisibility || 'private');
  const [shareLink, setShareLink] = useState('');
  const [copied, setCopied] = useState(false);
  const [expiresIn, setExpiresIn] = useState('7d');

  useEffect(() => { ref.current?.showModal(); }, []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setPending(true);
    setError('');
    try {
      const sentAction = action === 'share' ? `share-${visibility}` : action;
      const response = await fetch('/api/replay/recordings/action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: sentAction,
          projectId: target.project.id,
          runId: target.run.id,
          title,
          destinationId: destination,
          expiresIn,
        }),
      });
      const result = await response.json();
      if (!response.ok) throw Error(result.error || 'Aksi gagal.');
      await onDone();
      if (action === 'share' && result.link) {
        setShareLink(result.link);
        setVisibility('public');
        onNotify?.('Tautan publik dibuat.');
      } else {
        const msg: Record<string, string> = {
          'share-private': 'Akses publik dicabut.',
          rename: 'Nama rekaman diperbarui.',
          move: 'Rekaman dipindahkan.',
          delete: 'Rekaman dihapus permanen.',
          purge: 'Rekaman dihapus permanen.',
        };
        if (msg[sentAction]) onNotify?.(msg[sentAction]);
        onClose();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Aksi gagal.');
    } finally {
      setPending(false);
    }
  }

  const labels: Record<RecordingDialogAction, string> = {
    share: 'Bagikan rekaman',
    rename: 'Ubah nama',
    move: 'Pindahkan ke folder',
    delete: 'Hapus rekaman',
    purge: 'Hapus permanen',
  };

  return (
    <dialog ref={ref} className="manage-dialog" onClose={onClose} onCancel={onClose} aria-label={labels[action]}>
      <div className="dialog-head">
        <div><span className="eyebrow">{labels[action]}</span><h2>{target.run.title}</h2></div>
        <button className="icon-button" onClick={onClose} aria-label="Tutup">×</button>
      </div>
      <div className="dialog-body">
        <form onSubmit={submit} className="manage-form">
          {action === 'share' && <>
            <p>Pilih siapa yang dapat membuka rekaman ini.</p>
            <div className="share-choices">
              <label>
                <input type="radio" name="visibility" value="private" checked={visibility === 'private'} onChange={() => { setVisibility('private'); setShareLink(''); }} />
                <span><strong>Private</strong><small>Hanya tersedia di Replay lokal Anda. Tautan publik sebelumnya dinonaktifkan.</small></span>
              </label>
              <label>
                <input type="radio" name="visibility" value="public" checked={visibility === 'public'} onChange={() => { setVisibility('public'); setShareLink(''); }} />
                <span><strong>Public</strong><small>Siapa pun yang memiliki tautan dapat melihat rekaman dan detail aktivitas.</small></span>
              </label>
            </div>
            {target.run.shareVisibility === 'public' && !shareLink && (
              <p className="share-active-info">
                Tautan publik aktif · {target.run.shareExpiresAt ? `kedaluwarsa ${date(target.run.shareExpiresAt)}` : 'tanpa kedaluwarsa'}
              </p>
            )}
            {visibility === 'public' && !shareLink && <label>Masa berlaku<select value={expiresIn} onChange={e => setExpiresIn(e.target.value)}><option value="1d">1 hari</option><option value="7d">7 hari</option><option value="30d">30 hari</option><option value="never">Tanpa kedaluwarsa</option></select></label>}
            {visibility === 'public' && !shareLink && <p>Tautan baru menggantikan tautan publik sebelumnya dan tetap aktif selama Replay berjalan.</p>}
            {shareLink && <div className="share-link"><label htmlFor="share-public-url">Tautan publik</label><div className="share-link-row"><input id="share-public-url" readOnly value={shareLink} onFocus={e => e.target.select()} /><div className="share-link-actions"><button type="button" className="button secondary" onClick={async () => { try { await navigator.clipboard.writeText(shareLink); setCopied(true); onNotify?.('Tautan disalin.'); } catch { setCopied(false); } }}>{copied ? 'Tersalin' : 'Salin tautan'}</button></div></div></div>}
          </>}
          {action === 'rename' && <label>Nama rekaman<input autoFocus value={title} maxLength={200} required onChange={e => setTitle(e.target.value)} /></label>}
          {action === 'move' && <label>Folder tujuan<select required value={destination} onChange={e => setDestination(e.target.value)}><option value="">Pilih folder tujuan</option>{projects.filter(p => p.id !== target.project.id).map(p => <option key={p.id} value={p.id}>{p.path ? `${p.name} — ${p.path}` : p.name}</option>)}</select>{projects.length < 2 && <small>Belum ada folder proyek lain.</small>}</label>}
          {action === 'delete' && <p>Rekaman akan dihapus permanen dan tidak dapat dipulihkan.</p>}
          {action === 'purge' && <p>Rekaman akan dihapus permanen dari tempat sampah.</p>}
          {error && <p className="error" role="alert">{error}</p>}
          <div className="manage-actions">
            <button type="button" className="button secondary" onClick={onClose} disabled={pending}>{shareLink ? 'Tutup' : 'Batal'}</button>
            <button className={`button ${(action === 'delete' || action === 'purge') ? 'danger-button' : 'primary'}`} disabled={pending || (action === 'move' && !destination)}>
              {pending ? 'Menyimpan…' : action === 'delete' || action === 'purge' ? 'Hapus permanen' : action === 'share' && visibility === 'public' ? 'Buat tautan' : 'Simpan'}
            </button>
          </div>
        </form>
      </div>
    </dialog>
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
      <div className="dialog-head">
        <div><span className="eyebrow">Tempat sampah</span><h2>Kosongkan tempat sampah</h2></div>
        <button className="icon-button" onClick={onClose} aria-label="Tutup">×</button>
      </div>
      <div className="dialog-body">
        <form onSubmit={submit} className="manage-form">
          <p>Semua <strong>{count} rekaman</strong> di tempat sampah akan dihapus permanen dan tidak dapat dipulihkan.</p>
          {error && <p className="error" role="alert">{error}</p>}
          <div className="manage-actions">
            <button type="button" className="button secondary" onClick={onClose} disabled={pending}>Batal</button>
            <button className="button danger-button" disabled={pending}>{pending ? 'Menghapus…' : 'Kosongkan'}</button>
          </div>
        </form>
      </div>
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
  onGuide?: () => void;
  onLogout: () => void;
  onAddFolder: () => void;
  onFolderAction: (action: 'rename' | 'delete', project: Project) => void;
  onNotify?: (text: string, tone?: 'ok' | 'error') => void;
  user: AuthUser | null;
  tab: LibraryTab;
  folderId: string | null;
  onTabChange: (tab: LibraryTab) => void;
  onFolderChange: (folderId: string | null) => void;
}

export default function Library({ projects, loading, error, onRefresh, onOpen, onDemo, onSettings, onGuide, onLogout, onAddFolder, onFolderAction, onNotify, user, tab, folderId, onTabChange, onFolderChange }: LibraryProps) {
  const [query, setQuery] = useState('');
  const [target, setTarget] = useState<ManageTarget | null>(null);
  const [emptyTrashOpen, setEmptyTrashOpen] = useState(false);
  const [menuKey, setMenuKey] = useState<string | null>(null);
  const [actionError, setActionError] = useState('');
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

  async function handleMenuAction(project: Project, run: RunSummary, action: RecordingAction) {
    setMenuKey(null);
    setActionError('');
    if (action === 'archive' || action === 'unarchive' || action === 'restore') {
      try {
        const res = await fetch('/api/replay/recordings/action', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action, projectId: project.id, runId: run.id }),
        });
        const data = await res.json();
        if (!res.ok) throw Error(data.error || 'Aksi gagal.');
        await onRefresh();
        onNotify?.(action === 'archive' ? 'Rekaman diarsipkan.' : action === 'unarchive' ? 'Rekaman dikeluarkan dari arsip.' : 'Rekaman dipulihkan.');
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Aksi gagal.';
        setActionError(msg);
        onNotify?.(msg, 'error');
      }
      return;
    }
    setTarget({ project, run, action });
  }

  return (
    <div className="library-app">
      <Sidebar projects={projects} selected={selected} homeActive={!selected && tab === 'recordings'} onSelect={selectFolder} onShowAll={showAll} onSettings={onSettings} onGuide={onGuide} onLogout={onLogout} onAddFolder={onAddFolder} onFolderAction={onFolderAction} user={user} />
      <main className="library-main">
        <div className="library-top">
          <div>
            <p className="library-kicker">Ruang pengujian</p>
            <h1>{selected ? selected.name : 'Rekaman & folder'}</h1>
            <p className="library-subtitle">{selected ? (selected.path || 'Folder proyek') : 'Temukan kembali setiap pengujian dan detailnya.'}</p>
          </div>
          <div className="library-top-actions">
            {!selected && tab === 'trash' && trash.length > 0 && (
              <button type="button" className="button secondary danger-text empty-trash-btn" onClick={() => setEmptyTrashOpen(true)}>Kosongkan sampah</button>
            )}
            <button type="button" className={`library-icon-btn${!selected && tab === 'archive' ? ' active' : ''}`} aria-label="Arsip" aria-pressed={!selected && tab === 'archive'} title="Arsip" onClick={() => toggleView('archive')}><Icon name="archive" size={18} /></button>
            <button type="button" className={`library-icon-btn${!selected && tab === 'trash' ? ' active' : ''}`} aria-label="Tempat sampah" aria-pressed={!selected && tab === 'trash'} title="Tempat sampah" onClick={() => toggleView('trash')}><Icon name="trash" size={18} /></button>
          </div>
        </div>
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
      </main>
      {target && <ManageDialog key={`${target.project.id}-${target.run.id}-${target.action}`} target={target} projects={projects} onClose={() => setTarget(null)} onDone={onRefresh} onNotify={onNotify} />}
      {emptyTrashOpen && <EmptyTrashDialog count={trash.length} onClose={() => setEmptyTrashOpen(false)} onDone={onRefresh} onNotify={onNotify} />}
    </div>
  );
}
