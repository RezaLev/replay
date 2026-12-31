import React, { useEffect, useRef, useState } from 'react';
import { Icon, type IconName } from './icons.tsx';
import ShareUsersBox from './ShareUsersBox.tsx';
import type { Project, RunSummary } from './types';
import UiDialog from './UiDialog.tsx';
import { isAppium } from '../shared/recordingKind.ts';
import { TRASH_DAYS } from '../shared/retention.ts';

export type RecordingDialogAction = 'share' | 'rename' | 'move' | 'delete' | 'purge';
export type RecordingAction = RecordingDialogAction | 'archive' | 'unarchive' | 'restore' | 'command';

export interface ManageTarget {
  project: Project;
  run: RunSummary;
  action: RecordingDialogAction;
}

export interface ManageOutcome {
  action: string;
  projectId: string;
  runId: string;
  title?: string;
  destinationId?: string;
}

type MenuItem =
  | ['sep']
  | [RecordingAction, string, IconName, boolean?, string?];

export const formatRecordingDate = (value?: string) => {
  if (!value || !Number.isFinite(Date.parse(value))) return 'Waktu tidak tersedia';
  return new Intl.DateTimeFormat('id-ID', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(value));
};

export function getRecordingMenuItems(run: Pick<RunSummary, 'deleted' | 'shareVisibility' | 'archivedAt' | 'video' | 'appium'>): MenuItem[] {
  return run.deleted
    ? [['restore', 'Pulihkan', 'restore'], ['sep'], ['purge', 'Hapus permanen', 'trash', true]]
    : [
        ...(isAppium(run) ? [] : [['command', 'Salin perintah jalankan', 'terminal'] as MenuItem]),
        ['share', 'Bagikan', 'share', false, run.shareVisibility === 'public' ? 'Public' : undefined],
        ['rename', 'Ubah nama', 'edit'],
        ['move', 'Pindahkan ke folder', 'folder'],
        [run.archivedAt ? 'unarchive' : 'archive', run.archivedAt ? 'Keluarkan dari arsip' : 'Arsipkan', 'archive'],
        ['sep'],
        ['delete', 'Hapus rekaman', 'trash', true],
      ];
}

export async function runImmediateRecordingAction(
  project: Project,
  run: RunSummary,
  action: 'archive' | 'unarchive' | 'restore',
  onDone: () => Promise<void>,
  onNotify?: (text: string, tone?: 'ok' | 'error') => void,
): Promise<string | null> {
  try {
    const res = await fetch('/api/replay/recordings/action', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, projectId: project.id, runId: run.id }),
    });
    const data = await res.json();
    if (!res.ok) throw Error(data.error || 'Aksi gagal.');
    await onDone();
    onNotify?.(
      action === 'archive'
        ? 'Rekaman diarsipkan.'
        : action === 'unarchive'
          ? 'Rekaman dikeluarkan dari arsip.'
          : 'Rekaman dipulihkan.',
    );
    return null;
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Aksi gagal.';
    onNotify?.(msg, 'error');
    return msg;
  }
}

interface RecordingDropdownProps {
  project: Project;
  run: RunSummary;
  open: boolean;
  onToggle: () => void;
  onClose: () => void;
  onAction: (project: Project, run: RunSummary, action: RecordingAction) => void;
  variant?: 'card' | 'header';
  /** Adds a "Log" item (Riwayat pengujian) at the top of the menu. */
  onLog?: () => void;
  /** Adds "Buat tugas Timebox" for failed recordings. */
  onTimebox?: () => void;
}

export function RecordingDropdown({
  project,
  run,
  open,
  onToggle,
  onClose,
  onAction,
  variant = 'card',
  onLog,
  onTimebox,
}: RecordingDropdownProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [openUp, setOpenUp] = useState(false);

  useEffect(() => {
    if (!open) return;
    const rect = wrapRef.current?.getBoundingClientRect();
    if (rect) setOpenUp(rect.bottom + 240 > window.innerHeight && rect.top > 240);
    const onDown = (e: PointerEvent) => { if (!wrapRef.current?.contains(e.target as Node)) onClose(); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('pointerdown', onDown); document.removeEventListener('keydown', onKey); };
  }, [open, onClose]);

  const items = getRecordingMenuItems(run);
  const wrapClass = variant === 'header' ? 'heading-menu-wrap' : 'record-menu-wrap';
  const btnClass = variant === 'header'
    ? `ui-btn ui-btn-icon library-icon-btn heading-menu-btn${open ? ' active' : ''}`
    : `ui-btn ui-btn-ghost ui-btn-icon record-manage${open ? ' open' : ''}`;

  return (
    <div className={wrapClass} ref={wrapRef}>
      <button
        type="button"
        className={btnClass}
        aria-label={`Kelola rekaman ${run.title}`}
        aria-expanded={open}
        aria-haspopup="menu"
        title="Kelola rekaman"
        onClick={onToggle}
      >
        <Icon name="more" size={16} />
      </button>
      {open && (
        <div className={`record-dropdown ui-menu${openUp ? ' up' : ''}`} role="menu">
          {onLog && !run.deleted && <>
            <button type="button" role="menuitem" aria-label={`Log pengujian ${run.title}`} onClick={() => { onClose(); onLog(); }}>
              <Icon name="history" size={15} />
              <span>Log</span>
            </button>
            <div className="ui-menu-sep" role="separator" />
          </>}
          {onTimebox && run.status === 'failed' && !run.deleted && (
            <button type="button" role="menuitem" onClick={() => { onClose(); onTimebox(); }}>
              <Icon name="circle-check" size={15} />
              <span>Buat tugas Timebox</span>
            </button>
          )}
          {items.map((item, i) => item[0] === 'sep'
            ? <div key={`sep-${i}`} className="ui-menu-sep" role="separator" />
            : (
              <button
                key={item[0]}
                type="button"
                role="menuitem"
                className={item[3] ? 'danger ui-danger' : ''}
                onClick={() => onAction(project, run, item[0])}
              >
                <Icon name={item[2]} size={15} />
                <span>{item[1]}</span>
                {item[4] && <small className="record-menu-tag">{item[4]}</small>}
              </button>
            ))}
        </div>
      )}
    </div>
  );
}

/** Tempat sampah: both choices stay visible on the item instead of inside the ⋯ menu. */
export function TrashActions({ run, onRestore, onPurge }: { run: RunSummary; onRestore: () => Promise<void>; onPurge: () => void }) {
  const [pending, setPending] = useState(false);
  return (
    <div className="lib-trash-actions">
      <button type="button" className="ui-btn" disabled={pending} aria-label={`Pulihkan ${run.title}`} onClick={async () => { setPending(true); await onRestore(); setPending(false); }}><Icon name="restore" size={15} />Pulihkan</button>
      <button type="button" className="ui-btn ui-btn-danger" disabled={pending} aria-label={`Hapus permanen ${run.title}`} onClick={onPurge}><Icon name="trash" size={15} />Hapus permanen</button>
    </div>
  );
}

interface ManageDialogProps {
  target: ManageTarget;
  projects: Project[];
  onClose: () => void;
  onDone: (outcome?: ManageOutcome) => Promise<void>;
  onNotify?: (text: string, tone?: 'ok' | 'error') => void;
}

export function ManageDialog({ target, projects, onClose, onDone, onNotify }: ManageDialogProps) {
  const action = target.action;
  const [title, setTitle] = useState(target.run.title);
  const [destination, setDestination] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [visibility, setVisibility] = useState<'public' | 'private'>(target.run.shareVisibility || 'private');
  const [shareLink, setShareLink] = useState('');
  const [copied, setCopied] = useState(false);
  const [expiresIn, setExpiresIn] = useState('7d');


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
      await onDone({
        action: sentAction,
        projectId: target.project.id,
        runId: target.run.id,
        title: title.trim(),
        destinationId: destination,
      });
      if (action === 'share' && result.link) {
        setShareLink(result.link);
        setVisibility('public');
        onNotify?.('Tautan publik dibuat.');
      } else {
        const msg: Record<string, string> = {
          'share-private': 'Akses publik dicabut.',
          rename: 'Nama rekaman diperbarui.',
          move: 'Rekaman dipindahkan.',
          delete: 'Rekaman dipindahkan ke Tempat sampah.',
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
    <UiDialog className="ui-dialog" onClose={onClose} aria-label={labels[action]}>
      <form onSubmit={submit}>
        <div className="ui-dialog-head">
          <div><span className="ui-dialog-eyebrow">{labels[action]}</span><h2 title={target.run.title}>{target.run.title}</h2></div>
          <button type="button" className="ui-btn ui-btn-ghost ui-btn-icon" onClick={onClose} aria-label="Tutup"><Icon name="close" size={16} /></button>
        </div>
        <div className="ui-dialog-body">
          {action === 'share' && <>
            <ShareUsersBox projectId={target.project.id} runId={target.run.id} onNotify={onNotify} />
            <div className="ui-dialog-divider" />
            <p className="ui-dialog-text"><strong>Tautan publik (opsional)</strong></p>
            <div className="lib-choices">
              <label>
                <input type="radio" name="visibility" value="private" checked={visibility === 'private'} onChange={() => { setVisibility('private'); setShareLink(''); }} />
                <span><strong>Tanpa tautan publik</strong><small>Hanya pemilik, penerima share private di atas, dan admin yang dapat melihat rekaman.</small></span>
              </label>
              <label>
                <input type="radio" name="visibility" value="public" checked={visibility === 'public'} onChange={() => { setVisibility('public'); setShareLink(''); }} />
                <span><strong>Public link</strong><small>Siapa pun yang memiliki tautan dapat melihat rekaman dan detail aktivitas tanpa login.</small></span>
              </label>
            </div>
            {target.run.shareVisibility === 'public' && !shareLink && (
              <p className="ui-callout">
                Tautan publik aktif · {target.run.shareExpiresAt ? `kedaluwarsa ${formatRecordingDate(target.run.shareExpiresAt)}` : 'tanpa kedaluwarsa'}
              </p>
            )}
            {visibility === 'public' && !shareLink && <label className="ui-field"><span>Masa berlaku</span><select className="ui-input" value={expiresIn} onChange={e => setExpiresIn(e.target.value)}><option value="1d">1 hari</option><option value="7d">7 hari</option><option value="30d">30 hari</option><option value="never">Tanpa kedaluwarsa</option></select></label>}
            {visibility === 'public' && !shareLink && <p className="ui-dialog-text">Tautan baru menggantikan tautan publik sebelumnya dan tetap aktif selama Replay berjalan.</p>}
            {shareLink && <div className="ui-field"><label htmlFor="share-public-url">Tautan publik</label><div className="lib-link-row"><input id="share-public-url" className="ui-input" readOnly value={shareLink} onFocus={e => e.target.select()} /><button type="button" className="ui-btn" onClick={async () => { try { await navigator.clipboard.writeText(shareLink); setCopied(true); onNotify?.('Tautan disalin.'); } catch { setCopied(false); } }}>{copied ? 'Tersalin' : 'Salin tautan'}</button></div></div>}
          </>}
          {action === 'rename' && <label className="ui-field"><span>Nama rekaman</span><input className="ui-input" autoFocus value={title} maxLength={200} required onChange={e => setTitle(e.target.value)} /></label>}
          {action === 'move' && (() => {
            const ownedTargets = projects.filter(p => p.id !== target.project.id && p.access !== 'shared' && p.access !== 'admin');
            return <label className="ui-field"><span>Folder tujuan</span><select className="ui-input" required value={destination} onChange={e => setDestination(e.target.value)}><option value="">Pilih folder tujuan</option>{ownedTargets.map(p => <option key={p.id} value={p.id}>{p.path ? `${p.name} — ${p.path}` : p.name}</option>)}</select>{ownedTargets.length === 0 && <small>Belum ada folder milik sendiri lain.</small>}</label>;
          })()}
          {action === 'delete' && <p className="ui-dialog-text">Rekaman dipindahkan ke <strong>Tempat sampah</strong> dan masih bisa dipulihkan dari sana{target.project.retentionDays !== undefined && ` selama ${TRASH_DAYS} hari`}.{target.run.shareVisibility === 'public' && ' Tautan publiknya langsung mati dan tidak aktif lagi setelah dipulihkan.'}</p>}
          {action === 'purge' && <p className="ui-dialog-text">Rekaman akan dihapus permanen dan tidak dapat dipulihkan.</p>}
          {error && <p className="ui-callout ui-callout-bad" role="alert">{error}</p>}
        </div>
        <div className="ui-dialog-foot">
          <button type="button" className="ui-btn" onClick={onClose} disabled={pending}>{shareLink ? 'Tutup' : 'Batal'}</button>
          <button className={`ui-btn ui-btn-primary${(action === 'delete' || action === 'purge') ? ' ui-btn-danger' : ''}`} disabled={pending || (action === 'move' && !destination)}>
            {pending ? 'Menyimpan…' : action === 'delete' ? 'Hapus' : action === 'purge' ? 'Hapus permanen' : action === 'share' && visibility === 'public' ? 'Buat tautan' : 'Simpan'}
          </button>
        </div>
      </form>
    </UiDialog>
  );
}
