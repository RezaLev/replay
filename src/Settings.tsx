import React, { useEffect, useState } from 'react';
import './styles/admin.css';
import { Icon } from './icons.tsx';
import PasswordInput from './PasswordInput.tsx';
import TimeboxSettings from './TimeboxSettings.tsx';
import { PageTitle } from './TopBar.tsx';
import type { AuthUser } from './types';

type ApiScope = 'read' | 'write' | 'share';

interface ApiKeyItem {
  id: string;
  name: string;
  prefix: string;
  scopes: ApiScope[];
  lastUsedAt?: string | null;
  revokedAt?: string | null;
}

interface StorageInfo {
  totalBytes: number;
  activeBytes: number;
  trashBytes: number;
  recordingCount: number;
  trashCount: number;
  limitBytes: number;
  projects: { id: string; name: string; bytes: number; count: number }[];
}

const formatBytes = (bytes: number): string => {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const val = bytes / 1024 ** i;
  return `${val >= 10 || i === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[i]}`;
};

const SCOPE_LABEL: Record<ApiScope, string> = { read: 'Baca', write: 'Kelola', share: 'Bagikan' };

function EmptyKeys({ text }: { text: string }) {
  return (
    <div className="set-empty">
      <span className="set-empty-icon" aria-hidden="true"><Icon name="key" size={17} /></span>
      <span><strong>{text}</strong><small>Buat satu untuk menghubungkan AI agent atau pipeline CI.</small></span>
    </div>
  );
}

interface SettingsProps {
  user: AuthUser | null;
  onNotify?: (text: string, tone?: 'ok' | 'error') => void;
  /** Shows the "Mulai di sini" panel again after it was closed. */
  onShowGettingStarted?: () => void;
}

export default function Settings({ user, onNotify, onShowGettingStarted }: SettingsProps) {
  const [keys, setKeys] = useState<ApiKeyItem[] | null>(null);
  const [name, setName] = useState('');
  const [scopes, setScopes] = useState<ApiScope[]>(['read', 'write']);
  const [created, setCreated] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const [confirmRevokeId, setConfirmRevokeId] = useState<string | null>(null);
  const [showRevoked, setShowRevoked] = useState(false);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [pwPending, setPwPending] = useState(false);
  const [pwError, setPwError] = useState('');
  const [storage, setStorage] = useState<StorageInfo | null>(null);

  async function refresh() {
    const [kr, sr] = await Promise.all([fetch('/api/auth/keys'), fetch('/api/replay/storage')]);
    if (kr.ok) setKeys(await kr.json());
    if (sr.ok) setStorage(await sr.json());
  }
  useEffect(() => { refresh(); }, []);

  async function create(e: React.FormEvent) {
    e.preventDefault();
    setPending(true); setError(''); setCreated(null); setCopied(false);
    try {
      const r = await fetch('/api/auth/keys', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, scopes }) });
      const d = await r.json();
      if (!r.ok) throw Error(d.error || 'Gagal membuat key.');
      setCreated(d.key); setName('');
      onNotify?.('API key dibuat.');
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal membuat key.');
    } finally {
      setPending(false);
    }
  }

  async function revoke(id: string) {
    setConfirmRevokeId(null);
    const r = await fetch(`/api/auth/keys?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
    if (r.ok) onNotify?.('API key dicabut.');
    else onNotify?.('Gagal mencabut API key.', 'error');
    await refresh();
  }

  async function updatePassword(e: React.FormEvent) {
    e.preventDefault();
    setPwError('');
    if (newPassword !== confirmPassword) {
      setPwError('Konfirmasi kata sandi baru tidak cocok.');
      return;
    }
    setPwPending(true);
    try {
      const r = await fetch('/api/auth/password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      const d = await r.json();
      if (!r.ok) throw Error(d.error || 'Gagal mengubah kata sandi.');
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      onNotify?.('Kata sandi diperbarui.');
    } catch (err) {
      setPwError(err instanceof Error ? err.message : 'Gagal mengubah kata sandi.');
    } finally {
      setPwPending(false);
    }
  }

  const initial = (user?.email || 'R').slice(0, 1).toUpperCase();
  const activeKeys = keys ? keys.filter(k => !k.revokedAt) : [];
  const revokedKeys = keys ? keys.filter(k => k.revokedAt) : [];

  function renderKeyRow(k: ApiKeyItem) {
    return (
      <tr className={k.revokedAt ? 'adm-revoked' : ''} key={k.id}>
        <td><strong>{k.name}</strong></td>
        <td><code className="adm-code">{k.prefix}…</code></td>
        <td>{k.scopes.map(s => SCOPE_LABEL[s]).join(' · ')}</td>
        <td className="adm-dim">{k.lastUsedAt ? new Date(k.lastUsedAt).toLocaleDateString('id-ID') : 'Belum dipakai'}</td>
        <td className="adm-actions">
          {k.revokedAt
            ? <span className="ui-badge ui-badge-bad">Dicabut</span>
            : confirmRevokeId === k.id
              ? <div className="adm-confirm"><button type="button" className="ui-btn" onClick={() => setConfirmRevokeId(null)}>Batal</button><button type="button" className="ui-btn ui-btn-danger ui-btn-primary" onClick={() => revoke(k.id)}>Ya, cabut</button></div>
              : <button type="button" className="ui-btn ui-btn-ghost ui-btn-danger" onClick={() => setConfirmRevokeId(k.id)}>Cabut</button>}
        </td>
      </tr>
    );
  }

  const keyTable = (rows: ApiKeyItem[]) => (
    <table className="ui-table adm-table">
      <thead><tr><th>Nama</th><th>Prefix</th><th>Scope</th><th>Terakhir dipakai</th><th aria-label="Aksi" /></tr></thead>
      <tbody>{rows.map(renderKeyRow)}</tbody>
    </table>
  );

  return <main className="adm-page set-page">
    <PageTitle title="Pengaturan" subtitle="Profil, kata sandi, API key, dan penyimpanan Anda." />
    <div className="set-sections">
      <section className="set-section">
        <div className="set-info">
          <h2 className="adm-h2">Profil</h2>
          <p className="adm-sub">Informasi akun dan sesi login Anda.</p>
        </div>
        <div className="set-content">
        <div className="adm-profile">
          <span className="ui-avatar ui-avatar-lg" aria-hidden="true">{initial}</span>
          <div className="adm-profile-meta">
            <strong>{user?.email || 'Replay lokal'}</strong>
            <small>Sesi aktif 30 hari</small>
          </div>
          <span className={`ui-badge ui-badge-nodot ${user?.role === 'admin' ? 'ui-badge-accent' : 'ui-badge-muted'}`}>{user?.role === 'admin' ? 'Administrator' : 'Pengguna'}</span>
          <span className="ui-badge ui-badge-ok">Aktif</span>
        </div>
        </div>
      </section>

      <section className="set-section">
        <div className="set-info">
          <h2 className="adm-h2">Ubah kata sandi</h2>
          <p className="adm-sub">Perbarui kata sandi akun Anda. Sesi di perangkat lain akan otomatis keluar.</p>
        </div>
        <div className="set-content">
        <form className="adm-form" onSubmit={updatePassword}>
          <label className="adm-field"><span>Kata sandi saat ini</span>
            <PasswordInput className="ui-input" required autoComplete="current-password" value={currentPassword} onChange={e => setCurrentPassword(e.target.value)} />
          </label>
          <div className="adm-grid-2">
            <label className="adm-field"><span>Kata sandi baru</span>
              <PasswordInput className="ui-input" required minLength={8} maxLength={200} autoComplete="new-password" placeholder="Minimal 8 karakter" value={newPassword} onChange={e => setNewPassword(e.target.value)} />
            </label>
            <label className="adm-field"><span>Ulangi kata sandi baru</span>
              <PasswordInput className="ui-input" required minLength={8} maxLength={200} autoComplete="new-password" value={confirmPassword} onChange={e => setConfirmPassword(e.target.value)} />
            </label>
          </div>
          {pwError && <p className="ui-callout ui-callout-bad" role="alert">{pwError}</p>}
          <div><button className="ui-btn ui-btn-primary" disabled={pwPending}>{pwPending ? 'Menyimpan…' : 'Simpan kata sandi'}</button></div>
        </form>
        </div>
      </section>

      <section className="set-section">
        <div className="set-info">
          <h2 className="adm-h2" id="settings-api-keys">API keys</h2>
          <p className="adm-sub">Digunakan agent atau skrip untuk mengakses Replay tanpa login. Key hanya ditampilkan sekali saat dibuat.</p>
        </div>
        <div className="set-content">
        <form className="adm-form set-keyform" onSubmit={create}>
          <div className="adm-inline-row">
            <input className="ui-input" value={name} maxLength={80} required placeholder="Nama key (mis. laptop kantor, CI agent)" aria-label="Nama key" onChange={e => setName(e.target.value)} />
            <button className="ui-btn ui-btn-primary" disabled={pending || !scopes.length}>{pending ? 'Membuat…' : 'Buat key'}</button>
          </div>
          <div className="adm-scopes" role="group" aria-label="Scope">
            <span className="set-scope-label" aria-hidden="true">Akses:</span>
            {(Object.entries(SCOPE_LABEL) as [ApiScope, string][]).map(([v, l]) => <label key={v} className="adm-check"><input type="checkbox" checked={scopes.includes(v)} onChange={e => setScopes(s => e.target.checked ? [...s, v] : s.filter(x => x !== v))} /><span>{l}</span></label>)}
          </div>
          {error && <p className="ui-callout ui-callout-bad" role="alert">{error}</p>}
        </form>
        {created && <div className="adm-created">
          <label htmlFor="settings-created-key">Key baru — salin sekarang</label>
          <div className="adm-inline-row">
            <input id="settings-created-key" className="ui-input adm-mono" readOnly value={created} onFocus={e => e.target.select()} />
            <button type="button" className="ui-btn" onClick={async () => { try { await navigator.clipboard.writeText(created); setCopied(true); onNotify?.('API key disalin.'); } catch { setCopied(false); } }}><Icon name={copied ? 'check' : 'copy'} size={14} />{copied ? 'Tersalin' : 'Salin'}</button>
          </div>
        </div>}
        <div className="adm-keys">
          {keys === null ? <p className="adm-muted">Memuat…</p> : keys.length === 0 ? <EmptyKeys text="Belum ada API key." /> : <>
            {activeKeys.length > 0
              ? keyTable(activeKeys)
              : <EmptyKeys text="Tidak ada API key aktif." />}
            {revokedKeys.length > 0 && (
              <div className="adm-revoked-group">
                <button
                  type="button"
                  className="adm-revoked-toggle"
                  aria-expanded={showRevoked}
                  onClick={() => setShowRevoked(v => !v)}
                >
                  <span>Key dicabut ({revokedKeys.length})</span>
                  <Icon name="chevron" size={15} />
                </button>
                {showRevoked && keyTable(revokedKeys)}
              </div>
            )}
          </>}
        </div>
        </div>
      </section>

      <TimeboxSettings onNotify={onNotify} />

      <section className="set-section">
        <div className="set-info">
          <h2 className="adm-h2">Penyimpanan</h2>
          <p className="adm-sub">Total pemakaian rekaman saat ini dibandingkan batas gratis Cloudflare R2 (10 GB).</p>
        </div>
        <div className="set-content set-storage">
        {storage === null ? <p className="adm-muted">Menghitung ukuran penyimpanan…</p> : (() => {
          const pct = Math.min(100, (storage.totalBytes / storage.limitBytes) * 100);
          return <>
            <div className="adm-storage-sum">
              <div>
                <strong>{formatBytes(storage.totalBytes)}</strong>
                <span> dari {formatBytes(storage.limitBytes)}</span>
              </div>
              <small>{storage.recordingCount} rekaman aktif{storage.trashCount > 0 ? ` · ${storage.trashCount} di tempat sampah (${formatBytes(storage.trashBytes)})` : ''}</small>
            </div>
            <div className="adm-bar" role="progressbar" aria-label="Pemakaian penyimpanan" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100}>
              <div style={{ width: `${Math.max(pct, storage.totalBytes > 0 ? 1.5 : 0)}%` }} />
            </div>
            {storage.projects.length > 0 && <div className="adm-storage-list">
              {storage.projects.map(p => <div key={p.id} className="adm-storage-row">
                <span>{p.name}</span>
                <small>{p.count} rekaman · {formatBytes(p.bytes)}</small>
              </div>)}
            </div>}
          </>;
        })()}
        </div>
      </section>

      {onShowGettingStarted && <section className="set-section">
        <div className="set-info">
          <h2 className="adm-h2">Mulai di sini</h2>
          <p className="adm-sub">Panel langkah awal, dibuka dari sidebar. Tampilkan lagi bila sudah ditutup; langkah yang selesai tetap tercentang.</p>
        </div>
        <div className="set-content">
          <button type="button" className="ui-btn" onClick={onShowGettingStarted}><Icon name="list-checks" size={15} />Tampilkan lagi</button>
        </div>
      </section>}
    </div>
  </main>;
}
