import React, { useEffect, useRef, useState } from 'react';
import { Icon } from './icons.tsx';
import type { Project, RunSummary } from './types';

type Hasil = 'passed' | 'failed' | 'flaky' | 'skipped';
interface Row { id: string; runId: string; name: string; file: string; hasil: Hasil; langkah: string[]; ekspektasi: string[]; bukti: string | null; hasSkema: boolean }
interface ReportData { summary: { total: number; passed: number; failed: number; flaky: number; skipped: number; rate: number }; scenarios: Row[] }

const LABEL: Record<Hasil, string> = { passed: 'Berhasil', failed: 'Gagal', flaky: 'Tidak stabil', skipped: 'Dilewati' };
const BADGE: Record<Hasil, string> = { passed: 'ok', failed: 'bad', flaky: 'warn', skipped: 'muted' };
const FORMATS = [['pdf', 'PDF'], ['xlsx', 'Excel'], ['csv', 'CSV'], ['md', 'Markdown']] as const;

// "**x**" -> <strong>x</strong>
const rich = (text: string) => text.split(/(\*\*[^*]+\*\*)/g).map((part, i) => (part.startsWith('**') ? <strong key={i}>{part.slice(2, -2)}</strong> : part));

export function ExportMenu({ projectId }: { projectId: string }) {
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
            <a key={fmt} role="menuitem" href={`/api/replay/export?projectId=${projectId}&format=${fmt}`} download onClick={() => setOpen(false)}>{label}<small>.{fmt}</small></a>
          ))}
        </div>
      )}
    </div>
  );
}

export default function Report({ project, onOpen, onLog }: { project: Project; onOpen: (project: Project, run: RunSummary) => void; onLog?: (run: RunSummary) => void }) {
  const [data, setData] = useState<ReportData | null>(null);
  const [error, setError] = useState('');
  const [openIds, setOpenIds] = useState<Set<string>>(new Set());

  useEffect(() => {
    let live = true;
    setData(null); setError(''); setOpenIds(new Set());
    fetch(`/api/replay/report?projectId=${project.id}`)
      .then(async r => { const d = await r.json(); if (!r.ok) throw Error(d.error || 'Laporan belum dapat dimuat.'); return d as ReportData; })
      .then(d => live && setData(d))
      .catch(e => live && setError(e instanceof Error ? e.message : 'Laporan belum dapat dimuat.'));
    return () => { live = false; };
  }, [project.id, project.runs]);

  if (error) return <div className="ui-empty lib-state"><strong>Laporan belum dapat dimuat</strong><p>{error}</p></div>;
  if (!data) return <div className="lib-skeleton" aria-busy="true" aria-label="Memuat skema">{Array.from({ length: 5 }, (_, i) => <span key={i} className="ui-skeleton" />)}</div>;
  if (!data.scenarios.length) return <div className="ui-empty lib-state"><span className="lib-empty-icon"><Icon name="folder" size={22} /></span><strong>Belum ada skenario</strong><p>Jalankan pengujian agar skema langkah tersusun di sini.</p></div>;

  const m = data.summary;
  const toggle = (id: string) => setOpenIds(s => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  return (
    <section className="report" aria-label="Skema pengujian">
      <div className="lib-stats report-summary">
        <div><span>Tingkat keberhasilan</span><strong>{m.rate.toFixed(1)}%</strong></div>
        <div><span>Total pengecekan</span><strong>{m.total}</strong></div>
        <div><span>Berhasil</span><strong className="ok">{m.passed}</strong></div>
        <div><span>Gagal</span><strong className={m.failed ? 'bad' : ''}>{m.failed}</strong></div>
        <div><span>Tidak stabil</span><strong>{m.flaky}</strong></div>
        <div><span>Dilewati</span><strong>{m.skipped}</strong></div>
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
          {data.scenarios.map(s => {
            const run = project.runs.find(r => r.id === s.runId);
            const expanded = openIds.has(s.id);
            return (
              <React.Fragment key={s.id}>
                <tr className={`report-row${expanded ? ' open' : ''}`}>
                  <td className="report-col-chev">
                    <button type="button" className="ui-btn ui-btn-ghost ui-btn-icon report-toggle" aria-expanded={expanded} aria-label={`${expanded ? 'Tutup' : 'Buka'} detail ${s.name}`} onClick={() => toggle(s.id)}>
                      <Icon name="chevron" size={16} />
                    </button>
                  </td>
                  <td className="ui-mono report-id">{s.id}</td>
                  <td>
                    <button type="button" className="report-name" aria-expanded={expanded} onClick={() => toggle(s.id)}>
                      <span className="lib-title">{s.name}</span>
                      <span className="lib-sub">{s.file}</span>
                    </button>
                  </td>
                  <td><span className={`ui-badge ui-badge-${BADGE[s.hasil]}`}>{LABEL[s.hasil]}</span></td>
                  <td className="lib-col-actions">
                    {run && onLog && <button type="button" className="ui-btn report-replay report-log" aria-label={`Log pengujian ${s.name}`} title="Riwayat pengujian skenario ini" onClick={e => { e.stopPropagation(); onLog(run); }}><Icon name="history" size={14} /> <span className="report-btn-label">Log</span></button>}
                    {run && <button type="button" className="ui-btn report-replay" onClick={() => onOpen(project, run)}><Icon name="play" size={14} /> <span className="report-btn-label">Buka replay</span></button>}
                  </td>
                </tr>
                {expanded && (
                  <tr className="report-detail-row">
                    <td colSpan={5}>
                      <div className="report-detail">
                        {!s.hasSkema && <p className="hint">Skema belum tersedia — jalankan ulang pengujian dengan versi collect terbaru.</p>}
                        <div><h4>Langkah</h4>{s.langkah.length ? <ol>{s.langkah.map((x, i) => <li key={i}>{rich(x)}</li>)}</ol> : <p className="hint">—</p>}</div>
                        <div><h4>Ekspektasi</h4>{s.ekspektasi.length ? <ol>{s.ekspektasi.map((x, i) => <li key={i}>{rich(x)}</li>)}</ol> : <p className="hint">—</p>}</div>
                        {s.bukti && <div className="report-bukti"><h4>Bukti</h4><p>{s.bukti}</p></div>}
                      </div>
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
