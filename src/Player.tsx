import React, { useEffect, useMemo, useRef, useState } from 'react';
import { stamp, sanitize, formatTime, clock, displayJson, Dialog, EyeIcon, NoteIcon } from './utils.tsx';
import type { ReplayEvent } from './types';

export interface PlayerProps {
  title: string;
  subtitle: string;
  status?: string;
  demo?: boolean;
  projectPill?: string;
  savedLabel?: string;
  crumb?: string;
  backLabel?: string;
  onBack?: (() => void) | null;
  topbar?: boolean;
  events?: ReplayEvent[];
  videoSrc?: string | null;
  videoStart?: string | null;
  approximate?: boolean;
  annotations?: Record<string, string>;
  onAnnotate?: ((index: number, note: string) => Promise<void>) | null;
  headingActions?: React.ReactNode;
}

export default function Player({
  title,
  subtitle,
  crumb = 'Rekaman',
  backLabel = 'Kembali ke perpustakaan',
  onBack = null,
  topbar = false,
  events: rawEvents = [],
  videoSrc = null,
  videoStart = null,
  approximate = false,
  annotations = {},
  onAnnotate = null,
  headingActions = null,
}: PlayerProps) {
  const [tab, setTab] = useState<'network' | 'console'>('network');
  const [query, setQuery] = useState('');
  const [errorsOnly, setErrorsOnly] = useState(false);
  const [now, setNow] = useState(0);
  const [duration, setDuration] = useState<number | null>(null);
  const [selected, setSelected] = useState<ReplayEvent | null>(null);
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const [openNote, setOpenNote] = useState<number | null>(null);
  const [noteDraft, setNoteDraft] = useState('');
  const [noteSaving, setNoteSaving] = useState(false);
  const [noteError, setNoteError] = useState('');
  const videoRef = useRef<HTMLVideoElement>(null);
  const stepRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const events = useMemo(() => (sanitize(rawEvents) as ReplayEvent[]).filter(e => e && Number.isFinite(stamp(e))).sort((a, b) => stamp(a) - stamp(b)), [rawEvents]);
  const steps = useMemo(() => events.filter(e => typeof e.langkah === 'string'), [events]);
  const network = useMemo(() => events.filter(e => e.metode && e.url), [events]);
  const consoleEntries = useMemo(() => events.filter(e => e.type === 'console' || e.jenis === 'console'), [events]);
  const parsedVideoStart = videoStart ? Date.parse(videoStart) : NaN;
  const origin = Number.isFinite(parsedVideoStart) ? parsedVideoStart : steps.length ? stamp(steps[0]) : events.length ? stamp(events[0]) : 0;
  const offset = (e: ReplayEvent) => Math.max(0, (stamp(e) - origin) / 1000);
  const noteMap = useMemo<Record<number, string>>(() => Object.fromEntries(Object.entries(annotations || {}).map(([k, v]) => [Number(k), v])), [annotations]);

  const seekStep = (i: number) => {
    const item = steps[i]; if (!item) return;
    const el = videoRef.current;
    if (el) { el.currentTime = Number.isFinite(el.duration) ? Math.min(offset(item), Math.max(0, el.duration - .1)) : offset(item); el.focus(); }
    history.replaceState(null, '', `#step=${i + 1}`);
  };

  const applyHash = () => {
    const m = /^#(t|step)=(.+)$/.exec(location.hash); if (!m) return;
    const v = decodeURIComponent(m[2]);
    if (m[1] === 't') {
      const sec = Number(v); const el = videoRef.current;
      if (Number.isFinite(sec) && el && el.readyState >= 1) el.currentTime = sec;
    } else {
      const idx = Number(v); if (Number.isInteger(idx) && idx >= 1 && idx <= steps.length) seekStep(idx - 1);
    }
  };

  const seek = (e: ReplayEvent) => {
    const el = videoRef.current; if (!el) return;
    el.currentTime = Number.isFinite(el.duration) ? Math.min(offset(e), Math.max(0, el.duration - .1)) : offset(e); el.focus();
    history.replaceState(null, '', `#t=${Math.round(el.currentTime)}`);
  };

  let activeStep = -1;
  steps.forEach((e, i) => { if (offset(e) <= now + .25) activeStep = i; });
  const isErrorEvent = (e: ReplayEvent) => e.metode ? (e.status ?? 0) >= 400 : e.level === 'error';
  const current = tab === 'network' ? network : consoleEntries;
  const errorCount = current.filter(isErrorEvent).length;
  const visible = current.filter(e => (!errorsOnly || isErrorEvent(e)) && JSON.stringify(e).toLowerCase().includes(query.toLowerCase()));

  async function saveNote(i: number) {
    if (!onAnnotate || noteSaving) return;
    setNoteSaving(true); setNoteError('');
    try { await onAnnotate(i, noteDraft); setOpenNote(null); }
    catch (e) { setNoteError(e instanceof Error ? e.message : 'Catatan gagal disimpan.'); }
    finally { setNoteSaving(false); }
  }

  useEffect(() => { applyHash(); }, [steps.length]);

  useEffect(() => {
    const el = stepRefs.current[activeStep];
    if (el && activeStep >= 0) el.scrollIntoView({ block: 'nearest' });
  }, [activeStep]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.metaKey || e.ctrlKey || e.altKey || selected) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.tagName === 'VIDEO' || t.isContentEditable)) return;
      const el = videoRef.current; if (!el || !el.duration) return;
      const clamp = (v: number) => Math.max(0, Math.min(v, el.duration - .1));
      if (e.key === ' ' || e.key === 'k' || e.key === 'K') { e.preventDefault(); el.paused ? el.play() : el.pause(); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); el.currentTime = clamp(el.currentTime - 5); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); el.currentTime = clamp(el.currentTime + 5); }
      else if (e.key === '[' || e.key === ']') {
        e.preventDefault();
        let idx = -1; steps.forEach((s, i) => { if (offset(s) <= el.currentTime + .25) idx = i; });
        const next = e.key === ']' ? idx + 1 : idx - 1;
        if (next >= 0 && next < steps.length) seekStep(next);
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [steps, selected]);

  return <>
    {topbar && <header className="top"><div className="brand"><span className="brandmark">▶</span><strong>Replay</strong><span className="divider" /><span className="muted">Ruang pengujian</span></div><div className="header-actions">{onBack && <button onClick={onBack} className="button secondary">← {backLabel}</button>}</div></header>}
    <main className="player-main"><div className="heading"><div><div className="crumb">{crumb}</div><h1>{title}</h1><p className="subtitle">{subtitle}</p></div>{headingActions && <div className="heading-actions">{headingActions}</div>}</div>
    <div className="workspace"><section className="recording"><div className="section-head"><div><h2>Rekaman</h2><p>Putar ulang dan periksa setiap langkah pengujian.</p></div></div><div className="video-wrap">{videoSrc ? <video ref={videoRef} controls preload="metadata" playsInline src={videoSrc} onLoadedMetadata={e => { setDuration(e.currentTarget.duration); applyHash(); }} onTimeUpdate={e => setNow(e.currentTarget.currentTime)} /> : <div className="video-empty">Video tidak tersedia untuk pengujian ini.</div>}</div><div className="under-video"><span><span className="dot" /> {videoSrc ? `Posisi ${formatTime(now)}` : 'Rekaman tidak tersedia'}</span><span>{!videoSrc ? 'Tidak ada video' : duration == null ? 'Memuat durasi…' : `Durasi ${formatTime(duration)}`}</span></div><div className="scenario-head"><div><h2>Timeline skenario</h2><p>{approximate ? 'Waktu pada video bersifat perkiraan.' : 'Pilih langkah untuk menuju bagian rekaman.'}</p></div><span className="small-pill">{steps.length} langkah</span></div><div className="steps">{steps.length ? steps.map((item, i) => { const note = noteMap[i]; const open = openNote === i; return <div className="step-item" key={`${stamp(item)}-${i}`}><button type="button" className={`step ${i === activeStep ? 'active' : ''} ${note && !open ? 'has-note' : ''}`} aria-current={i === activeStep ? 'step' : undefined} disabled={!videoSrc} ref={el => { stepRefs.current[i] = el; }} onClick={() => seekStep(i)}><span className="step-icon">{i === activeStep ? '▶' : i + 1}</span><span className="step-main"><span className="step-name">{item.langkah}</span>{note && !open && <span className="step-inline-note">{note}</span>}</span><span className="step-time">{formatTime(offset(item))} · {clock(item)}</span></button>{onAnnotate && <button type="button" className={`step-note-toggle ${note ? 'has-note' : ''}`} aria-label={note ? `Edit catatan langkah ${i + 1}` : `Tambah catatan langkah ${i + 1}`} aria-expanded={open} onClick={() => { setNoteError(''); setNoteDraft(note || ''); setOpenNote(open ? null : i); }}><NoteIcon /></button>}{open && onAnnotate && <div className="step-note-edit"><textarea rows={2} maxLength={2000} autoFocus value={noteDraft} placeholder="Catatan untuk langkah ini…" onChange={e => setNoteDraft(e.target.value)} onKeyDown={e => { if (e.key === 'Escape') setOpenNote(null); else if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); saveNote(i); } }} />{noteError && <p className="error">{noteError}</p>}<div className="note-actions"><button type="button" className="button secondary" disabled={noteSaving} onClick={() => setOpenNote(null)}>Batal</button><button type="button" className="button primary" disabled={noteSaving} onClick={() => saveNote(i)}>{noteSaving ? 'Menyimpan…' : 'Simpan'}</button></div></div>}</div>; }) : <div className="empty">Belum ada langkah dalam rekaman ini.</div>}</div></section>
    <aside className="inspector"><div className="inspector-head"><div className="inspector-title"><div><h2>Aktivitas</h2><p>Detail selama pengujian</p></div><span className="small-pill">{current.length} {tab === 'network' ? 'request' : 'log'}</span></div><div className="tabs" role="tablist">{([['network', 'Network', network.length], ['console', 'Console', consoleEntries.length]] as const).map(([key, label, count]) => <button key={key} role="tab" aria-selected={tab === key} className={`tab ${tab === key ? 'active' : ''}`} onClick={() => setTab(key)}>{label} <span>{count}</span></button>)}</div></div><div className="search-wrap inspector-filter-row"><input type="search" placeholder={tab === 'network' ? 'Cari request atau status…' : 'Cari pesan console…'} aria-label="Cari aktivitas" value={query} onChange={e => setQuery(e.target.value)} /><button type="button" className={`error-filter-btn${errorsOnly ? ' active' : ''}`} aria-pressed={errorsOnly} onClick={() => setErrorsOnly(v => !v)}>Error{errorCount > 0 ? ` (${errorCount})` : ''}</button></div><div className="logs" aria-live="polite">{visible.length ? visible.map((item, i) => { let path = item.url || item.message || item.pesan || 'Pesan console'; try { const u = new URL(path); path = u.pathname + u.search; } catch { } return <div className="log" key={`${stamp(item)}-${i}`}><button className="log-seek" disabled={!videoSrc} onClick={() => seek(item)} aria-label={`Arahkan video ke ${clock(item)} WIB: ${path}`}><span className={`method ${item.metode || ''}`}>{item.metode || item.level || 'LOG'}</span><span className="log-main"><span className="path">{path}</span><span className="log-time">{clock(item)} WIB · {formatTime(offset(item))}</span></span>{tab === 'network' && <span className={`status ${(item.status ?? 0) >= 400 ? 'bad' : ''}`}>{item.status || '—'}</span>}</button><button className="log-view" aria-label={`Lihat detail ${item.metode || 'console'}: ${path}`} title="Lihat detail" onClick={() => { setCopiedField(null); setSelected(item); }}><EyeIcon /></button></div>; }) : <div className="empty">{query || errorsOnly ? 'Tidak ada aktivitas yang cocok.' : tab === 'console' ? 'Log console tidak direkam pada sesi ini.' : 'Tidak ada data network yang terekam pada sesi ini.'}</div>}</div><div className="aside-foot">Klik baris untuk menuju waktu terkait, atau ikon mata untuk detail. Shortcut: Spasi putar/jeda · ← → geser 5 dtk · [ ] langkah sebelumnya/berikutnya.</div></aside></div></main>
    <Dialog open={!!selected} onClose={() => setSelected(null)} label={selected?.metode ? 'Detail network' : 'Detail console'} title={selected ? (selected.metode ? `${selected.metode} ${selected.status || ''}` : (selected.level || 'Console')) : 'Aktivitas'}>{selected && <div className="dialog-body"><div className="detail-line"><strong>{selected.metode}</strong><span>{selected.url}</span><span className={`status ${(selected.status ?? 0) >= 400 ? 'bad' : ''}`}>{selected.status || '—'}</span></div>{(selected.metode ? [['Waktu', `${clock(selected)} WIB`], ['Request payload', selected.payload], ['Response body', selected.response]] : [['Waktu', `${clock(selected)} WIB`], ['Pesan', selected.message || selected.pesan || selected]]).map(([label, value]) => { const key = String(label); const text = displayJson(value); return <React.Fragment key={key}><div className="detail-label-row"><span className="detail-label">{key}</span>{key !== 'Waktu' && value != null && <button type="button" className="detail-copy" onClick={async () => { try { await navigator.clipboard.writeText(text); setCopiedField(key); } catch { setCopiedField(null); } }}>{copiedField === key ? 'Tersalin' : 'Salin'}</button>}</div><pre>{text}</pre></React.Fragment>; })}</div>}</Dialog>
  </>;
}
