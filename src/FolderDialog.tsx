import React, { useEffect, useRef, useState } from 'react';
import { Icon } from './icons.tsx';
import ShareUsersBox from './ShareUsersBox.tsx';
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
}

export default function FolderDialog({ target, projects, onClose, onDone, onNotify }: FolderDialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const { action, project } = target;
  const others = projects.filter((p) => p.id !== project?.id && p.access !== 'shared' && p.access !== 'admin');
  const runCount = project?.runs?.length || 0;
  const [name, setName] = useState(action === 'rename' ? project?.name || '' : '');
  const [folderPath, setFolderPath] = useState('');
  const [deleteMode, setDeleteMode] = useState<'purge' | 'move'>('purge');
  const [destinationId, setDestinationId] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => { ref.current?.showModal(); }, []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (action === 'share') {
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
  };
  const moveRequired = action === 'delete' && deleteMode === 'move' && !destinationId;

  return <dialog ref={ref} className="manage-dialog" onClose={onClose} onCancel={onClose} aria-label={titles[action]}>
    <form onSubmit={submit} className="manage-form">
      <div className="dialog-head">
      <div>
        <span className="eyebrow">Folder proyek</span>
        <h2>{action === 'create' ? 'Folder baru' : project?.name}</h2>
      </div>
      <button type="button" className="icon-button" onClick={onClose} aria-label="Tutup"><Icon name="close" size={16} /></button>
    </div>
    <div className="dialog-body">
        {action === 'create' && <>
          <label>Nama folder<input autoFocus value={name} maxLength={100} required placeholder="mis. Aplikasi Checkout" onChange={(e) => setName(e.target.value)} /></label>
          <label>Path proyek (opsional)<input value={folderPath} maxLength={300} placeholder="mis. /Users/nama/Project/app" onChange={(e) => setFolderPath(e.target.value)} /></label>
          <small>Jika path diisi, hasil test Playwright dari direktori tersebut otomatis masuk ke folder ini.</small>
        </>}
        {action === 'rename' && <label>Nama folder<input autoFocus value={name} maxLength={100} required onChange={(e) => setName(e.target.value)} /></label>}
        {action === 'share' && project && (
          <>
            <p>Pengguna yang diberi akses dapat membuka seluruh rekaman dan laporan di folder ini dalam mode baca-saja.</p>
            <ShareUsersBox projectId={project.id} onNotify={onNotify} />
          </>
        )}
        {action === 'delete' && <>
          {runCount === 0
            ? <p>Folder kosong ini akan dihapus permanen.</p>
            : <>
              <p>Folder ini berisi <strong>{runCount} rekaman</strong>.</p>
              {others.length > 0 ? <div className="share-choices">
                <label>
                  <input type="radio" name="deleteMode" value="purge" checked={deleteMode === 'purge'} onChange={() => setDeleteMode('purge')} />
                  <span><strong>Hapus permanen semua</strong><small>Folder beserta seluruh rekaman di dalamnya akan dihapus permanen.</small></span>
                </label>
                <label>
                  <input type="radio" name="deleteMode" value="move" checked={deleteMode === 'move'} onChange={() => setDeleteMode('move')} />
                  <span><strong>Pindahkan rekaman dulu</strong><small>Rekaman aktif dipindahkan ke folder lain sebelum folder ini dihapus.</small></span>
                </label>
              </div> : <p>Folder beserta seluruh rekaman di dalamnya akan dihapus permanen dan tidak dapat dipulihkan.</p>}
              {deleteMode === 'move' && others.length > 0 && <label>Folder tujuan
                <select required value={destinationId} onChange={(e) => setDestinationId(e.target.value)}>
                  <option value="">Pilih folder tujuan</option>
                  {others.map((p) => <option key={p.id} value={p.id}>{p.path ? `${p.name} — ${p.path}` : p.name}</option>)}
                </select>
              </label>}
            </>}
        </>}
        {error && <p className="error" role="alert">{error}</p>}
        </div>
        <div className="dialog-foot">
          {action === 'share' ? (
            <button type="button" className="button primary" onClick={onClose}>Selesai</button>
          ) : (
            <>
              <button type="button" className="button secondary" onClick={onClose} disabled={pending}>Batal</button>
              <button className={`button ${action === 'delete' && deleteMode === 'purge' ? 'danger-button' : 'primary'}`} disabled={pending || moveRequired}>
                {pending ? 'Menyimpan…' : action === 'create' ? 'Buat folder' : action === 'delete' ? (deleteMode === 'move' ? 'Pindahkan & hapus' : 'Hapus folder') : 'Simpan'}
              </button>
            </>
          )}
        </div>
      </form>
  </dialog>;
}
