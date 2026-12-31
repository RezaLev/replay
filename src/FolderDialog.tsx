import React, { useState } from 'react';
import { Icon } from './icons.tsx';
import UiDialog from './UiDialog.tsx';
import ShareUsersBox from './ShareUsersBox.tsx';
import PublicLinkBox from './PublicLinkBox.tsx';
import NotifyBox from './NotifyBox.tsx';
import type { FolderModalTarget, Project } from './types';

interface FolderActionResponse {
  ok?: boolean;
  project?: Project;
  error?: string;
}

interface FolderDialogProps {
  target: FolderModalTarget;
  projects: Project[];
  onClose: () => void;
  onDone: (action: FolderModalTarget['action'], data: FolderActionResponse, project?: Project) => Promise<void>;
  onNotify?: (text: string, tone?: 'ok' | 'error') => void;
  /** Reload folders after a share change (public link on/off). */
  onChanged?: () => Promise<void> | void;
}

export default function FolderDialog({ target, projects, onClose, onDone, onNotify, onChanged }: FolderDialogProps) {
  const { action, project } = target;
  const others = projects.filter((p) => p.id !== project?.id && p.access !== 'shared' && p.access !== 'admin');
  const runCount = project?.runs?.length || 0;
  const trashCount = project?.trash?.length || 0;
  const [name, setName] = useState(action === 'rename' ? project?.name || '' : '');
  const [folderPath, setFolderPath] = useState('');
  const [deleteMode, setDeleteMode] = useState<'purge' | 'move'>('purge');
  const [destinationId, setDestinationId] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (action === 'share' || action === 'notify') {
      onClose();
      return;
    }
    setPending(true);
    setError('');
    try {
      const payload = action === 'create'
        ? { action: 'create', name, path: folderPath }
        : action === 'rename'
          ? { action: 'rename', projectId: project.id, name }
          : { action: 'delete', projectId: project.id, ...(deleteMode === 'move' && destinationId ? { destinationId } : {}) };
      const res = await fetch('/api/replay/projects/action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data: FolderActionResponse = await res.json();
      if (!res.ok) throw Error(data.error || 'Aksi folder gagal.');
      await onDone(action, data, project);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Aksi folder gagal.');
    } finally {
      setPending(false);
    }
  }

  const titles: Record<FolderModalTarget['action'], string> = {
    create: 'Tambah folder',
    rename: 'Ubah nama folder',
    delete: 'Hapus folder',
    share: 'Bagikan folder',
    notify: 'Notifikasi email',
  };
  const moveRequired = action === 'delete' && deleteMode === 'move' && !destinationId;

  return <UiDialog className="ui-dialog" onClose={onClose} aria-label={titles[action]}>
    <form onSubmit={submit}>
      <div className="ui-dialog-head">
        <div>
          <span className="ui-dialog-eyebrow">{titles[action]}</span>
          <h2>{action === 'create' ? 'Folder baru' : project?.name}</h2>
        </div>
        <button type="button" className="ui-btn ui-btn-ghost ui-btn-icon" onClick={onClose} aria-label="Tutup"><Icon name="close" size={16} /></button>
      </div>
      <div className="ui-dialog-body">
        {action === 'create' && <>
          <label className="ui-field"><span>Nama folder</span><input className="ui-input" autoFocus value={name} maxLength={100} required placeholder="mis. Aplikasi Checkout" onChange={(e) => setName(e.target.value)} /></label>
          <label className="ui-field"><span>Path proyek (opsional)</span><input className="ui-input" value={folderPath} maxLength={300} placeholder="mis. /Users/nama/Project/app" onChange={(e) => setFolderPath(e.target.value)} /><small>Jika path diisi, hasil test Playwright dari direktori tersebut otomatis masuk ke folder ini.</small></label>
        </>}
        {action === 'rename' && <label className="ui-field"><span>Nama folder</span><input className="ui-input" autoFocus value={name} maxLength={100} required onChange={(e) => setName(e.target.value)} /></label>}
        {action === 'share' && project && (
          <>
            {project.access !== 'shared' && project.access !== 'admin' && <PublicLinkBox project={projects.find((p) => p.id === project.id) || project} onChanged={() => onChanged?.()} onNotify={onNotify} />}
            <p className="ui-dialog-text">Pengguna yang diberi akses dapat membuka seluruh rekaman dan laporan di folder ini dalam mode baca-saja.</p>
            <ShareUsersBox projectId={project.id} onNotify={onNotify} />
          </>
        )}
        {action === 'notify' && project && <NotifyBox project={projects.find((p) => p.id === project.id) || project} />}
        {action === 'delete' && <>
          {runCount === 0
            ? <p className="ui-dialog-text">Folder kosong ini akan dihapus permanen.</p>
            : <>
              <p className="ui-dialog-text">Folder ini berisi <strong>{runCount} rekaman</strong>.</p>
              {others.length > 0 ? <div className="lib-choices">
                <label>
                  <input type="radio" name="deleteMode" value="purge" checked={deleteMode === 'purge'} onChange={() => setDeleteMode('purge')} />
                  <span><strong>Hapus permanen semua</strong><small>Folder beserta seluruh rekaman di dalamnya akan dihapus permanen.</small></span>
                </label>
                <label>
                  <input type="radio" name="deleteMode" value="move" checked={deleteMode === 'move'} onChange={() => setDeleteMode('move')} />
                  <span><strong>Pindahkan rekaman dulu</strong><small>Rekaman aktif dipindahkan ke folder lain sebelum folder ini dihapus.</small></span>
                </label>
              </div> : <p className="ui-dialog-text">Folder beserta seluruh rekaman di dalamnya akan dihapus permanen dan tidak dapat dipulihkan.</p>}
              {deleteMode === 'move' && others.length > 0 && <label className="ui-field"><span>Folder tujuan</span>
                <select className="ui-input" required value={destinationId} onChange={(e) => setDestinationId(e.target.value)}>
                  <option value="">Pilih folder tujuan</option>
                  {others.map((p) => <option key={p.id} value={p.id}>{p.path ? `${p.name} — ${p.path}` : p.name}</option>)}
                </select>
              </label>}
            </>}
          {trashCount > 0 && <p className="ui-callout ui-callout-bad">{trashCount} rekaman folder ini di Tempat sampah ikut dihapus permanen. Pulihkan dulu bila masih diperlukan.</p>}
        </>}
        {error && <p className="ui-callout ui-callout-bad" role="alert">{error}</p>}
      </div>
      <div className="ui-dialog-foot">
        {action === 'share' || action === 'notify' ? (
          <button type="button" className="ui-btn ui-btn-primary" onClick={onClose}>Selesai</button>
        ) : (
          <>
            <button type="button" className="ui-btn" onClick={onClose} disabled={pending}>Batal</button>
            <button className={`ui-btn ui-btn-primary${action === 'delete' && deleteMode === 'purge' ? ' ui-btn-danger' : ''}`} disabled={pending || moveRequired}>
              {pending ? 'Menyimpan…' : action === 'create' ? 'Buat folder' : action === 'delete' ? (deleteMode === 'move' ? 'Pindahkan & hapus' : 'Hapus folder') : 'Simpan'}
            </button>
          </>
        )}
      </div>
    </form>
  </UiDialog>;
}
