import { useEffect, useRef, useState } from 'react';
import './styles/getting-started.css';
import { Icon } from './icons.tsx';
import { pref } from './pref.ts';
import UiDialog from './UiDialog.tsx';
import type { Project } from './types';

/**
 * "Mulai di sini": getting-started panel next to the sidebar, opened from its sidebar item. It is a shortcut
 * that redirects into the app and the Panduan page; Panduan itself stays plain docs.
 * Step completion comes from data the app already has (API keys, recordings, CI batch ids) plus
 * per-browser flags set by markStep() when the user does something for the first time.
 */
export type StepId = 'key' | 'record' | 'player' | 'skema' | 'ci' | 'share';
/** closed = dismissed through the confirm dialog (or when everything is done): stays closed. */
type Mode = 'open' | 'min' | 'closed';

export interface StepActions {
  settings: () => void;
  guide: (section?: string) => void;
  latest: (() => void) | null;
  skema: (() => void) | null;
  share: (() => void) | null;
}

const STEPS: { id: StepId; title: string; text: string; guide: string; action: string }[] = [
  { id: 'key', title: 'Buat API key', text: 'API key dipakai AI agent atau pipeline CI untuk mengunggah hasil tes. Key hanya tampil sekali, simpan di tempat aman.', guide: 'guide-api-key', action: 'Buka API keys' },
  { id: 'record', title: 'Rekam tes pertama', text: 'Pasang kit Replay di repo Playwright Anda, lalu jalankan tes. Video, langkah, network, dan console terkirim otomatis.', guide: 'guide-agent', action: 'Buka panduan' },
  { id: 'player', title: 'Putar rekaman', text: 'Tonton video tes bersama langkahnya. Network dan console di sebelahnya membantu mencari penyebab gagal.', guide: 'guide-results', action: 'Buka rekaman terbaru' },
  { id: 'skema', title: 'Baca Skema', text: 'Skema merangkum tiap skenario: langkah, ekspektasi, dan bukti kegagalan, siap diekspor ke PDF atau Excel.', guide: 'guide-results', action: 'Buka Skema' },
  { id: 'ci', title: 'Hubungkan CI', text: 'Pasang workflow GitHub Actions dari kit. Tiap kali pipeline jalan, hasilnya masuk sebagai satu batch.', guide: 'guide-ci', action: 'Buka panduan CI' },
  { id: 'share', title: 'Bagikan hasil', text: 'Bagikan folder ke rekan tim, buat tautan publik, atau ekspor laporan untuk klien.', guide: 'guide-share', action: 'Bagikan folder' },
];

const FLAG = (id: StepId) => `replay.gs.${id}`;
const MODE_KEY = 'replay.gs.mode';
/** '1' once the completion screen was dismissed: reopening then shows the steps instead. */
const SEEN_KEY = 'replay.gs.seen';
const EVENT = 'replay-gs';
/** Clips recorded by scripts/getting_started_videos.ts, one per step. Bump v when they change: browsers cache them. */
const VIDEO = (i: number) => `/getting-started/${String(i + 1).padStart(2, '0')}.webm?v=2`;

/** Record that the user did a step once (Player opened, Skema opened, folder shared/exported, CI marked). */
export function markStep(id: StepId) {
  if (pref.get(FLAG(id)) === '1') return;
  pref.set(FLAG(id), '1');
  window.dispatchEvent(new Event(EVENT));
}

/** quiet: the current page is being read (Panduan), so the panel does not open by itself there. */
export function useGettingStarted(projects: Project[], loggedIn: boolean, quiet = false) {
  const [, bump] = useState(0);
  const [hasKey, setHasKey] = useState(false);
  // Trashed runs count too: whoever deleted their recordings has recorded before.
  const runs = projects.flatMap(p => [...p.runs, ...(p.trash || [])]);
  const [mode, setModeState] = useState<Mode | null>(() => pref.get(MODE_KEY) as Mode | null);
  // On a quiet page an open panel stays minimized until the user opens it there; elsewhere it shows again.
  const [openedHere, setOpenedHere] = useState(false);
  useEffect(() => { if (!quiet) setOpenedHere(false); }, [quiet]);

  useEffect(() => {
    const on = () => { bump(n => n + 1); setModeState(pref.get(MODE_KEY) as Mode | null); };
    window.addEventListener(EVENT, on);
    return () => window.removeEventListener(EVENT, on);
  }, []);
  useEffect(() => {
    if (!loggedIn) return;
    let live = true;
    fetch('/api/auth/keys').then(r => (r.ok ? r.json() : [])).then((keys: { revokedAt?: string | null }[]) => {
      if (live && Array.isArray(keys)) setHasKey(keys.some(k => !k.revokedAt));
    }).catch(() => {});
    return () => { live = false; };
  }, [loggedIn, mode]);

  const done: Record<StepId, boolean> = {
    key: hasKey,
    record: runs.length > 0,
    player: pref.get(FLAG('player')) === '1',
    skema: pref.get(FLAG('skema')) === '1',
    ci: runs.some(r => r.batchId?.startsWith('gh-')) || pref.get(FLAG('ci')) === '1',
    share: pref.get(FLAG('share')) === '1',
  };
  const count = Object.values(done).filter(Boolean).length;
  // First visit: open for a user without recordings; everyone else starts minimized.
  const wanted: Mode = mode ?? (runs.length ? 'min' : 'open');
  const effective: Mode = quiet && !openedHere && wanted === 'open' ? 'min' : wanted;
  const setMode = (m: Mode) => { setOpenedHere(quiet); pref.set(MODE_KEY, m); setModeState(m); };
  const allDone = count === STEPS.length;
  /** "Tampilkan lagi" (Pengaturan): open the panel again, keeping the finished steps. */
  const reopen = () => { if (allDone) pref.set(SEEN_KEY, '1'); setMode('open'); };
  /** Completion screen: all steps done and not dismissed yet. */
  const finished = allDone && pref.get(SEEN_KEY) !== '1';
  const dismiss = () => { pref.set(SEEN_KEY, '1'); setMode('closed'); };
  return { done, count, total: STEPS.length, mode: effective, setMode, quiet, empty: runs.length === 0, allDone, finished, reopen, dismiss };
}

export default function GettingStarted({ done, count, total, mode, setMode, quiet, empty, allDone, finished, dismiss, actions }: ReturnType<typeof useGettingStarted> & { actions: StepActions }) {
  // Until the user picks a step, show the first one not done yet (done-state loads async, e.g. API keys).
  const [picked, setPicked] = useState<number | null>(null);
  const firstOpen = STEPS.findIndex(s => !done[s.id]);
  const sel = picked ?? Math.max(firstOpen, 0);
  const setSel = setPicked;
  const [big, setBig] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [noVideo, setNoVideo] = useState<Record<number, boolean>>({});
  // Nothing recorded yet: show the steps on every visit (page load), even if minimized or closed before.
  const shown = useRef(false);
  useEffect(() => { if (quiet || shown.current) return; shown.current = true; if (empty && mode !== 'open') setMode('open'); }, [quiet]); // eslint-disable-line react-hooks/exhaustive-deps
  // Just finished the last step: open once more to show the completion screen (unless already dismissed).
  useEffect(() => { if (finished && mode === 'min' && !quiet) setMode('open'); }, [finished, quiet]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (mode !== 'open') return;
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape' && !confirming) setMode('min'); };
    document.addEventListener('keydown', esc);
    return () => document.removeEventListener('keydown', esc);
  }, [mode, setMode, confirming]);

  // Phone: the steps are one scrolling row, keep the chosen one in view.
  const stepsRef = useRef<HTMLOListElement>(null);
  useEffect(() => {
    const list = stepsRef.current;
    const item = list?.children[sel] as HTMLElement | undefined;
    if (list && item) list.scrollLeft += item.getBoundingClientRect().left - list.getBoundingClientRect().left - (list.clientWidth - item.offsetWidth) / 2;
  }, [sel, mode]);

  if (mode !== 'open') return null;

  if (finished) {
    return (
      <section className="gs-panel gs-complete" role="dialog" aria-label="Mulai di sini selesai" aria-modal="false">
        <header className="gs-head">
          <div><h2>Mulai di sini</h2><p>{total} dari {total} langkah selesai</p></div>
          <div className="gs-head-actions">
            <button type="button" className="ui-btn ui-btn-ghost ui-btn-icon" onClick={dismiss} aria-label="Tutup" title="Tutup"><Icon name="close" size={15} /></button>
          </div>
        </header>
        <div className="gs-done">
          <div className="gs-done-art" aria-hidden="true">
            <span className="gs-done-badge"><Icon name="check" size={22} /></span>
            <strong>Mulai di sini</strong>
            <small>{total} / {total} selesai</small>
            <span className="gs-done-bar">{STEPS.map(s => <i key={s.id} />)}</span>
            <ul>{STEPS.map(s => <li key={s.id}><span className="gs-check"><Icon name="check" size={10} /></span>{s.title}</li>)}</ul>
          </div>
          <h3>Langkah awal selesai</h3>
          <p>Semua langkah sudah Anda kerjakan. Tampilkan lagi kapan saja dari <strong>Pengaturan</strong>.</p>
          <button type="button" className="ui-btn ui-btn-primary" autoFocus onClick={dismiss}>Mengerti</button>
        </div>
      </section>
    );
  }

  const step = STEPS[sel];
  const run: Record<StepId, (() => void) | null> = {
    key: actions.settings,
    record: () => actions.guide(step.guide),
    player: actions.latest,
    skema: actions.skema,
    ci: () => actions.guide(step.guide),
    share: actions.share,
  };
  const go = run[step.id];
  return (
    <section className={`gs-panel${big ? ' big' : ''}`} role="dialog" aria-label="Mulai di sini" aria-modal="false">
      <header className="gs-head">
        <div><h2>Mulai di sini</h2><p><span className="gs-video-note">{total} video singkat · 1 menit · </span>{count} dari {total} selesai</p></div>
        <div className="gs-head-actions">
          <button type="button" className="ui-btn ui-btn-ghost ui-btn-icon" onClick={() => setBig(b => !b)} aria-label={big ? 'Perkecil' : 'Perbesar'} title={big ? 'Perkecil' : 'Perbesar'}><Icon name={big ? 'minimize' : 'maximize'} size={15} /></button>
          <button type="button" className="ui-btn ui-btn-ghost ui-btn-icon" onClick={() => setMode('min')} aria-label="Sembunyikan sementara" title="Sembunyikan sementara"><Icon name="minus" size={15} /></button>
          <button type="button" className="ui-btn ui-btn-ghost ui-btn-icon" onClick={() => (allDone ? setMode('closed') : setConfirming(true))} aria-label="Tutup" title="Tutup"><Icon name="close" size={15} /></button>
        </div>
      </header>
      <div className="gs-body">
        <ol className="gs-steps" ref={stepsRef}>
          {STEPS.map((s, i) => (
            <li key={s.id}>
              <button type="button" className={`gs-step${i === sel ? ' active' : ''}${done[s.id] ? ' done' : ''}`} aria-current={i === sel ? 'step' : undefined} onClick={() => setSel(i)}>
                <span className="gs-check" aria-hidden="true">{done[s.id] ? <Icon name="check" size={12} /> : i + 1}</span>
                <span>{s.title}</span>{done[s.id] && <span className="sr-only">(selesai)</span>}
              </button>
            </li>
          ))}
        </ol>
        <div className="gs-detail">
          <h3>{step.title}</h3>
          <p>{step.text}</p>
          <div className="gs-media">
            {noVideo[sel]
              ? <span className="gs-media-empty" aria-hidden="true"><Icon name="play" size={22} /></span>
              : <video key={sel} src={`${VIDEO(sel)}#t=0.1`} muted loop playsInline controls preload="metadata" aria-label={`Video: ${step.title}`}
                  autoPlay={typeof matchMedia !== 'function' || !matchMedia('(prefers-reduced-motion: reduce)').matches}
                  onError={() => setNoVideo(v => ({ ...v, [sel]: true }))} />}
          </div>
          <div className="gs-foot">
            {go && <button type="button" className="ui-btn ui-btn-primary" onClick={() => { if (step.id === 'ci') markStep('ci'); setMode('min'); go(); }}>{step.action}</button>}
            {sel === STEPS.length - 1 && !done[step.id] && <button type="button" className="ui-btn" onClick={() => markStep(step.id)}>Tandai selesai</button>}
            <button type="button" className="gs-doc" onClick={() => { setMode('min'); actions.guide(step.guide); }}>Baca panduan <Icon name="external" size={13} /></button>
          </div>
        </div>
      </div>
      <footer className="gs-bottom">
        <button type="button" className="gs-doc" onClick={() => { setMode('min'); actions.guide(); }}><Icon name="book-open" size={14} />Buka panduan lengkap</button>
      </footer>
      {confirming && (
        <UiDialog className="ui-dialog gs-confirm" onClose={() => setConfirming(false)} aria-label="Tutup panduan awal">
          <div className="ui-dialog-head"><div><span className="gs-confirm-icon" aria-hidden="true"><Icon name="guide" size={18} /></span><h2>Tutup panduan awal?</h2></div></div>
          <div className="ui-dialog-body"><p className="ui-dialog-text">Panel Mulai di sini disembunyikan. Anda bisa menampilkannya lagi dari <strong>Pengaturan</strong>.</p></div>
          <div className="ui-dialog-foot">
            <button type="button" className="ui-btn" onClick={() => setConfirming(false)}>Batal</button>
            <button type="button" className="ui-btn ui-btn-primary" autoFocus onClick={() => { setConfirming(false); setMode('closed'); }}>Tutup</button>
          </div>
        </UiDialog>
      )}
    </section>
  );
}
