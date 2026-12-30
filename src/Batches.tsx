import React, { useEffect, useState } from 'react';
import './styles/history.css';
import { Icon } from './icons.tsx';
import { formatDateTimeWib, formatTime, splitTitle, StatusBadge } from './utils.tsx';
import type { RunBatch } from '../shared/batch.ts';
import { isAppium } from '../shared/recordingKind.ts';
import { queuePlayAll } from './Playlist.tsx';
import RerunButton from './RerunButton.tsx';
import type { Project, RunSummary } from './types';

const shortId = (id: string) => (id.length <= 16 ? id : id.slice(0, 8));
export const batchName = (b: RunBatch) => (b.batchId ? b.label || `Batch ${shortId(b.batchId)}` : 'Tanpa batch');
const duration = (ms: number | null) => (ms === null || !Number.isFinite(ms) ? '—' : formatTime(Math.round(ms / 1000)));
const rate = (b: RunBatch) => (b.passed + b.failed ? `${((b.passed / (b.passed + b.failed)) * 100).toFixed(0)}%` : '—');
/** Date and clock time as two unbreakable halves, so a narrow column wraps between them. */
function Time({ value }: { value: string | null }) {
  const [day, clock] = formatDateTimeWib(value).split(' · ');
  return clock ? <><span className="batch-nowrap">{day} ·</span> <span className="batch-nowrap">{clock}</span></> : <>{day}</>;
}
const key = (b: RunBatch) => b.batchId ?? '';

/** Folder "Batch" tab: one row per test invocation (batchId), newest first; expands to the scenarios it ran. */
export default function Batches({ project, batches, onOpen, onNotify }: { project: Project; batches: RunBatch[]; onOpen: (project: Project, run: RunSummary) => void; onNotify?: (text: string, tone?: 'ok' | 'error') => void }) {
  const [openKeys, setOpenKeys] = useState<Set<string>>(new Set());
  useEffect(() => setOpenKeys(new Set()), [project.id]);

  if (!batches.length) {
    return <div className="ui-empty lib-state"><span className="lib-empty-icon"><Icon name="folder" size={22} /></span><strong>Belum ada batch</strong><p>Rekaman dari satu kali menjalankan pengujian akan dikelompokkan di sini.</p></div>;
  }

  const appium = new Set(project.runs.filter(isAppium).map(r => r.id));
  const toggle = (k: string) => setOpenKeys(s => { const n = new Set(s); n.has(k) ? n.delete(k) : n.add(k); return n; });
  return (
    <section className="report batches" aria-label="Batch pengujian">
      <table className="ui-table lib-table report-table batch-table">
        <thead>
          <tr>
            <th className="report-col-chev"><span className="sr-only">Detail</span></th>
            <th>Batch</th>
            <th>Mulai</th>
            <th>Selesai</th>
            <th>Hasil</th>
            <th className="batch-col-rate">Tingkat keberhasilan</th>
            <th className="lib-col-actions"><span className="sr-only">Aksi</span></th>
          </tr>
        </thead>
        <tbody>
          {batches.map(b => {
            const name = batchName(b);
            const k = key(b);
            const expanded = openKeys.has(k);
            const partialEnd = Boolean(b.batchId && b.endedAt && b.unknownEnds);
            // runs are ordered by start time: the first one that is still in the folder starts the list
            const first = b.batchId ? b.runs.map(r => project.runs.find(x => x.id === r.runId)).find(Boolean) : undefined;
            return (
              <React.Fragment key={k}>
                <tr className={`report-row batch-row${expanded ? ' open' : ''}`} data-testid="batch-row">
                  <td className="report-col-chev">
                    <button type="button" className="ui-btn ui-btn-ghost ui-btn-icon report-toggle" aria-expanded={expanded} aria-label={`${expanded ? 'Tutup' : 'Buka'} batch ${name}`} onClick={() => toggle(k)}>
                      <Icon name="chevron" size={16} />
                    </button>
                  </td>
                  <td>
                    <button type="button" className="report-name" aria-expanded={expanded} onClick={() => toggle(k)}>
                      <span className="lib-title">{name}</span>
                      <span className="lib-sub">{b.batchId ? `ID ${shortId(b.batchId)} · ${b.total} skenario` : `${b.total} rekaman tanpa info batch`}</span>
                    </button>
                  </td>
                  <td className="batch-time" data-testid="batch-start"><span className="batch-time-label">Mulai</span> {b.batchId ? <Time value={b.startedAt} /> : '—'}</td>
                  <td className="batch-time" data-testid="batch-end">
                    <span className="batch-time-label">Selesai</span>{' '}
                    {/* some runs have no known end: the batch finished at this time or later, so do not show it as exact */}
                    {partialEnd && 'Setelah '}
                    {b.batchId ? <Time value={b.endedAt} /> : '—'}
                    {partialEnd && <span className="lib-sub">{b.unknownEnds} rekaman tanpa waktu selesai</span>}
                  </td>
                  <td>
                    <span className="batch-chips" data-testid="batch-counts">
                      <span className="ui-badge ui-badge-ok">Berhasil {b.passed}</span>
                      <span className={`ui-badge ${b.failed ? 'ui-badge-bad' : 'ui-badge-muted'}`}>Gagal {b.failed}</span>
                      {b.skipped > 0 && <span className="ui-badge ui-badge-muted">Dilewati {b.skipped}</span>}
                      <span className="batch-total">Total {b.total}</span>
                    </span>
                  </td>
                  <td className="batch-col-rate ui-mono">{rate(b)}</td>
                  <td className="lib-col-actions">
                    {b.batchId && onNotify && <RerunButton titles={b.runs.filter(r => r.status !== 'passed' && r.status !== 'skipped' && !appium.has(r.runId)).map(r => r.title)} label="Salin perintah: ulang yang gagal" compact onNotify={onNotify} />}
                    {first && (
                      <button type="button" className="ui-btn report-replay batch-play-all" aria-label={`Putar semua rekaman ${name}`} title="Putar semua rekaman batch ini berurutan" onClick={() => { queuePlayAll(first.id); onOpen(project, first); }}>
                        <Icon name="play" size={14} /> <span className="report-btn-label">Putar semua</span>
                      </button>
                    )}
                  </td>
                </tr>
                {expanded && (
                  <tr className="report-detail-row">
                    <td colSpan={7}>
                      <ol className="batch-runs" aria-label={`Skenario ${name}`}>
                        {b.runs.map(r => {
                          const run = project.runs.find(x => x.id === r.runId);
                          const { name: scenario, context } = splitTitle(r.title);
                          return (
                            <li key={r.runId}>
                              <button type="button" className="history-row batch-run" disabled={!run} onClick={() => run && onOpen(project, run)}>
                                <StatusBadge status={r.status} />
                                <span className="batch-run-title">
                                  <span className="lib-title">{scenario}</span>
                                  {context.length > 0 && <span className="lib-sub">{context.join(' › ')}</span>}
                                </span>
                                <span className="history-time batch-run-time">{formatDateTimeWib(r.startedAt)}</span>
                                <span className="history-dur" title="Durasi">{duration(r.duration)}</span>
                              </button>
                            </li>
                          );
                        })}
                      </ol>
                    </td>
                  </tr>
                )}
              </React.Fragment>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}
