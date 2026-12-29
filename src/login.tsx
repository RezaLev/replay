import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/index.css';
import './styles/shell.css';
import './styles/auth.css';
import PasswordInput from './PasswordInput.tsx';
import { Icon } from './icons.tsx';
import { DEFAULT_CONFIG, loadAuthConfig, type AuthConfig } from './brand.ts';

type AuthView = 'login' | 'register' | 'forgot' | 'activate' | 'reset' | 'invite';

function Login() {
  const params = new URLSearchParams(location.search);
  const queryMode = params.get('mode');
  const queryToken = params.get('token') || '';

  const [status, setStatus] = useState<'loading' | 'ready'>('loading');
  const [setup, setSetup] = useState(false);
  const [config, setConfig] = useState<AuthConfig>(DEFAULT_CONFIG);
  const [view, setView] = useState<AuthView>(
    queryMode === 'activate' && queryToken
      ? 'activate'
      : queryMode === 'reset' && queryToken
        ? 'reset'
        : queryMode === 'invite' && queryToken
          ? 'invite'
          : 'login',
  );
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  // e.g. a failed Google sign-in redirects back with ?error=…
  const [error, setError] = useState(() => (params.get('error') || '').slice(0, 300));
  const [info, setInfo] = useState('');
  const [pending, setPending] = useState(false);
  const [showResend, setShowResend] = useState(false);
  const [activateOk, setActivateOk] = useState(false);
  const [resetOk, setResetOk] = useState(false);

  useEffect(() => {
    Promise.all([fetch('/api/auth/me'), loadAuthConfig()])
      .then(async ([me, cfg]) => {
        // An activation/reset/invite link must be handled even when this browser already has a
        // session (e.g. an admin opening a user's link); otherwise the token is silently ignored.
        if (me.ok && view !== 'activate' && view !== 'reset' && view !== 'invite') {
          location.href = '/';
          return;
        }
        const isSetup = cfg.setup;
        setSetup(isSetup);
        setConfig(cfg);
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

      if (view === 'invite') {
        if (password !== confirmPassword) {
          throw Error('Konfirmasi kata sandi tidak cocok.');
        }
        const r = await fetch('/api/auth/accept-invite', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token: queryToken, password }),
        });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) throw Error(d.error || 'Gagal menerima undangan.');
        location.href = '/';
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
      <div className="auth-split">
        <main className="auth-main">
          <div className="auth-form auth-form-loading" aria-busy="true">
            <span className="spinner" role="status" aria-label="Memuat" />
          </div>
        </main>
      </div>
    );
  }

  const appName = config.brand.name;
  const canSelfRegister = !setup && config.registrationMode === 'public';
  const registerSub = config.allowlistActive
    ? 'Gunakan email yang diizinkan administrator. Tautan aktivasi dikirim ke email Anda.'
    : 'Buat akun baru dan verifikasi lewat tautan aktivasi di email.';
  const showGoogle = config.google && (view === 'login' || view === 'register' || view === 'invite');
  const COPY: Record<AuthView, { heading: string; subtitle: string; submit: string }> = {
    login: {
      heading: `Masuk ke ${appName}`,
      subtitle: config.registrationMode === 'private' && !setup
        ? 'Akses hanya untuk pengguna yang diundang administrator.'
        : 'Lanjutkan memeriksa hasil test terakhir tim Anda.',
      submit: 'Masuk',
    },
    register: { heading: 'Daftar akun baru', subtitle: registerSub, submit: 'Daftar & kirim aktivasi' },
    forgot: { heading: 'Lupa kata sandi', subtitle: 'Masukkan email akun aktif Anda untuk menerima tautan atur ulang kata sandi.', submit: 'Kirim tautan reset' },
    activate: { heading: 'Aktivasi akun', subtitle: 'Memverifikasi token aktivasi akun Anda.', submit: 'Masuk' },
    reset: { heading: 'Buat kata sandi baru', subtitle: 'Masukkan kata sandi baru minimal 8 karakter.', submit: 'Simpan kata sandi baru' },
    invite: { heading: 'Terima undangan', subtitle: `Buat kata sandi untuk akun ${appName} Anda, minimal 8 karakter.`, submit: 'Buat akun & masuk' },
  };
  // first-run setup overrides the register copy
  const copy = setup
    ? { heading: 'Buat akun pertama', subtitle: 'Akun ini menjadi administrator perpustakaan replay Anda.', submit: 'Buat akun' }
    : COPY[view];
  const { heading, subtitle } = copy;
  const submitLabel = pending ? 'Memproses…' : copy.submit;

  const messages = (
    <div className="auth-msgs" aria-live="polite">
      {error && (
        <p className="ui-callout ui-callout-bad" role="alert">
          {error}
        </p>
      )}
      {info && (
        <p className="ui-callout ui-callout-ok" role="status">
          {info}
        </p>
      )}
    </div>
  );

  return (
    <div className="auth-split">
      <main className="auth-main">
        <div className="auth-top">
          <div className="auth-brand">
            <span className="auth-logo"><Icon name="logo" size={20} /></span>
            <strong>{appName}</strong>
          </div>
        </div>
        <form className="auth-form" onSubmit={submitAuth}>
          <div className="auth-heading">
            {view === 'login' && !setup && (
              <span className="auth-chip"><span aria-hidden="true">👋</span> Selamat datang kembali</span>
            )}
            <h1>{heading}</h1>
            <p className="auth-sub">{subtitle}</p>
          </div>

          {!setup && (view === 'login' || view === 'register') && canSelfRegister && (
            <div className="ui-seg auth-seg" role="tablist" aria-label="Masuk atau daftar">
              <button
                type="button"
                role="tab"
                aria-selected={view === 'login'}
                onClick={() => switchView('login')}
              >
                Masuk
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={view === 'register'}
                onClick={() => switchView('register')}
              >
                Daftar
              </button>
            </div>
          )}

          {view === 'activate' ? (
            <>
              {pending && <span className="spinner" role="status" aria-label="Memverifikasi" />}
              {messages}
              {!pending && (
                <button type="button" className="ui-btn ui-btn-primary auth-submit" onClick={() => switchView('login')}>
                  {activateOk ? 'Masuk sekarang' : 'Kembali ke login'}
                </button>
              )}
            </>
          ) : view === 'reset' && resetOk ? (
            <>
              {messages}
              <button type="button" className="ui-btn ui-btn-primary auth-submit" onClick={() => switchView('login')}>
                Masuk dengan kata sandi baru
              </button>
            </>
          ) : (
            <>
              {view !== 'reset' && view !== 'invite' && (
                <div className="auth-field">
                  <label htmlFor="auth-email">Email</label>
                  <span className="auth-input">
                  <Icon name="mail" size={18} />
                  <input
                    id="auth-email"
                    className="ui-input ui-input-lg"
                    placeholder="nama@perusahaan.com"
                    type="email"
                    required
                    autoFocus
                    autoComplete="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                  />
                  </span>
                </div>
              )}

              {view !== 'forgot' && (
                <div className="auth-field auth-field-link">
                  <div className="auth-label-row">
                    <label htmlFor="auth-password">{view === 'reset' || view === 'invite' ? 'Kata sandi baru' : 'Kata sandi'}</label>
                  </div>
                  <span className="auth-input">
                  <Icon name="lock" size={18} />
                  <PasswordInput
                    id="auth-password"
                    className="ui-input ui-input-lg"
                    
                    required
                    minLength={view === 'login' ? 1 : 8}
                    maxLength={200}
                    autoComplete={view === 'login' ? 'current-password' : 'new-password'}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                  />
                  </span>
                  {view === 'login' && !setup && config.email && (
                    <button type="button" className="auth-link-btn auth-forgot" onClick={() => switchView('forgot')}>
                      Lupa kata sandi?
                    </button>
                  )}
                </div>
              )}

              {(view === 'register' || view === 'reset' || view === 'invite') && (
                <div className="auth-field">
                  <label htmlFor="auth-confirm">Ulangi kata sandi</label>
                  <span className="auth-input">
                  <Icon name="lock" size={18} />
                  <PasswordInput
                    id="auth-confirm"
                    className="ui-input ui-input-lg"
                    
                    required
                    minLength={8}
                    maxLength={200}
                    autoComplete="new-password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                  />
                  </span>
                </div>
              )}

              {messages}

              <button className="ui-btn ui-btn-primary auth-submit" disabled={pending}>
                {submitLabel}
                {!pending && <Icon name="arrow-right" size={18} />}
              </button>

              {showGoogle && (
                <>
                  <div className="auth-or" role="separator"><span>atau</span></div>
                  <a className="ui-btn auth-submit auth-google" href="/api/auth/google/start">
                    <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true">
                      <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" />
                      <path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
                      <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-7.9l-6.5 5C9.5 39.6 16.2 44 24 44z" />
                      <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" />
                    </svg>
                    {view === 'register' ? 'Daftar dengan Google' : 'Masuk dengan Google'}
                  </a>
                </>
              )}

              {showResend && email.trim() && config.email && (
                <button type="button" className="ui-btn auth-submit" disabled={pending} onClick={resendActivation}>
                  Kirim ulang email aktivasi
                </button>
              )}

              {!setup && (view === 'forgot' || view === 'reset' || view === 'invite') && (
                <div className="auth-links">
                  <button type="button" className="auth-link-btn" onClick={() => switchView('login')}>
                    Kembali ke halaman masuk
                  </button>
                </div>
              )}
            </>
          )}
        </form>
        <footer className="auth-foot">
          {config.brand.org && <span>© {new Date().getFullYear()} {config.brand.org}</span>}
          <span>{appName} · hasil pengujian end-to-end</span>
        </footer>
      </main>

      <aside className="auth-aside" aria-hidden="true">
        <div className="auth-aside-inner">
          <h2>Setiap test gagal, lengkap dengan video, network, dan console.</h2>
          <p>Rekam pengujian Playwright, lihat langkah mana yang gagal, lalu bagikan ke tim dalam satu tautan.</p>
          <div className="auth-window">
            <div className="auth-window-bar">
              <span className="auth-window-dots"><i /><i /><i /></span>
              <span className="auth-window-url"><Icon name="link" size={13} />{location.host}/r/registrasi-allowlist</span>
              <span className="ui-badge ui-badge-bad">Gagal</span>
            </div>
            <div className="auth-window-body">
              <div className="auth-window-video">
                <div className="auth-window-page">
                  <i className="w1" /><i className="f" /><i className="f bad" /><i className="b" />
                </div>
                <div className="auth-window-controls">
                  <span className="auth-window-play"><Icon name="play-fill" size={11} /></span>
                  <span className="auth-window-track"><i /></span>
                  <span className="auth-window-time">0:11</span>
                </div>
              </div>
              <div className="auth-window-steps">
                <div className="auth-window-tabs"><span className="on">Langkah <em>4</em></span><span>Network <em>23</em></span><span>Console <em>2</em></span></div>
                <ol>
                  <li><Icon name="circle-check" size={16} /><span>Buka halaman /register</span><time>0:01</time></li>
                  <li><Icon name="circle-check" size={16} /><span>Isi email luar@gmail.com</span><time>0:04</time></li>
                  <li><Icon name="circle-check" size={16} /><span>Klik tombol “Daftar”</span><time>0:07</time></li>
                  <li className="bad"><Icon name="circle-x" size={16} /><span>Pesan “Email tidak diizinkan” tidak muncul</span><time>0:11</time></li>
                </ol>
              </div>
            </div>
          </div>
          <div className="auth-runs-head"><strong>Run terbaru</strong><span>3 test · 2 berhasil</span></div>
          <ul className="auth-preview">
            <li><span className="auth-preview-top"><span className="ui-badge ui-badge-ok">Berhasil</span><span className="auth-preview-time">0:03</span></span><span className="auth-preview-title">Alur lengkap admin kelola user</span></li>
            <li className="bad"><span className="auth-preview-top"><span className="ui-badge ui-badge-bad">Gagal</span><span className="auth-preview-time">0:11</span></span><span className="auth-preview-title">Registrasi di luar allowlist</span></li>
            <li><span className="auth-preview-top"><span className="ui-badge ui-badge-ok">Berhasil</span><span className="auth-preview-time">1:24</span></span><span className="auth-preview-title">Tap kartu RFID dan sinkron saldo</span></li>
          </ul>
        </div>
      </aside>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<Login />);
