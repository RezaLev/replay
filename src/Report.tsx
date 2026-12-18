import { useEffect, useRef, useState } from 'react';
import { Icon } from './icons.tsx';
import type { Project, RunSummary } from './types';

type Hasil = 'passed' | 'failed' | 'flaky' | 'skipped';
interface Row { id: string; runId: string; name: string; file: string; hasil: Hasil; langkah: string[]; ekspektasi: string[]; bukti: string | null; hasSkema: boolean }
interface ReportData { summary: { total: number; passed: number; failed: number; flaky: number; skipped: number; rate: number }; scenarios: Row[] }

const LABEL: Record<Hasil, string> = { passed: 'Berhasil', failed: 'Gagal', flaky: 'Tidak stabil', skipped: 'Dilewati' };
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
      <button type="button" className="button secondary export-btn" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(o => !o)}>
        <Icon name="download" size={16} /> Ekspor
      </button>
      <div className="record-dropdown export-menu" role="menu">
        {FORMATS.map(([fmt, label]) => (
          <a key={fmt} role="menuitem" href={`/api/replay/export?projectId=${projectId}&format=${fmt}`} download onClick={() => setOpen(false)}>{label}<small>.{fmt}</small></a>
        ))}
      </div>
    </div>
  );
}

export default function Report({ project, onOpen }: { project: Project; onOpen: (project: Project, run: RunSummary) => void }) {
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

  if (error) return <div className="library-state"><strong>Laporan belum dapat dimuat</strong><p>{error}</p></div>;
  if (!data) return <div className="library-state"><span className="spinner" /> Memuat skema…</div>;
  if (!data.scenarios.length) return <div className="library-state"><span className="empty-icon"><Icon name="folder" size={26} /></span><strong>Belum ada skenario</strong><p>Jalankan pengujian agar skema langkah tersusun di sini.</p></div>;

  const m = data.summary;
  const toggle = (id: string) => setOpenIds(s => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  return (
    <section className="report" aria-label="Skema pengujian">
      <div className="report-summary">
        <div><strong>{m.rate.toFixed(1)}%</strong><span>Tingkat keberhasilan</span></div>
        <div><strong>{m.total}</strong><span>Total pengecekan</span></div>
        <div><strong className="ok">{m.passed}</strong><span>Berhasil</span></div>
        <div><strong className={m.failed ? 'bad' : ''}>{m.failed}</strong><span>Gagal</span></div>
        <div><strong>{m.flaky}</strong><span>Tidak stabil</span></div>
        <div><strong>{m.skipped}</strong><span>Dilewati</span></div>
      </div>
      <div className="report-table" role="table">
        {data.scenarios.map(s => {
          const run = project.runs.find(r => r.id === s.runId);
          const expanded = openIds.has(s.id);
          return (
            <div className={`report-row${expanded ? ' open' : ''}`} key={s.id} role="row">
              <div className="report-top">
              <button type="button" className="report-head" aria-expanded={expanded} onClick={() => toggle(s.id)}>
                <span className="report-chevron"><Icon name="chevron" size={16} /></span>
                <span className="report-id">{s.id}</span>
                <span className="report-name"><strong>{s.name}</strong><small>{s.file}</small></span>
                <span className={`record-result report-result ${s.hasil === 'passed' ? '' : s.hasil === 'failed' ? 'failed' : 'neutral'}`}>{LABEL[s.hasil]}</span>
              </button>
              {run && <button type="button" className="button secondary report-replay" onClick={() => onOpen(project, run)}><Icon name="play" size={14} /> Buka replay</button>}
              </div>
              {expanded && (
                <div className="report-detail">
                  {!s.hasSkema && <p className="hint">Skema belum tersedia — jalankan ulang pengujian dengan versi collect terbaru.</p>}
                  <div><h4>Langkah</h4>{s.langkah.length ? <ol>{s.langkah.map((x, i) => <li key={i}>{rich(x)}</li>)}</ol> : <p className="hint">—</p>}</div>
                  <div><h4>Ekspektasi</h4>{s.ekspektasi.length ? <ol>{s.ekspektasi.map((x, i) => <li key={i}>{rich(x)}</li>)}</ol> : <p className="hint">—</p>}</div>
                  {s.bukti && <div className="report-bukti"><h4>Bukti</h4><p>{s.bukti}</p></div>}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
