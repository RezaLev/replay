import React from 'react';
import { Icon } from './icons.jsx';

export default function Sidebar({ projects = [], selected = null, onSelect, onShowAll, onSettings, user }) {
 return <aside className="library-sidebar"><div className="library-logo"><span className="brandmark">▶</span><strong>Replay</strong></div><div className="sidebar-caption">Ruang pengujian</div><nav aria-label="Navigasi utama"><button className="side-link active" onClick={onShowAll}><Icon name="library"/><span>Semua rekaman</span></button></nav><div className="sidebar-caption">Folder proyek</div><div className="sidebar-folders">{projects.map(p=><button key={p.id} className={`side-folder${selected?.id===p.id?' active':''}`} onClick={()=>onSelect?.(p)}><Icon name="folder" size={16}/><span>{p.name}</span><small>{p.runs.length}</small></button>)}</div><button className="sidebar-bottom profile" onClick={onSettings} aria-label="Buka pengaturan akun"><div className="sidebar-symbol">{(user?.email||'R').slice(0,1).toUpperCase()}</div><div><strong>{user?.email||'Replay lokal'}</strong><small>Pengaturan akun</small></div><Icon name="chevron" size={15}/></button></aside>;
}
