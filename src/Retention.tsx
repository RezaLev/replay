import React, { useState } from 'react';
import './styles/retention.css';
import { Icon } from './icons.tsx';
import UiDialog from './UiDialog.tsx';
import { formatDateTimeWib, formatDayMonthWib } from './datetime.ts';
import { DAY_MS, RETENTION_DAYS, TRASH_DAYS } from '../shared/retention.ts';
import type { Project } from './types';

/** "Dihapus permanen 12 Jan" on a recording in the trash; the last week counts down in days. */
export function PurgeNote({ purgeAt }: { purgeAt?: string }) {
  const at = Date.parse(purgeAt || '');
  if (!Number.isFinite(at)) return null; // dev mode: no automatic cleanup
  const days = Math.ceil((at - Date.now()) / DAY_MS);
  return (
    <span className={`lib-purge-note${days <= 7 ? ' is-soon' : ''}`} title={formatDateTimeWib(purgeAt)}>
      Dihapus permanen {days > 7 ? formatDayMonthWib(purgeAt!) : days > 0 ? `${days} hari lagi` : 'segera'}
    </span>
  );
}

interface RetentionDialogProps {
  project: Project;
  onClose: () => void;
  onDone: () => Promise<void> | void;
  onNotify?: (text: string, tone?: 'ok' | 'error') => void;
}

/** Folder menu → Hapus otomatis (owner only). Turning it on or shortening it shows the count first and asks to confirm. */
export default function RetentionDialog({ project, onClose, onDone, onNotify }: RetentionDialogProps) {
  const [days, setDays] = useState(project.retentionDays || 0);
  const [confirmCount, setConfirmCount] = useState<number | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const confirming = confirmCount !== null;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setPending(true);
    setError('');
    try {
      const res = await fetch('/api/replay/projects/action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'retention', projectId: project.id, days, ...(confirming ? { confirmCount } : {}) }),
      });
      const data = await res.json();
      if (!res.ok) throw Error(data.error || 'Pengaturan gagal disimpan.');
      if (data.needsConfirm) {
        setConfirmCount(data.count);
        return;
      }
      await onDone();
      onNotify?.(days ? `Hapus otomatis aktif: ${days} hari.` : 'Hapus otomatis dimatikan.');
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Pengaturan gagal disimpan.');
    } finally {
      setPending(false);
    }
  }

  return (
    <UiDialog className="ui-dialog" onClose={onClose} aria-label="Hapus otomatis">
      <form onSubmit={submit}>
        <div className="ui-dialog-head">
          <div><span className="ui-dialog-eyebrow">Hapus otomatis</span><h2 title={project.name}>{project.name}</h2></div>
          <button type="button" className="ui-btn ui-btn-ghost ui-btn-icon" onClick={onClose} aria-label="Tutup"><Icon name="close" size={16} /></button>
        </div>
        <div className="ui-dialog-body">
          {confirming ? (
            <div className="ui-callout ui-callout-warn retention-confirm" role="alert">
              {confirmCount > 0
                ? <p><strong>{confirmCount} rekaman</strong> sudah berumur {days} hari atau lebih dan akan segera dipindahkan ke Tempat sampah. Tautan publiknya ikut mati.</p>
                : <p><strong>Belum ada rekaman</strong> yang berumur {days} hari. Tidak ada yang dipindahkan sekarang.</p>}
              <p>Setelah itu, rekaman yang mencapai {days} hari dipindahkan otomatis, lalu dihapus permanen {TRASH_DAYS} hari kemudian.</p>
            </div>
          ) : <>
            <label className="ui-field">
              <span>Pindahkan ke Tempat sampah setelah</span>
              <select className="ui-input" autoFocus value={days} onChange={e => setDays(Number(e.target.value))}>
                <option value={0}>Mati</option>
                {RETENTION_DAYS.map(d => <option key={d} value={d}>{d} hari</option>)}
              </select>
            </label>
            <p className="ui-dialog-text">Dari Tempat sampah, rekaman masih bisa dipulihkan selama {TRASH_DAYS} hari sebelum dihapus permanen.</p>
            <p className="ui-dialog-text"><strong>Rekaman di Arsip tidak ikut.</strong> Arsipkan rekaman yang ingin disimpan.</p>
            <p className="ui-dialog-text retention-small">Umur dihitung sejak rekaman diterima Replay, dan mulai lagi dari nol bila rekaman dipulihkan, dikeluarkan dari arsip, dipindahkan ke folder lain, atau diunggah ulang.</p>
          </>}
          {error && <p className="ui-callout ui-callout-bad" role="alert">{error}</p>}
        </div>
        <div className="ui-dialog-foot">
          {confirming
            ? <button key="back" type="button" className="ui-btn" autoFocus onClick={() => { setConfirmCount(null); setError(''); }} disabled={pending}>Kembali</button>
            : <button key="cancel" type="button" className="ui-btn" onClick={onClose} disabled={pending}>Batal</button>}
          {/* The key gives the confirm step its own button, so a double click on Simpan cannot also confirm. */}
          <button key={confirming ? 'confirm' : 'save'} className={`ui-btn ui-btn-primary${confirming && confirmCount > 0 ? ' ui-btn-danger' : ''}`} disabled={pending || (!confirming && days === (project.retentionDays || 0))}>
            {pending ? 'Menyimpan…' : confirming ? 'Ya, aktifkan' : 'Simpan'}
          </button>
        </div>
      </form>
    </UiDialog>
  );
}
