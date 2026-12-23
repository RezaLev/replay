import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useDebounced } from './useDebounced.ts';
import './styles/admin.css';
import { Icon, type IconName } from './icons.tsx';
import UiDialog from './UiDialog.tsx';
import PasswordInput from './PasswordInput.tsx';
import { PageTitle } from './TopBar.tsx';
import type { AuthUser, RegistrationMode, UserRole, UserStatus } from './types';
import { useAuthConfig } from './brand.ts';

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

const MODE_ICONS: Record<RegistrationMode, IconName> = { public: 'globe', private: 'lock' };
const TAB_ICONS: Record<AdminTab, IconName> = { active: 'users', pending: 'hourglass', blocked: 'ban', registration: 'shield-check' };

const MODE_LABELS: Record<RegistrationMode, { title: string; desc: string }> = {
  public: {
    title: 'Public',
    desc: 'Tombol Daftar tampil di halaman login. Kalau allowlist di bawah berisi, hanya email yang cocok yang boleh daftar.',
  },
  private: {
    title: 'Private',
    desc: 'Tombol Daftar disembunyikan. Akun hanya dibuat oleh admin, lewat undangan email atau langsung.',
  },
};

type AdminTab = 'active' | 'pending' | 'blocked' | 'registration';

export default function Admin({ user, onNotify }: AdminProps) {
  const [users, setUsers] = useState<AdminUser[] | null>(null);
  const [allowlist, setAllowlist] = useState<AllowlistEntry[] | null>(null);
  const [regMode, setRegMode] = useState<RegistrationMode>('private');
  const authConfig = useAuthConfig();
  const [addMethod, setAddMethod] = useState<'invite' | 'password'>('invite');
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebounced(search);
  const [error, setError] = useState('');

  const [newEmail, setNewEmail] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newRole, setNewRole] = useState<UserRole>('user');
  const [requireActivation, setRequireActivation] = useState(false);
  const [creating, setCreating] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [createError, setCreateError] = useState('');
  const [noEmail, setNoEmail] = useState(false);
  const [tab, setTab] = useState<AdminTab>('active');
  const [menu, setMenu] = useState<{ id: string; top: number; bottom: number; right: number } | null>(null);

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
      setRegMode(ad.registrationMode === 'public' || ud.registrationMode === 'public' ? 'public' : 'private');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memuat data admin.');
    }
  }

  useEffect(() => {
    refresh();
  }, []);

  const menuRef = useRef<HTMLDivElement>(null);
  const menuTrigger = useRef<HTMLElement | null>(null);
  const menuId = menu?.id;

  function closeMenu(restoreFocus = false) {
    setMenu(null);
    if (restoreFocus) menuTrigger.current?.focus();
  }

  // Position the menu once measured: below the trigger if it fits, else flipped above; clamped to the viewport.
  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!menu || !el) return;
    const M = 8;
    const { width, height } = el.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let top = menu.bottom + 4;
    if (top + height > vh - M) top = menu.top - height - 4;
    top = Math.max(M, Math.min(top, vh - M - height));
    const left = Math.max(M, Math.min(menu.right - width, vw - M - width));
    el.style.top = `${top}px`;
    el.style.left = `${left}px`;
    el.style.visibility = 'visible';
  }, [menu]);

  // Focus the first enabled item when the menu opens.
  useEffect(() => {
    if (menuId) menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled)')?.focus();
  }, [menuId]);

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeMenu(true);
    };
    const onDown = (e: MouseEvent) => {
      if (!(e.target as HTMLElement).closest('.adm-menu, .adm-more')) close();
    };
    const onScroll = (e: Event) => {
      if (!menuRef.current?.contains(e.target as Node)) close();
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onDown);
    document.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', close);
    };
  }, [menu]);

  function onMenuKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    if (e.key === 'Tab') return closeMenu();
    const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)'));
    if (!items.length) return;
    const i = items.indexOf(document.activeElement as HTMLElement);
    const next = e.key === 'ArrowDown' ? items[(i + 1) % items.length]
      : e.key === 'ArrowUp' ? items[(i - 1 + items.length) % items.length]
        : e.key === 'Home' ? items[0] : e.key === 'End' ? items[items.length - 1] : null;
    if (next) { e.preventDefault(); next.focus(); }
  }

  if (user?.role !== 'admin') {
    return (
      <main className="adm-page">
        <PageTitle title="Pengguna & akses" />
        <div className="ui-empty">
          <strong>Akses ditolak</strong>
          <p>Halaman ini hanya tersedia untuk administrator.</p>
        </div>
      </main>
    );
  }

  async function createUser(e: React.FormEvent) {
    e.preventDefault();
    setCreating(true);
    setCreateError('');
    setNoEmail(false);
    try {
      const res = await fetch('/api/admin/users', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          addMethod === 'invite' && authConfig.email
            ? { email: newEmail, role: newRole, invite: true }
            : { email: newEmail, password: newPassword, role: newRole, requireActivation },
        ),
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 503) {
        setNoEmail(true);
        throw Error(data.error || 'Layanan email belum dikonfigurasi.');
      }
      if (!res.ok) throw Error(data.error || 'Gagal menambah pengguna.');
      setNewEmail('');
      setNewPassword('');
      setNewRole('user');
      onNotify?.(
        addMethod === 'invite' && authConfig.email
          ? `Undangan dikirim ke ${newEmail}.`
          : requireActivation
            ? 'Pengguna ditambahkan dan email aktivasi dikirim.'
            : 'Pengguna aktif ditambahkan.',
      );
      setAddOpen(false);
      await refresh();
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : 'Gagal menambah pengguna.');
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

  async function resendInvite(target: AdminUser) {
    setBusyId(target.id);
    setError('');
    try {
      const res = await fetch(`/api/admin/users/${encodeURIComponent(target.id)}/invite`, { method: 'POST' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw Error(data.error || 'Gagal mengirim undangan.');
      onNotify?.(`Undangan dikirim ulang ke ${target.email}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal mengirim undangan.');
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

  const all = users || [];
  const counts = {
    active: all.filter((u) => u.status === 'active').length,
    pending: all.filter((u) => u.status === 'pending').length,
    blocked: all.filter((u) => u.status === 'blocked').length,
  };
  const q = debouncedSearch.trim().toLowerCase();
  const visibleUsers = all.filter(
    (u) =>
      // a typed query searches all users regardless of the active tab
      (q || u.status === tab) &&
      (!q || u.email.toLowerCase().includes(q) || u.role.includes(q) || u.status.includes(q)),
  );
  const menuUser = menu ? all.find((u) => u.id === menu.id) || null : null;

  const TABS: { key: AdminTab; label: string; count?: number }[] = [
    { key: 'active', label: 'Pengguna', count: counts.active },
    { key: 'pending', label: 'Menunggu aktivasi', count: counts.pending },
    { key: 'blocked', label: 'Diblokir', count: counts.blocked },
    { key: 'registration', label: 'Pendaftaran' },
  ];
  const EMPTY: Record<string, string> = {
    active: 'Tidak ada pengguna aktif yang cocok.',
    pending: 'Tidak ada pengguna yang menunggu aktivasi.',
    blocked: 'Tidak ada pengguna yang diblokir.',
  };

  function openMenu(e: React.MouseEvent<HTMLButtonElement>, id: string) {
    if (menu?.id === id) {
      closeMenu(true);
      return;
    }
    menuTrigger.current = e.currentTarget;
    const r = e.currentTarget.getBoundingClientRect();
    setMenu({ id, top: r.top, bottom: r.bottom, right: r.right });
  }

  function openAdd() {
    setCreateError('');
    setNoEmail(false);
    setAddMethod(authConfig.email ? 'invite' : 'password');
    setAddOpen(true);
  }

  const colSpan = 5;

  return (
    <main className="adm-page adm-users-page">
      <PageTitle
        title="Pengguna & akses"
        subtitle="Kelola pengguna, kebijakan pendaftaran, dan allowlist."
        actions={(
          <button type="button" className="ui-btn ui-btn-primary" onClick={openAdd}>
            <Icon name="user-plus" size={16} /> Tambah pengguna
          </button>
        )}
      />

      <div className="adm-tabs" role="tablist" aria-label="Bagian administrasi">
        {TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={tab === t.key}
            className={tab === t.key ? 'on' : ''}
            onClick={() => {
              setTab(t.key);
              setMenu(null);
            }}
          >
            <Icon name={TAB_ICONS[t.key]} size={16} />
            {t.label}
            {t.count !== undefined && <span className="ui-count" aria-hidden="true">{users ? t.count : '–'}</span>}
          </button>
        ))}
      </div>

      {tab !== 'registration' && <div className="adm-toolbar">
        <label className="adm-search">
          <Icon name="search" size={15} />
          <input
            type="search"
            className="ui-input"
            value={search}
            placeholder="Cari email…"
            aria-label="Cari pengguna"
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
        {users && <span className="adm-summary">{visibleUsers.length} pengguna</span>}
      </div>}

      {error && (
        <p className="ui-callout ui-callout-bad adm-error" role="alert">
          {error}
        </p>
      )}

      {tab !== 'registration' && (
        <section className="adm-section">
          {users === null ? (
            <div className="adm-skeleton" aria-busy="true">
              <span className="ui-skeleton" />
              <span className="ui-skeleton" />
              <span className="ui-skeleton" />
            </div>
          ) : visibleUsers.length === 0 ? (
            <div className="ui-empty">
              <p>{q ? 'Tidak ada pengguna yang cocok.' : EMPTY[tab]}</p>
            </div>
          ) : (
            <table className="ui-table adm-table">
              <thead>
                <tr>
                  <th>Pengguna</th>
                  <th>Peran</th>
                  <th>Status</th>
                  <th className="ui-num">Folder</th>
                  <th aria-label="Aksi" />
                </tr>
              </thead>
              <tbody>
                {visibleUsers.map((u) => {
                  const isSelf = u.id === user?.id;
                  const busy = busyId === u.id;
                  return (
                    <React.Fragment key={u.id}>
                      <tr className={u.status === 'blocked' ? 'adm-blocked' : ''}>
                        <td>
                          <div className="adm-user">
                            <span className="ui-avatar" aria-hidden="true">
                              {u.email.slice(0, 1)}
                            </span>
                            <div className="adm-user-text">
                              <strong>
                                {u.email}
                                {isSelf && <span className="adm-self"> (Anda)</span>}
                              </strong>
                              <small>
                                {u.blockedReason
                                  ? `Alasan blokir: ${u.blockedReason}`
                                  : `Bergabung ${new Date(u.createdAt).toLocaleDateString('id-ID')}`}
                              </small>
                            </div>
                          </div>
                        </td>
                        <td>
                          <span className={`ui-badge ui-badge-nodot ${u.role === 'admin' ? 'ui-badge-accent' : 'ui-badge-muted'}`}>
                            {u.role === 'admin' ? 'Admin' : 'User'}
                          </span>
                        </td>
                        <td>
                          <span
                            className={`ui-badge ${u.status === 'active' ? 'ui-badge-ok' : u.status === 'pending' ? 'ui-badge-warn' : 'ui-badge-bad'}`}
                          >
                            {STATUS_LABELS[u.status]}
                          </span>
                        </td>
                        <td className="ui-num">{u.projectCount}</td>
                        <td className="adm-actions">
                          <button
                            type="button"
                            className="ui-btn ui-btn-ghost ui-btn-icon adm-more"
                            aria-label={`Aksi untuk ${u.email}`}
                            aria-haspopup="menu"
                            aria-expanded={menu?.id === u.id}
                            disabled={busy}
                            onClick={(e) => openMenu(e, u.id)}
                          >
                            <Icon name="more" size={16} />
                          </button>
                        </td>
                      </tr>

                      {blockTarget?.id === u.id && (
                        <tr className="adm-inline-tr">
                          <td colSpan={colSpan}>
                            <div className="adm-inline">
                              <div>
                                <strong>Blokir {blockTarget.email}</strong>
                                <p>Semua sesi aktif dan API key pengguna ini akan otomatis ditolak.</p>
                              </div>
                              <div className="adm-inline-row">
                                <input
                                  className="ui-input"
                                  value={blockReason}
                                  maxLength={200}
                                  placeholder="Alasan blokir (opsional)"
                                  aria-label="Alasan blokir"
                                  autoFocus
                                  onChange={(e) => setBlockReason(e.target.value)}
                                />
                                <button type="button" className="ui-btn" onClick={() => setBlockTarget(null)}>
                                  Batal
                                </button>
                                <button
                                  type="button"
                                  className="ui-btn ui-btn-danger ui-btn-primary"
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
                          </td>
                        </tr>
                      )}

                      {resetTarget?.id === u.id && (
                        <tr className="adm-inline-tr">
                          <td colSpan={colSpan}>
                            <div className="adm-inline">
                              <div>
                                <strong>Atur kata sandi baru untuk {resetTarget.email}</strong>
                                <p>Pengguna akan diminta masuk ulang dengan kata sandi baru.</p>
                              </div>
                              <div className="adm-inline-row">
                                <PasswordInput
                className="ui-input"
                                  minLength={8}
                                  maxLength={200}
                                  value={resetPass}
                                  placeholder="Kata sandi baru (min. 8 karakter)"
                                  aria-label="Kata sandi baru"
                                  autoComplete="new-password"
                                  autoFocus
                                  onChange={(e) => setResetPass(e.target.value)}
                                />
                                <button type="button" className="ui-btn" onClick={() => setResetTarget(null)}>
                                  Batal
                                </button>
                                <button
                                  type="button"
                                  className="ui-btn ui-btn-primary"
                                  disabled={resetPass.length < 8 || busyId === resetTarget.id}
                                  onClick={() =>
                                    patchUser(resetTarget, { newPassword: resetPass }, `Kata sandi ${resetTarget.email} diperbarui.`)
                                  }
                                >
                                  Simpan sandi
                                </button>
                              </div>
                            </div>
                          </td>
                        </tr>
                      )}

                      {confirmDeleteId === u.id && (
                        <tr className="adm-inline-tr">
                          <td colSpan={colSpan}>
                            <div className="adm-inline adm-inline-danger">
                              <div>
                                <strong>Hapus {u.email}?</strong>
                                <p>Akun dan datanya akan dihapus permanen.</p>
                              </div>
                              <div className="adm-inline-row">
                                <button type="button" className="ui-btn" onClick={() => setConfirmDeleteId(null)}>
                                  Batal
                                </button>
                                <button
                                  type="button"
                                  className="ui-btn ui-btn-danger ui-btn-primary"
                                  disabled={busy}
                                  onClick={() => removeUser(u)}
                                >
                                  Ya, hapus
                                </button>
                              </div>
                            </div>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          )}
        </section>
      )}

      {tab === 'registration' && (
        <section className="adm-section adm-reg">
          <div>
            <h2 className="adm-h2">Kebijakan pendaftaran</h2>
            <p className="adm-sub">Kontrol siapa yang dapat mendaftar mandiri melalui halaman /login.</p>
            <div className="adm-modes" role="radiogroup" aria-label="Mode pendaftaran">
              {(Object.entries(MODE_LABELS) as [RegistrationMode, { title: string; desc: string }][]).map(([mode, info]) => (
                <label key={mode} className={`adm-mode${regMode === mode ? ' on' : ''}`}>
                  <span className="adm-mode-icon" aria-hidden="true"><Icon name={MODE_ICONS[mode]} size={18} /></span>
                  <input type="radio" name="registrationMode" checked={regMode === mode} onChange={() => updateRegistrationMode(mode)} />
                  <span>
                    <strong>{info.title}</strong>
                    <small>{info.desc}</small>
                  </span>
                </label>
              ))}
            </div>
          </div>

          <div>
            <h2 className="adm-h2">Allowlist</h2>
            <p className="adm-sub">Berlaku di mode Public. Kalau kosong, semua email boleh mendaftar; kalau berisi, hanya email atau domain di bawah ini.</p>
            <form className="adm-allow-form" onSubmit={addAllowlist}>
              <input
                className="ui-input"
                value={pattern}
                required
                placeholder="Email atau domain (mis. @example.com atau user@gmail.com)"
                aria-label="Pola email atau domain allowlist"
                onChange={(e) => setPattern(e.target.value)}
              />
              <input
                className="ui-input"
                value={patternNote}
                maxLength={160}
                placeholder="Catatan (opsional, mis. Tim QA)"
                aria-label="Catatan allowlist"
                onChange={(e) => setPatternNote(e.target.value)}
              />
              <button className="ui-btn ui-btn-primary" disabled={addingPattern || !pattern.trim()}>
                {addingPattern ? 'Menambah…' : 'Tambahkan'}
              </button>
            </form>

            <div className="adm-allow-list">
              {allowlist === null ? (
                <p className="adm-muted">Memuat allowlist…</p>
              ) : allowlist.length === 0 ? (
                <p className="adm-muted">Belum ada email atau domain di allowlist.</p>
              ) : (
                allowlist.map((entry) => (
                  <div key={entry.id} className="adm-allow-row">
                    <span className={`adm-allow-kind${entry.pattern.startsWith('@') ? ' is-domain' : ''}`} aria-hidden="true"><Icon name={entry.pattern.startsWith('@') ? 'globe' : 'mail'} size={16} /></span>
                    <div className="adm-allow-text">
                      <strong>{entry.pattern} <span className="ui-badge ui-badge-nodot ui-badge-muted">{entry.pattern.startsWith('@') ? 'Domain' : 'Email'}</span></strong>
                      <small>
                        {entry.note ? `${entry.note} · ` : ''}ditambahkan {new Date(entry.createdAt).toLocaleDateString('id-ID')}
                      </small>
                    </div>
                    <button
                      type="button"
                      className="ui-btn ui-btn-ghost ui-btn-danger"
                      aria-label={`Hapus ${entry.pattern}`}
                      onClick={() => removeAllowlist(entry.id)}
                    >
                      <Icon name="trash" size={15} />Hapus
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>
        </section>
      )}

      {menu && menuUser && (
        <div ref={menuRef} className="ui-menu adm-menu" role="menu" style={{ top: 0, left: 0, right: 'auto', visibility: 'hidden' }} onKeyDown={onMenuKeyDown}>
          {(() => {
            const u = menuUser;
            const isSelf = u.id === user?.id;
            const run = (fn: () => void) => () => {
              closeMenu(true);
              fn();
            };
            const nextRole = u.role === 'admin' ? 'user' : 'admin';
            return (
              <>
                <button
                  type="button"
                  role="menuitem"
                  disabled={isSelf}
                  onClick={run(() => patchUser(u, { role: nextRole }, `Role ${u.email} diubah ke ${nextRole}.`))}
                >
                  {u.role === 'admin' ? 'Jadikan User' : 'Jadikan Admin'}
                </button>
                {u.status === 'pending' && authConfig.email && (
                  <button type="button" role="menuitem" onClick={run(() => resendInvite(u))}>
                    Kirim ulang undangan
                  </button>
                )}
                {u.status === 'pending' && (
                  <button type="button" role="menuitem" onClick={run(() => patchUser(u, { status: 'active' }, `Akun ${u.email} diaktifkan.`))}>
                    Aktifkan manual
                  </button>
                )}
                <button
                  type="button"
                  role="menuitem"
                  onClick={run(() => {
                    setBlockTarget(null);
                    setConfirmDeleteId(null);
                    setResetTarget(u);
                    setResetPass('');
                  })}
                >
                  Atur kata sandi
                </button>
                <div className="ui-menu-sep" />
                {u.status !== 'blocked' ? (
                  <button
                    type="button"
                    role="menuitem"
                    className="ui-danger"
                    disabled={isSelf}
                    onClick={run(() => {
                      setResetTarget(null);
                      setConfirmDeleteId(null);
                      setBlockTarget(u);
                      setBlockReason('');
                    })}
                  >
                    Blokir
                  </button>
                ) : (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={run(() => patchUser(u, { status: 'active', blockedReason: '' }, `Blokir ${u.email} dibuka.`))}
                  >
                    Buka blokir
                  </button>
                )}
                <button
                  type="button"
                  role="menuitem"
                  className="ui-danger"
                  disabled={isSelf}
                  onClick={run(() => {
                    setResetTarget(null);
                    setBlockTarget(null);
                    setConfirmDeleteId(u.id);
                  })}
                >
                  Hapus
                </button>
              </>
            );
          })()}
        </div>
      )}

      <UiDialog open={addOpen} className="ui-dialog" aria-label="Tambah pengguna" onClose={() => setAddOpen(false)}>
        <form onSubmit={createUser}>
          <div className="ui-dialog-head">
            <h2>Tambah pengguna</h2>
            <button type="button" className="ui-btn ui-btn-ghost ui-btn-icon" aria-label="Tutup" onClick={() => setAddOpen(false)}>
              <Icon name="close" size={16} />
            </button>
          </div>
          <div className="ui-dialog-body adm-form">
            <div className="ui-seg adm-add-seg" role="tablist" aria-label="Cara menambah pengguna">
              <button type="button" role="tab" aria-selected={addMethod === 'invite'} onClick={() => setAddMethod('invite')}>
                Undang lewat email
              </button>
              <button type="button" role="tab" aria-selected={addMethod === 'password'} onClick={() => setAddMethod('password')}>
                Buat dengan kata sandi
              </button>
            </div>
            <p className="adm-sub">
              {addMethod === 'invite'
                ? 'Pengguna menerima email undangan, lalu membuat kata sandi sendiri atau masuk dengan Google.'
                : 'Anda menentukan kata sandi awal dan memberikannya ke pengguna.'}
            </p>
            {addMethod === 'invite' && !authConfig.email && (
              <div className="ui-callout ui-callout-warn" role="alert">
                Email belum dikonfigurasi di server (RESEND_API_KEY atau SMTP), jadi undangan tidak bisa dikirim. Gunakan “Buat dengan kata sandi”.
              </div>
            )}
            <label className="adm-field">
              <span>Email</span>
              <input
                className="ui-input"
                type="email"
                required
                placeholder="nama@example.com"
                value={newEmail}
                onChange={(e) => setNewEmail(e.target.value)}
              />
            </label>
            {addMethod === 'password' && (
              <label className="adm-field">
                <span>Kata sandi awal</span>
                <PasswordInput
                  className="ui-input"
                  required
                  minLength={8}
                  maxLength={200}
                  autoComplete="new-password"
                  placeholder="Minimal 8 karakter"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                />
              </label>
            )}
            <label className="adm-field">
              <span>Role</span>
              <select className="ui-input" value={newRole} onChange={(e) => setNewRole(e.target.value as UserRole)}>
                <option value="user">User</option>
                <option value="admin">Admin</option>
              </select>
            </label>
            {addMethod === 'password' && authConfig.email && (
              <label className="adm-check">
                <input type="checkbox" checked={requireActivation} onChange={(e) => setRequireActivation(e.target.checked)} />
                <span>Kirim email aktivasi (status pending sampai diklik)</span>
              </label>
            )}
            {noEmail && (
              <div className="ui-callout ui-callout-warn" role="alert">
                Email belum dikonfigurasi di server, jadi email aktivasi tidak bisa dikirim. Matikan opsi “Kirim email aktivasi” untuk
                menambahkan pengguna dan langsung mengaktifkannya.
                {requireActivation && (
                  <div>
                    <button type="button" className="ui-btn adm-callout-btn" onClick={() => { setRequireActivation(false); setNoEmail(false); setCreateError(''); }}>
                      Aktifkan langsung tanpa email
                    </button>
                  </div>
                )}
              </div>
            )}
            {createError && !noEmail && (
              <p className="ui-callout ui-callout-bad" role="alert">
                {createError}
              </p>
            )}
          </div>
          <div className="ui-dialog-foot">
            <button type="button" className="ui-btn" onClick={() => setAddOpen(false)}>
              Batal
            </button>
            <button className="ui-btn ui-btn-primary" disabled={creating || (addMethod === 'invite' && !authConfig.email)}>
              {creating ? 'Menyimpan…' : addMethod === 'invite' ? 'Kirim undangan' : 'Tambah pengguna'}
            </button>
          </div>
        </form>
      </UiDialog>
    </main>
  );
}
