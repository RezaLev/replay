import React, { useEffect, useRef, useState } from 'react';
import { Icon } from './icons.tsx';
import UiDialog from './UiDialog.tsx';
import type { AuthUser, Project } from './types';
import { useBrandName } from './brand.ts';
import { version as APP_VERSION } from '../package.json';

interface SidebarProps {
  projects?: Project[];
  selected?: Project | null;
  onSelect?: (project: Project) => void;
  onShowAll?: () => void;
  onSettings?: () => void;
  onAdmin?: () => void;
  onGuide?: () => void;
  onChangelog?: () => void;
  onLogout?: () => void;
  onAddFolder?: () => void;
  onFolderAction?: (action: 'rename' | 'delete' | 'share' | 'notify', project: Project) => void;
  /** Opens Hapus otomatis for an own folder. */
  onRetention?: (project: Project) => void;
  /** Opens Proyek Timebox for an own folder. Only given while Timebox is connected. */
  onTimeboxProject?: (project: Project) => void;
  homeActive?: boolean;
  settingsActive?: boolean;
  adminActive?: boolean;
  guideActive?: boolean;
  changelogActive?: boolean;
  /** "Mulai di sini" item; null once the user closed the panel. */
  gettingStarted?: { count: number; total: number; open: boolean; onToggle: () => void } | null;
  user?: AuthUser | null;
  /** Desktop icon-rail mode (64px). Ignored on mobile, which keeps the drawer. */
  collapsed?: boolean;
  onToggleCollapsed?: () => void;
}

interface FolderMenuState {
  project: Project;
  left: number;
  top: number;
  openUp: boolean;
}

const FOLDER_COLORS = ['#F59E0B', '#8B5CF6', '#10B981', '#3B82F6', '#EC4899', '#14B8A6', '#F97316'];
/** Stable colour per folder for the sidebar dot. */
function folderColor(id: string): string {
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return FOLDER_COLORS[h % FOLDER_COLORS.length];
}

function LogoutDialog({ onCancel, onConfirm }: { onCancel: () => void; onConfirm: () => void }) {
  return <UiDialog className="ui-dialog" onClose={onCancel} aria-label="Konfirmasi keluar">
    <div className="ui-dialog-head"><div><span className="ui-dialog-eyebrow">Keluar</span><h2>Keluar dari akun?</h2></div></div>
    <div className="ui-dialog-body"><p className="ui-dialog-text">Sesi Anda akan diakhiri dan Anda perlu masuk lagi untuk membuka rekaman.</p></div>
    <div className="ui-dialog-foot">
      <button type="button" className="ui-btn" onClick={onCancel}>Batal</button>
      <button type="button" className="ui-btn ui-btn-primary" autoFocus onClick={onConfirm}>Keluar</button>
    </div>
  </UiDialog>;
}

export default function Sidebar({ projects = [], selected = null, onSelect, onShowAll, onSettings, onAdmin, onGuide, onChangelog, onLogout, onAddFolder, onFolderAction, onRetention, onTimeboxProject, homeActive, settingsActive = false, adminActive = false, guideActive = false, changelogActive = false, gettingStarted, user, collapsed = false, onToggleCollapsed }: SidebarProps) {
  const appName = useBrandName();
  const [menu, setMenu] = useState<FolderMenuState | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [confirmLogout, setConfirmLogout] = useState(false);
  const [foldersOpen, setFoldersOpen] = useState(true);
  const [tip, setTip] = useState<{ text: string; top: number } | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const ownedProjects = projects.filter((p) => p.access !== 'shared' && p.access !== 'admin');
  const sharedProjects = projects.filter((p) => p.access === 'shared');
  const otherProjects = projects.filter((p) => p.access === 'admin');
  const totalRuns = projects.reduce((n, p) => n + p.runs.filter((r) => !r.archivedAt).length, 0);
  const close = () => setDrawerOpen(false);

  function renderFolderRow(p: Project, canManage: boolean, showOwner = false) {
    const open = canManage && menu?.project.id === p.id;
    const hint = !canManage && p.ownerEmail ? `Dari ${p.ownerEmail}` : p.name;
    const sub = showOwner && p.ownerEmail ? p.ownerEmail : canManage && p.publicVisibility === 'public' ? 'Publik' : canManage && (p.sharedWithCount || 0) > 0 ? 'Dibagikan' : '';
    const hasMenu = canManage && !!onFolderAction;
    return (
      <div key={p.id} className={`sb-folder-row${open ? ' menu-open' : ''}${hasMenu ? ' has-menu' : ''}`}>
        <button
          type="button"
          title={collapsed ? undefined : hint}
          data-tip={hint}
          aria-label={p.name}
          className={`sb-folder${selected?.id === p.id ? ' active' : ''}${sub ? ' has-sub' : ''}`}
          onClick={() => { setDrawerOpen(false); onSelect?.(p); }}
        >
          <span className="sb-dot" aria-hidden="true" style={{ '--dot': folderColor(p.id) } as React.CSSProperties}>{(p.name.trim()[0] || '?').toUpperCase()}</span>
          <span className="sb-folder-text"><span>{p.name}</span>{sub && <small>{sub}</small>}</span>
          <small className="sb-count" aria-hidden="true">{p.runs.length}</small>
        </button>
        {hasMenu && (
          <button
            type="button"
            className={`sb-folder-more${open ? ' open' : ''}`}
            aria-label={`Kelola folder ${p.name}`}
            aria-expanded={open}
            aria-haspopup="menu"
            title="Kelola folder"
            onClick={(e) => toggleMenu(e, p)}
          >
            <Icon name="more" size={16} />
          </button>
        )}
      </div>
    );
  }

  useEffect(() => {
    if (!menu && !drawerOpen) return;
    const onDown = (e: PointerEvent) => {
      const target = e.target as Element | null;
      if (menu && !menuRef.current?.contains(target) && !target?.closest?.('.sb-folder-more')) setMenu(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMenu(null);
        setDrawerOpen(false);
      }
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('pointerdown', onDown); document.removeEventListener('keydown', onKey); };
  }, [menu, drawerOpen]);

  // Rail tooltip: one fixed element, since .sb-scroll clips overflow.
  function showTip(e: React.SyntheticEvent) {
    if (!collapsed || !window.matchMedia('(min-width: 901px)').matches) return;
    const el = (e.target as Element | null)?.closest?.('[data-tip]') as HTMLElement | null;
    if (!el) return setTip(null);
    const r = el.getBoundingClientRect();
    setTip({ text: el.dataset.tip || '', top: r.top + r.height / 2 });
  }

  function toggleMenu(e: React.MouseEvent<HTMLButtonElement>, project: Project) {
    e.stopPropagation();
    if (menu?.project.id === project.id) return setMenu(null);
    const rect = e.currentTarget.getBoundingClientRect();
    const openUp = rect.bottom + 260 > window.innerHeight;
    setMenu({
      project,
      left: Math.min(rect.left, window.innerWidth - 190),
      top: openUp ? rect.top - 4 : rect.bottom + 4,
      openUp,
    });
  }

  return <>
    <div className="app-mobilebar">
      <button type="button" className="sb-menu-btn" onClick={() => setDrawerOpen(o => !o)} aria-label={drawerOpen ? 'Tutup menu' : 'Buka menu'} aria-expanded={drawerOpen}>
        <Icon name={drawerOpen ? 'close' : 'menu'} size={18} />
      </button>
      <button type="button" className="sb-logo" onClick={() => { close(); onShowAll?.(); }} aria-label="Ke semua rekaman">
        <span className="sb-logo-mark"><Icon name="logo" size={20} /></span><span>{appName}</span>
      </button>
    </div>
    {drawerOpen && <div className="sidebar-backdrop" onClick={close} aria-hidden="true" />}
    <aside
      className={`app-sidebar${drawerOpen ? ' drawer-open' : ''}${collapsed ? ' is-rail' : ''}`}
      aria-label="Sidebar"
      onMouseOver={showTip}
      onFocus={showTip}
      onMouseLeave={() => setTip(null)}
      onBlur={() => setTip(null)}
    >
      <div className="sb-head">
        <button type="button" className="sb-logo" onClick={() => { close(); onShowAll?.(); }} aria-label="Ke semua rekaman" data-tip={appName}>
          <span className="sb-logo-mark"><Icon name="logo" size={20} /></span><span className="sb-logo-label">{appName}</span>
        </button>
        {onToggleCollapsed && (
          <button type="button" className="sb-menu-btn sb-toggle" onClick={() => { setTip(null); setMenu(null); onToggleCollapsed(); }} aria-label={collapsed ? 'Perluas sidebar' : 'Ciutkan sidebar'} aria-expanded={!collapsed} data-tip={collapsed ? 'Perluas sidebar' : 'Ciutkan sidebar'}>
            <Icon name="panel-left" size={16} />
          </button>
        )}
        <button type="button" className="sb-menu-btn sb-close" onClick={close} aria-label="Tutup menu"><Icon name="close" size={16} /></button>
      </div>
      <hr className="sb-divider" />
      <div className="sb-scroll" onScroll={() => menu && setMenu(null)}>
        <nav className="sb-nav" aria-label="Navigasi utama">
          <button type="button" aria-label="Semua rekaman" data-tip="Semua rekaman" className={`sb-link${(homeActive ?? (!selected && !settingsActive && !adminActive && !guideActive && !changelogActive)) ? ' active' : ''}`} onClick={() => { close(); onShowAll?.(); }}>
            <Icon name="library" size={15} /><span>Semua rekaman</span><small className="sb-count" aria-hidden="true">{totalRuns}</small>
          </button>
        </nav>
        <div className="sb-parent-row">
          <button type="button" className="sb-link sb-parent" aria-expanded={foldersOpen} onClick={() => setFoldersOpen((o) => !o)}>
            <Icon name="folder" size={15} /><span>Folder saya</span><Icon name="chevron" size={14} />
          </button>
          {onAddFolder && <button type="button" className="sb-add" onClick={() => { close(); onAddFolder(); }} aria-label="Tambah folder" title="Tambah folder"><Icon name="plus" size={14} /></button>}
        </div>
        {foldersOpen && <div className="sb-nav sb-children">{ownedProjects.map((p) => renderFolderRow(p, true))}</div>}
        {sharedProjects.length > 0 && (
          <>
            <hr className="sb-divider" />
            <div className="sb-section"><span>Dibagikan ke saya</span></div>
            <div className="sb-nav">{sharedProjects.map((p) => renderFolderRow(p, false))}</div>
          </>
        )}
        {otherProjects.length > 0 && (
          <>
            <hr className="sb-divider" />
            <div className="sb-section"><span>Semua pengguna</span></div>
            <div className="sb-nav">{otherProjects.map((p) => renderFolderRow(p, false, true))}</div>
          </>
        )}
        {user?.role === 'admin' && onAdmin && (
          <>
            <hr className="sb-divider" />
            <div className="sb-section"><span>Admin</span></div>
            <div className="sb-nav">
              <button type="button" aria-label="Pengguna &amp; akses" data-tip="Pengguna &amp; akses" className={`sb-link${adminActive ? ' active' : ''}`} onClick={() => { close(); onAdmin(); }}>
                <Icon name="users" size={15} /><span>Pengguna &amp; akses</span>
              </button>
            </div>
          </>
        )}
      </div>
      {tip && collapsed && <div className="sb-tip" role="presentation" style={{ top: `${tip.top}px` }}>{tip.text}</div>}
      {menu && <div ref={menuRef} className={`record-dropdown folder-dropdown${menu.openUp ? ' up-fixed' : ''}`} role="menu" style={{ left: `${menu.left}px`, top: `${menu.top}px` }}>
        <button type="button" role="menuitem" onClick={() => { const p = menu.project; setMenu(null); close(); onFolderAction?.('share', p); }}><Icon name="share" size={15} /><span>Bagikan folder</span></button>
        {/* no access field = local dev mode, which has no email */}
        {menu.project.access === 'owner' && <button type="button" role="menuitem" onClick={() => { const p = menu.project; setMenu(null); close(); onFolderAction?.('notify', p); }}><Icon name="mail" size={15} /><span>Notifikasi email</span></button>}
        <button type="button" role="menuitem" onClick={() => { const p = menu.project; setMenu(null); close(); onFolderAction?.('rename', p); }}><Icon name="edit" size={15} /><span>Ubah nama</span></button>
        {onRetention && menu.project.retentionDays !== undefined && <button type="button" role="menuitem" onClick={() => { const p = menu.project; setMenu(null); close(); onRetention(p); }}><Icon name="timer" size={15} /><span>Hapus otomatis</span></button>}
        {onTimeboxProject && menu.project.access === 'owner' && <button type="button" role="menuitem" onClick={() => { const p = menu.project; setMenu(null); close(); onTimeboxProject(p); }}><Icon name="circle-check" size={15} /><span>Proyek Timebox</span></button>}
        <div className="record-menu-sep" role="separator" />
        <button type="button" role="menuitem" className="danger" onClick={() => { const p = menu.project; setMenu(null); close(); onFolderAction?.('delete', p); }}><Icon name="trash" size={15} /><span>Hapus folder</span></button>
      </div>}
      <nav className="sb-nav sb-bottom-nav" aria-label="Bantuan dan pengaturan">
        {gettingStarted && <button type="button" aria-label={`Mulai di sini, ${gettingStarted.count} dari ${gettingStarted.total} selesai`} aria-expanded={gettingStarted.open} data-tip={`Mulai di sini · ${gettingStarted.count}/${gettingStarted.total}`} className={`sb-link${gettingStarted.open ? ' active' : ''}`} onClick={() => { close(); gettingStarted.onToggle(); }}>
          <Icon name="list-checks" size={15} /><span>Mulai di sini</span><small className="sb-count" aria-hidden="true">{gettingStarted.count}/{gettingStarted.total}</small>
        </button>}
        {onGuide && <button type="button" aria-label="Panduan" data-tip="Panduan" className={`sb-link${guideActive ? ' active' : ''}`} onClick={() => { close(); onGuide(); }}>
          <Icon name="guide" size={15} /><span>Panduan</span>
        </button>}
        {onSettings && <button type="button" aria-label="Pengaturan" data-tip="Pengaturan" className={`sb-link${settingsActive ? ' active' : ''}`} onClick={() => { close(); onSettings(); }}>
          <Icon name="settings" size={15} /><span>Pengaturan</span>
        </button>}
        {onChangelog && <button type="button" aria-label={`Changelog, versi ${APP_VERSION}`} data-tip={`Changelog · v${APP_VERSION}`} className={`sb-link${changelogActive ? ' active' : ''}`} onClick={() => { close(); onChangelog(); }}>
          <Icon name="sparkles" size={15} /><span>Changelog</span><small className="sb-version">v{APP_VERSION}</small>
        </button>}
      </nav>
      <div className="sb-me-wrap">
        <button type="button" className={`sb-me${settingsActive ? ' active' : ''}`} onClick={() => { close(); onSettings?.(); }} aria-label="Buka profil dan pengaturan" data-tip={user?.email || 'Pengaturan'} title={collapsed ? undefined : 'Pengaturan'}>
          <span className="ui-avatar">{(user?.email || 'R').slice(0, 1)}</span>
          <span className="sb-me-text"><strong>{user?.email || 'Replay lokal'}</strong><small>{user ? `${user.role === 'admin' ? 'Admin' : 'Pengguna'} · Pengaturan` : 'Pengaturan'}</small></span>
        </button>
        {onLogout && <button type="button" className="sb-logout" onClick={() => setConfirmLogout(true)} aria-label="Keluar" data-tip="Keluar" title={collapsed ? undefined : 'Keluar'}><Icon name="logout" size={16} /></button>}
      </div>
    </aside>
    {confirmLogout && onLogout && <LogoutDialog onCancel={() => setConfirmLogout(false)} onConfirm={() => { setConfirmLogout(false); onLogout(); }} />}
  </>;
}
