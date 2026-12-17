import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './style.css';

function Login() {
  const [status, setStatus] = useState<'loading' | 'ready'>('loading');
  const [setup, setSetup] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);

  useEffect(() => {
    Promise.all([fetch('/api/auth/me'), fetch('/api/auth/status')])
      .then(async ([me, st]) => {
        if (me.ok) { location.href = '/'; return; }
        const s = await st.json().catch(() => ({}));
        setSetup(!!s.setup);
        setStatus('ready');
      })
      .catch(() => setStatus('ready'));
  }, []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setPending(true); setError('');
    try {
      const r = await fetch(`/api/auth/${setup ? 'register' : 'login'}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });
      const d = await r.json();
      if (!r.ok) throw Error(d.error || 'Permintaan gagal.');
      location.href = '/';
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Permintaan gagal.');
    } finally {
      setPending(false);
    }
  }

  if (status === 'loading') return <div className="auth-wrap"><div className="auth-card"><span className="spinner" /></div></div>;

  return <div className="auth-wrap">
    <form className="auth-card" onSubmit={submit}>
      <div className="auth-brand"><span className="brandmark">▶</span><strong>Replay</strong></div>
      <h1>{setup ? 'Buat akun pertama' : 'Masuk ke Replay'}</h1>
      <p className="auth-sub">{setup ? 'Akun ini menjadi administrator perpustakaan replay Anda.' : 'Masukkan email dan kata sandi Anda.'}</p>
      <label>Email<input type="email" required autoFocus autoComplete="email" value={email} onChange={e => setEmail(e.target.value)} /></label>
      <label>Kata sandi<input type="password" required minLength={setup ? 8 : 1} autoComplete={setup ? 'new-password' : 'current-password'} value={password} onChange={e => setPassword(e.target.value)} /></label>
      {error && <p className="error" role="alert">{error}</p>}
      <button className="button primary auth-submit" disabled={pending}>{pending ? 'Memproses…' : setup ? 'Buat akun' : 'Masuk'}</button>
    </form>
  </div>;
}

createRoot(document.getElementById('root')!).render(<Login />);
