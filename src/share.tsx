import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/index.css';
import './styles/shell.css';
import './styles/player.css';
import './styles/auth.css';
import { Icon } from './icons.tsx';
import Player from './Player.tsx';
import { playerHeading } from './utils.tsx';
import type { ReplayEvent } from './types';
import { cleanGuide, cleanGuideNotes } from '../shared/guide.ts';

interface SharedRecording {
  title: string;
  projectName?: string;
  reportTitle?: string;
  status?: string;
  events?: ReplayEvent[];
  annotations?: Record<string, string>;
  guideNotes?: Record<string, string>;
  hasVideo?: boolean;
  appium?: boolean;
  videoStart?: string | null;
  approximate?: boolean;
  guide?: unknown;
}

function ShareApp() {
  const token = location.pathname.split('/').pop();
  const [data, setData] = useState<SharedRecording | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    fetch(`/api/shared/${token}`)
      .then(r => { if (!r.ok) throw Error('Rekaman tidak tersedia atau tautan sudah tidak aktif.'); return r.json(); })
      .then(setData)
      .catch(e => setError(e instanceof Error ? e.message : 'Rekaman tidak tersedia.'));
  }, [token]);

  if (error) return <main className="share-state"><div className="share-card" role="alert"><span className="share-card-icon"><Icon name="logo" size={24} /></span><h1>Rekaman tidak tersedia</h1><p>{error}</p><small>Tautan mungkin sudah dicabut, kedaluwarsa, atau salah ketik.</small></div></main>;
  if (!data) return <main className="share-state"><div className="share-card" role="status" aria-live="polite"><span className="spinner" /><p>Memuat rekaman…</p></div></main>;

  const heading = playerHeading(data.title, data.projectName);
  return <Player
    title={heading.title}
    subtitle={heading.subtitle || 'Rekaman bersama'}
    status={data.status}
    projectPill={data.projectName || 'Rekaman bersama'}
    savedLabel="Rekaman bersama"
    topbar
    events={data.events || []}
    annotations={data.annotations || {}}
    videoSrc={data.hasVideo ? `/video/${token}` : null}
    appium={data.appium}
    videoStart={data.videoStart || null}
    approximate={!!data.approximate}
    guide={cleanGuide(data.guide)}
    guideImageUrl={image => `/guide/${token}/${image}`}
    guideNotes={cleanGuideNotes(data.guideNotes)}
  />;
}

createRoot(document.getElementById('root')!).render(<ShareApp />);
