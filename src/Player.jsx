import React, { useEffect, useMemo, useRef, useState } from 'react';
import { stamp, sanitize, formatTime, clock, displayJson, Dialog, EyeIcon } from './utils.jsx';

export default function Player({ title, subtitle, status = 'unknown', demo = false, projectPill = '', savedLabel = 'Rekaman', crumb = 'Rekaman', backLabel = 'Kembali ke perpustakaan', onBack = null, events: rawEvents = [], videoSrc = null, videoStart = null, approximate = false, annotations = {}, onAnnotate = null }) {
  const [tab, setTab] = useState('network');
  const [query, setQuery] = useState('');
  const [now, setNow] = useState(0);
  const [duration, setDuration] = useState(null);
  const [selected, setSelected] = useState(null);
  const [notesOpen, setNotesOpen] = useState(false);
  const videoRef = useRef(null);
  const stepRefs = useRef([]);

  const events = useMemo(() => sanitize(rawEvents).filter(e => e && Number.isFinite(stamp(e))).sort((a, b) => stamp(a) - stamp(b)), [rawEvents]);
  const steps = useMemo(() => events.filter(e => typeof e.langkah === 'string'), [events]);
  const network = useMemo(() => events.filter(e => e.metode && e.url), [events]);
  const consoleEntries = useMemo(() => events.filter(e => e.type === 'console' || e.jenis === 'console'), [events]);
  const origin = Number.isFinite(Date.parse(videoStart)) ? Date.parse(videoStart) : steps.length ? stamp(steps[0]) : events.length ? stamp(events[0]) : 0;
  const offset = (e) => Math.max(0, (stamp(e) - origin) / 1000);
  const noteMap = useMemo(() => Object.fromEntries(Object.entries(annotations || {}).map(([k, v]) => [Number(k), v])), [annotations]);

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
  const seekStep = (i) => {
    const item = steps[i]; if (!item) return;
    const el = videoRef.current;
    if (el) { el.currentTime = Number.isFinite(el.duration) ? Math.min(offset(item), Math.max(0, el.duration - .1)) : offset(item); el.focus(); }
    history.replaceState(null, '', `#step=${i + 1}`);
  };
  const seek = (e) => {
    const el = videoRef.current; if (!el) return;
    el.currentTime = Number.isFinite(el.duration) ? Math.min(offset(e), Math.max(0, el.duration - .1)) : offset(e); el.focus();
    history.replaceState(null, '', `#t=${Math.round(el.currentTime)}`);
  };
  let activeStep = -1; steps.forEach((e, i) => { if (offset(e) <= now + .25) activeStep = i });
  const current = tab === 'network' ? network : consoleEntries;
  const visible = current.filter(e => JSON.stringify(e).toLowerCase().includes(query.toLowerCase()));
  const statusText = demo || status === 'passed' ? 'Lulus' : status === 'failed' ? 'Gagal' : status === 'skipped' ? 'Dilewati' : 'Rekaman';
  const noteCount = Object.keys(noteMap).length;

  useEffect(() => { applyHash(); }, [steps.length]);

  useEffect(() => {
    const el = stepRefs.current[activeStep];
    if (el && activeStep >= 0) el.scrollIntoView({ block: 'nearest' });
  }, [activeStep]);

  useEffect(() => {
    function onKey(e) {
      if (e.metaKey || e.ctrlKey || e.altKey || notesOpen || selected) return;
      const t = e.target;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.tagName === 'VIDEO' || t.isContentEditable)) return;
      const el = videoRef.current; if (!el || !el.duration) return;
      const clamp = (v) => Math.max(0, Math.min(v, el.duration - .1));
      if (e.key === ' ' || e.key === 'k' || e.key === 'K') { e.preventDefault(); el.paused ? el.play() : el.pause(); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); el.currentTime = clamp(el.currentTime - 5); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); el.currentTime = clamp(el.currentTime + 5); }
      else if (e.key === '[' || e.key === ']') {
        e.preventDefault();
        let idx = -1; steps.forEach((s, i) => { if (offset(s) <= el.currentTime + .25) idx = i });
        const next = e.key === ']' ? idx + 1 : idx - 1;
        if (next >= 0 && next < steps.length) seekStep(next);
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [steps, notesOpen, selected]);

  return <>
    <header className="top"><div className="brand"><span className="brandmark">▶</span><strong>Replay</strong><span className="divider"/><span className="muted">Ruang pengujian</span></div><div className="header-actions">{steps.length > 0 && <button onClick={() => setNotesOpen(true)} className="button secondary">Catatan{noteCount ? ` (${noteCount})` : ''}</button>}{onBack && <button onClick={onBack} className="button secondary">← {backLabel}</button>}</div></header>
    <main><div className="heading"><div><div className="crumb">Pengujian <span>/</span> {crumb}</div><h1>{title} <span className={`badge ${status === 'failed' ? 'badge-failed' : status === 'skipped' || (!demo && status !== 'passed' && status !== 'failed') ? 'badge-neutral' : ''}`}>{(demo || status === 'passed') && <i />}{statusText}</span></h1><p className="subtitle">{subtitle}</p></div><span className="saved"><span>●</span> {savedLabel}</span></div>
    <div className="workspace"><section className="recording"><div className="section-head"><div><h2>Rekaman</h2><p>Putar ulang dan periksa setiap langkah pengujian.</p></div><span className="small-pill">{projectPill}</span></div><div className="video-wrap">{videoSrc ? <video ref={videoRef} controls preload="metadata" playsInline src={videoSrc} onLoadedMetadata={e => { setDuration(e.currentTarget.duration); applyHash(); }} onTimeUpdate={e => setNow(e.currentTarget.currentTime)} /> : <div className="video-empty">Video tidak tersedia untuk pengujian ini.</div>}</div><div className="under-video"><span><span className="dot"/> {videoSrc ? `Posisi ${formatTime(now)}` : 'Rekaman tidak tersedia'}</span><span>{!videoSrc ? 'Tidak ada video' : duration == null ? 'Memuat durasi…' : `Durasi ${formatTime(duration)}`}</span></div><div className="scenario-head"><div><h2>Timeline skenario</h2><p>{approximate ? 'Waktu pada video bersifat perkiraan.' : 'Pilih langkah untuk menuju bagian rekaman.'}</p></div><span className="small-pill">{steps.length} langkah</span></div><div className="steps">{steps.length ? steps.map((item, i) => { const note = noteMap[i]; return <button type="button" className={`step ${i === activeStep ? 'active' : ''} ${note ? 'has-note' : ''}`} aria-current={i === activeStep ? 'step' : undefined} disabled={!videoSrc} key={`${stamp(item)}-${i}`} ref={el => { stepRefs.current[i] = el }} onClick={() => seekStep(i)} title={note ? `Catatan: ${note}` : undefined}><span className="step-icon">{i === activeStep ? '▶' : i + 1}</span><span className="step-name">{item.langkah}{note && <em className="step-note">· catatan</em>}</span><span className="step-time">{formatTime(offset(item))} · {clock(item)}</span></button> }) : <div className="empty">Belum ada langkah dalam rekaman ini.</div>}</div></section>
    <aside className="inspector"><div className="inspector-head"><div className="inspector-title"><div><h2>Aktivitas</h2><p>Detail selama pengujian</p></div><span className="small-pill">{current.length} {tab === 'network' ? 'request' : 'log'}</span></div><div className="tabs" role="tablist">{[['network', 'Network', network.length], ['console', 'Console', consoleEntries.length]].map(([key, label, count]) => <button key={key} role="tab" aria-selected={tab === key} className={`tab ${tab === key ? 'active' : ''}`} onClick={() => setTab(key)}>{label} <span>{count}</span></button>)}</div></div><div className="search-wrap"><input type="search" placeholder={tab === 'network' ? 'Cari request atau status…' : 'Cari pesan console…'} aria-label="Cari aktivitas" value={query} onChange={e => setQuery(e.target.value)} /></div><div className="logs" aria-live="polite">{visible.length ? visible.map((item, i) => { let path = item.url || item.message || item.pesan || 'Pesan console'; try { const u = new URL(path); path = u.pathname + u.search } catch { } return <div className="log" key={`${stamp(item)}-${i}`}><button className="log-seek" disabled={!videoSrc} onClick={() => seek(item)} aria-label={`Arahkan video ke ${clock(item)} WIB: ${path}`}><span className={`method ${item.metode || ''}`}>{item.metode || item.level || 'LOG'}</span><span className="log-main"><span className="path">{path}</span><span className="log-time">{clock(item)} WIB · {formatTime(offset(item))}</span></span>{tab === 'network' && <span className={`status ${item.status >= 400 ? 'bad' : ''}`}>{item.status || '—'}</span>}</button><button className="log-view" aria-label={`Lihat detail ${item.metode || 'console'}: ${path}`} title="Lihat detail" onClick={() => setSelected(item)}><EyeIcon /></button></div> }) : <div className="empty">{query ? 'Tidak ada aktivitas yang cocok.' : tab === 'console' ? 'Log console tidak direkam pada sesi ini.' : 'Tidak ada data network yang terekam pada sesi ini.'}</div>}</div><div className="aside-foot">Klik baris untuk menuju waktu terkait, atau ikon mata untuk detail. Shortcut: Spasi putar/jeda · ← → geser 5 dtk · [ ] langkah sebelumnya/berikutnya.</div></aside></div></main>
    <Dialog open={!!selected} onClose={() => setSelected(null)} label={selected?.metode ? "Detail network" : "Detail console"} title={selected ? (selected.metode ? `${selected.metode} ${selected.status || ''}` : (selected.level || 'Console')) : 'Aktivitas'}>{selected && <div className="dialog-body"><div className="detail-line"><strong>{selected.metode}</strong><span>{selected.url}</span><span className={`status ${selected.status >= 400 ? 'bad' : ''}`}>{selected.status || '—'}</span></div>{(selected.metode ? [['Waktu', `${clock(selected)} WIB`], ['Request payload', selected.payload], ['Response body', selected.response]] : [['Waktu', `${clock(selected)} WIB`], ['Pesan', selected.message || selected.pesan || selected]]).map(([label, value]) => <React.Fragment key={label}><div className="detail-label">{label}</div><pre>{displayJson(value)}</pre></React.Fragment>)}</div>}</Dialog>
    <NotesDialog open={notesOpen} onClose={() => setNotesOpen(false)} steps={steps} notes={noteMap} editable={!!onAnnotate} onSave={onAnnotate} onSeek={seekStep} />
  </>;
}

function NotesDialog({ open, onClose, steps, notes, editable, onSave, onSeek }) {
  const [drafts, setDrafts] = useState({});
  const [saving, setSaving] = useState(-1);
  useEffect(() => { if (open) setDrafts(Object.fromEntries(Object.entries(notes).map(([k, v]) => [k, v]))); }, [open, notes]);
  async function save(i) {
    if (!editable || saving >= 0) return;
    setSaving(i);
    try { await onSave(i, drafts[i] ?? ''); } finally { setSaving(-1); }
  }
  return <Dialog open={open} onClose={onClose} label="Catatan pengujian" title="Catatan per langkah">
    <div className="dialog-body notes-body">
      <p className="hint">{editable ? 'Catatan disimpan pada rekaman dan ikut terbuka pada tautan publik.' : 'Catatan pada rekaman ini.'}</p>
      {steps.map((step, i) => <div className="note-row" key={i}>
        <div className="note-head"><button type="button" className="note-seek" onClick={() => { onSeek(i); onClose(); }}>{i + 1}. {step.langkah}</button>{notes[i] && <span className="note-badge">tersimpan</span>}</div>
        {editable
          ? <><textarea rows="2" maxLength={2000} value={drafts[i] ?? ''} placeholder="Tambahkan catatan untuk langkah ini…" onChange={e => setDrafts(d => ({ ...d, [i]: e.target.value }))} /><button type="button" className="button secondary" disabled={saving >= 0} onClick={() => save(i)}>{saving === i ? 'Menyimpan…' : 'Simpan'}</button></>
          : <p className="note-text">{notes[i] || <em className="muted">Tanpa catatan</em>}</p>}
      </div>)}
    </div>
  </Dialog>;
}
