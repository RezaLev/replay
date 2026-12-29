import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { GUIDE_NOTE_MAX, type GuideData, type GuideStep } from '../shared/guide.ts';
import { Icon } from './icons.tsx';
import UiDialog from './UiDialog.tsx';
import GuideExportDialog from './GuideExportDialog.tsx';
import { displayPath, guideSections, guideZoom, highlightGeometry, isLinkableUrl, sectionHead, type GuideExportMeta } from './guideExport.ts';

export { guideZoom };

/** Resolves a step image file name ("001.jpg") to a URL; null when the step has no image. */
export type GuideImageUrl = (image: string) => string;

const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Highlight box (and click dot) positioned with percentages of the viewport the screenshot covers. */
export function Highlight({ step, showDot = true }: { step: GuideStep; showDot?: boolean }) {
  const vp = step.viewport;
  if (!vp) return null;
  const g = highlightGeometry(step);
  const pct = (v: number, total: number) => `${(v / total) * 100}%`;
  const style: React.CSSProperties | null = g.box ? { left: pct(g.box.x, vp.w), top: pct(g.box.y, vp.h), width: pct(g.box.w, vp.w), height: pct(g.box.h, vp.h) } : null;
  const at = g.point ? { left: pct(g.point.x, vp.w), top: pct(g.point.y, vp.h) } : null;
  // Newer Playwright traces (1.6x) carry only the click point, not the element box: mark the point with a ring.
  const dot = showDot && at && !g.ring && step.action !== 'hover' ? at : null;
  return <>
    {style && <span className="gd-hl" style={style} aria-hidden="true" />}
    {g.ring && at && <span className="gd-ring" style={at} aria-hidden="true" />}
    {dot && <span className="gd-dot" style={dot} aria-hidden="true" />}
  </>;
}

function Shot({ step, src, zoom = false, children }: { step: GuideStep; src: string; zoom?: boolean; children?: React.ReactNode }) {
  const vp = step.viewport;
  const zm = zoom && vp ? guideZoom(step) : null;
  const tall = zoom && vp && vp.h > vp.w ? ' is-tall' : ''; // a phone screen: not as wide as the text
  const inner = <div className={`gd-shot${zm ? '' : tall}`} style={vp ? { aspectRatio: `${vp.w} / ${vp.h}` } : undefined}>
    <img src={src} alt={step.text} loading="lazy" decoding="async" width={vp?.w} height={vp?.h} draggable={false} />
    <Highlight step={step} showDot={!zm} />
    {children}
  </div>;
  if (!zm || !vp) return inner;
  // The inner shot is laid out z× larger (not CSS-scaled) so borders stay crisp; percentages of the crop box.
  return <div className={`gd-crop${tall}`} style={{ aspectRatio: `${vp.w} / ${vp.h}` }}>
    <div className="gd-crop-inner" style={{ width: `${zm.z * 100}%`, left: `${(-zm.left / vp.w) * zm.z * 100}%`, top: `${(-zm.top / vp.h) * zm.z * 100}%` }}>
      {inner}
    </div>
  </div>;
}

/** Previous / next recording of the list this one was opened from (Batch or Skema). */
export interface GuideRecordings {
  currentId: string;
  name: string;
  position: number;
  total: number;
  prev: { id: string; name: string } | null;
  next: { id: string; name: string } | null;
  onOpen: (id: string) => void;
}
type Dir = 'prev' | 'next';

/* ---- "keep the image preview open" hand-off: set when another recording is opened from the preview, used once by its GuideView ---- */
let pendingZoom: { id: string; dir: Dir; at: number } | null = null;
const zoomFor = (id?: string): Dir | null => (pendingZoom && pendingZoom.id === id && Date.now() - pendingZoom.at < 60_000 ? pendingZoom.dir : null);
/** Called once the opened recording is mounted, also when it has no Panduan to preview. */
export const clearPendingZoom = () => { pendingZoom = null; };

interface LightboxProps {
  steps: GuideStep[];
  index: number | null;
  imageUrl: GuideImageUrl;
  onIndex: (i: number) => void;
  onClose: () => void;
  recordings: GuideRecordings | null;
  /** Opened by the previous/next recording button: keep the focus on it, so it can be pressed again. */
  from: Dir | null;
}

function Lightbox({ steps, index, imageUrl, onIndex, onClose, recordings, from }: LightboxProps) {
  const recRef = useRef<HTMLDivElement>(null);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (from) recRef.current?.querySelector<HTMLElement>(`[data-dir="${from}"]:not(:disabled)`)?.focus(); }, []);
  const open = index !== null;
  // Only steps that have an image take part in prev/next.
  const withImg = useMemo(() => steps.map((s, i) => (s.image ? i : -1)).filter(i => i >= 0), [steps]);
  const pos = index === null ? -1 : withImg.indexOf(index);
  const go = (d: 1 | -1) => { const n = withImg[pos + d]; if (n !== undefined) onIndex(n); };
  const step = index === null ? null : steps[index];
  const vp = step?.viewport;
  const recButton = (dir: Dir) => {
    const to = recordings?.[dir];
    const label = dir === 'prev' ? 'Rekaman sebelumnya' : 'Rekaman berikutnya';
    return (
      <button type="button" className="gd-lb-btn" data-dir={dir} aria-label={label} title={to ? `${label}: ${to.name}` : `Tidak ada ${label.toLowerCase()}`} disabled={!to}
        onClick={() => { if (!to) return; pendingZoom = { id: to.id, dir, at: Date.now() }; recordings!.onOpen(to.id); }}>
        <Icon name={dir === 'prev' ? 'step-back' : 'step-forward'} size={16} />
      </button>
    );
  };
  return (
    <UiDialog
      open={open}
      className="gd-lightbox"
      aria-label={step ? `Langkah ${step.n}: ${step.text}` : 'Gambar langkah'}
      onClose={onClose}
      onClick={e => { if (e.target === e.currentTarget) onClose(); }}
      onKeyDown={e => {
        if (e.key === 'ArrowRight') { e.preventDefault(); go(1); }
        else if (e.key === 'ArrowLeft') { e.preventDefault(); go(-1); }
      }}
    >
      {step && step.image && <>
        <div className="gd-lb-head">
          <span className="gd-num" aria-hidden="true">{step.n}</span>
          <div className="gd-lb-text">
            <p aria-live="polite">{step.text}</p>
            {recordings && <small title={recordings.name}>{recordings.name}</small>}
          </div>
          {recordings && (
            <div ref={recRef} className="gd-lb-rec" role="group" aria-label="Pindah rekaman">
              {recButton('prev')}
              <span className="gd-lb-count">Rekaman {recordings.position} / {recordings.total}</span>
              {recButton('next')}
            </div>
          )}
          <span className="gd-lb-count">{recordings && 'Langkah '}{pos + 1} / {withImg.length}</span>
          <button type="button" className="gd-lb-btn" aria-label="Langkah sebelumnya" disabled={pos <= 0} onClick={() => go(-1)}><Icon name="back" size={18} /></button>
          <button type="button" className="gd-lb-btn" aria-label="Langkah berikutnya" disabled={pos >= withImg.length - 1} onClick={() => go(1)}><Icon name="chevron" size={18} /></button>
          <button type="button" className="gd-lb-btn" aria-label="Tutup" autoFocus onClick={onClose}><Icon name="close" size={18} /></button>
        </div>
        <div className="gd-lb-body">
          <div className="gd-lb-img" style={{ ['--ratio' as string]: vp ? vp.w / vp.h : 16 / 9 }}>
            <Shot step={step} src={imageUrl(step.image)} />
          </div>
        </div>
      </>}
    </UiDialog>
  );
}

export interface GuideViewProps {
  guide: GuideData;
  imageUrl: GuideImageUrl;
  /** Switch to the video and seek to this step's time. */
  onSeekVideo: ((step: GuideStep) => void) | null;
  /** Descriptions per step index (0-based). */
  notes?: Record<string, string>;
  /** Save a step description (blank removes it); omit for read-only views such as share links. */
  onNote?: ((index: number, note: string) => Promise<void>) | null;
  /** Title / folder / link used by the export options. */
  exportMeta?: GuideExportMeta;
  /** Adds previous/next recording buttons to the image preview. */
  recordings?: GuideRecordings | null;
}

function NoteEditor({ initial, n, onSave, onCancel }: { initial: string; n: number; onSave: (note: string) => Promise<void>; onCancel: () => void }) {
  const [draft, setDraft] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const save = async () => {
    if (saving) return;
    setSaving(true); setError('');
    try { await onSave(draft); }
    catch (e) { setError(e instanceof Error ? e.message : 'Deskripsi gagal disimpan.'); setSaving(false); }
  };
  return (
    <div className="gd-note-edit">
      <textarea
        className="ui-input"
        rows={3}
        maxLength={GUIDE_NOTE_MAX}
        autoFocus
        value={draft}
        aria-label={`Deskripsi langkah ${n}`}
        placeholder="Tambahkan penjelasan untuk langkah ini…"
        onChange={e => setDraft(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Escape') { e.preventDefault(); onCancel(); }
          else if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); save(); }
        }}
      />
      {error && <p className="rp-note-error" role="alert">{error}</p>}
      <div className="rp-note-actions">
        <span className="gd-note-hint">⌘/Ctrl + Enter untuk menyimpan</span>
        <button type="button" className="ui-btn" disabled={saving} onClick={onCancel}>Batal</button>
        <button type="button" className="ui-btn ui-btn-primary" disabled={saving} onClick={save}>{saving ? 'Menyimpan…' : 'Simpan'}</button>
      </div>
    </div>
  );
}

export default function GuideView({ guide, imageUrl, onSeekVideo, notes = {}, onNote = null, exportMeta = { title: 'Panduan' }, recordings = null }: GuideViewProps) {
  const steps = guide.steps;
  const sections = useMemo(() => guideSections(guide), [guide]);
  const [active, setActive] = useState(0);
  const [from] = useState(() => zoomFor(recordings?.currentId));
  const [zoom, setZoom] = useState<number | null>(() => {
    const first = from ? steps.findIndex(s => s.image) : -1;
    return first < 0 ? null : first;
  });
  const [exporting, setExporting] = useState(false);
  const [editing, setEditing] = useState<number | null>(null);
  const noteBtns = useRef<(HTMLButtonElement | null)[]>([]);
  const stepEls = useRef<(HTMLElement | null)[]>([]);
  const outlineEls = useRef<(HTMLButtonElement | null)[]>([]);
  const lastFocus = useRef<HTMLElement | null>(null);

  // Active step = topmost step crossing the reading band near the top of the viewport.
  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') return;
    const seen = new Set<number>();
    const io = new IntersectionObserver(entries => {
      for (const e of entries) {
        const i = Number((e.target as HTMLElement).dataset.i);
        if (e.isIntersecting) seen.add(i); else seen.delete(i);
      }
      if (seen.size) setActive(Math.min(...seen));
    }, { rootMargin: '-15% 0px -65% 0px' });
    stepEls.current.forEach(el => el && io.observe(el));
    return () => io.disconnect();
  }, [steps]);

  // Keep the outline row of the active step visible inside the outline's own scroll area.
  useEffect(() => {
    const el = outlineEls.current[active];
    const list = el?.closest('.gd-outline-list');
    if (!el || !(list instanceof HTMLElement)) return;
    const top = el.offsetTop, bottom = top + el.offsetHeight;
    if (top < list.scrollTop) list.scrollTop = top - 8;
    else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight + 8;
  }, [active]);

  const scrollTo = (i: number) => {
    const el = stepEls.current[i]; if (!el) return;
    el.scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'start' });
    setActive(i);
  };

  const openZoom = (i: number, e: React.MouseEvent) => { lastFocus.current = e.currentTarget as HTMLElement; setZoom(i); };
  const closeZoom = useCallback(() => {
    setZoom(null);
    const back = lastFocus.current ?? stepEls.current[zoom ?? -1]?.querySelector<HTMLElement>('.gd-zoom');
    // After the dialog has closed: until then the page behind it cannot take focus.
    requestAnimationFrame(() => back?.focus());
  }, [zoom]);

  return (
    <div className="gd">
      <nav className="gd-outline" aria-label="Daftar langkah panduan">
        <div className="rp-pane-head"><h2>Langkah</h2><span className="rp-count">{steps.length}</span></div>
        <div className="gd-outline-list">
          {steps.map((s, i) => (
            <button key={i} type="button" ref={el => { outlineEls.current[i] = el; }} className={`rp-step${i === active ? ' active' : ''}`} aria-current={i === active ? 'step' : undefined} onClick={() => scrollTo(i)}>
              <span className="rp-step-num">{s.n}</span>
              <span className="rp-step-main"><span className="rp-step-line"><span className="rp-step-name" title={s.text}>{s.text}</span></span></span>
            </button>
          ))}
        </div>
      </nav>

      <article className="gd-doc" aria-label="Panduan langkah">
        <div className="gd-meta">
          <span>{steps.length} langkah</span>
          <button type="button" className="ui-btn ui-btn-ghost gd-copy" onClick={() => setExporting(true)} aria-haspopup="dialog">
            <Icon name="download" size={16} />Ekspor
          </button>
        </div>

        {sections.map((sec, si) => (
          <section className="gd-section" key={si} aria-label={sectionHead(sec) || 'Halaman'}>
            {sectionHead(sec) && (
              <h2 className="gd-section-head">
                <span className="gd-section-title" title={!sec.group && sec.url ? sec.url : undefined}>{sectionHead(sec)}</span>
                {sec.group && sec.url && !isLinkableUrl(sec.url) && <span className="gd-section-path" title={sec.url}>{displayPath(sec.url)}</span>}
                {isLinkableUrl(sec.url) && (
                  <a className="gd-section-link" href={sec.url} target="_blank" rel="noopener noreferrer" aria-label={`Buka halaman ${displayPath(sec.url)} di tab baru`} title={sec.url}>
                    <Icon name="external" size={14} />
                  </a>
                )}
              </h2>
            )}
            {sec.steps.map(({ step: s }) => {
              const i = s.n - 1;
              return (
                <section key={s.n} className={`gd-step${i === active ? ' active' : ''}`} data-i={i} ref={el => { stepEls.current[i] = el; }} aria-labelledby={`gd-s${s.n}`}>
                  <div className="gd-step-head">
                    <span className="gd-num" aria-hidden="true">{s.n}</span>
                    <p className="gd-text" id={`gd-s${s.n}`}>{s.text}{s.failed && <span className="gd-failed"> Gagal di langkah ini</span>}</p>
                    {(onNote || onSeekVideo) && (
                      <div className="gd-step-actions">
                        {onNote && editing !== i && (
                          <button type="button" className="ui-btn ui-btn-ghost gd-seek" ref={el => { noteBtns.current[i] = el; }} onClick={() => setEditing(i)} aria-label={`${notes[i] ? 'Edit' : 'Tambah'} deskripsi langkah ${s.n}`}>
                            <Icon name="edit" size={14} />{notes[i] ? 'Edit deskripsi' : 'Tambah deskripsi'}
                          </button>
                        )}
                        {onSeekVideo && s.inVideo !== false && <button type="button" className="ui-btn ui-btn-ghost gd-seek" onClick={() => onSeekVideo(s)} aria-label={`Lihat langkah ${s.n} di video`}><Icon name="play-fill" size={14} />Lihat di video</button>}
                        {onSeekVideo && s.inVideo === false && <span className="gd-elsewhere" title="Langkah ini terjadi di jendela browser lain yang tidak ada di video">di jendela lain</span>}
                      </div>
                    )}
                  </div>
                  {editing === i && onNote ? (
                    <NoteEditor
                      key={i}
                      n={s.n}
                      initial={notes[i] || ''}
                      onCancel={() => { setEditing(null); requestAnimationFrame(() => noteBtns.current[i]?.focus()); }}
                      onSave={async note => { await onNote(i, note); setEditing(null); requestAnimationFrame(() => noteBtns.current[i]?.focus()); }}
                    />
                  ) : notes[i] ? (
                    <p className="gd-note">{notes[i]}</p>
                  ) : null}
                  {s.image && (
                    <div className="gd-card">
                      <button type="button" className="gd-zoom" aria-label={`Lihat gambar penuh langkah ${s.n}`} onClick={e => openZoom(i, e)}>
                        <Shot step={s} src={imageUrl(s.image)} zoom />
                      </button>
                    </div>
                  )}
                </section>
              );
            })}
          </section>
        ))}
      </article>

      <Lightbox steps={steps} index={zoom} imageUrl={imageUrl} onIndex={setZoom} onClose={closeZoom} recordings={recordings} from={from} />
      <GuideExportDialog open={exporting} onClose={() => setExporting(false)} guide={guide} notes={notes} imageUrl={imageUrl} meta={exportMeta} />
    </div>
  );
}
