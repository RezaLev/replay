import React, { useEffect, useState } from 'react';
import './library.css';
import { Icon } from './icons.tsx';
import type { AuthUser, RegistrationMode, UserRole, UserStatus } from './types';

interface AdminUser {
  id: string;
  email: string;
  role: UserRole;
  status: UserStatus;
  emailVerifiedAt: string | null;
  blockedAt: string | null;
  blockedReason: string | null;
  createdAt: string;
  projectCount: number;
}

interface AllowlistEntry {
  id: string;
  pattern: string;
  note: string;
  createdAt: string;
}

interface AdminProps {
  user: AuthUser | null;
  onNotify?: (text: string, tone?: 'ok' | 'error') => void;
}

const STATUS_LABELS: Record<UserStatus, string> = {
  active: 'Aktif',
  pending: 'Menunggu aktivasi',
  blocked: 'Diblokir',
};

const MODE_LABELS: Record<RegistrationMode, { title: string; desc: string }> = {
  allowlist: {
    title: 'Berdasarkan Allowlist',
    desc: 'Hanya email atau domain yang terdaftar di allowlist di bawah yang boleh register.',
  },
  open: {
    title: 'Terbuka',
    desc: 'Semua email valid boleh register dan tetap wajib verifikasi email aktivasi.',
  },
  closed: {
    title: 'Ditutup',
    desc: 'Pendaftaran mandiri ditutup. Hanya admin yang bisa menambahkan pengguna.',
  },
};

export default function Admin({ user, onNotify }: AdminProps) {
  const [users, setUsers] = useState<AdminUser[] | null>(null);
  const [allowlist, setAllowlist] = useState<AllowlistEntry[] | null>(null);
  const [regMode, setRegMode] = useState<RegistrationMode>('allowlist');
  const [search, setSearch] = useState('');
  const [error, setError] = useState('');

  const [newEmail, setNewEmail] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newRole, setNewRole] = useState<UserRole>('user');
  const [requireActivation, setRequireActivation] = useState(false);
  const [creating, setCreating] = useState(false);

  const [pattern, setPattern] = useState('');
  const [patternNote, setPatternNote] = useState('');
  const [addingPattern, setAddingPattern] = useState(false);

  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [blockTarget, setBlockTarget] = useState<AdminUser | null>(null);
  const [blockReason, setBlockReason] = useState('');
  const [resetTarget, setResetTarget] = useState<AdminUser | null>(null);
  const [resetPass, setResetPass] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);

  async function refresh() {
    setError('');
    try {
      const [ur, ar] = await Promise.all([fetch('/api/admin/users'), fetch('/api/admin/allowlist')]);
      const ud = await ur.json();
      const ad = await ar.json();
      if (!ur.ok) throw Error(ud.error || 'Gagal memuat daftar pengguna.');
      if (!ar.ok) throw Error(ad.error || 'Gagal memuat allowlist.');
      setUsers(Array.isArray(ud.users) ? ud.users : []);
      setAllowlist(Array.isArray(ad.items) ? ad.items : []);
      setRegMode(ad.registrationMode || ud.registrationMode || 'allowlist');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memuat data admin.');
    }
  }

  useEffect(() => {
    refresh();
  }, []);

  if (user?.role !== 'admin') {
    return (
      <main className="library-main settings-main">
        <div className="library-state">
          <strong>Akses ditolak</strong>
          <p>Halaman ini hanya tersedia untuk administrator.</p>
        </div>
      </main>
    );
  }

  async function createUser(e: React.FormEvent) {
    e.preventDefault();
    setCreating(true);
    setError('');
    try {
      const res = await fetch('/api/admin/users', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: newEmail, password: newPassword, role: newRole, requireActivation }),
      });
      const data = await res.json();
      if (!res.ok) throw Error(data.error || 'Gagal menambah pengguna.');
      setNewEmail('');
      setNewPassword('');
      setNewRole('user');
      onNotify?.(requireActivation ? 'Pengguna ditambahkan dan email aktivasi dikirim.' : 'Pengguna aktif ditambahkan.');
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menambah pengguna.');
    } finally {
      setCreating(false);
    }
  }

  async function patchUser(target: AdminUser, payload: Record<string, unknown>, okMessage: string) {
    setBusyId(target.id);
    setError('');
    try {
      const res = await fetch(`/api/admin/users/${encodeURIComponent(target.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) throw Error(data.error || 'Gagal memperbarui pengguna.');
      onNotify?.(okMessage);
      setBlockTarget(null);
      setBlockReason('');
      setResetTarget(null);
      setResetPass('');
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memperbarui pengguna.');
    } finally {
      setBusyId(null);
    }
  }

  async function removeUser(target: AdminUser) {
    setBusyId(target.id);
    setConfirmDeleteId(null);
    setError('');
    try {
      const res = await fetch(`/api/admin/users/${encodeURIComponent(target.id)}`, { method: 'DELETE' });
      const data = await res.json();
      if (!res.ok) throw Error(data.error || 'Gagal menghapus pengguna.');
      onNotify?.(`Pengguna ${target.email} dihapus.`);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menghapus pengguna.');
    } finally {
      setBusyId(null);
    }
  }

  async function updateRegistrationMode(mode: RegistrationMode) {
    setError('');
    try {
      const res = await fetch('/api/admin/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ registrationMode: mode }),
      });
      const data = await res.json();
      if (!res.ok) throw Error(data.error || 'Gagal mengubah kebijakan registrasi.');
      setRegMode(mode);
      onNotify?.('Kebijakan pendaftaran diperbarui.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal mengubah kebijakan registrasi.');
    }
  }

  async function addAllowlist(e: React.FormEvent) {
    e.preventDefault();
    setAddingPattern(true);
    setError('');
    try {
      const res = await fetch('/api/admin/allowlist', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pattern, note: patternNote }),
      });
      const data = await res.json();
      if (!res.ok) throw Error(data.error || 'Gagal menambah allowlist.');
      setPattern('');
      setPatternNote('');
      onNotify?.(`Pola ${data.item?.pattern || ''} ditambahkan ke allowlist.`);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menambah allowlist.');
    } finally {
      setAddingPattern(false);
    }
  }

  async function removeAllowlist(id: string) {
    setError('');
    try {
      const res = await fetch(`/api/admin/allowlist?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
      const data = await res.json();
      if (!res.ok) throw Error(data.error || 'Gagal menghapus pola allowlist.');
      onNotify?.('Pola allowlist dihapus.');
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menghapus pola allowlist.');
    }
  }

  const q = search.trim().toLowerCase();
  const visibleUsers = (users || []).filter((u) => !q || u.email.toLowerCase().includes(q) || u.role.includes(q) || u.status.includes(q));

  return (
    <main className="library-main settings-main">
      <div className="library-top">
        <div>
          <p className="library-kicker">Administrasi</p>
          <h1>Manajemen pengguna &amp; pendaftaran</h1>
          <p className="library-subtitle">Atur role, status blokir, pengguna terdaftar, serta batas email yang diizinkan mendaftar.</p>
        </div>
      </div>

      {error && <p className="error admin-banner-error" role="alert">{error}</p>}

      <div className="settings-stack">
        <section className="settings-card">
          <h2>Tambah pengguna</h2>
          <p>Buat akun baru secara langsung atau kirim tautan aktivasi ke email pengguna.</p>
          <form className="admin-create-form" onSubmit={createUser}>
            <div className="admin-form-grid">
              <label>
                Email
                <input
                  type="email"
                  required
                  placeholder="nama@venturo.id"
                  value={newEmail}
                  onChange={(e) => setNewEmail(e.target.value)}
                />
              </label>
              <label>
                Kata sandi awal
                <input
                  type="password"
                  required
                  minLength={8}
                  maxLength={200}
                  placeholder="Minimal 8 karakter"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                />
              </label>
              <label>
                Role
                <select value={newRole} onChange={(e) => setNewRole(e.target.value as UserRole)}>
                  <option value="user">User</option>
                  <option value="admin">Admin</option>
                </select>
              </label>
            </div>
            <div className="admin-form-foot">
              <label className="scope-check">
                <input type="checkbox" checked={requireActivation} onChange={(e) => setRequireActivation(e.target.checked)} />
                <span>Kirim email aktivasi (status pending sampai diklik)</span>
              </label>
              <button className="button primary" disabled={creating}>
                {creating ? 'Menyimpan…' : 'Tambah pengguna'}
              </button>
            </div>
          </form>
        </section>

        <section className="settings-card">
          <div className="admin-card-head">
            <div>
              <h2>Daftar pengguna</h2>
              <p>{users ? `${users.length} pengguna terdaftar.` : 'Memuat pengguna…'}</p>
            </div>
            <label className="admin-search">
              <Icon name="search" size={16} />
              <input
                type="search"
                value={search}
                placeholder="Cari email…"
                aria-label="Cari pengguna"
                onChange={(e) => setSearch(e.target.value)}
              />
            </label>
          </div>

          {users === null ? (
            <p className="hint">Memuat…</p>
          ) : visibleUsers.length === 0 ? (
            <p className="hint">Tidak ada pengguna yang cocok.</p>
          ) : (
            <div className="admin-user-list">
              {visibleUsers.map((u) => {
                const isSelf = u.id === user?.id;
                const busy = busyId === u.id;
                return (
                  <div key={u.id} className={`admin-user-row${u.status === 'blocked' ? ' blocked' : ''}`}>
                    <div className="admin-user-info">
                      <div className="admin-user-title">
                        <strong>{u.email}</strong>
                        <span className={`role-pill ${u.role}`}>{u.role === 'admin' ? 'Admin' : 'User'}</span>
                        <span className={`status-pill ${u.status}`}>{STATUS_LABELS[u.status]}</span>
                        {isSelf && <span className="status-pill self">Anda</span>}
                      </div>
                      <small className="admin-user-meta">
                        {u.projectCount} folder · dibuat {new Date(u.createdAt).toLocaleDateString('id-ID')}
                        {u.blockedReason ? ` · Alasan blokir: ${u.blockedReason}` : ''}
                      </small>
                    </div>

                    <div className="admin-user-actions">
                      <select
                        aria-label={`Ubah role ${u.email}`}
                        value={u.role}
                        disabled={isSelf || busy}
                        onChange={(e) => patchUser(u, { role: e.target.value }, `Role ${u.email} diubah ke ${e.target.value}.`)}
                      >
                        <option value="user">User</option>
                        <option value="admin">Admin</option>
                      </select>

                      {u.status === 'pending' && (
                        <button
                          type="button"
                          className="button secondary"
                          disabled={busy}
                          onClick={() => patchUser(u, { status: 'active' }, `Akun ${u.email} diaktifkan.`)}
                        >
                          Aktifkan
                        </button>
                      )}

                      {u.status !== 'blocked' ? (
                        <button
                          type="button"
                          className="button secondary"
                          disabled={isSelf || busy}
                          onClick={() => {
                            setBlockTarget(u);
                            setBlockReason('');
                          }}
                        >
                          Blokir
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="button secondary"
                          disabled={busy}
                          onClick={() => patchUser(u, { status: 'active', blockedReason: '' }, `Blokir ${u.email} dibuka.`)}
                        >
                          Buka blokir
                        </button>
                      )}

                      <button
                        type="button"
                        className="button secondary"
                        disabled={busy}
                        onClick={() => {
                          setResetTarget(u);
                          setResetPass('');
                        }}
                      >
                        Set sandi
                      </button>

                      {confirmDeleteId === u.id ? (
                        <div className="key-confirm">
                          <button type="button" className="button secondary" onClick={() => setConfirmDeleteId(null)}>
                            Batal
                          </button>
                          <button type="button" className="button danger-button" disabled={busy} onClick={() => removeUser(u)}>
                            Ya, hapus
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          className="button secondary danger-text"
                          disabled={isSelf || busy}
                          onClick={() => setConfirmDeleteId(u.id)}
                        >
                          Hapus
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {blockTarget && (
            <div className="admin-inline-panel">
              <strong>Blokir {blockTarget.email}</strong>
              <p>Semua sesi aktif dan API key pengguna ini akan otomatis ditolak.</p>
              <div className="admin-inline-row">
                <input
                  value={blockReason}
                  maxLength={200}
                  placeholder="Alasan blokir (opsional)"
                  onChange={(e) => setBlockReason(e.target.value)}
                />
                <button type="button" className="button secondary" onClick={() => setBlockTarget(null)}>
                  Batal
                </button>
                <button
                  type="button"
                  className="button danger-button"
                  disabled={busyId === blockTarget.id}
                  onClick={() =>
                    patchUser(
                      blockTarget,
                      { status: 'blocked', blockedReason: blockReason },
                      `Akun ${blockTarget.email} diblokir.`,
                    )
                  }
                >
                  Konfirmasi blokir
                </button>
              </div>
            </div>
          )}

          {resetTarget && (
            <div className="admin-inline-panel">
              <strong>Atur kata sandi baru untuk {resetTarget.email}</strong>
              <p>Pengguna akan diminta masuk ulang dengan kata sandi baru.</p>
              <div className="admin-inline-row">
                <input
                  type="password"
                  minLength={8}
                  maxLength={200}
                  value={resetPass}
                  placeholder="Kata sandi baru (min. 8 karakter)"
                  onChange={(e) => setResetPass(e.target.value)}
                />
                <button type="button" className="button secondary" onClick={() => setResetTarget(null)}>
                  Batal
                </button>
                <button
                  type="button"
                  className="button primary"
                  disabled={resetPass.length < 8 || busyId === resetTarget.id}
                  onClick={() =>
                    patchUser(
                      resetTarget,
                      { newPassword: resetPass },
                      `Kata sandi ${resetTarget.email} diperbarui.`,
                    )
                  }
                >
                  Simpan sandi
                </button>
              </div>
            </div>
          )}
        </section>

        <section className="settings-card">
          <h2>Batas email pendaftaran (Allowlist)</h2>
          <p>Kontrol siapa yang dapat mendaftar mandiri melalui halaman `/login`.</p>
          <div className="share-choices admin-mode-choices">
            {(Object.entries(MODE_LABELS) as [RegistrationMode, { title: string; desc: string }][]).map(([mode, info]) => (
              <label key={mode}>
                <input
                  type="radio"
                  name="registrationMode"
                  checked={regMode === mode}
                  onChange={() => updateRegistrationMode(mode)}
                />
                <span>
                  <strong>{info.title}</strong>
                  <small>{info.desc}</small>
                </span>
              </label>
            ))}
          </div>

          <form className="admin-allow-form" onSubmit={addAllowlist}>
            <div className="admin-allow-grid">
              <input
                value={pattern}
                required
                placeholder="Email atau domain (mis. @venturo.id atau user@gmail.com)"
                aria-label="Pola email atau domain allowlist"
                onChange={(e) => setPattern(e.target.value)}
              />
              <input
                value={patternNote}
                maxLength={160}
                placeholder="Catatan (opsional, mis. Tim QA)"
                aria-label="Catatan allowlist"
                onChange={(e) => setPatternNote(e.target.value)}
              />
              <button className="button primary" disabled={addingPattern || !pattern.trim()}>
                {addingPattern ? 'Menambah…' : 'Tambahkan'}
              </button>
            </div>
          </form>

          <div className="key-list">
            {allowlist === null ? (
              <p className="hint">Memuat allowlist…</p>
            ) : allowlist.length === 0 ? (
              <p className="hint">Belum ada email atau domain di allowlist.</p>
            ) : (
              allowlist.map((entry) => (
                <div key={entry.id} className="key-row">
                  <div className="key-info">
                    <strong>{entry.pattern}</strong>
                    <span className="key-meta">
                      {entry.note ? `${entry.note} · ` : ''}ditambahkan {new Date(entry.createdAt).toLocaleDateString('id-ID')}
                    </span>
                  </div>
                  <button type="button" className="button secondary danger-text" onClick={() => removeAllowlist(entry.id)}>
                    Hapus
                  </button>
                </div>
              ))
            )}
          </div>
        </section>
      </div>
    </main>
  );
}
