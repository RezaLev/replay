import React from 'react';
import UiDialog from './UiDialog.tsx';
import { Icon } from './icons.tsx';
import type { ReplayEvent } from './types';

export const stamp = (e: ReplayEvent): number => Date.parse(String(e.waktu || e.timestamp || e.time || ''));
export const sanitize = (v: unknown): unknown =>
  Array.isArray(v)
    ? v.map(sanitize)
    : v && typeof v === 'object'
      ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, /password|authorization|token|cookie|secret/i.test(k) ? '[disembunyikan]' : sanitize(x)]))
      : v;
export const formatTime = (n: number): string => {
  const sec = Math.max(0, Math.floor(Number.isFinite(n) ? n : 0));
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
};
export const formatTimeMs = (n: number): string => {
  const ms = Math.max(0, Math.round((Number.isFinite(n) ? n : 0) * 1000));
  const m = Math.floor(ms / 60000), sec = Math.floor((ms % 60000) / 1000);
  return `${m}:${String(sec).padStart(2, '0')}.${String(ms % 1000).padStart(3, '0')}`;
};
export const clock = (e: ReplayEvent): string =>
  new Intl.DateTimeFormat('id-ID', { timeZone: 'Asia/Jakarta', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
    .format(new Date(stamp(e)))
    .replaceAll('.', ':');
/** Start date + time in WIB, e.g. "23 Des 2026 · 08:12:03 WIB". */
export const formatDateTimeWib = (value?: string | null): string => {
  if (!value || !Number.isFinite(Date.parse(value))) return 'Waktu tidak tersedia';
  const d = new Date(value);
  const day = new Intl.DateTimeFormat('id-ID', { timeZone: 'Asia/Jakarta', day: 'numeric', month: 'short', year: 'numeric' }).format(d);
  const time = new Intl.DateTimeFormat('id-ID', { timeZone: 'Asia/Jakarta', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
    .format(d)
    .replaceAll('.', ':');
  return `${day} · ${time} WIB`;
};
export function StatusBadge({ status }: { status: string }) {
  if (status === 'passed') return <span className="ui-badge ui-badge-ok">Lulus</span>;
  if (status === 'failed') return <span className="ui-badge ui-badge-bad">Gagal</span>;
  if (status === 'skipped') return <span className="ui-badge ui-badge-muted">Dilewati</span>;
  return <span className="ui-badge ui-badge-muted">Tidak diketahui</span>;
}
export const displayJson = (value: unknown): string =>
  value == null ? 'Tidak ada' : typeof value === 'string' ? value : JSON.stringify(sanitize(value), null, 2);

/** Splits a Playwright "Suite › test name" title: `name` is the last segment, `context` the preceding ones. */
export function splitTitle(title: string): { name: string; context: string[] } {
  const parts = (title || '').split('›').map((p) => p.trim()).filter(Boolean);
  if (parts.length < 2) return { name: (title || '').trim(), context: [] };
  return { name: parts[parts.length - 1], context: parts.slice(0, -1) };
}

export function playerHeading(title: string, projectName?: string): { title: string; subtitle: string } {
  const cleanTitle = (title || '').trim();
  const sep = cleanTitle.indexOf(' › ');
  const hasSpecPrefix = sep > 0 && sep + 3 < cleanTitle.length;
  const heading = hasSpecPrefix ? cleanTitle.slice(sep + 3).trim() : cleanTitle;
  const specFile = hasSpecPrefix ? cleanTitle.slice(0, sep).trim() : '';
  return {
    title: heading,
    subtitle: [projectName?.trim(), specFile].filter(Boolean).join(' · '),
  };
}

interface DialogProps {
  open: boolean;
  onClose: () => void;
  title: string;
  label: string;
  children: React.ReactNode;
}

export function Dialog({ open, onClose, title, label, children }: DialogProps) {
  return (
    <UiDialog open={open} onClose={onClose} aria-label={title}>
      <div className="dialog-head">
        <div><span className="eyebrow">{label}</span><h2>{title}</h2></div>
        <button className="icon-button" onClick={onClose} aria-label="Tutup"><Icon name="close" size={16} /></button>
      </div>
      {children}
    </UiDialog>
  );
}

