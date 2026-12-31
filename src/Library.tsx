import React, { useEffect, useMemo, useState } from 'react';
import './styles/library.css';
import { Icon } from './icons.tsx';
import Report, { ExportMenu } from './Report.tsx';
import Batches from './Batches.tsx';
import Trends from './Trends.tsx';
import { markStep } from './GettingStarted.tsx';
import { copyRunCommand } from './RerunButton.tsx';
import { groupBatches } from '../shared/batch.ts';
import HistoryModal from './HistoryModal.tsx';
import {
  ManageDialog,
  RecordingDropdown,
  TrashActions,
  runImmediateRecordingAction,
  type ManageTarget,
  type RecordingAction,
} from './RecordingManage.tsx';
import RecordingsPanel, { type Entry } from './RecordingsPanel.tsx';
import { PageTitle } from './TopBar.tsx';
import UiDialog from './UiDialog.tsx';
import SharePill from './SharePill.tsx';
import { PurgeNote } from './Retention.tsx';
import { TRASH_DAYS } from '../shared/retention.ts';
import type { FolderTab, LibraryTab, ListKind } from './routes.ts';
import type { Project, RunSummary } from './types';

type TrashAllAction = 'restore-all' | 'empty-trash';

/** Confirms an action on the whole trash: restore everything or delete everything. */
function TrashAllDialog({ action, count, onClose, onDone, onNotify }: { action: TrashAllAction; count: number; onClose: () => void; onDone: () => Promise<void>; onNotify?: (text: string, tone?: 'ok' | 'error') => void }) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const restore = action === 'restore-all';
  const title = restore ? 'Pulihkan semua' : 'Hapus semua';
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setPending(true);
    setError('');
    const failed = restore ? 'Gagal memulihkan rekaman.' : 'Gagal mengosongkan Tempat sampah.';
    try {
      const r = await fetch('/api/replay/recordings/action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      const d = await r.json();
      if (!r.ok) throw Error(d.error || failed);
      await onDone();
      onNotify?.(restore ? 'Semua rekaman dipulihkan.' : 'Tempat sampah dikosongkan.');
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : failed);
    } finally {
      setPending(false);
    }
  }

  return (
    <UiDialog className="ui-dialog" onClose={onClose} aria-label={title}>
      <form onSubmit={submit}>
        <div className="ui-dialog-head">
          <div><span className="ui-dialog-eyebrow">Tempat sampah</span><h2>{title}</h2></div>
          <button type="button" className="ui-btn ui-btn-ghost ui-btn-icon" onClick={onClose} aria-label="Tutup"><Icon name="close" size={16} /></button>
        </div>
        <div className="ui-dialog-body">
          <p className="ui-dialog-text">{restore
            ? <>Semua <strong>{count} rekaman</strong> di Tempat sampah akan dikembalikan ke folder asalnya.</>
            : <>Semua <strong>{count} rekaman</strong> di Tempat sampah akan dihapus permanen dan tidak dapat dipulihkan.</>}</p>
          {error && <p className="ui-callout ui-callout-bad" role="alert">{error}</p>}
        </div>
        <div className="ui-dialog-foot">
          <button type="button" className="ui-btn" onClick={onClose} disabled={pending}>Batal</button>
          <button className={`ui-btn ui-btn-primary${restore ? '' : ' ui-btn-danger'}`} disabled={pending}>{pending ? (restore ? 'Memulihkan…' : 'Menghapus…') : title}</button>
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
  /** list: opened from the Skema / Batch tab, so the Player shows that list (Rekaman tab: none). */
  onOpen: (project: Project, run: RunSummary, list?: ListKind) => void;
  onDemo: () => void;
  onGuide?: () => void;
  onAddFolder?: () => void;
  /** Opens the folder's Bagikan dialog (public link + users). Owner folders only. */
  onShare?: (project: Project) => void;
  onNotify?: (text: string, tone?: 'ok' | 'error') => void;
  tab: LibraryTab;
  folderId: string | null;
  /** Open tab of the folder page (in the URL, see routes.ts). */
  folderView: FolderTab;
  onFolderViewChange: (tab: FolderTab) => void;
  onTabChange: (tab: LibraryTab) => void;
  onFolderChange: (folderId: string | null) => void;
  /** Opens a run by id (from the "Log" / Riwayat pengujian modal). */
  onOpenRun: (projectId: string, runId: string) => void;
  /** Opens "Buat tugas Timebox" for a failed run. */
  onTimebox?: (target: { projectId: string; runId: string; projectName: string }) => void;
}

export default function Library({ projects, loading, error, onRefresh, onOpen, onDemo, onGuide, onAddFolder, onShare, onNotify, tab, folderId, folderView, onFolderViewChange, onTabChange, onOpenRun, onTimebox }: LibraryProps) {
  const [target, setTarget] = useState<ManageTarget | null>(null);
  const [trashAll, setTrashAll] = useState<TrashAllAction | null>(null);
  const [actionError, setActionError] = useState('');
  const [logTarget, setLogTarget] = useState<{ projectId: string; runId: string } | null>(null);
  const selected = useMemo(() => (folderId ? projects.find(p => p.id === folderId) || null : null), [folderId, projects]);

  const entries = useMemo<Entry[]>(
    () => projects.flatMap(project => project.runs.map(run => ({ project, run }))),
    [projects],
  );
  const all = entries.filter(x => !x.run.archivedAt);
  const archived = entries.filter(x => x.run.archivedAt);
  const trash: Entry[] = projects.flatMap(project => (project.trash || []).map(run => ({ project, run })));
  const view = useMemo(
    () => (tab === 'archive' ? archived : tab === 'trash' ? trash : all).filter(({ project }) => !selected || selected.id === project.id),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [entries, projects, tab, selected],
  );

  const toggleView = (value: 'archive' | 'trash') => onTabChange(tab === value && !selected ? 'recordings' : value);

  useEffect(() => { setActionError(''); }, [tab, folderId]);
  const skemaView = Boolean(selected) && tab === 'recordings' && folderView === 'skema';
  const batchView = Boolean(selected) && tab === 'recordings' && folderView === 'batch';
  const trendView = Boolean(selected) && tab === 'recordings' && folderView === 'tren';
  useEffect(() => { if (skemaView) markStep('skema'); }, [skemaView]);
  // Grouped from the library payload, which is already access-filtered (recording-only shares see only their runs).
  const batches = useMemo(() => groupBatches(selected ? selected.runs.filter(r => !r.archivedAt) : []), [selected]);

  async function handleMenuAction(project: Project, run: RunSummary, action: RecordingAction) {
    setActionError('');
    if (action === 'command') return copyRunCommand([run.title], onNotify);
    if (action === 'archive' || action === 'unarchive' || action === 'restore') {
      const err = await runImmediateRecordingAction(project, run, action, onRefresh, onNotify);
      if (err) setActionError(err);
      return;
    }
    setTarget({ project, run, action });
  }

  const autoCleanup = projects.some(p => p.retentionDays !== undefined); // dev mode has no automatic cleanup
  const pageTitle = selected ? selected.name : tab === 'archive' ? 'Arsip rekaman' : tab === 'trash' ? 'Tempat sampah' : 'Semua rekaman';
  const readOnlyFolder = Boolean(selected && selected.access && selected.access !== 'owner');
  const pageSub = selected
    ? `${selected.path || 'Folder proyek'}${readOnlyFolder && selected.ownerEmail ? ` · Pemilik: ${selected.ownerEmail}` : ''}${selected.retentionDays ? ` · Hapus otomatis ${selected.retentionDays} hari` : ''}`
    : tab === 'archive' ? 'Rekaman yang diarsipkan dapat dipulihkan.' : tab === 'trash' ? autoCleanup ? `Rekaman di sini dihapus permanen setelah ${TRASH_DAYS} hari. Pulihkan dulu bila masih diperlukan.` : 'Rekaman yang dihapus disimpan di sini sampai Anda memulihkannya atau menghapusnya permanen.' : 'Hasil pengujian end-to-end dari seluruh folder Anda.';

  const actions = (
    <>
      {selected && skemaView && <ExportMenu projectId={selected.id} />}
      {selected && !readOnlyFolder && onShare && <button type="button" className="ui-btn lib-share" onClick={() => onShare(selected)}><Icon name="share" size={16} />Bagikan</button>}
      {!selected && tab === 'trash' && trash.length > 0 && <>
        <button type="button" className="ui-btn" onClick={() => setTrashAll('restore-all')}><Icon name="restore" size={16} />Pulihkan semua</button>
        <button type="button" className="ui-btn ui-btn-danger" onClick={() => setTrashAll('empty-trash')}><Icon name="trash" size={16} />Hapus semua</button>
      </>}
      <button type="button" className={`ui-btn ui-btn-icon lib-toggle${!selected && tab === 'archive' ? ' on' : ''}`} aria-label="Arsip" aria-pressed={!selected && tab === 'archive'} title="Arsip" onClick={() => toggleView('archive')}><Icon name="archive" size={16} /></button>
      <button type="button" className={`ui-btn ui-btn-icon lib-toggle${!selected && tab === 'trash' ? ' on' : ''}`} aria-label="Tempat sampah" aria-pressed={!selected && tab === 'trash'} title="Tempat sampah" onClick={() => toggleView('trash')}><Icon name="trash" size={16} /></button>
      {onAddFolder && <button type="button" className="ui-btn ui-btn-primary lib-newfolder" onClick={onAddFolder}><Icon name="folder-plus" size={16} />Folder baru</button>}
    </>
  );

  const emptyTitle = selected ? 'Folder ini masih kosong' : tab === 'archive' ? 'Arsip masih kosong' : tab === 'trash' ? 'Tempat sampah kosong' : 'Belum ada rekaman';
  const emptyText = selected ? 'Belum ada rekaman tersimpan di folder ini.' : tab === 'archive' ? 'Rekaman yang Anda arsipkan akan muncul di sini.' : tab === 'trash' ? 'Rekaman yang Anda hapus akan muncul di sini dan bisa dipulihkan.' : 'Jalankan pengujian untuk menambahkan rekaman di sini.';

  return (
    <>
      <main className="lib-main">
        <PageTitle title={pageTitle} subtitle={pageSub} actions={actions} badge={readOnlyFolder ? <span className="ui-badge ui-badge-muted ui-badge-nodot">Baca-saja</span> : selected ? <SharePill project={selected} /> : undefined} />
        {selected && tab === 'recordings' && (
          <div className="ui-tabs lib-tabs" role="tablist">
            <button type="button" role="tab" aria-selected={folderView === 'skema'} onClick={() => onFolderViewChange('skema')}>Skema</button>
            <button type="button" role="tab" aria-selected={folderView === 'rekaman'} onClick={() => onFolderViewChange('rekaman')}>Rekaman <span className="ui-count" aria-hidden="true">{selected.runs.filter(r => !r.archivedAt).length}</span></button>
            <button type="button" role="tab" aria-selected={folderView === 'batch'} onClick={() => onFolderViewChange('batch')}>Batch <span className="ui-count" aria-hidden="true">{batches.filter(b => b.batchId).length}</span></button>
            <button type="button" role="tab" aria-selected={folderView === 'tren'} onClick={() => onFolderViewChange('tren')}>Tren</button>
          </div>
        )}
        {skemaView && selected ? <Report project={selected} canImport={!readOnlyFolder} onNotify={onNotify} onOpen={(p, r) => onOpen(p, r, 'skema')} onLog={run => setLogTarget({ projectId: selected.id, runId: run.id })} /> : batchView && selected ? <Batches project={selected} batches={batches} onNotify={onNotify} onOpen={(p, r) => onOpen(p, r, 'batch')} /> : trendView && selected ? <Trends project={selected} onOpen={(p, r) => onOpen(p, r)} /> : (
          <RecordingsPanel
            entries={view}
            loading={loading}
            error={error}
            onRefresh={onRefresh}
            onOpen={(p, r) => onOpen(p, r)}
            resetKey={`${tab}:${folderId || ''}`}
            notice={actionError}
            emptyIcon={tab === 'archive' ? 'archive' : tab === 'trash' ? 'trash' : selected ? 'folder' : 'library'}
            emptyTitle={emptyTitle}
            emptyText={emptyText}
            isRoot={tab === 'recordings' && !selected}
            onGuide={onGuide}
            onDemo={onDemo}
            renderMenu={(project, run, menu) => {
              const log = () => { menu.close(); setLogTarget({ projectId: project.id, runId: run.id }); };
              if (run.access === 'shared' || run.access === 'admin') {
                return run.deleted ? null : <button type="button" className="ui-btn ui-btn-ghost ui-btn-icon record-manage lib-log-btn" aria-label={`Log pengujian ${run.title}`} title="Riwayat pengujian" onClick={e => { e.stopPropagation(); log(); }}><Icon name="history" size={16} /></button>;
              }
              if (run.deleted) return <><PurgeNote purgeAt={run.purgeAt} /><TrashActions run={run} onRestore={() => handleMenuAction(project, run, 'restore')} onPurge={() => void handleMenuAction(project, run, 'purge')} /></>;
              return <RecordingDropdown project={project} run={run} open={menu.open} onToggle={menu.toggle} onClose={menu.close} onAction={(p, r, a) => { menu.close(); void handleMenuAction(p, r, a); }} onLog={log} onTimebox={onTimebox && (() => onTimebox({ projectId: project.id, runId: run.id, projectName: project.name }))} />;
            }}
          />
        )}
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
      {trashAll && <TrashAllDialog action={trashAll} count={trash.length} onClose={() => setTrashAll(null)} onDone={onRefresh} onNotify={onNotify} />}
    </>
  );
}
