import React, { useEffect, useRef } from 'react';

export const stamp = (e) => Date.parse(e.waktu || e.timestamp || e.time);
export const sanitize = (v) => Array.isArray(v) ? v.map(sanitize) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, /password|authorization|token|cookie|secret/i.test(k) ? '[disembunyikan]' : sanitize(x)])) : v;
export const formatTime = (n) => { n = Math.max(0, Math.floor(Number.isFinite(n) ? n : 0)); return `${Math.floor(n / 60)}:${String(n % 60).padStart(2, '0')}`; };
export const clock = (e) => new Intl.DateTimeFormat('id-ID', { timeZone:'Asia/Jakarta', hour:'2-digit', minute:'2-digit', second:'2-digit', hour12:false }).format(new Date(stamp(e))).replaceAll('.', ':');
export const displayJson = (value) => value == null ? 'Tidak ada' : typeof value === 'string' ? value : JSON.stringify(sanitize(value), null, 2);

export function Dialog({ open, onClose, title, label, children }) {
  const ref = useRef(null);
  useEffect(() => { const d=ref.current; if(open && !d.open) d.showModal(); if(!open && d.open) d.close(); }, [open]);
  return <dialog ref={ref} onClose={onClose} onCancel={onClose} aria-label={title}><div className="dialog-head"><div><span className="eyebrow">{label}</span><h2>{title}</h2></div><button className="icon-button" onClick={onClose} aria-label="Tutup">×</button></div>{children}</dialog>;
}

export function EyeIcon() {
  return <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg>;
}

export function NoteIcon() {
  return <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>;
}
