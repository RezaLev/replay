import { useEffect, useState } from 'react';
import { Icon } from './icons.tsx';
import { projectLabel, saveFolderProject, timeboxProjects, timeboxStatus, type TimeboxProject } from './TimeboxTask.tsx';
import UiDialog from './UiDialog.tsx';
import type { Project } from './types';

interface TimeboxFolderDialogProps {
  project: Project;
  onClose: () => void;
  onNotify?: (text: string, tone?: 'ok' | 'error') => void;
}

/** Folder menu → Proyek Timebox (owner only, once Timebox is connected): the project new tasks of this folder start with. */
export default function TimeboxFolderDialog({ project, onClose, onNotify }: TimeboxFolderDialogProps) {
  const [projects, setProjects] = useState<TimeboxProject[] | null>(null);
  const [saved, setSaved] = useState('');
  const [choice, setChoice] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const missing = Boolean(projects && saved && !projects.some(p => p.id === saved));

  useEffect(() => {
    let live = true;
    timeboxProjects(project.id).then(d => {
      if (!live) return;
      setProjects(d.projects);
      setSaved(d.folderProject || '');
      setChoice(d.projects.find(p => p.id === d.folderProject)?.id || '');
    }, e => {
      if (!live) return;
      setError(e instanceof Error ? e.message : 'Proyek Timebox gagal dimuat.');
      void timeboxStatus(); // the connection may have ended: the menu item goes away
    });
    return () => { live = false; };
  }, [project.id]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!projects || pending) return;
    setPending(true); setError('');
    try {
      await saveFolderProject(project.id, choice);
      const picked = projects.find(p => p.id === choice);
      onNotify?.(picked ? `Tugas dari folder ini masuk ke ${picked.name}.` : 'Proyek default Timebox dihapus.');
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Pengaturan gagal disimpan.');
      setPending(false);
    }
  }

  return (
    <UiDialog className="ui-dialog" onClose={onClose} aria-label="Proyek Timebox">
      <form onSubmit={submit}>
        <div className="ui-dialog-head">
          <div><span className="ui-dialog-eyebrow">Proyek Timebox</span><h2 title={project.name}>{project.name}</h2></div>
          <button type="button" className="ui-btn ui-btn-ghost ui-btn-icon" onClick={onClose} aria-label="Tutup"><Icon name="close" size={16} /></button>
        </div>
        <div className="ui-dialog-body">
          <label className="ui-field"><span>Proyek default</span>
            <select className="ui-input" value={choice} disabled={!projects || pending} onChange={e => setChoice(e.target.value)}>
              {!projects ? <option value="">{error ? 'Tidak bisa dimuat' : 'Memuat proyek…'}</option> : <>
                <option value="">Tidak ada</option>
                {projects.map(p => <option key={p.id} value={p.id}>{projectLabel(p)}</option>)}
              </>}
            </select>
          </label>
          {missing && <p className="ui-callout ui-callout-warn">Proyek yang tersimpan sudah tidak ada di akun Timebox Anda. Pilih yang lain, atau simpan <strong>Tidak ada</strong>.</p>}
          <p className="ui-dialog-text">Proyek ini langsung terpilih saat membuat tugas dari rekaman gagal di folder ini, juga untuk orang yang Anda beri akses. Proyeknya tetap bisa diganti di tiap tugas.</p>
          {error && <p className="ui-callout ui-callout-bad" role="alert">{error}</p>}
        </div>
        <div className="ui-dialog-foot">
          <button type="button" className="ui-btn" onClick={onClose} disabled={pending}>Batal</button>
          <button className="ui-btn ui-btn-primary" disabled={!projects || pending || choice === saved}>{pending ? 'Menyimpan…' : 'Simpan'}</button>
        </div>
      </form>
    </UiDialog>
  );
}
