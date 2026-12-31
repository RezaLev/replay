import { useEffect, useState } from 'react';
import './styles/timebox.css';
import { Icon } from './icons.tsx';
import { pref } from './pref.ts';
import UiDatePicker from './UiDatePicker.tsx';
import UiDialog from './UiDialog.tsx';
import UiSelect from './UiSelect.tsx';
import { buildTaskDraft, POINT_MAX, POINT_MIN, TASK_DESCRIPTION_MAX, TASK_TITLE_MAX, taskClipboardText, type TaskDraft } from '../shared/timeboxTask.ts';

type Notify = (text: string, tone?: 'ok' | 'error') => void;
export interface TimeboxStatus { enabled: boolean; connected: boolean; since: string | null; viaKey?: boolean }
export interface TimeboxProject { id: string; name: string; team: string | null; inbox: boolean }

const API = '/api/replay/timebox/';
const PROJECT_KEY = 'replay.timeboxProject';
const DRAFT_KEY = 'replay.timeboxDraft';

class ApiError extends Error {
  readonly code: string;
  constructor(message: string, code: string) { super(message); this.code = code; }
}

async function api<T>(action: string, body?: unknown): Promise<T> {
  const res = await fetch(API + action, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => null) as (T & { error?: string; code?: string }) | null;
  if (!res.ok || !data) throw new ApiError(data?.error || 'Permintaan gagal. Coba lagi.', data?.code || '');
  return data;
}

/** Fired with every answer of the server (detail: TimeboxStatus), so buttons and menus follow it. */
export const TIMEBOX_EVENT = 'replay:timebox';
/** Local dev mode has no such endpoint: same as "off". */
export async function timeboxStatus(): Promise<TimeboxStatus> {
  try {
    const status = await api<TimeboxStatus>('status');
    window.dispatchEvent(new CustomEvent(TIMEBOX_EVENT, { detail: status }));
    return status;
  } catch {
    return { enabled: false, connected: false, since: null };
  }
}
/** The user's Timebox projects and the default of a folder; with runId for anyone who can open that recording. */
export const timeboxProjects = (projectId: string, runId?: string) =>
  api<{ projects: TimeboxProject[]; folderProject: string | null; me: string | null }>(`projects?projectId=${projectId}${runId ? `&runId=${runId}` : ''}`);
export const saveFolderProject = (projectId: string, timeboxProjectId: string) => api<{ ok: true }>('folder-project', { projectId, timeboxProjectId });
export const projectLabel = (p: TimeboxProject) => (p.team ? `${p.team} · ${p.name}` : p.name);
export const timeboxDisconnect = () => api<{ revoked: boolean }>('disconnect', {});
/** Leaves the page for Timebox's consent screen; the server sends the browser back to `returnTo`. */
export async function timeboxConnect(returnTo: string): Promise<void> {
  location.assign((await api<{ url: string }>('connect', { returnTo })).url);
}

/** "Pakai API key": the other way to connect. Not a <form>, because it also sits inside the task dialog's form. */
export function TimeboxKeyForm({ onDone, onCancel }: { onDone: () => void; onCancel: () => void }) {
  const [key, setKey] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  async function save() {
    if (!key.trim() || pending) return;
    setPending(true); setError('');
    try { await api('key', { key }); onDone(); } catch (e) { setError(e instanceof Error ? e.message : 'Permintaan gagal. Coba lagi.'); setPending(false); }
  }
  return (
    <div className="tb-key" role="group" aria-label="Hubungkan dengan API key">
      <label className="ui-field"><span>API key Timebox</span>
        <input className="ui-input" type="password" autoComplete="off" spellCheck={false} autoFocus placeholder="tbx_…" maxLength={300} value={key} aria-describedby="tb-key-help"
          onChange={e => setKey(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); void save(); } }} />
      </label>
      <p id="tb-key-help">Buat di Timebox: <strong>Settings → API keys</strong>, dengan akses <strong>create</strong> dan <strong>read</strong>. Key disimpan terenkripsi dan tidak ditampilkan lagi.</p>
      {error && <p className="ui-callout ui-callout-bad" role="alert">{error}</p>}
      <div className="tb-key-actions">
        <button type="button" className="ui-btn" disabled={pending} onClick={onCancel}>Batal</button>
        <button type="button" className="ui-btn ui-btn-primary" disabled={!key.trim() || pending} onClick={save}>{pending ? 'Memeriksa…' : 'Simpan key'}</button>
      </div>
    </div>
  );
}

const RESULTS: Record<string, string> = {
  ok: 'Timebox terhubung.',
  denied: 'Timebox tidak dihubungkan karena izin ditolak.',
  state: 'Waktu menghubungkan Timebox sudah habis. Coba lagi.',
  scope: 'Timebox tidak memberi izin untuk membuat tugas. Coba lagi dan setujui semua izin.',
  busy: 'Terlalu banyak percobaan. Coba lagi nanti.',
};

/** Reads and removes the ?timebox=… left by the way back from Timebox. */
export function takeTimeboxResult(): { ok: boolean; text: string } | null {
  const query = new URLSearchParams(location.search);
  const result = query.get('timebox');
  if (result === null) return null;
  query.delete('timebox');
  history.replaceState(null, '', location.pathname + (query.size ? `?${query}` : '') + location.hash);
  return { ok: result === 'ok', text: Object.hasOwn(RESULTS, result) ? RESULTS[result] : 'Timebox gagal dihubungkan. Coba lagi.' };
}

/** Text of the task: from the server (knows the stored error message), in local dev mode built here from run.json. */
async function loadDraft(projectId: string, runId: string, projectName?: string): Promise<TaskDraft> {
  try {
    return await api<TaskDraft>(`draft?projectId=${projectId}&runId=${runId}`);
  } catch {
    const res = await fetch(`/replay-files/${projectId}/${runId}/run.json`);
    if (!res.ok) throw Error('Rekaman tidak bisa dibaca.');
    const run = await res.json() as { title: string; events?: unknown[] };
    return buildTaskDraft({ title: run.title, projectName, events: run.events, link: `${location.origin}/recordings/${projectId}/${runId}` });
  }
}

/** What the user had typed before leaving for the consent screen. */
function takeSavedDraft(runId: string): TaskDraft | null {
  try {
    const saved = JSON.parse(sessionStorage.getItem(DRAFT_KEY) || 'null') as (TaskDraft & { runId: string }) | null;
    sessionStorage.removeItem(DRAFT_KEY);
    return saved?.runId === runId ? { title: String(saved.title), description: String(saved.description) } : null;
  } catch {
    return null;
  }
}

export interface TimeboxTarget {
  projectId: string;
  runId: string;
  projectName?: string;
  /** Why connecting just failed. */
  notice?: string;
}

/** shareWith: their email, only for the folder's owner and only while they cannot open the recording. */
interface Person { id: string; name: string; shareWith?: string }

/** The form is often taller than the dialog: bring the warning and its buttons into sight when it appears. */
const intoView = (el: HTMLElement | null) => el?.scrollIntoView({ block: 'nearest' });

/** The task links to the recording: tell when the assignee cannot open it, and let the owner share it on the spot. */
function AssigneeAccess({ projectId, runId, person, owner, onShared }: { projectId: string; runId: string; person: Person; owner: boolean; onShared: () => void }) {
  const [pending, setPending] = useState<'' | 'folder' | 'recording'>('');
  const [error, setError] = useState('');
  const [done, setDone] = useState('');

  async function share(what: 'folder' | 'recording') {
    setPending(what); setError('');
    try {
      const res = await fetch('/api/replay/shares', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectId, ...(what === 'recording' ? { runId } : {}), email: person.shareWith }),
      });
      const data = await res.json().catch(() => null) as { invited?: boolean; error?: string } | null;
      if (!res.ok || !data) throw Error(data?.error || 'Gagal membagikan akses. Coba lagi.');
      const name = what === 'folder' ? 'Folder' : 'Rekaman';
      setDone(data.invited
        ? `Undangan registrasi dikirim ke ${person.shareWith}. ${name} ini bisa dibuka setelah ${person.name} mendaftar.`
        : `${name} ini sudah dibagikan ke ${person.name} (${person.shareWith}).`);
      onShared();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Gagal membagikan akses. Coba lagi.');
    } finally {
      setPending('');
    }
  }

  if (done) return <p className="ui-callout ui-callout-ok" role="status">{done}</p>;
  if (!owner) return <p className="tb-note">Pastikan {person.name} punya akses ke rekaman ini. Hanya pemilik folder yang bisa membagikannya.</p>;
  if (!person.shareWith) return null;
  return (
    <div ref={intoView} className="ui-callout ui-callout-warn tb-access" role="group" aria-label="Akses penerima tugas">
      <p><strong>{person.name}</strong> ({person.shareWith}) belum punya akses, jadi tautan rekaman di tugas tidak bisa dibuka.</p>
      {error && <p role="alert">{error}</p>}
      <div className="tb-connect-actions">
        <button type="button" className="ui-btn" disabled={Boolean(pending)} onClick={() => share('folder')}><Icon name="share" size={15} />{pending === 'folder' ? 'Membagikan…' : 'Bagikan folder'}</button>
        <button type="button" className="ui-btn" disabled={Boolean(pending)} onClick={() => share('recording')}>{pending === 'recording' ? 'Membagikan…' : 'Rekaman ini saja'}</button>
      </div>
    </div>
  );
}

/** "Buat tugas Timebox" for one failed recording. Copying always works; creating needs a connected account. */
export default function TimeboxTaskDialog({ target, onClose, onNotify }: { target: TimeboxTarget; onClose: () => void; onNotify?: Notify }) {
  const { projectId, runId, projectName, notice = '' } = target;
  const [status, setStatus] = useState<TimeboxStatus | null>(null);
  const [draft, setDraft] = useState<TaskDraft | null>(null);
  const [projects, setProjects] = useState<TimeboxProject[] | null>(null);
  const [project, setProject] = useState('');
  const [me, setMe] = useState<string | null>(null);
  const [people, setPeople] = useState<Person[] | 'error' | null>(null);
  const [owner, setOwner] = useState(false);
  const [assignee, setAssignee] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [point, setPoint] = useState('');
  const [folderProject, setFolderProject] = useState<string | null>(null);
  const [pending, setPending] = useState<'' | 'create' | 'connect'>('');
  const [keyForm, setKeyForm] = useState(false);
  const [error, setError] = useState(notice);
  const [copied, setCopied] = useState(false);
  const [created, setCreated] = useState<{ url: string | null; where: string } | null>(null);

  const edit = (change: Partial<TaskDraft>) => { setDraft(d => d && { ...d, ...change }); setCopied(false); };

  /** The connection has ended: offer to connect again instead of the project list. */
  const fail = (e: unknown) => {
    setError(e instanceof Error ? e.message : 'Permintaan gagal. Coba lagi.');
    const code = e instanceof ApiError ? e.code : '';
    if (code === 'reconnect' || code === 'not_connected') void timeboxStatus().then(setStatus);
    if (code === 'off') setStatus(s => s && { ...s, enabled: false });
  };

  useEffect(() => {
    let live = true;
    const saved = takeSavedDraft(runId);
    Promise.resolve(saved || loadDraft(projectId, runId, projectName)).then(d => { if (live) setDraft(d); }, e => { if (live) fail(e); });
    timeboxStatus().then(s => { if (live) setStatus(s); });
    return () => { live = false; };
  }, [projectId, runId]);

  const connected = Boolean(status?.enabled && status.connected);
  useEffect(() => {
    if (!connected) return;
    let live = true;
    timeboxProjects(projectId, runId).then(d => {
      if (!live) return;
      const last = pref.get(PROJECT_KEY);
      setProjects(d.projects);
      setFolderProject(d.folderProject);
      setMe(d.me);
      setProject((d.projects.find(p => p.id === d.folderProject) || d.projects.find(p => p.id === last) || d.projects.find(p => p.inbox))?.id || '');
    }, e => { if (live) { setProjects([]); fail(e); } });
    return () => { live = false; };
  }, [connected]);

  // Only people of the chosen project can get the task, so the choice starts over with every project.
  useEffect(() => {
    setAssignee('');
    setPeople(project ? null : []);
    if (!connected || !project) return;
    let live = true;
    api<{ people: Person[]; owner: boolean }>(`people?project=${encodeURIComponent(project)}&projectId=${projectId}&runId=${runId}`).then(d => { if (live) { setPeople(d.people); setOwner(d.owner); } }, () => { if (live) setPeople('error'); });
    return () => { live = false; };
  }, [connected, project]);

  async function copy() {
    if (!draft) return;
    try {
      await navigator.clipboard.writeText(taskClipboardText(draft));
      setCopied(true);
      onNotify?.('Teks tugas disalin. Tempel di Timebox.');
    } catch {
      setError('Gagal menyalin ke clipboard. Salin teksnya secara manual dari kolom di atas.');
    }
  }

  async function create(e: React.FormEvent) {
    e.preventDefault();
    if (!draft || !connected || pending) return;
    setPending('create'); setError('');
    try {
      const made = await api<{ url: string | null }>('tasks', { projectId, runId, ...draft, timeboxProjectId: project, assigneeId: assignee, dueDate, point: point ? Number(point) : null });
      if (project) pref.set(PROJECT_KEY, project);
      setCreated({ url: made.url, where: projects?.find(p => p.id === project)?.name || 'Inbox' });
    } catch (err) {
      fail(err);
    } finally {
      setPending('');
    }
  }

  async function connect() {
    setPending('connect'); setError('');
    try {
      if (draft) try { sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ runId, ...draft })); } catch { /* storage unavailable */ }
      await timeboxConnect(`/recordings/${projectId}/${runId}`);
    } catch (e) {
      setPending('');
      fail(e);
    }
  }

  const person = assignee !== me && Array.isArray(people) ? people.find(p => p.id === assignee) : undefined;
  const access = person && <AssigneeAccess key={person.id} projectId={projectId} runId={runId} person={person} owner={owner} onShared={() => setPeople(list => (Array.isArray(list) ? list.map(p => (p.id === person.id ? { id: p.id, name: p.name } : p)) : list))} />;
  const loading = !status || (!draft && (!error || error === notice));
  const copyButton = <button type="button" className={`ui-btn${connected ? '' : ' ui-btn-primary'}`} disabled={!draft} onClick={copy}><Icon name={copied ? 'check' : 'copy'} size={15} />{copied ? 'Tersalin' : 'Salin untuk Timebox'}</button>;

  return (
    <UiDialog className="ui-dialog tb-dialog" onClose={onClose} aria-label="Buat tugas Timebox">
      <form onSubmit={create}>
        <div className="ui-dialog-head">
          <div><span className="ui-dialog-eyebrow">Rekaman gagal</span><h2>Buat tugas Timebox</h2></div>
          <button type="button" className="ui-btn ui-btn-ghost ui-btn-icon" onClick={onClose} aria-label="Tutup"><Icon name="close" size={16} /></button>
        </div>
        <div className="ui-dialog-body">
          {created ? <>
            <div className="ui-callout ui-callout-ok" role="status">
              Tugas dibuat di <strong>{created.where}</strong>.
              {created.url && <> <a className="tb-link" href={created.url} target="_blank" rel="noopener noreferrer">Buka tugas di Timebox<Icon name="external" size={14} /></a></>}
            </div>
            {owner && access}
          </> : loading ? (
            <div className="tb-state" role="status"><span className="spinner" /> Menyiapkan tugas…</div>
          ) : keyForm ? (
            <TimeboxKeyForm onCancel={() => setKeyForm(false)} onDone={() => { setKeyForm(false); setError(''); setProjects(null); void timeboxStatus().then(setStatus); }} />
          ) : <>
            {!status.enabled && <p className="ui-dialog-text">Salin teks ini, lalu tempel sebagai tugas baru di Timebox.</p>}
            {draft && <>
              <label className="ui-field"><span>Judul</span>
                <input className="ui-input" required maxLength={TASK_TITLE_MAX} value={draft.title} onChange={e => edit({ title: e.target.value })} />
              </label>
              <label className="ui-field"><span>Deskripsi</span>
                <textarea className="ui-input tb-desc" rows={10} maxLength={TASK_DESCRIPTION_MAX} value={draft.description} onChange={e => edit({ description: e.target.value })} />
              </label>
            </>}
            {draft && connected && (
              <UiSelect
                label="Proyek Timebox"
                placeholder="Memuat proyek…"
                disabled={!projects}
                value={project}
                onChange={setProject}
                options={!projects ? [] : [...(projects.some(p => p.inbox) ? [] : [{ value: '', label: 'Inbox' }]), ...projects.map(p => ({ value: p.id, label: projectLabel(p) }))]}
                hint={folderProject && projects && (project === folderProject
                  ? 'Proyek default folder ini.'
                  : !projects.some(p => p.id === folderProject) && 'Proyek default folder ini tidak ada di akun Timebox Anda, jadi pilih sendiri.')}
              />
            )}
            {draft && connected && (
              <div className="tb-extra">
                <UiSelect
                  label="Ditugaskan ke"
                  placeholder={!projects || people === null ? 'Memuat…' : people === 'error' ? 'Gagal dimuat' : 'Tidak ada anggota lain'}
                  disabled={!Array.isArray(people) || !people.length}
                  value={assignee}
                  onChange={setAssignee}
                  options={Array.isArray(people) && people.length ? [{ value: '', label: 'Belum ditugaskan' }, ...people.map(p => ({ value: p.id, label: p.id === me ? `${p.name} (Anda)` : p.name }))] : []}
                />
                <UiDatePicker label="Tenggat" value={dueDate} onChange={setDueDate} />
                <label className="ui-field"><span>Poin (jam)</span>
                  <input className="ui-input" type="number" inputMode="decimal" min={POINT_MIN} max={POINT_MAX} step={0.1} placeholder="0,1–8" value={point} onChange={e => setPoint(e.target.value)} />
                </label>
              </div>
            )}
            {draft && connected && access}
            {status.enabled && !status.connected && (
              <div className="tb-connect">
                <p>Hubungkan akun Timebox Anda agar tugas bisa dibuat langsung dari sini.</p>
                <div className="tb-connect-actions">
                  <button type="button" className="ui-btn" disabled={Boolean(pending)} onClick={connect}><Icon name="link" size={15} />{pending === 'connect' ? 'Membuka Timebox…' : 'Hubungkan Timebox'}</button>
                  <button type="button" className="ui-btn" disabled={Boolean(pending)} onClick={() => { setError(''); setKeyForm(true); }}>Pakai API key</button>
                </div>
              </div>
            )}
          </>}
          {error && !created && !keyForm && <p className="ui-callout ui-callout-bad" role="alert">{error}</p>}
        </div>
        {!keyForm && <div className="ui-dialog-foot tb-foot">
          {created ? <button type="button" className="ui-btn ui-btn-primary" onClick={onClose}>Selesai</button> : <>
            {copyButton}
            {connected && <button className="ui-btn ui-btn-primary" disabled={!draft?.title.trim() || !projects || Boolean(pending)}>{pending === 'create' ? 'Membuat…' : 'Buat tugas'}</button>}
          </>}
        </div>}
      </form>
    </UiDialog>
  );
}
