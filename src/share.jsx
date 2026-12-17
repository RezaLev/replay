import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './style.css';
import Player from './Player.jsx';

function ShareApp() {
  const token = location.pathname.split('/').pop();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    fetch(`/api/shared/${token}`).then(r => { if (!r.ok) throw Error('Rekaman tidak tersedia atau tautan sudah tidak aktif.'); return r.json() })
      .then(setData).catch(e => setError(e.message));
  }, [token]);

  if (error) return <main className="share-state"><div className="share-card"><span className="share-card-icon">▶</span><h1>Rekaman tidak tersedia</h1><p>{error}</p><small>Tautan mungkin sudah dicabut, kedaluwarsa, atau salah ketik.</small></div></main>;
  if (!data) return <main className="share-state"><div className="share-card"><span className="spinner"/><p>Memuat rekaman…</p></div></main>;

  return <Player
    title={data.title}
    subtitle={[data.projectName, data.reportTitle].filter(Boolean).join(' · ')}
    status={data.status}
    projectPill={data.projectName || 'Rekaman bersama'}
    savedLabel="Rekaman bersama"
    crumb="Rekaman bersama"
    topbar
    events={data.events || []}
    annotations={data.annotations || {}}
    videoSrc={data.hasVideo ? `/video/${token}` : null}
    videoStart={data.videoStart || null}
    approximate={!!data.approximate}
  />;
}

createRoot(document.getElementById('root')).render(<ShareApp />);
