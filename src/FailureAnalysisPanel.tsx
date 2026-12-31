import { useId, useState } from 'react';
import './styles/failure-analysis.css';
import { Icon } from './icons.tsx';
import { formatDateTimeWib } from './utils.tsx';
import type { FailureAnalysis } from '../shared/failureAnalysis.ts';
import type { ReplayEvent } from './types';

/** One piece of evidence, already matched to the event the player shows (item null: not in the player). */
export interface EvidenceRow {
  note: string;
  item: ReplayEvent | null;
  tag: string;
  label: string;
  time: string;
  bad?: boolean;
}

interface Props {
  analysis: FailureAnalysis;
  evidence: EvidenceRow[];
  defaultOpen: boolean;
  onJump: (item: ReplayEvent) => void;
  onDelete: (() => Promise<void>) | null;
}

/** Suspected cause written by the user's AI agent. All of it is untrusted text: rendered as text only. */
export default function FailureAnalysisPanel({ analysis, evidence, defaultOpen, onJump, onDelete }: Props) {
  const [choice, setChoice] = useState<boolean | null>(null); // until the user clicks, follow defaultOpen (the playlist loads later)
  const open = choice ?? defaultOpen;
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const bodyId = useId();

  async function remove() {
    if (!onDelete || busy) return;
    setBusy(true); setError('');
    try { await onDelete(); }
    catch (e) { setError(e instanceof Error ? e.message : 'Analisis gagal dihapus.'); setBusy(false); }
  }

  return <section className="fa" aria-label="Dugaan penyebab dari AI">
    <button type="button" className="fa-head" aria-expanded={open} aria-controls={bodyId} onClick={() => setChoice(!open)}>
      <Icon name="sparkles" size={16} />
      <span className="fa-title"><strong>Dugaan AI, bisa keliru</strong>{!open && <span className="fa-peek">{analysis.cause}</span>}</span>
      <span className="fa-chevron"><Icon name="chevron" size={14} /></span>
    </button>
    <div id={bodyId} className="fa-body" hidden={!open}>
      <p className="fa-text">{analysis.cause}</p>
      {evidence.length > 0 && <>
        <h3>Bukti</h3>
        <ul className="fa-evidence">{evidence.map((row, i) => {
          const { item } = row;
          const note = <span className="fa-note">{row.note}</span>;
          return <li key={i}>{item
            ? <button type="button" onClick={() => onJump(item)} title="Tampilkan di pemutar">
              <span className="fa-ref"><span className={`fa-tag${row.bad ? ' bad' : ''}`}>{row.tag}</span><span className="fa-label">{row.label}</span><span className="fa-time">{row.time}</span></span>
              {note}
            </button>
            : <div>{note}</div>}</li>;
        })}</ul>
      </>}
      {analysis.suggestion && <><h3>Saran</h3><p className="fa-text">{analysis.suggestion}</p></>}
      <div className="fa-foot">
        <span>Ditulis {analysis.agent || 'AI agent'}{Number.isFinite(Date.parse(analysis.at)) && <> · {formatDateTimeWib(analysis.at)}</>}</span>
        {onDelete && !asking && <button type="button" className="ui-btn ui-btn-ghost ui-btn-danger" onClick={() => setAsking(true)}>Hapus analisis</button>}
      </div>
      {asking && <div className="fa-confirm" role="group" aria-label="Hapus analisis ini?">
        <span>Hapus analisis ini?</span>
        <button type="button" className="ui-btn" autoFocus disabled={busy} onClick={() => { setAsking(false); setError(''); }}>Batal</button>
        <button type="button" className="ui-btn ui-btn-primary ui-btn-danger" disabled={busy} onClick={remove}>{busy ? 'Menghapus…' : 'Hapus'}</button>
      </div>}
      {error && <p className="fa-error" role="alert">{error}</p>}
    </div>
  </section>;
}

/** Failed recording without an analysis: hands the job to the user's own agent. */
export function AnalysisPrompt({ onCopy }: { onCopy: () => void }) {
  return <section className="fa fa-prompt" aria-label="Analisis kegagalan">
    <span>Minta AI agent Anda mencari penyebabnya.</span>
    <button type="button" className="ui-btn" onClick={onCopy} title="Tempel di AI agent yang tersambung ke MCP Replay"><Icon name="copy" size={15} />Salin prompt analisis</button>
  </section>;
}
