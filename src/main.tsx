import { useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import demoEvents from './demo-data.json';
import './styles/index.css';
import './style.css';
import Library from './Library.tsx';
import { demoGuide, demoGuideImage } from './demo-guide.ts';
import { cleanGuide, cleanGuideNotes, withGuideNote } from '../shared/guide.ts';
import Player, { type PlayerProps } from './Player.tsx';
import HistoryModal from './HistoryModal.tsx';
import Settings from './Settings.tsx';
import Guide from './Guide.tsx';
import Changelog from './Changelog.tsx';
import NotFound from './NotFound.tsx';
import Sidebar from './Sidebar.tsx';
import { pref } from './pref.ts';
import { PageTitle } from './TopBar.tsx';
import { Icon } from './icons.tsx';
import { focusLibrarySearch } from './librarySearch.ts';
import Admin from './Admin.tsx';
import FolderDialog from './FolderDialog.tsx';
import RetentionDialog from './Retention.tsx';
import Toast, { type ToastMessage } from './Toast.tsx';
import TimeboxFolderDialog from './TimeboxFolder.tsx';
import TimeboxTaskDialog, { takeTimeboxResult, TIMEBOX_EVENT, timeboxStatus, type TimeboxStatus, type TimeboxTarget } from './TimeboxTask.tsx';
import { copyRunCommand } from './RerunButton.tsx';
import { isAppium } from '../shared/recordingKind.ts';
import { analysisPrompt, cleanFailureAnalysis } from '../shared/failureAnalysis.ts';
import GettingStarted, { markStep, useGettingStarted } from './GettingStarted.tsx';
import {
  ManageDialog,
  RecordingDropdown,
  runImmediateRecordingAction,
  type ManageOutcome,
  type ManageTarget,
  type RecordingAction,
} from './RecordingManage.tsx';
import { parseRoute, routePath, type AppRoute, type ListKind } from './routes.ts';
import { buildBatchPlaylist, buildSkemaPlaylist, cachedThumb, type PlaylistData, type SkemaScenario } from './Playlist.tsx';
import { formatDateTimeWib, playerHeading } from './utils.tsx';
import { useBrandName } from './brand.ts';
import type { AuthUser, FolderModalTarget, Project, ReplayEvent, RunSummary } from './types';

interface ActiveRecording extends PlayerProps {
  meta?: { projectId: string; runId: string };
  rawTitle?: string;
  startedAt?: string | null;
}

const demoRecording: ActiveRecording = {
  title: 'CRUD pengguna',
  subtitle: 'Rekaman contoh · 16 Desember 2026',
  status: 'passed',
  demo: true,
  projectPill: 'Contoh',
  savedLabel: 'Rekaman contoh',
  events: demoEvents as ReplayEvent[],
  videoSrc: '/assets/demo.webm',
  videoStart: null,
  approximate: true,
  guide: demoGuide,
  guideImageUrl: demoGuideImage,
};

function App() {
  const [route, setRoute] = useState<AppRoute>(() => parseRoute(location.pathname, location.search));
  const [authUser, setAuthUser] = useState<AuthUser | null | undefined>(undefined);
  const [projects, setProjects] = useState<Project[]>([]);
  const [libraryLoading, setLibraryLoading] = useState(false);
  const [libraryReady, setLibraryReady] = useState(false); // first load finished (Getting started decides open/min on real data)
  const [libraryError, setLibraryError] = useState('');
  const [recording, setRecording] = useState<ActiveRecording | null>(null);
  const [recordingLoading, setRecordingLoading] = useState(false);
  const [recordingError, setRecordingError] = useState('');
  const [folderModal, setFolderModal] = useState<FolderModalTarget | null>(null);
  const [retentionFolder, setRetentionFolder] = useState<Project | null>(null);
  const [playerMenuOpen, setPlayerMenuOpen] = useState(false);
  const [playerManage, setPlayerManage] = useState<ManageTarget | null>(null);
  const [historyTarget, setHistoryTarget] = useState<{ projectId: string; runId: string } | null>(null);
  /** Off until the server says otherwise: without TIMEBOX_TOKEN_KEY nothing of Timebox is shown. */
  const [timebox, setTimebox] = useState({ enabled: false, connected: false });
  const [timeboxFolder, setTimeboxFolder] = useState<Project | null>(null);
  const [timeboxTarget, setTimeboxTarget] = useState<TimeboxTarget | null>(null);
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const toastTimer = useRef<number | null>(null);
  const pendingSearchFocus = useRef(false);
  const [sidebarPref, setSidebarPref] = useState<boolean | null>(() => {
    const v = pref.get('replay.sidebarCollapsed');
    return v === 'true' ? true : v === 'false' ? false : null;
  });

  function showToast(text: string, tone: 'ok' | 'error' = 'ok') {
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    setToast({ id: Date.now(), text, tone });
    toastTimer.current = window.setTimeout(() => setToast(null), 3000);
  }

  function navigate(next: AppRoute, { replace = false } = {}) {
    const nextPath = routePath(next);
    if (location.pathname + location.search !== nextPath || location.hash) {
      history[replace ? 'replaceState' : 'pushState'](null, '', nextPath);
    }
    setRoute(next);
  }

  async function refreshProjects() {
    setLibraryError('');
    setLibraryLoading(true);
    try {
      const r = await fetch('/api/replay/projects');
      if (!r.ok) throw Error();
      setProjects(await r.json());
    } catch {
      setLibraryError('Daftar rekaman tidak tersedia. Jalankan Replay dengan npm run dev.');
    } finally {
      setLibraryLoading(false);
      setLibraryReady(true);
    }
  }

  useEffect(() => {
    const onPop = () => setRoute(parseRoute(location.pathname, location.search));
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  useEffect(() => {
    setPlayerMenuOpen(false);
  }, [route]);

  // ⌘K / Ctrl+K focuses the library search input (navigating to the library first when needed).
  function openSearch() {
    if (focusLibrarySearch()) return;
    pendingSearchFocus.current = true;
    navigate({ view: 'library', tab: 'recordings', folderId: null });
  }
  const openSearchRef = useRef(openSearch);
  openSearchRef.current = openSearch;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k') {
        const t = e.target as HTMLElement | null;
        if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
        // Don't navigate away while a note editor or dialog is open.
        if (document.querySelector('textarea, dialog[open]')) return;
        e.preventDefault();
        openSearchRef.current();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  useEffect(() => {
    if (pendingSearchFocus.current && route.view === 'library' && focusLibrarySearch()) pendingSearchFocus.current = false;
  }, [route, libraryLoading, authUser]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const toLogin = () => { location.href = '/login'; };
    const check = async (retries: number) => {
      try {
        const r = await fetch('/api/auth/me');
        if (r.status >= 500) throw new Error(`HTTP ${r.status}`);
        if (!r.ok) return toLogin();
        setAuthUser((await r.json()).user);
        refreshProjects();
      } catch {
        // No answer is not "signed out": Safari and Firefox also end up here when the user already opens another page.
        if (retries > 0) timer = setTimeout(() => check(retries - 1), 1000);
        else toLogin();
      }
    };
    check(3);
    return () => clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (route.view === 'demo') {
      setRecording(demoRecording);
      setRecordingLoading(false);
      setRecordingError('');
      return;
    }
    if (route.view !== 'player') {
      setRecording(null);
      setRecordingLoading(false);
      setRecordingError('');
      return;
    }
    const { projectId, runId } = route;
    if (recording?.meta?.projectId === projectId && recording?.meta?.runId === runId) return;
    let cancelled = false;
    setRecordingLoading(true);
    setRecordingError('');
    const base = `/replay-files/${projectId}/${runId}`;
    // guide.json is optional (404 = no guide); never let it block the player.
    const guideReq = fetch(`${base}/guide.json`).then(r => (r.ok ? r.json() : null)).then(cleanGuide).catch(() => null);
    fetch(`${base}/run.json`)
      .then(r => { if (!r.ok) throw Error(); return r.json(); })
      .then(async data => {
        const guide = await guideReq;
        if (cancelled) return;
        const proj = projects.find(p => p.id === projectId);
        const heading = playerHeading(data.title, proj?.name);
        setRecording({
          title: heading.title,
          subtitle: heading.subtitle || 'Hasil pengujian',
          rawTitle: data.title,
          startedAt: data.startedAt || null,
          status: data.status,
          demo: false,
          projectPill: proj?.name || '',
          savedLabel: 'Berkas lokal',
          events: data.events || [],
          annotations: data.annotations || {},
          guideNotes: cleanGuideNotes(data.guideNotes),
          analysis: cleanFailureAnalysis(data.failureAnalysis),
          meta: { projectId, runId },
          videoSrc: data.video,
          appium: isAppium(data),
          videoStart: data.videoStart || null,
          approximate: !!data.approximate,
          guide,
          guideImageUrl: image => `${base}/guide/${image}`,
        });
      })
      .catch(() => {
        if (!cancelled) {
          setRecording(null);
          setRecordingError('Rekaman tidak ditemukan atau gagal dibuka.');
        }
      })
      .finally(() => {
        if (!cancelled) setRecordingLoading(false);
      });
    return () => { cancelled = true; };
  }, [route]);

  useEffect(() => {
    if (route.view !== 'player' || !recording?.meta || recording.projectPill) return;
    const proj = projects.find(p => p.id === recording.meta?.projectId);
    if (!proj) return;
    setRecording(r => {
      if (!r) return r;
      const heading = playerHeading(r.rawTitle || r.title, proj.name);
      return { ...r, projectPill: proj.name, subtitle: heading.subtitle || proj.name };
    });
  }, [projects, route, recording]);

  // List shown next to the Player (?daftar=batch|skema): folder-level access only — a folder the user sees only
  // through recording shares (recordingsOnly) never gets one, whatever the URL says.
  const listProject = route.view === 'player' && route.list ? projects.find(p => p.id === route.projectId && !p.recordingsOnly) : undefined;
  const [skema, setSkema] = useState<{ projectId: string; runs: RunSummary[]; scenarios: SkemaScenario[] } | null>(null);
  const wantSkema = route.view === 'player' && route.list === 'skema' && listProject ? listProject : null;
  useEffect(() => {
    if (!wantSkema || (skema?.projectId === wantSkema.id && skema.runs === wantSkema.runs)) return;
    let live = true;
    fetch(`/api/replay/report?projectId=${wantSkema.id}`)
      .then(r => (r.ok ? r.json() : null))
      .then(d => { if (live && d && Array.isArray(d.scenarios)) setSkema({ projectId: wantSkema.id, runs: wantSkema.runs, scenarios: d.scenarios }); })
      .catch(() => {});
    return () => { live = false; };
  }, [wantSkema]);
  const currentRunId = recording?.meta?.runId;
  const playlist = useMemo<PlaylistData | null>(() => {
    if (route.view !== 'player' || !route.list || !listProject || currentRunId !== route.runId) return null;
    const { projectId, runId, list } = route;
    const base = list === 'batch'
      ? buildBatchPlaylist(listProject.runs, runId)
      : skema?.projectId === projectId ? buildSkemaPlaylist(skema.scenarios, listProject.runs, runId, listProject.name) : null;
    if (!base) return null;
    const files = (id: string) => `/replay-files/${projectId}/${id}`;
    return {
      ...base,
      href: id => routePath({ view: 'player', projectId, runId: id, list }),
      onOpen: id => navigate({ view: 'player', projectId, runId: id, list }),
      guideThumb: id => cachedThumb(`${projectId}/${id}`, async () => {
        const r = await fetch(`${files(id)}/guide.json`);
        if (!r.ok) return null;
        const image = cleanGuide(await r.json())?.steps.find(st => st.image)?.image;
        return image ? `${files(id)}/guide/${image}` : null;
      }),
    };
  }, [route, listProject, skema, currentRunId]);

  // Buttons need Timebox switched on at the server; the folder menu's "Proyek Timebox" also needs a connected account.
  useEffect(() => {
    if (!authUser) return setTimebox({ enabled: false, connected: false });
    const follow = (e: Event) => setTimebox((e as CustomEvent<TimeboxStatus>).detail);
    window.addEventListener(TIMEBOX_EVENT, follow);
    void timeboxStatus();
    return () => window.removeEventListener(TIMEBOX_EVENT, follow);
  }, [authUser?.id]);

  // Back from Timebox's consent screen: say how it went, and continue the task that was being made.
  useEffect(() => {
    const back = authUser ? takeTimeboxResult() : null;
    if (!back) return;
    showToast(back.text, back.ok ? 'ok' : 'error');
    if (route.view === 'player') setTimeboxTarget({ projectId: route.projectId, runId: route.runId, notice: back.ok ? undefined : back.text });
  }, [authUser]);

  const appName = useBrandName();
  useEffect(() => {
    if (route.view === 'settings') document.title = `${appName} — Profil & pengaturan`;
    else if (route.view === 'admin') document.title = `${appName} — Manajemen pengguna`;
    else if (route.view === 'guide') document.title = `${appName} — Panduan`;
    else if (route.view === 'changelog') document.title = `${appName} — Changelog`;
    else if (route.view === 'demo') document.title = `${appName} — Contoh rekaman`;
    else if (route.view === 'notfound') document.title = `${appName} — Halaman tidak ditemukan`;
    else if (route.view === 'player') document.title = recording ? `${appName} — ${recording.title}` : `${appName} — Rekaman`;
    else if (route.folderId) {
      const p = projects.find(x => x.id === route.folderId);
      document.title = p ? `${appName} — ${p.name}` : `${appName} — Folder`;
    } else if (route.tab === 'archive') document.title = `${appName} — Arsip`;
    else if (route.tab === 'trash') document.title = `${appName} — Tempat sampah`;
    else document.title = `${appName} — Semua rekaman`;
  }, [route, projects, recording, appName]);

  const gs = useGettingStarted(projects, Boolean(authUser), route.view === 'guide');
  useEffect(() => { if (route.view === 'player') markStep('player'); }, [route.view]);
  useEffect(() => { if (folderModal?.action === 'share') markStep('share'); }, [folderModal]);
  /** Navigate, then scroll to a section once the page has rendered. */
  const goTo = (next: AppRoute, sectionId: string) => {
    navigate(next);
    setTimeout(() => document.getElementById(sectionId)?.scrollIntoView({ block: 'start' }), 120);
  };
  const ownFolders = projects.filter(p => !p.recordingsOnly && (!p.access || p.access === 'owner'));
  const latestRun = projects.flatMap(p => p.runs.map(r => ({ p, r }))).sort((a, b) => (b.r.startedAt || '').localeCompare(a.r.startedAt || ''))[0];
  const skemaFolder = projects.find(p => !p.recordingsOnly && p.runs.length);
  const gsActions = {
    settings: () => goTo({ view: 'settings' }, 'settings-api-keys'),
    guide: (section?: string) => {
      navigate({ view: 'guide' });
      if (!section) return;
      // Guide scrolls to the hash when it mounts, or on this event when it is already open.
      history.replaceState(null, '', `#${section}`);
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    },
    latest: latestRun ? () => openRun(latestRun.p, latestRun.r) : null,
    skema: skemaFolder ? () => navigate({ view: 'library', tab: 'recordings', folderId: skemaFolder.id }) : null,
    share: ownFolders[0] ? () => setFolderModal({ action: 'share', project: ownFolders[0] }) : null,
  };

  const openRun = (project: Project, run: RunSummary, list?: ListKind) => {
    navigate(list ? { view: 'player', projectId: project.id, runId: run.id, list } : { view: 'player', projectId: project.id, runId: run.id });
  };

  const showDemo = () => {
    navigate({ view: 'demo' });
  };

  async function annotate(index: number, note: string, meta: { projectId: string; runId: string }) {
    const res = await fetch('/api/replay/recordings/action', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'annotate', projectId: meta.projectId, runId: meta.runId, index, note }),
    });
    const result = await res.json();
    if (!res.ok) throw Error(result.error || 'Catatan gagal disimpan.');
    setRecording(r => {
      if (!r) return r;
      const a = { ...(r.annotations || {}) };
      if (note.trim()) a[index] = note.trim(); else delete a[index];
      return { ...r, annotations: a };
    });
    if (note.trim()) showToast('Catatan disimpan.');
    else showToast('Catatan dihapus.');
  }

  /** Keeps "Catatan" in the recording lists (notes + replies) right without loading the library again. */
  const countReply = (delta: number, meta: { projectId: string; runId: string }) => setProjects(ps => ps.map(p => (p.id !== meta.projectId ? p : {
    ...p, runs: p.runs.map(r => (r.id !== meta.runId ? r : { ...r, noteCount: Math.max(0, (r.noteCount || 0) + delta) })),
  })));

  async function saveGuideNote(index: number, note: string, meta: { projectId: string; runId: string }) {
    const res = await fetch('/api/replay/recordings/action', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'guide-note', projectId: meta.projectId, runId: meta.runId, index, note }),
    });
    const result = await res.json().catch(() => ({}));
    if (!res.ok) throw Error(result.error || 'Deskripsi gagal disimpan.');
    setRecording(r => (r ? { ...r, guideNotes: withGuideNote(r.guideNotes, index, note) || {} } : r));
    showToast(note.trim() ? 'Deskripsi disimpan.' : 'Deskripsi dihapus.');
  }

  async function deleteAnalysis(meta: { projectId: string; runId: string }) {
    const res = await fetch('/api/replay/recordings/action', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'failure-analysis', ...meta, analysis: { cause: '' } }),
    });
    const result = await res.json().catch(() => ({}));
    if (!res.ok) throw Error(result.error || 'Analisis gagal dihapus.');
    setRecording(r => (r?.meta?.runId === meta.runId ? { ...r, analysis: null } : r));
    showToast('Analisis dihapus.');
  }

  async function copyAnalysisPrompt(meta: { projectId: string; runId: string }) {
    try {
      await navigator.clipboard.writeText(analysisPrompt(meta.projectId, meta.runId));
      showToast('Prompt disalin. Muat ulang halaman ini setelah agent selesai.');
    } catch {
      showToast('Gagal menyalin ke clipboard.', 'error');
    }
  }

  async function logout() {
    await fetch('/api/auth/logout', { method: 'POST' });
    location.href = '/login';
  }

  async function onFolderDone(action: FolderModalTarget['action'], data: { project?: Project }, project?: Project) {
    if (action === 'create' && data.project?.id) {
      navigate({ view: 'library', tab: 'recordings', folderId: data.project.id });
      await refreshProjects();
      showToast('Folder dibuat.');
      return;
    }
    if (action === 'delete' && ((route.view === 'library' && route.folderId === project?.id) || (route.view === 'player' && route.projectId === project?.id))) {
      navigate({ view: 'library', tab: 'recordings', folderId: null }, { replace: true });
    }
    await refreshProjects();
    showToast(action === 'rename' ? 'Nama folder diperbarui.' : 'Folder dihapus.');
  }

  async function handlePlayerMenuAction(project: Project, run: RunSummary, action: RecordingAction) {
    setPlayerMenuOpen(false);
    if (action === 'command') return copyRunCommand([run.title], showToast);
    if (action === 'archive' || action === 'unarchive' || action === 'restore') {
      await runImmediateRecordingAction(project, run, action, refreshProjects, showToast);
      return;
    }
    setPlayerManage({ project, run, action });
  }

  async function handlePlayerManageDone(outcome?: ManageOutcome) {
    await refreshProjects();
    if (!outcome) return;
    if (outcome.action === 'rename' && outcome.title) {
      const nextTitle = outcome.title;
      setRecording(r => {
        if (!r) return r;
        const proj = projects.find(p => p.id === outcome.projectId);
        const heading = playerHeading(nextTitle, proj?.name || r.projectPill);
        return { ...r, title: heading.title, subtitle: heading.subtitle || r.subtitle, rawTitle: nextTitle };
      });
    } else if (outcome.action === 'move' && outcome.destinationId) {
      const destProj = projects.find(p => p.id === outcome.destinationId);
      setRecording(r => {
        if (!r) return r;
        const heading = playerHeading(r.rawTitle || r.title, destProj?.name);
        return {
          ...r,
          title: heading.title,
          subtitle: heading.subtitle || destProj?.name || r.subtitle,
          projectPill: destProj?.name || r.projectPill,
          meta: { projectId: outcome.destinationId!, runId: outcome.runId },
        };
      });
      navigate({ view: 'player', projectId: outcome.destinationId, runId: outcome.runId }, { replace: true });
    } else if (outcome.action === 'delete' || outcome.action === 'purge') {
      navigate(
        {
          view: 'library',
          tab: outcome.action === 'purge' ? 'trash' : 'recordings',
          folderId: outcome.action === 'purge' ? null : outcome.projectId,
        },
        { replace: true },
      );
    }
  }

  if (authUser === undefined) return null;

  const activeFolderId = route.view === 'library' ? route.folderId : route.view === 'player' ? route.projectId : null;
  const playerProject = route.view === 'player' ? projects.find(p => p.id === route.projectId) || null : null;
  const playerRun = route.view === 'player' && playerProject
    ? playerProject.runs.find(r => r.id === route.runId) || playerProject.trash?.find(r => r.id === route.runId) || null
    : null;
  const selectedFolder = projects.find(p => p.id === activeFolderId) || null;
  const onPlayerRoute = route.view === 'player' || route.view === 'demo';
  const sidebarCollapsed = sidebarPref ?? onPlayerRoute;
  const toggleSidebar = () => {
    const next = !sidebarCollapsed;
    setSidebarPref(next);
    pref.set('replay.sidebarCollapsed', String(next));
  };
  const homeActive = route.view === 'library' && !route.folderId && route.tab === 'recordings';
  const sidebarProps = {
    projects,
    selected: selectedFolder,
    homeActive,
    settingsActive: route.view === 'settings',
    adminActive: route.view === 'admin',
    guideActive: route.view === 'guide',
    changelogActive: route.view === 'changelog',
    onSelect: (p: Project) => navigate({ view: 'library', tab: 'recordings', folderId: p.id }),
    onShowAll: () => navigate({ view: 'library', tab: 'recordings', folderId: null }),
    onSettings: () => navigate({ view: 'settings' }),
    onAdmin: () => navigate({ view: 'admin' }),
    onGuide: () => navigate({ view: 'guide' }),
    onChangelog: () => navigate({ view: 'changelog' }),
    onLogout: logout,
    onAddFolder: () => setFolderModal({ action: 'create' }),
    onFolderAction: (action: 'rename' | 'delete' | 'share' | 'notify', project: Project) => setFolderModal({ action, project }),
    onRetention: setRetentionFolder,
    onTimeboxProject: timebox.enabled && timebox.connected ? setTimeboxFolder : undefined,
    gettingStarted: libraryReady && gs.mode !== 'closed'
      ? { count: gs.count, total: gs.total, open: gs.mode === 'open', onToggle: () => gs.setMode(gs.mode === 'open' ? 'min' : 'open') }
      : null,
    user: authUser,
    collapsed: sidebarCollapsed,
    onToggleCollapsed: toggleSidebar,
  };
  const canManagePlayer = Boolean(playerProject && playerRun && playerRun.access !== 'shared' && playerRun.access !== 'admin');
  const goHome = () => navigate({ view: 'library', tab: 'recordings', folderId: null });
  // A folder address whose folder this user cannot see (wrong id, deleted, not shared): 404 once the library has loaded.
  const missingFolder = route.view === 'library' && Boolean(route.folderId) && libraryReady && !libraryLoading && !libraryError && !projects.some(p => p.id === route.folderId);
  // Attempt count from the library data the user can already see (same title, same folder); the modal loads the details.
  const historyCount = playerProject && playerRun && !playerRun.deleted
    ? playerProject.runs.filter(r => r.title === playerRun.title).length
    : 0;
  const historyButton = route.view === 'player' && recording?.meta ? (
    <button
      type="button"
      className="ui-btn history-btn"
      aria-label="Riwayat pengujian"
      aria-haspopup="dialog"
      title="Riwayat pengujian skenario ini"
      onClick={() => setHistoryTarget({ projectId: route.projectId, runId: route.runId })}
    >
      <Icon name="history" size={16} />Riwayat
      {historyCount > 1 && <span className="history-btn-count">{historyCount}</span>}
    </button>
  ) : null;
  const timeboxButton = timebox.enabled && route.view === 'player' && recording?.meta && recording.status === 'failed' && !playerRun?.deleted ? (
    <button type="button" className="ui-btn history-btn tb-btn" aria-haspopup="dialog" title="Buat tugas Timebox dari rekaman gagal ini" onClick={() => setTimeboxTarget({ ...recording.meta!, projectName: playerProject?.name })}>
      <Icon name="circle-check" size={16} /><span className="tb-btn-label">Buat tugas Timebox</span>
    </button>
  ) : null;
  const menuActions = canManagePlayer && playerProject && playerRun ? (
    <RecordingDropdown
      variant="header"
      project={playerProject}
      run={playerRun}
      open={playerMenuOpen}
      onToggle={() => setPlayerMenuOpen(v => !v)}
      onClose={() => setPlayerMenuOpen(false)}
      onAction={handlePlayerMenuAction}
    />
  ) : null;
  const headingActions = timeboxButton || historyButton || menuActions ? <>{timeboxButton}{historyButton}{menuActions}</> : null;
  const startedAt = recording?.demo ? null : recording?.startedAt || playerRun?.startedAt;
  const startedLabel = startedAt && Number.isFinite(Date.parse(startedAt))
    ? <span title="Waktu mulai pengujian">Mulai {formatDateTimeWib(startedAt)}</span>
    : null;
  const statusBadge = recording?.status === 'passed' ? <span className="ui-badge ui-badge-ok">Berhasil</span>
    : recording?.status === 'failed' ? <span className="ui-badge ui-badge-bad">Gagal</span>
    : recording?.status === 'skipped' ? <span className="ui-badge ui-badge-muted">Dilewati</span> : null;

  return <>
    <div className={`app-shell${sidebarCollapsed ? ' is-rail' : ''}`}>
      <Sidebar {...sidebarProps} />
      {libraryReady && <GettingStarted {...gs} actions={gsActions} />}
      <div className="app-main">
        {route.view === 'notfound' && <NotFound onHome={goHome} onGuide={() => navigate({ view: 'guide' })} />}
        {missingFolder && <NotFound kind="folder" onHome={goHome} onGuide={() => navigate({ view: 'guide' })} />}
        {route.view === 'library' && !missingFolder && (
          <Library
            projects={projects}
            loading={libraryLoading}
            error={libraryError}
            onRefresh={refreshProjects}
            onOpen={openRun}
            onDemo={showDemo}
            onGuide={() => navigate({ view: 'guide' })}
            onAddFolder={() => setFolderModal({ action: 'create' })}
            onShare={(p) => setFolderModal({ action: 'share', project: p })}
            onNotify={showToast}
            tab={route.tab}
            folderId={route.folderId}
            folderView={route.folderTab || 'skema'}
            // replace: switching tabs is not a page to go Back through, but Back from a recording returns to the open tab
            onFolderViewChange={(folderTab) => navigate({ view: 'library', tab: 'recordings', folderId: route.folderId, folderTab }, { replace: true })}
            onTabChange={(tab) => navigate({ view: 'library', tab, folderId: null })}
            onFolderChange={(folderId) => navigate({ view: 'library', tab: 'recordings', folderId })}
            onOpenRun={(projectId, runId) => navigate({ view: 'player', projectId, runId })}
            onTimebox={timebox.enabled ? setTimeboxTarget : undefined}
          />
        )}
        {route.view === 'settings' && <Settings user={authUser} onNotify={showToast} onShowGettingStarted={gs.reopen} />}
        {route.view === 'admin' && <Admin user={authUser} onNotify={showToast} />}
        {route.view === 'guide' && <Guide onNotify={showToast} timebox={timebox.enabled} />}
        {route.view === 'changelog' && <Changelog />}
        {(route.view === 'player' || route.view === 'demo') && (
          <div className="player-col rp-page">
            {recordingLoading ? (
              <main className="library-main"><div className="library-state"><span className="spinner" /> Memuat rekaman…</div></main>
            ) : recordingError || !recording ? (
              <NotFound kind="recording" onHome={goHome} onGuide={() => navigate({ view: 'guide' })} />
            ) : (
              <>
                <nav className="rp-crumbs" aria-label="Lokasi">
                  <button type="button" onClick={goHome}><Icon name="back" size={15} />Semua rekaman</button>
                  {playerProject && <>
                    <Icon name="chevron" size={13} />
                    <button type="button" onClick={() => navigate({ view: 'library', tab: 'recordings', folderId: playerProject.id })}>{playerProject.name}</button>
                  </>}
                </nav>
                <PageTitle
                  compact
                  title={recording.title}
                  badge={statusBadge}
                  subtitle={recording.subtitle}
                  meta={startedLabel}
                  actions={headingActions}
                />
                <Player
                  {...recording}
                  playlist={playlist}
                  onAnnotate={recording.demo || !recording.meta || !canManagePlayer ? null : (i, n) => annotate(i, n, recording.meta!)}
                  discussion={recording.demo || !recording.meta ? null : { ...recording.meta, onCount: d => countReply(d, recording.meta!) }}
                  onGuideNote={recording.demo || !recording.meta || !canManagePlayer ? null : (i, n) => saveGuideNote(i, n, recording.meta!)}
                  onDeleteAnalysis={recording.meta && canManagePlayer && !playerRun?.deleted ? () => deleteAnalysis(recording.meta!) : null}
                  onCopyAnalysisPrompt={recording.meta && canManagePlayer && !playerRun?.deleted ? () => copyAnalysisPrompt(recording.meta!) : null}
                  onBack={() => navigate({ view: 'library', tab: 'recordings', folderId: activeFolderId })}
                />
              </>
            )}
          </div>
        )}
      </div>
    </div>
    {folderModal && <FolderDialog key={`${folderModal.action}-${folderModal.project?.id || 'new'}`} target={folderModal} projects={projects} onClose={() => setFolderModal(null)} onDone={onFolderDone} onNotify={showToast} onChanged={refreshProjects} />}
    {retentionFolder && <RetentionDialog project={retentionFolder} onClose={() => setRetentionFolder(null)} onDone={refreshProjects} onNotify={showToast} />}
    {playerManage && (
      <ManageDialog
        key={`${playerManage.project.id}-${playerManage.run.id}-${playerManage.action}`}
        target={playerManage}
        projects={projects}
        onClose={() => setPlayerManage(null)}
        onDone={handlePlayerManageDone}
        onNotify={showToast}
      />
    )}
    {historyTarget && (
      <HistoryModal
        key={`${historyTarget.projectId}-${historyTarget.runId}`}
        projectId={historyTarget.projectId}
        runId={historyTarget.runId}
        onClose={() => setHistoryTarget(null)}
        onOpenRun={(projectId, runId) => navigate({ view: 'player', projectId, runId })}
      />
    )}
    {timeboxFolder && <TimeboxFolderDialog key={timeboxFolder.id} project={timeboxFolder} onClose={() => setTimeboxFolder(null)} onNotify={showToast} />}
    {timeboxTarget && <TimeboxTaskDialog key={timeboxTarget.runId} target={timeboxTarget} onClose={() => setTimeboxTarget(null)} onNotify={showToast} />}
    <Toast toast={toast} />
  </>;
}

createRoot(document.getElementById('root')!).render(<App />);
