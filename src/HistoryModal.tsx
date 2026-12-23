import { useEffect, useState } from 'react';
import './styles/history.css';
import { Icon } from './icons.tsx';
import UiDialog from './UiDialog.tsx';
import { formatDateTimeWib, formatTime, playerHeading, StatusBadge } from './utils.tsx';
import type { RunHistory } from '../shared/history.ts';

export interface HistoryModalProps {
  /** Any run of the scenario; the history covers every run with the same title in the same folder. */
  projectId: string;
  runId: string;
  onClose: () => void;
  /** Opens an attempt (the modal closes itself first). */
  onOpenRun: (projectId: string, runId: string) => void;
  /** Player: highlight the open run ("Sedang dibuka") and don't reopen it. Folder view passes false so every row opens. */
  markCurrent?: boolean;
}

const duration = (ms: number | null) => (ms === null || !Number.isFinite(ms) ? '—' : formatTime(Math.round(ms / 1000)));

/** "Riwayat pengujian": how many times a scenario was tested and when. Reusable from the Player and the folder view. */
export default function HistoryModal({ projectId, runId, onClose, onOpenRun, markCurrent = true }: HistoryModalProps) {
  const [data, setData] = useState<RunHistory | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    setData(null);
    setError('');
    fetch(`/api/replay/history?projectId=${encodeURIComponent(projectId)}&runId=${encodeURIComponent(runId)}`)
      .then(async (r) => {
        const body = await r.json().catch(() => ({}));
        if (!r.ok) throw Error(body.error || 'Riwayat tidak tersedia.');
        return body as RunHistory;
      })
      .then((d) => { if (!cancelled) setData(d); })
      .catch((e) => { if (!cancelled) setError(e instanceof Error && e.message ? e.message : 'Riwayat tidak tersedia.'); });
    return () => { cancelled = true; };
  }, [projectId, runId]);

  const open = (id: string) => {
    onClose();
    if (!markCurrent || id !== runId) onOpenRun(projectId, id);
  };

  return (
    <UiDialog className="ui-dialog history-dialog" onClose={onClose} aria-label="Riwayat pengujian">
      <div className="ui-dialog-head">
        <div>
          <span className="ui-dialog-eyebrow">Riwayat pengujian</span>
          <h2 title={data?.title}>{data ? playerHeading(data.title).title : 'Skenario'}</h2>
        </div>
        <button type="button" className="ui-btn ui-btn-ghost ui-btn-icon" onClick={onClose} aria-label="Tutup"><Icon name="close" size={16} /></button>
      </div>
      <div className="ui-dialog-body">
        {error ? (
          <p className="ui-callout ui-callout-bad" role="alert">{error}</p>
        ) : !data ? (
          <div className="history-state" role="status"><span className="spinner" /> Memuat riwayat…</div>
        ) : data.attempts.length === 0 ? (
          <p className="ui-dialog-text">Belum ada percobaan untuk skenario ini.</p>
        ) : (
          <>
            <p className="history-summary" data-testid="history-summary">
              Dites <strong>{data.total}</strong> kali · Berhasil <strong>{data.passed}</strong> · Gagal <strong className={data.failed ? 'bad' : ''}>{data.failed}</strong>
            </p>
            <ol className="history-list" aria-label="Daftar percobaan">
              {data.attempts.map((a, i) => {
                const current = markCurrent && a.current;
                return (
                <li key={a.runId}>
                  <button
                    type="button"
                    className={`history-row${current ? ' is-current' : ''}`}
                    aria-current={current ? 'true' : undefined}
                    onClick={() => open(a.runId)}
                  >
                    <span className="history-num">#{data.total - i}</span>
                    <StatusBadge status={a.status} />
                    <span className="history-time">{formatDateTimeWib(a.startedAt)}</span>
                    {current && <span className="history-current">Sedang dibuka</span>}
                    <span className="history-dur" title="Durasi">{duration(a.duration)}</span>
                  </button>
                </li>
                );
              })}
            </ol>
            {data.total > data.attempts.length && (
              <p className="ui-dialog-text">Menampilkan {data.attempts.length} percobaan terbaru dari {data.total}.</p>
            )}
          </>
        )}
      </div>
      <div className="ui-dialog-foot">
        <button type="button" className="ui-btn" onClick={onClose}>Tutup</button>
      </div>
    </UiDialog>
  );
}
