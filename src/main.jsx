import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import demoEvents from './demo-data.json';
import './style.css';
import Library from './Library.jsx';
import Player from './Player.jsx';
import Settings from './Settings.jsx';
import Sidebar from './Sidebar.jsx';

const demoRecording = {
  title: 'CRUD pengguna', subtitle: 'Rekaman contoh · 16 Desember 2026',
  status: 'passed', demo: true, projectPill: 'Contoh', savedLabel: 'Rekaman contoh',
  events: demoEvents, videoSrc: '/assets/demo.webm', videoStart: null, approximate: true,
};

function App() {
  const [view, setView] = useState('library');
  const [authUser, setAuthUser] = useState(undefined);
  const [projects, setProjects] = useState([]);
  const [libraryLoading, setLibraryLoading] = useState(false);
  const [libraryError, setLibraryError] = useState('');
  const [recording, setRecording] = useState(null);
  const [folderId, setFolderId] = useState(null);

  async function openLibrary() {
    setView('library'); setLibraryError(''); setLibraryLoading(true);
    try { const r = await fetch('/api/replay/projects'); if (!r.ok) throw Error(); setProjects(await r.json()) }
    catch { setLibraryError('Daftar rekaman tidak tersedia. Jalankan Replay dengan npm run dev.') }
    finally { setLibraryLoading(false) }
  }
  useEffect(() => {
    fetch('/api/auth/me').then(r => r.ok ? r.json() : Promise.reject())
      .then(d => { setAuthUser(d.user); openLibrary(); })
      .catch(() => { location.href = '/login.html'; });
  }, []);

  async function openRun(project, run) {
    try {
      const r = await fetch(`/replay-files/${project.id}/${run.id}/run.json`); if (!r.ok) throw Error();
      const data = await r.json();
      history.replaceState(null, '', location.pathname);
      setRecording({
        title: data.title, subtitle: `${project.name} · ${data.reportTitle || 'Hasil pengujian'}`,
        status: data.status, demo: false, projectPill: project.name, savedLabel: 'Berkas lokal',
        events: data.events || [], annotations: data.annotations || {}, meta: { projectId: project.id, runId: run.id }, videoSrc: data.video, videoStart: data.videoStart || null, approximate: !!data.approximate,
      });
      setView('player');
    } catch { setLibraryError('Rekaman tidak dapat dibuka.') }
  }

  const showDemo = () => { history.replaceState(null, '', location.pathname); setRecording(demoRecording); };

  async function annotate(index, note, meta) {
    const res = await fetch('/api/replay/recordings/action', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'annotate', projectId: meta.projectId, runId: meta.runId, index, note }) });
    const result = await res.json(); if (!res.ok) throw Error(result.error || 'Catatan gagal disimpan.');
    setRecording(r => { const a = { ...(r.annotations || {}) }; if (note.trim()) a[index] = note.trim(); else delete a[index]; return { ...r, annotations: a }; });
  }

  async function logout() {
    await fetch('/api/auth/logout', { method: 'POST' });
    location.href = '/login.html';
  }

  if (authUser === undefined) return null;

  return <>
    {view === 'library' && <Library projects={projects} loading={libraryLoading} error={libraryError} onRefresh={openLibrary} onOpen={openRun} onDemo={showDemo} onSettings={() => setView('settings')} user={authUser} folderId={folderId} onFolderChange={setFolderId} />}
    {view === 'settings' && <Settings user={authUser} onLogout={logout} onBack={() => setView('library')} />}
    {view === 'player' && recording && <div className="library-app"><Sidebar projects={projects} selected={projects.find(p => p.id === folderId) || null} onSelect={p => { setFolderId(p.id); setView('library'); }} onShowAll={() => { setFolderId(null); setView('library'); }} onSettings={() => setView('settings')} user={authUser} /><div className="player-col"><Player {...recording} onAnnotate={recording.demo ? null : (i, n) => annotate(i, n, recording.meta)} onBack={() => setView('library')} /></div></div>}
  </>;
}

createRoot(document.getElementById('root')).render(<App />);
