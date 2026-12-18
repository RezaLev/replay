import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './style.css';
import type { RegistrationMode } from './types';

type AuthView = 'login' | 'register' | 'forgot' | 'activate' | 'reset';

function Login() {
  const params = new URLSearchParams(location.search);
  const queryMode = params.get('mode');
  const queryToken = params.get('token') || '';

  const [status, setStatus] = useState<'loading' | 'ready'>('loading');
  const [setup, setSetup] = useState(false);
  const [regMode, setRegMode] = useState<RegistrationMode>('allowlist');
  const [view, setView] = useState<AuthView>(
    queryMode === 'activate' && queryToken
      ? 'activate'
      : queryMode === 'reset' && queryToken
        ? 'reset'
        : 'login',
  );
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');
  const [pending, setPending] = useState(false);
  const [showResend, setShowResend] = useState(false);
  const [activateOk, setActivateOk] = useState(false);
  const [resetOk, setResetOk] = useState(false);

  useEffect(() => {
    Promise.all([fetch('/api/auth/me'), fetch('/api/auth/status')])
      .then(async ([me, st]) => {
        if (me.ok) {
          location.href = '/';
          return;
        }
        const s = await st.json().catch(() => ({}));
        const isSetup = Boolean(s.setup);
        setSetup(isSetup);
        setRegMode((s.registrationMode as RegistrationMode) || 'allowlist');
        if (isSetup && view === 'login') setView('register');
        setStatus('ready');
      })
      .catch(() => setStatus('ready'));
  }, []);

  useEffect(() => {
    if (status !== 'ready' || view !== 'activate' || !queryToken) return;
    let active = true;
    setPending(true);
    setError('');
    fetch('/api/auth/activate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: queryToken }),
    })
      .then(async (r) => {
        const d = await r.json().catch(() => ({}));
        if (!active) return;
        if (!r.ok) {
          setError(d.error || 'Tautan aktivasi tidak valid atau sudah kedaluwarsa.');
          return;
        }
        setActivateOk(true);
        if (d.email) setEmail(d.email);
        setInfo(`Akun ${d.email || ''} berhasil diaktivasi. Silakan masuk.`);
      })
      .catch(() => {
        if (active) setError('Gagal memverifikasi aktivasi akun.');
      })
      .finally(() => {
        if (active) setPending(false);
      });
    return () => {
      active = false;
    };
  }, [status, view, queryToken]);

  function switchView(next: AuthView) {
    setView(next);
    setError('');
    setInfo('');
    setShowResend(false);
    setPassword('');
    setConfirmPassword('');
    if (history.replaceState && location.search) {
      history.replaceState(null, '', '/login');
    }
  }

  async function submitAuth(e: React.FormEvent) {
    e.preventDefault();
    setPending(true);
    setError('');
    setInfo('');
    setShowResend(false);

    try {
      if (view === 'register') {
        if (password !== confirmPassword) {
          throw Error('Konfirmasi kata sandi tidak cocok.');
        }
        const r = await fetch('/api/auth/register', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, password }),
        });
        const d = await r.json();
        if (!r.ok) throw Error(d.error || 'Pendaftaran gagal.');

        if (setup || d.requiresActivation === false) {
          const lr = await fetch('/api/auth/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email, password }),
          });
          if (lr.ok) {
            location.href = '/';
            return;
          }
          switchView('login');
          setInfo('Akun administrator dibuat. Silakan masuk.');
          return;
        }

        setInfo(`Pendaftaran berhasil! Tautan aktivasi telah dikirim ke ${email}. Cek inbox atau folder spam Anda.`);
        setShowResend(true);
        setPassword('');
        setConfirmPassword('');
        return;
      }

      if (view === 'forgot') {
        const r = await fetch('/api/auth/forgot-password', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email }),
        });
        const d = await r.json();
        if (!r.ok) throw Error(d.error || 'Gagal memproses permintaan.');
        setInfo(d.message || 'Jika email terdaftar dan aktif, tautan atur ulang kata sandi telah dikirim.');
        return;
      }

      if (view === 'reset') {
        if (password !== confirmPassword) {
          throw Error('Konfirmasi kata sandi baru tidak cocok.');
        }
        const r = await fetch('/api/auth/reset-password', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token: queryToken, newPassword: password }),
        });
        const d = await r.json();
        if (!r.ok) throw Error(d.error || 'Gagal mengatur ulang kata sandi.');
        setResetOk(true);
        setInfo('Kata sandi berhasil diperbarui. Silakan masuk dengan kata sandi baru Anda.');
        return;
      }

      const r = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });
      const d = await r.json();
      if (!r.ok) {
        if (r.status === 403 && String(d.error || '').toLowerCase().includes('belum diaktivasi')) {
          setShowResend(true);
        }
        throw Error(d.error || 'Login gagal.');
      }
      location.href = '/';
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Permintaan gagal.');
    } finally {
      setPending(false);
    }
  }

  async function resendActivation() {
    if (!email.trim()) return;
    setPending(true);
    setError('');
    try {
      const r = await fetch('/api/auth/resend-activation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      });
      const d = await r.json();
      if (!r.ok) throw Error(d.error || 'Gagal mengirim ulang email aktivasi.');
      setInfo(d.message || 'Tautan aktivasi baru telah dikirim.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal mengirim ulang email aktivasi.');
    } finally {
      setPending(false);
    }
  }

  if (status === 'loading') {
    return (
      <div className="auth-wrap">
        <div className="auth-card">
          <span className="spinner" />
        </div>
      </div>
    );
  }

  const canSelfRegister = !setup && regMode !== 'closed';
  const heading = setup
    ? 'Buat akun pertama'
    : view === 'register'
      ? 'Daftar akun baru'
      : view === 'forgot'
        ? 'Lupa kata sandi'
        : view === 'activate'
          ? 'Aktivasi akun'
          : view === 'reset'
            ? 'Buat kata sandi baru'
            : 'Masuk ke Replay';

  const subtitle = setup
    ? 'Akun ini menjadi administrator perpustakaan replay Anda.'
    : view === 'register'
      ? regMode === 'allowlist'
        ? 'Gunakan email yang diizinkan administrator. Tautan aktivasi dikirim ke email Anda.'
        : 'Buat akun baru dan verifikasi lewat tautan aktivasi di email.'
      : view === 'forgot'
        ? 'Masukkan email akun aktif Anda untuk menerima tautan atur ulang kata sandi.'
        : view === 'activate'
          ? 'Memverifikasi token aktivasi akun Anda.'
          : view === 'reset'
            ? 'Masukkan kata sandi baru minimal 8 karakter.'
            : 'Masukkan email dan kata sandi Anda.';

  return (
    <div className="auth-wrap">
      <form className="auth-card" onSubmit={submitAuth}>
        <div className="auth-brand">
          <span className="brandmark">▶</span>
          <strong>Replay</strong>
        </div>

        {!setup && (view === 'login' || view === 'register') && canSelfRegister && (
          <div className="auth-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              className={`auth-tab${view === 'login' ? ' active' : ''}`}
              aria-selected={view === 'login'}
              onClick={() => switchView('login')}
            >
              Masuk
            </button>
            <button
              type="button"
              role="tab"
              className={`auth-tab${view === 'register' ? ' active' : ''}`}
              aria-selected={view === 'register'}
              onClick={() => switchView('register')}
            >
              Daftar
            </button>
          </div>
        )}

        <h1>{heading}</h1>
        <p className="auth-sub">{subtitle}</p>

        {view === 'activate' ? (
          <>
            {pending && <span className="spinner" />}
            {info && <p className="auth-info" role="status">{info}</p>}
            {error && <p className="error" role="alert">{error}</p>}
            {!pending && (
              <button type="button" className="button primary auth-submit" onClick={() => switchView('login')}>
                {activateOk ? 'Masuk sekarang' : 'Kembali ke login'}
              </button>
            )}
          </>
        ) : view === 'reset' && resetOk ? (
          <>
            {info && <p className="auth-info" role="status">{info}</p>}
            <button type="button" className="button primary auth-submit" onClick={() => switchView('login')}>
              Masuk dengan kata sandi baru
            </button>
          </>
        ) : (
          <>
            {view !== 'reset' && (
              <label>
                Email
                <input
                  type="email"
                  required
                  autoFocus
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
              </label>
            )}

            {view !== 'forgot' && (
              <label>
                {view === 'reset' ? 'Kata sandi baru' : 'Kata sandi'}
                <input
                  type="password"
                  required
                  minLength={view === 'login' ? 1 : 8}
                  maxLength={200}
                  autoComplete={view === 'login' ? 'current-password' : 'new-password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              </label>
            )}

            {(view === 'register' || view === 'reset') && (
              <label>
                Ulangi kata sandi
                <input
                  type="password"
                  required
                  minLength={8}
                  maxLength={200}
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                />
              </label>
            )}

            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
            {info && (
              <p className="auth-info" role="status">
                {info}
              </p>
            )}

            <button className="button primary auth-submit" disabled={pending}>
              {pending
                ? 'Memproses…'
                : setup
                  ? 'Buat akun'
                  : view === 'register'
                    ? 'Daftar & kirim aktivasi'
                    : view === 'forgot'
                      ? 'Kirim tautan reset'
                      : view === 'reset'
                        ? 'Simpan kata sandi baru'
                        : 'Masuk'}
            </button>

            {showResend && email.trim() && (
              <button type="button" className="button secondary auth-secondary" disabled={pending} onClick={resendActivation}>
                Kirim ulang email aktivasi
              </button>
            )}

            {!setup && (
              <div className="auth-links">
                {view === 'login' && (
                  <button type="button" className="auth-link-btn" onClick={() => switchView('forgot')}>
                    Lupa kata sandi?
                  </button>
                )}
                {(view === 'forgot' || view === 'reset') && (
                  <button type="button" className="auth-link-btn" onClick={() => switchView('login')}>
                    Kembali ke halaman masuk
                  </button>
                )}
              </div>
            )}
          </>
        )}
      </form>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<Login />);
