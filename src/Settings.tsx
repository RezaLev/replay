import React, { useEffect, useState } from 'react';
import './library.css';
import { Icon } from './icons.tsx';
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

interface SettingsProps {
  user: AuthUser | null;
  onNotify?: (text: string, tone?: 'ok' | 'error') => void;
}

export default function Settings({ user, onNotify }: SettingsProps) {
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

  const origin = typeof location !== 'undefined' ? location.origin : 'http://127.0.0.1:5173';
  const initial = (user?.email || 'R').slice(0, 1).toUpperCase();
  const activeKeys = keys ? keys.filter(k => !k.revokedAt) : [];
  const revokedKeys = keys ? keys.filter(k => k.revokedAt) : [];

  function renderKeyRow(k: ApiKeyItem) {
    return (
      <div className={`key-row${k.revokedAt ? ' revoked' : ''}`} key={k.id}>
        <div className="key-info">
          <strong>{k.name}</strong>
          <code>{k.prefix}…</code>
          <span className="key-meta">{k.scopes.map(s => SCOPE_LABEL[s]).join(' · ')}{k.lastUsedAt ? ` · dipakai ${new Date(k.lastUsedAt).toLocaleDateString('id-ID')}` : ' · belum dipakai'}</span>
        </div>
        {k.revokedAt
          ? <span className="key-revoked">Dicabut</span>
          : confirmRevokeId === k.id
            ? <div className="key-confirm"><button type="button" className="button secondary" onClick={() => setConfirmRevokeId(null)}>Batal</button><button type="button" className="button danger-button" onClick={() => revoke(k.id)}>Ya, cabut</button></div>
            : <button type="button" className="button secondary danger-text" onClick={() => setConfirmRevokeId(k.id)}>Cabut</button>}
      </div>
    );
  }

  return <main className="library-main settings-main">
    <div className="library-top">
      <div>
        <p className="library-kicker">Akun &amp; akses</p>
        <h1>Profil &amp; pengaturan</h1>
        <p className="library-subtitle">Kelola profil akun, kata sandi, dan API key untuk integrasi agent.</p>
      </div>
    </div>

    <div className="settings-stack">
      <section className="settings-card">
        <div className="profile-card">
          <div className="profile-avatar" aria-hidden="true">{initial}</div>
          <div className="profile-meta">
            <strong>{user?.email || 'Replay lokal'}</strong>
            <small>Administrator · Sesi lokal aktif 30 hari</small>
          </div>
          <span className="profile-status">Aktif</span>
        </div>
      </section>

      <section className="settings-card">
        <h2>Ubah kata sandi</h2>
        <p>Perbarui kata sandi akun Anda. Sesi di perangkat lain akan otomatis keluar.</p>
        <form className="password-form" onSubmit={updatePassword}>
          <label>Kata sandi saat ini
            <input type="password" required autoComplete="current-password" value={currentPassword} onChange={e => setCurrentPassword(e.target.value)} />
          </label>
          <div className="password-grid">
            <label>Kata sandi baru
              <input type="password" required minLength={8} maxLength={200} autoComplete="new-password" placeholder="Minimal 8 karakter" value={newPassword} onChange={e => setNewPassword(e.target.value)} />
            </label>
            <label>Ulangi kata sandi baru
              <input type="password" required minLength={8} maxLength={200} autoComplete="new-password" value={confirmPassword} onChange={e => setConfirmPassword(e.target.value)} />
            </label>
          </div>
          {pwError && <p className="error" role="alert">{pwError}</p>}
          <button className="button primary" disabled={pwPending}>{pwPending ? 'Menyimpan…' : 'Simpan kata sandi'}</button>
        </form>
      </section>

      <section className="settings-card">
        <h2>API keys</h2>
        <p>Digunakan agent atau skrip untuk mengakses Replay tanpa login. Key hanya ditampilkan sekali saat dibuat.</p>
        <form className="key-form" onSubmit={create}>
          <div className="key-input-row">
            <input value={name} maxLength={80} required placeholder="Nama key (mis. laptop kantor, CI agent)" aria-label="Nama key" onChange={e => setName(e.target.value)} />
            <button className="button primary" disabled={pending || !scopes.length}>{pending ? 'Membuat…' : 'Buat key'}</button>
          </div>
          <div className="scope-row" role="group" aria-label="Scope">
            {(Object.entries(SCOPE_LABEL) as [ApiScope, string][]).map(([v, l]) => <label key={v} className="scope-check"><input type="checkbox" checked={scopes.includes(v)} onChange={e => setScopes(s => e.target.checked ? [...s, v] : s.filter(x => x !== v))} /><span>{l}</span></label>)}
          </div>
          {error && <p className="error" role="alert">{error}</p>}
        </form>
        {created && <div className="share-link key-created">
          <label htmlFor="settings-created-key">Key baru — salin sekarang</label>
          <div className="share-link-row">
            <input id="settings-created-key" readOnly value={created} onFocus={e => e.target.select()} />
            <div className="share-link-actions">
              <button type="button" className="button secondary" onClick={async () => { try { await navigator.clipboard.writeText(created); setCopied(true); onNotify?.('API key disalin.'); } catch { setCopied(false); } }}>{copied ? 'Tersalin' : 'Salin'}</button>
            </div>
          </div>
        </div>}
        <div className="key-list">
          {keys === null ? <p className="hint">Memuat…</p> : keys.length === 0 ? <p className="hint">Belum ada API key.</p> : <>
            {activeKeys.length > 0
              ? activeKeys.map(renderKeyRow)
              : <p className="hint">Tidak ada API key aktif.</p>}
            {revokedKeys.length > 0 && (
              <div className="key-revoked-group">
                <button
                  type="button"
                  className="key-revoked-toggle"
                  aria-expanded={showRevoked}
                  onClick={() => setShowRevoked(v => !v)}
                >
                  <span>Key dicabut ({revokedKeys.length})</span>
                  <Icon name="chevron" size={15} />
                </button>
                {showRevoked && <div className="key-revoked-list">{revokedKeys.map(renderKeyRow)}</div>}
              </div>
            )}
          </>}
        </div>
      </section>

      <section className="settings-card">
        <h2>Penyimpanan</h2>
        <p>Total pemakaian rekaman saat ini dibandingkan batas gratis Cloudflare R2 (10 GB).</p>
        {storage === null ? <p className="hint">Menghitung ukuran penyimpanan…</p> : (() => {
          const pct = Math.min(100, (storage.totalBytes / storage.limitBytes) * 100);
          return <>
            <div className="storage-summary">
              <div>
                <strong>{formatBytes(storage.totalBytes)}</strong>
                <span> dari {formatBytes(storage.limitBytes)}</span>
              </div>
              <small>{storage.recordingCount} rekaman aktif{storage.trashCount > 0 ? ` · ${storage.trashCount} di tempat sampah (${formatBytes(storage.trashBytes)})` : ''}</small>
            </div>
            <div className="storage-bar" role="progressbar" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100}>
              <div style={{ width: `${Math.max(pct, storage.totalBytes > 0 ? 1.5 : 0)}%` }} />
            </div>
            {storage.projects.length > 0 && <div className="storage-list">
              {storage.projects.map(p => <div key={p.id} className="storage-row">
                <span>{p.name}</span>
                <small>{p.count} rekaman · {formatBytes(p.bytes)}</small>
              </div>)}
            </div>}
          </>;
        })()}
      </section>

      <section className="settings-card">
        <h2>Cara pakai (REST &amp; MCP)</h2>
        <p>Kirim header <code>Authorization: Bearer …</code> untuk REST API, daftarkan server MCP HTTP di <code>/mcp</code>, atau bagikan tautan prompt setup di bawah ke AI agent Anda.</p>
        <div className="share-link key-created">
          <label htmlFor="settings-setup-url">Prompt setup Agent (Skill &amp; MCP)</label>
          <div className="share-link-row">
            <input id="settings-setup-url" readOnly value={`${origin}/agent-setup.txt`} onFocus={e => e.target.select()} />
            <div className="share-link-actions">
              <button type="button" className="button secondary" onClick={async () => { try { await navigator.clipboard.writeText(`${origin}/agent-setup.txt`); onNotify?.('Tautan prompt disalin.'); } catch { onNotify?.('Gagal menyalin tautan.', 'error'); } }}>Salin</button>
              <a className="button secondary" href="/agent-setup.txt" target="_blank" rel="noreferrer">Buka</a>
            </div>
          </div>
        </div>
        <div className="share-link key-created">
          <label htmlFor="settings-kit-url">Starter Kit Zip (Skill + Script Playwright + CI)</label>
          <div className="share-link-row">
            <input id="settings-kit-url" readOnly value={`${origin}/replay-agent-kit.zip`} onFocus={e => e.target.select()} />
            <div className="share-link-actions">
              <button type="button" className="button secondary" onClick={async () => { try { await navigator.clipboard.writeText(`${origin}/replay-agent-kit.zip`); onNotify?.('Tautan zip disalin.'); } catch { onNotify?.('Gagal menyalin tautan.', 'error'); } }}>Salin</button>
              <a className="button secondary" href="/replay-agent-kit.zip" download>Unduh</a>
            </div>
          </div>
        </div>
        <pre className="usage-pre">{`# REST API
curl -H "Authorization: Bearer rk_…" ${origin}/api/replay/projects

# MCP client config
{
  "mcpServers": {
    "replay": {
      "url": "${origin}/mcp",
      "headers": { "Authorization": "Bearer rk_…" }
    }
  }
}`}</pre>
      </section>
    </div>
  </main>;
}
