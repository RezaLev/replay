import React, { useEffect, useRef, useState } from 'react';
import { Icon } from './icons.tsx';
import type { AuthUser, Project } from './types';

interface SidebarProps {
  projects?: Project[];
  selected?: Project | null;
  onSelect?: (project: Project) => void;
  onShowAll?: () => void;
  onSettings?: () => void;
  onAdmin?: () => void;
  onGuide?: () => void;
  onLogout?: () => void;
  onAddFolder?: () => void;
  onFolderAction?: (action: 'rename' | 'delete' | 'share', project: Project) => void;
  homeActive?: boolean;
  settingsActive?: boolean;
  adminActive?: boolean;
  guideActive?: boolean;
  user?: AuthUser | null;
}

interface FolderMenuState {
  project: Project;
  left: number;
  top: number;
  openUp: boolean;
}

export default function Sidebar({ projects = [], selected = null, onSelect, onShowAll, onSettings, onAdmin, onGuide, onLogout, onAddFolder, onFolderAction, homeActive, settingsActive = false, adminActive = false, guideActive = false, user }: SidebarProps) {
  const [menu, setMenu] = useState<FolderMenuState | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const ownedProjects = projects.filter((p) => p.access !== 'shared' && p.access !== 'admin');
  const sharedProjects = projects.filter((p) => p.access === 'shared');
  const otherProjects = projects.filter((p) => p.access === 'admin');

  function renderFolderRow(p: Project, canManage: boolean) {
    const open = canManage && menu?.project.id === p.id;
    const hint = !canManage && p.ownerEmail ? `Dari ${p.ownerEmail}` : p.name;
    return (
      <div key={p.id} className={`side-folder-row${open ? ' menu-open' : ''}`}>
        <button
          type="button"
          title={hint}
          className={`side-folder${selected?.id === p.id ? ' active' : ''}`}
          onClick={() => { setDrawerOpen(false); onSelect?.(p); }}
        >
          <span>{p.name}</span>
          <small>{p.runs.length}</small>
        </button>
        {canManage && onFolderAction && (
          <button
            type="button"
            className={`side-folder-more${open ? ' open' : ''}`}
            aria-label={`Kelola folder ${p.name}`}
            aria-expanded={open}
            aria-haspopup="menu"
            title="Kelola folder"
            onClick={(e) => toggleMenu(e, p)}
          >
            ⋯
          </button>
        )}
      </div>
    );
  }

  useEffect(() => {
    if (!menu && !drawerOpen) return;
    const onDown = (e: PointerEvent) => {
      const target = e.target as Element | null;
      if (menu && !menuRef.current?.contains(target) && !target?.closest?.('.side-folder-more')) setMenu(null);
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

  function toggleMenu(e: React.MouseEvent<HTMLButtonElement>, project: Project) {
    e.stopPropagation();
    if (menu?.project.id === project.id) return setMenu(null);
    const rect = e.currentTarget.getBoundingClientRect();
    const openUp = rect.bottom + 110 > window.innerHeight;
    setMenu({
      project,
      left: Math.min(rect.left, window.innerWidth - 190),
      top: openUp ? rect.top - 4 : rect.bottom + 4,
      openUp,
    });
  }

  return <>
    {drawerOpen && <div className="sidebar-backdrop" onClick={() => setDrawerOpen(false)} aria-hidden="true" />}
    <aside className={`library-sidebar${drawerOpen ? ' drawer-open' : ''}`}>
      <div className="sidebar-head">
        <button type="button" className="sidebar-menu-btn" onClick={() => setDrawerOpen(o => !o)} aria-label={drawerOpen ? 'Tutup menu' : 'Buka menu'} aria-expanded={drawerOpen}>
          <Icon name={drawerOpen ? 'close' : 'menu'} size={18} />
        </button>
        <button type="button" className="library-logo" onClick={() => { setDrawerOpen(false); onShowAll?.(); }} aria-label="Ke semua rekaman">
          <span className="brandmark">▶</span><strong>Replay</strong>
        </button>
      </div>
      <div className="sidebar-caption">Ruang pengujian</div>
      <nav aria-label="Navigasi utama">
        <button className={`side-link${(homeActive ?? (!selected && !settingsActive && !adminActive && !guideActive)) ? ' active' : ''}`} onClick={() => { setDrawerOpen(false); onShowAll?.(); }}>
          <Icon name="library" /><span>Semua rekaman</span>
        </button>
        {user?.role === 'admin' && onAdmin && (
          <button className={`side-link${adminActive ? ' active' : ''}`} onClick={() => { setDrawerOpen(false); onAdmin(); }}>
            <Icon name="users" /><span>Kelola pengguna</span>
          </button>
        )}
        {onGuide && <button className={`side-link${guideActive ? ' active' : ''}`} onClick={() => { setDrawerOpen(false); onGuide(); }}>
          <Icon name="guide" /><span>Panduan</span>
        </button>}
      </nav>
      <div className="sidebar-caption sidebar-caption-row">
        <span>Folder saya</span>
        {onAddFolder && <button type="button" className="sidebar-add" onClick={() => { setDrawerOpen(false); onAddFolder(); }} aria-label="Tambah folder" title="Tambah folder"><Icon name="plus" size={14} /></button>}
      </div>
      <div className="sidebar-folders" onScroll={() => menu && setMenu(null)}>
        {ownedProjects.map((p) => renderFolderRow(p, true))}
        {sharedProjects.length > 0 && (
          <>
            <div className="sidebar-caption sidebar-subcaption">Dibagikan ke saya</div>
            {sharedProjects.map((p) => renderFolderRow(p, false))}
          </>
        )}
        {otherProjects.length > 0 && (
          <>
            <div className="sidebar-caption sidebar-subcaption">Semua pengguna</div>
            {otherProjects.map((p) => renderFolderRow(p, false))}
          </>
        )}
      </div>
      {menu && <div ref={menuRef} className={`record-dropdown folder-dropdown${menu.openUp ? ' up-fixed' : ''}`} role="menu" style={{ left: `${menu.left}px`, top: `${menu.top}px` }}>
        <button type="button" role="menuitem" onClick={() => { const p = menu.project; setMenu(null); setDrawerOpen(false); onFolderAction?.('share', p); }}><Icon name="share" size={15} /><span>Bagikan folder</span></button>
        <button type="button" role="menuitem" onClick={() => { const p = menu.project; setMenu(null); setDrawerOpen(false); onFolderAction?.('rename', p); }}><Icon name="edit" size={15} /><span>Ubah nama</span></button>
        <div className="record-menu-sep" role="separator" />
        <button type="button" role="menuitem" className="danger" onClick={() => { const p = menu.project; setMenu(null); setDrawerOpen(false); onFolderAction?.('delete', p); }}><Icon name="trash" size={15} /><span>Hapus folder</span></button>
      </div>}
      <div className="sidebar-footer">
        <button type="button" className={`sidebar-bottom profile${settingsActive ? ' active' : ''}`} onClick={() => { setDrawerOpen(false); onSettings?.(); }} aria-label="Buka profil dan pengaturan">
          <div className="sidebar-symbol">{(user?.email || 'R').slice(0, 1).toUpperCase()}</div>
          <div><strong>{user?.email || 'Replay lokal'}</strong><small>Pengaturan</small></div>
        </button>
        {onLogout && <button type="button" className="sidebar-logout" onClick={onLogout} aria-label="Keluar" title="Keluar"><Icon name="logout" size={16} /></button>}
      </div>
    </aside>
  </>;
}
