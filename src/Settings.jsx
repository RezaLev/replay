import React, { useEffect, useState } from 'react';
import './library.css';

const SCOPE_LABEL = { read: 'Baca', write: 'Kelola', share: 'Bagikan' };

export default function Settings({ user, onLogout, onBack }) {
  const [keys, setKeys] = useState(null);
  const [name, setName] = useState('');
  const [scopes, setScopes] = useState(['read', 'write']);
  const [created, setCreated] = useState(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);

  async function refresh() {
    const r = await fetch('/api/auth/keys');
    if (r.ok) setKeys(await r.json());
  }
  useEffect(() => { refresh(); }, []);

  async function create(e) {
    e.preventDefault();
    setPending(true); setError(''); setCreated(null);
    try {
      const r = await fetch('/api/auth/keys', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, scopes }) });
      const d = await r.json();
      if (!r.ok) throw Error(d.error || 'Gagal membuat key.');
      setCreated(d.key); setName('');
      await refresh();
    } catch (err) { setError(err.message); }
    finally { setPending(false); }
  }

  async function revoke(id) {
    await fetch(`/api/auth/keys?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
    await refresh();
  }

  return <div className="settings-page"><div className="settings-inner">
    <div className="settings-head"><button className="settings-back" onClick={onBack}>← Kembali</button><h1>Pengaturan</h1></div>

    <section className="settings-card"><h2>Akun</h2><p>Masuk sebagai administrator perpustakaan ini.</p>
      <div className="account-row"><div><strong>{user?.email}</strong><small>Akun lokal · sesi 30 hari</small></div><button className="button secondary" onClick={onLogout}>Keluar</button></div>
    </section>

    <section className="settings-card"><h2>API keys</h2><p>Digunakan agent atau skrip untuk mengakses Replay tanpa login. Key hanya ditampilkan sekali saat dibuat.</p>
      <form className="key-form" onSubmit={create}>
        <label>Nama key<input value={name} maxLength={80} required placeholder="mis. laptop kantor, CI agent" onChange={e => setName(e.target.value)} /></label>
        <div className="scope-row" role="group" aria-label="Scope">
          {Object.entries(SCOPE_LABEL).map(([v, l]) => <label key={v} className="scope-check"><input type="checkbox" checked={scopes.includes(v)} onChange={e => setScopes(s => e.target.checked ? [...s, v] : s.filter(x => x !== v))} />{l}</label>)}
        </div>
        {error && <p className="error" role="alert">{error}</p>}
        <button className="button primary" disabled={pending || !scopes.length}>{pending ? 'Membuat…' : 'Buat key'}</button>
      </form>
      {created && <div className="share-link"><label>Key baru — salin sekarang<input readOnly value={created} onFocus={e => e.target.select()} /></label><button type="button" className="button secondary" onClick={async () => { try { await navigator.clipboard.writeText(created); setCopied(true); } catch { setCopied(false); } }}>{copied ? 'Tersalin' : 'Salin'}</button></div>}
      <div className="key-list">
        {keys === null ? <p className="hint">Memuat…</p> : keys.length === 0 ? <p className="hint">Belum ada API key.</p> : keys.map(k => <div className="key-row" key={k.id}>
          <div className="key-info"><strong>{k.name}</strong><code>{k.prefix}…</code><span className="key-meta">{k.scopes.map(s => SCOPE_LABEL[s]).join(' · ')}{k.lastUsedAt ? ` · dipakai ${new Date(k.lastUsedAt).toLocaleDateString('id-ID')}` : ' · belum dipakai'}</span></div>
          {k.revokedAt ? <span className="key-revoked">Dicabut</span> : <button className="button secondary danger-text" onClick={() => revoke(k.id)}>Cabut</button>}
        </div>)}
      </div>
    </section>

    <section className="settings-card"><h2>Cara pakai</h2><p>Untuk REST API, kirim header Authorization. Untuk MCP, daftarkan server dengan URL <code>/mcp</code> dan header yang sama.</p>
      <pre className="usage-pre">curl -H "Authorization: Bearer rk_…" http://localhost:4178/api/replay/projects</pre>
    </section>
  </div></div>;
}
