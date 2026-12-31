import React, { Suspense, lazy, useEffect, useRef, useState } from 'react';
import { Icon } from './icons.tsx';
import type { Project, RunSummary } from './types';
import { formatDateTimeWib, formatDayWib } from './datetime.ts';
import { useDebounced } from './useDebounced.ts';
import { markTall } from './utils.tsx';
import RerunButton from './RerunButton.tsx';
import { isAppium } from '../shared/recordingKind.ts';
import { percentText } from '../shared/percent.ts';
import { markStep } from './GettingStarted.tsx';

// Loaded on demand: it carries a TypeScript parser that only importing needs.
const ImportScenariosDialog = lazy(() => import('./ImportScenarios.tsx'));

type Hasil = 'passed' | 'failed' | 'flaky' | 'skipped';
interface Row { id: string; runId: string; title: string; name: string; file: string; hasil: Hasil; langkah: string[]; ekspektasi: string[]; bukti: string | null; hasSkema: boolean; notRun?: boolean; firstSeenAt?: string | null }
interface ReportData { summary: { total: number; passed: number; failed: number; flaky: number; skipped: number; judged?: number; rate: number }; scenarios: Row[] }

// UI shows 3 statuses; flaky counts as failed.
type Status = 'passed' | 'failed' | 'skipped';
const toStatus = (h: Hasil): Status => (h === 'flaky' ? 'failed' : h);
const LABEL: Record<Status, string> = { passed: 'Berhasil', failed: 'Gagal', skipped: 'Belum dijalankan' };
const BADGE: Record<Status, string> = { passed: 'ok', failed: 'bad', skipped: 'muted' };
const FORMATS = [['pdf', 'PDF'], ['xlsx', 'Excel'], ['csv', 'CSV'], ['md', 'Markdown']] as const;

const FIRST_SEEN_NOTE = 'Pertama kali skenario ini diimpor atau direkam di Replay, bukan tanggal tesnya ditulis di repo.';

// "**x**" -> <strong>x</strong>
const rich = (text: string) => text.split(/(\*\*[^*]+\*\*)/g).map((part, i) => (part.startsWith('**') ? <strong key={i}>{part.slice(2, -2)}</strong> : part));

export function ExportMenu({ projectId, href }: { projectId: string; href?: (format: string) => string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', close); };
  }, [open]);
  return (
    <div className={`export-wrap${open ? ' open' : ''}`} ref={ref}>
      <button type="button" className="ui-btn export-btn" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(o => !o)}>
        <Icon name="download" size={16} /> Ekspor
      </button>
      {open && (
        <div className="record-dropdown ui-menu export-menu" role="menu">
          {FORMATS.map(([fmt, label]) => (
            <a key={fmt} role="menuitem" href={href ? href(fmt) : `/api/replay/export?projectId=${projectId}&format=${fmt}`} download onClick={() => { setOpen(false); markStep('share'); }}>{label}<small>.{fmt}</small></a>
          ))}
        </div>
      )}
    </div>
  );
}

export default function Report({ project, onOpen, onLog, reportUrl, canImport = false, onNotify }: { project: Project; onOpen: (project: Project, run: RunSummary) => void; onLog?: (run: RunSummary) => void; /** Override for read-only public viewers; defaults to the authenticated report API. */ reportUrl?: string; /** Folder owner only. */ canImport?: boolean; onNotify?: (text: string, tone?: 'ok' | 'error') => void }) {
  const [data, setData] = useState<ReportData | null>(null);
  const [error, setError] = useState('');
  const [openIds, setOpenIds] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState<Status | null>(null);
  const [query, setQuery] = useState('');
  const debouncedQuery = useDebounced(query);
  const [importing, setImporting] = useState(false);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    let live = true;
    setData(null); setError(''); setOpenIds(new Set()); setFilter(null); setQuery('');
    fetch(reportUrl || `/api/replay/report?projectId=${project.id}`)
      .then(async r => { const d = await r.json(); if (!r.ok) throw Error(d.error || 'Laporan belum dapat dimuat.'); return d as ReportData; })
      .then(d => live && setData(d))
      .catch(e => live && setError(e instanceof Error ? e.message : 'Laporan belum dapat dimuat.'));
    return () => { live = false; };
  }, [project.id, project.runs, reportUrl, version]);

  if (error) return <div className="ui-empty lib-state"><strong>Laporan belum dapat dimuat</strong><p>{error}</p></div>;
  if (!data) return <div className="lib-skeleton" aria-busy="true" aria-label="Memuat skema">{Array.from({ length: 5 }, (_, i) => <span key={i} className="ui-skeleton" />)}</div>;
  const importButton = canImport && <button type="button" className="ui-btn" onClick={() => setImporting(true)}><Icon name="plus" size={16} />Import skenario</button>;
  const dialog = importing && (
    <Suspense fallback={null}>
      <ImportScenariosDialog project={project} knownTitles={data.scenarios.map(s => s.title)} onClose={() => setImporting(false)} onDone={() => setVersion(v => v + 1)} onNotify={onNotify} />
    </Suspense>
  );
  if (!data.scenarios.length) return <><div className="ui-empty lib-state"><span className="lib-empty-icon"><Icon name="folder" size={22} /></span><strong>Belum ada skenario</strong><p>Jalankan pengujian atau import skenario agar skema langkah tersusun di sini.</p>{importButton}</div>{dialog}</>;

  const m = data.summary;
  const toggle = (id: string) => setOpenIds(s => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const failed = m.failed + m.flaky;
  const q = debouncedQuery.trim().toLowerCase();
  const rows = data.scenarios.filter(s => (!filter || toStatus(s.hasil) === filter) && (!q || `${s.id} ${s.name} ${s.file}`.toLowerCase().includes(q)));
  const appium = new Set(project.runs.filter(isAppium).map(r => r.id));
  const pick = (f: Status) => setFilter(cur => (cur === f ? null : f));
  return (
    <section className="report" aria-label="Skema pengujian">
      <div className="lib-stats report-summary">
        <button type="button" onClick={() => setFilter(null)}><span>Tingkat keberhasilan</span><strong>{(m.judged ?? m.passed + m.failed + m.flaky) ? percentText(m.rate) : '—'}</strong></button>
        <button type="button" onClick={() => setFilter(null)}><span>Total pengecekan</span><strong>{m.total}</strong></button>
        <button type="button" aria-pressed={filter === 'passed'} onClick={() => pick('passed')}><span>Berhasil</span><strong className="ok">{m.passed}</strong></button>
        <button type="button" aria-pressed={filter === 'failed'} onClick={() => pick('failed')}><span>Gagal</span><strong className={failed ? 'bad' : ''}>{failed}</strong></button>
        <button type="button" aria-pressed={filter === 'skipped'} onClick={() => pick('skipped')}><span>Belum dijalankan</span><strong>{m.skipped}</strong></button>
      </div>
      <div className="report-tools">
        <label className="lib-search">
          <Icon name="search" size={15} />
          <input className="ui-input" type="search" value={query} onChange={e => setQuery(e.target.value)} placeholder="Cari skenario" aria-label="Cari skenario" />
        </label>
        <div className="report-actions">
          {importButton}
          {/* no onNotify = public folder: visitors have no repo to re-run in */}
          {onNotify && <RerunButton titles={rows.filter(s => !s.notRun && toStatus(s.hasil) === 'failed' && !(s.runId && appium.has(s.runId))).map(s => s.title)} onNotify={onNotify} />}
        </div>
      </div>
      <table className="ui-table lib-table report-table">
        <thead>
          <tr>
            <th className="report-col-chev"><span className="sr-only">Detail</span></th>
            <th className="report-col-id">ID</th>
            <th>Skenario</th>
            <th>Hasil</th>
            <th className="lib-col-actions"><span className="sr-only">Aksi</span></th>
          </tr>
        </thead>
        <tbody>
          {!rows.length && <tr><td colSpan={5} className="hint">Tidak ada skenario yang cocok.</td></tr>}
          {rows.map(s => {
            const run = s.runId ? project.runs.find(r => r.id === s.runId) : undefined;
            const expanded = openIds.has(s.id);
            const hasVideo = !!run?.video && !run.deleted;
            return (
              <React.Fragment key={s.id}>
                <tr className={`report-row${expanded ? ' open' : ''}`}>
                  <td className="report-col-chev">
                    <button type="button" className="ui-btn ui-btn-ghost ui-btn-icon report-toggle" aria-expanded={expanded} aria-label={`${expanded ? 'Tutup' : 'Buka'} detail ${s.name}`} onClick={() => toggle(s.id)}>
                      <Icon name="chevron" size={16} />
                    </button>
                  </td>
                  <td className="ui-mono report-id">{s.id}</td>
                  <td className="report-name-cell">
                    <button type="button" className="report-name" aria-expanded={expanded} onClick={() => toggle(s.id)}>
                      <span className="lib-title">{s.name}</span>
                      <span className="lib-sub">{s.file}</span>
                      {/* No date for people who only have single recordings shared with them: the server sends null. */}
                      {s.firstSeenAt && <span className="lib-sub report-seen" title={FIRST_SEEN_NOTE}>Pertama tercatat {formatDayWib(s.firstSeenAt)}</span>}
                    </button>
                  </td>
                  <td className="report-status-cell"><span className={`ui-badge ui-badge-${BADGE[toStatus(s.hasil)]}`}>{LABEL[toStatus(s.hasil)]}</span></td>
                  <td className="lib-col-actions">
                    {run && onLog && <button type="button" className="ui-btn report-replay report-log" aria-label={`Log pengujian ${s.name}`} title="Riwayat pengujian skenario ini" onClick={e => { e.stopPropagation(); onLog(run); }}><Icon name="history" size={14} /> <span className="report-btn-label">Log</span></button>}
                    {run && <button type="button" className="ui-btn report-replay" onClick={() => onOpen(project, run)}><Icon name="play" size={14} /> <span className="report-btn-label">Buka replay</span></button>}
                  </td>
                </tr>
                {expanded && (
                  <tr className="report-detail-row">
                    <td colSpan={hasVideo ? 3 : 5}>
                      <div className="report-detail">
                        {s.notRun
                          ? <p className="hint">Belum pernah dijalankan.</p>
                          : !s.hasSkema && <p className="hint">Skema belum tersedia — jalankan ulang pengujian dengan versi collect terbaru.</p>}
                        <div><h4>Langkah</h4>{s.langkah.length ? <ol>{s.langkah.map((x, i) => <li key={i}>{rich(x)}</li>)}</ol> : <p className="hint">—</p>}</div>
                        {!s.notRun && <div><h4>Ekspektasi</h4>{s.ekspektasi.length ? <ol>{s.ekspektasi.map((x, i) => <li key={i}>{rich(x)}</li>)}</ol> : <p className="hint">—</p>}</div>}
                        {s.bukti && <div className="report-bukti"><h4>Bukti</h4><p>{s.bukti}</p></div>}
                        {s.firstSeenAt && <p className="hint">Pertama tercatat {formatDateTimeWib(s.firstSeenAt)}. {FIRST_SEEN_NOTE}</p>}
                      </div>
                    </td>
                    {hasVideo && (
                      <td colSpan={2} className="report-preview">
                        <video src={`${run.video}#t=0.5`} controls muted preload="metadata" playsInline aria-label={`Pratinjau video ${s.name}`} onLoadedMetadata={markTall} />
                      </td>
                    )}
                  </tr>
                )}
              </React.Fragment>
            );
          })}
        </tbody>
      </table>
      {dialog}
    </section>
  );
}
