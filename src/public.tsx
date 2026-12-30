import { useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/index.css';
import './styles/shell.css';
import './styles/player.css';
import './styles/library.css';
import './styles/auth.css';
import './public.css';
import { Icon } from './icons.tsx';
import Player from './Player.tsx';
import Report, { ExportMenu } from './Report.tsx';
import Batches from './Batches.tsx';
import { groupBatches } from '../shared/batch.ts';
import RecordingsPanel from './RecordingsPanel.tsx';
import { PageTitle } from './TopBar.tsx';
import { playerHeading } from './utils.tsx';
import { cleanGuide, cleanGuideNotes } from '../shared/guide.ts';
import type { Project, ReplayEvent, RunSummary } from './types';
import { buildBatchPlaylist, buildSkemaPlaylist, type PlaylistData, type SkemaScenario } from './Playlist.tsx';
import { LIST_PARAM, parseListKind, type ListKind } from './routes.ts';

// Read-only viewer of a publicly shared folder. It has its own layout and its own endpoints (/api/public/<token>/...):
// it never imports the app shell, sidebar, folder/recording management dialogs, settings or admin screens.

interface PublicRun { id: string; title: string; status: string; startedAt: string | null; duration: number | null; hasVideo: boolean; appium?: boolean; eventCount?: number; batchId?: string; batchLabel?: string }
type PublicTab = 'rekaman' | 'skema' | 'batch';
interface PublicFolder { name: string; runs: PublicRun[] }
interface PublicRecording {
  title: string; projectName?: string; status?: string; events?: ReplayEvent[]; annotations?: Record<string, string>; guideNotes?: Record<string, string>;
  hasVideo?: boolean; appium?: boolean; videoStart?: string | null; approximate?: boolean; guide?: unknown;
}

const TOKEN = location.pathname.split("/")[2] || "";
const API = `/api/public/${TOKEN}`;
const base = `/p/${TOKEN}`;
const go = (path: string) => { history.pushState(null, '', path); window.dispatchEvent(new PopStateEvent('popstate')); };

function Shell({ folder, children }: { folder?: string; children: React.ReactNode }) {
  return (
    <div className="pub-shell">
      <header className="pub-top">
        <a className="pub-logo" href={base} onClick={e => { e.preventDefault(); go(base); }}><span className="pub-logo-mark"><Icon name="logo" size={18} /></span>Replay</a>
        {folder && <span className="pub-folder" title={folder}>{folder}</span>}
        <span className="pub-user" title="Anda melihat sebagai pengunjung publik"><span className="pub-user-avatar" aria-hidden="true">P</span>public</span>
      </header>
      {children}
    </div>
  );
}

function State({ title, text }: { title: string; text?: string }) {
  return <main className="share-state"><div className="share-card" role="alert"><span className="share-card-icon"><Icon name="logo" size={24} /></span><h1>{title}</h1>{text && <p>{text}</p>}</div></main>;
}

const toRuns = (folder: PublicFolder): RunSummary[] => folder.runs.map(r => ({
  id: r.id, projectId: TOKEN, title: r.title, status: r.status, startedAt: r.startedAt || undefined, duration: r.duration ?? undefined,
  video: r.hasVideo ? `${API}/video/${r.id}` : null, appium: r.appium, eventCount: r.eventCount, batchId: r.batchId, batchLabel: r.batchLabel,
}));
const runPath = (runId: string, list?: ListKind) => `${base}/r/${runId}${list ? `?${LIST_PARAM}=${list}` : ''}`;

function FolderView({ folder, tab, onTab }: { folder: PublicFolder; tab: PublicTab; onTab: (t: PublicTab) => void }) {
  // stable references: Report refetches when project.runs changes identity, the panel recomputes when entries do
  const runs = useMemo<RunSummary[]>(() => toRuns(folder), [folder]);
  const batches = useMemo(() => groupBatches(runs), [runs]);
  const project = useMemo<Project>(() => ({ id: TOKEN, name: folder.name, path: '', runs }), [folder.name, runs]);
  const entries = useMemo(() => runs.map(run => ({ project, run })), [project, runs]);
  // Opened from Skema / Batch: the Player shows that list (?daftar=…); from Rekaman: no list.
  const open = (_p: Project, run: RunSummary) => go(runPath(run.id));
  const openFrom = (list: ListKind) => (_p: Project, run: RunSummary) => go(runPath(run.id, list));
  return (
    <main className="lib-main">
      <PageTitle title={folder.name} subtitle="Folder publik · baca-saja" actions={tab === 'skema' ? <ExportMenu projectId={TOKEN} href={fmt => `${API}/export?format=${fmt}`} /> : undefined} />
      <div className="ui-tabs lib-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === 'rekaman'} onClick={() => onTab('rekaman')}>Rekaman <span className="ui-count" aria-hidden="true">{runs.length}</span></button>
        <button type="button" role="tab" aria-selected={tab === 'skema'} onClick={() => onTab('skema')}>Skema</button>
        <button type="button" role="tab" aria-selected={tab === 'batch'} onClick={() => onTab('batch')}>Batch <span className="ui-count" aria-hidden="true">{batches.filter(b => b.batchId).length}</span></button>
      </div>
      {tab === 'skema'
        ? <Report project={project} onOpen={openFrom('skema')} reportUrl={`${API}/report`} />
        : tab === 'batch' ? <Batches project={project} batches={batches} onOpen={openFrom('batch')} />
        : <RecordingsPanel
            entries={entries}
            onOpen={open}
            resetKey="rekaman"
            emptyIcon="folder"
            emptyTitle="Folder ini masih kosong"
            emptyText="Belum ada rekaman yang dapat dilihat."
          />}
    </main>
  );
}

let skemaCache: Promise<SkemaScenario[] | null> | null = null;
const loadSkema = () => (skemaCache ||= fetch(`${API}/report`).then(r => (r.ok ? r.json() : null)).then(d => (d && Array.isArray(d.scenarios) ? d.scenarios : null)).catch(() => null));

/** Batch / Skema list of the public folder (a public folder link is folder-level access). */
function usePublicPlaylist(folder: PublicFolder, runId: string, list: ListKind | undefined): PlaylistData | null {
  const runs = useMemo(() => toRuns(folder), [folder]);
  const [scenarios, setScenarios] = useState<SkemaScenario[] | null>(null);
  useEffect(() => {
    if (list !== 'skema') return;
    let live = true;
    loadSkema().then(s => { if (live) setScenarios(s); });
    return () => { live = false; };
  }, [list]);
  return useMemo(() => {
    const b = list === 'batch' ? buildBatchPlaylist(runs, runId) : list === 'skema' && scenarios ? buildSkemaPlaylist(scenarios, runs, runId, folder.name) : null;
    return b && { ...b, href: id => runPath(id, list), onOpen: id => go(runPath(id, list)) };
  }, [runs, runId, list, scenarios, folder.name]);
}

function RecordingView({ runId, folder, list }: { runId: string; folder: PublicFolder; list?: ListKind }) {
  const [data, setData] = useState<PublicRecording | null>(null);
  const [error, setError] = useState('');
  const playlist = usePublicPlaylist(folder, runId, list);
  useEffect(() => {
    setData(null); setError('');
    fetch(`${API}/runs/${runId}`)
      .then(r => { if (!r.ok) throw Error('Rekaman tidak tersedia.'); return r.json(); })
      .then(setData)
      .catch(e => setError(e instanceof Error ? e.message : 'Rekaman tidak tersedia.'));
  }, [runId]);
  if (error) return <State title="Rekaman tidak tersedia" text={error} />;
  if (!data) return <main className="share-state"><div className="share-card" role="status" aria-live="polite"><span className="spinner" /><p>Memuat rekaman…</p></div></main>;
  const heading = playerHeading(data.title, data.projectName || folder.name);
  return (
    <div className="pub-player">
      <Player
        title={heading.title}
        subtitle={heading.subtitle || 'Folder publik'}
        status={data.status}
        projectPill={data.projectName || folder.name}
        savedLabel="Folder publik"
        backLabel="Kembali ke folder"
        onBack={() => go(base)}
        topbar
        events={data.events || []}
        annotations={data.annotations || {}}
        videoSrc={data.hasVideo ? `${API}/video/${runId}` : null}
        appium={data.appium}
        videoStart={data.videoStart || null}
        approximate={!!data.approximate}
        guide={cleanGuide(data.guide)}
        guideImageUrl={image => `${API}/guide/${runId}/${image}`}
        guideNotes={cleanGuideNotes(data.guideNotes)}
        playlist={playlist}
      />
    </div>
  );
}

function PublicApp() {
  const [folder, setFolder] = useState<PublicFolder | null>(null);
  const [error, setError] = useState('');
  const [path, setPath] = useState(location.pathname + location.search);
  const [tab, setTab] = useState<PublicTab>('rekaman');
  useEffect(() => {
    const on = () => setPath(location.pathname + location.search);
    window.addEventListener('popstate', on);
    return () => window.removeEventListener('popstate', on);
  }, []);
  useEffect(() => {
    fetch(API)
      .then(r => { if (!r.ok) throw Error('Folder tidak tersedia atau tautan sudah tidak aktif.'); return r.json(); })
      .then(setFolder)
      .catch(e => setError(e instanceof Error ? e.message : 'Folder tidak tersedia.'));
  }, []);

  if (!TOKEN) return <State title="Tautan tidak valid" />;
  if (error) return <State title="Folder tidak tersedia" text={`${error} Tautan mungkin sudah dicabut, kedaluwarsa, atau salah ketik.`} />;
  if (!folder) return <main className="share-state"><div className="share-card" role="status" aria-live="polite"><span className="spinner" /><p>Memuat folder…</p></div></main>;

  const [pathname, search = ''] = path.split('?');
  const [, , , seg = '', rid = ''] = pathname.split('/');
  const runId = seg === 'r' && /^[a-f0-9]{20}$/.test(rid) ? rid : '';
  return <Shell folder={folder.name}>{runId ? <RecordingView key={runId} runId={runId} folder={folder} list={parseListKind(search)} /> : <FolderView folder={folder} tab={tab} onTab={setTab} />}</Shell>;
}

createRoot(document.getElementById('root')!).render(<PublicApp />);
