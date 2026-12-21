import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { GUIDE_NOTE_MAX, type GuideData, type GuideStep } from '../shared/guide.ts';
import { Icon } from './icons.tsx';
import UiDialog from './UiDialog.tsx';

/** Resolves a step image file name ("001.jpg") to a URL; null when the step has no image. */
export type GuideImageUrl = (image: string) => string;

const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

const pageKey = (url: string | null): string => {
  if (!url) return '';
  try { const u = new URL(url); return u.origin + u.pathname; } catch { return url; }
};
const pagePath = (url: string | null): string => {
  if (!url) return 'Halaman';
  try { const u = new URL(url); return u.pathname || '/'; } catch { return url; }
};

interface Section { key: string; url: string | null; title: string; steps: GuideStep[] }

function groupSections(steps: GuideStep[]): Section[] {
  const out: Section[] = [];
  for (const s of steps) {
    const key = pageKey(s.url);
    const last = out[out.length - 1];
    if (last && last.key === key) { last.steps.push(s); if (!last.title && s.pageTitle) last.title = s.pageTitle; continue; }
    out.push({ key, url: s.url, title: s.pageTitle || '', steps: [s] });
  }
  return out;
}

/** Highlight box (and click dot) positioned with percentages of the viewport the screenshot covers. */
export function Highlight({ step, showDot = true }: { step: GuideStep; showDot?: boolean }) {
  const vp = step.viewport;
  if (!vp) return null;
  const b = step.box;
  const pad = 4;
  let style: React.CSSProperties | null = null;
  if (b) {
    const x = Math.max(0, b.x - pad), y = Math.max(0, b.y - pad);
    const w = Math.min(vp.w - x, b.w + pad * 2), h = Math.min(vp.h - y, b.h + pad * 2);
    if (w > 0 && h > 0) style = { left: `${(x / vp.w) * 100}%`, top: `${(y / vp.h) * 100}%`, width: `${(w / vp.w) * 100}%`, height: `${(h / vp.h) * 100}%` };
  }
  const pointer = step.action === 'click' || step.action === 'dblclick' || step.action === 'hover';
  const at = step.point && pointer ? { left: `${(step.point.x / vp.w) * 100}%`, top: `${(step.point.y / vp.h) * 100}%` } : null;
  // Newer Playwright traces (1.6x) carry only the click point, not the element box: mark the point with a ring.
  const ring = !style && at;
  const dot = showDot && at && !ring && step.action !== 'hover' ? at : null;
  return <>
    {style && <span className="gd-hl" style={style} aria-hidden="true" />}
    {ring && <span className="gd-ring" style={at} aria-hidden="true" />}
    {dot && <span className="gd-dot" style={dot} aria-hidden="true" />}
  </>;
}

const ZOOM_MAX = 1.8;
/** How much of the window the target should roughly fill (per axis). */
const ZOOM_FILL = 1 / 4;

/**
 * Tango-style auto zoom: a crop window (same aspect as the viewport) centred on the
 * highlighted element, clamped to the screenshot edges. Null when zooming adds nothing.
 */
export function guideZoom(step: GuideStep): { z: number; left: number; top: number } | null {
  const vp = step.viewport;
  if (!vp || step.action === 'goto') return null;
  const b = step.box ?? (step.point ? { x: step.point.x - 20, y: step.point.y - 20, w: 40, h: 40 } : null);
  if (!b || b.w <= 0 || b.h <= 0) return null;
  const z = Math.min(ZOOM_MAX, (vp.w * ZOOM_FILL) / b.w, (vp.h * ZOOM_FILL) / b.h);
  if (z < 1.15) return null; // element already large: show the whole screenshot
  const w = vp.w / z, h = vp.h / z;
  const clamp = (v: number, max: number) => Math.min(Math.max(v, 0), max);
  return { z, left: clamp(b.x + b.w / 2 - w / 2, vp.w - w), top: clamp(b.y + b.h / 2 - h / 2, vp.h - h) };
}

function Shot({ step, src, zoom = false, children }: { step: GuideStep; src: string; zoom?: boolean; children?: React.ReactNode }) {
  const vp = step.viewport;
  const zm = zoom && vp ? guideZoom(step) : null;
  const inner = <div className="gd-shot" style={vp ? { aspectRatio: `${vp.w} / ${vp.h}` } : undefined}>
    <img src={src} alt={step.text} loading="lazy" decoding="async" width={vp?.w} height={vp?.h} draggable={false} />
    <Highlight step={step} showDot={!zm} />
    {children}
  </div>;
  if (!zm || !vp) return inner;
  // The inner shot is laid out z× larger (not CSS-scaled) so borders stay crisp; percentages of the crop box.
  return <div className="gd-crop" style={{ aspectRatio: `${vp.w} / ${vp.h}` }}>
    <div className="gd-crop-inner" style={{ width: `${zm.z * 100}%`, left: `${(-zm.left / vp.w) * zm.z * 100}%`, top: `${(-zm.top / vp.h) * zm.z * 100}%` }}>
      {inner}
    </div>
  </div>;
}

interface LightboxProps {
  steps: GuideStep[];
  index: number | null;
  imageUrl: GuideImageUrl;
  onIndex: (i: number) => void;
  onClose: () => void;
}

function Lightbox({ steps, index, imageUrl, onIndex, onClose }: LightboxProps) {
  const open = index !== null;
  // Only steps that have an image take part in prev/next.
  const withImg = useMemo(() => steps.map((s, i) => (s.image ? i : -1)).filter(i => i >= 0), [steps]);
  const pos = index === null ? -1 : withImg.indexOf(index);
  const go = (d: 1 | -1) => { const n = withImg[pos + d]; if (n !== undefined) onIndex(n); };
  const step = index === null ? null : steps[index];
  const vp = step?.viewport;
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
          <p className="gd-lb-text" aria-live="polite">{step.text}</p>
          <span className="gd-lb-count">{pos + 1} / {withImg.length}</span>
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
}

export function guideMarkdown(guide: GuideData, notes: Record<string, string> = {}): string {
  return guide.steps
    .map((s, i) => {
      const note = notes[i];
      // Indent the description under its list item so Markdown keeps it inside that step.
      return note ? `${s.n}. ${s.text}\n\n${note.split('\n').map(l => (l ? `   ${l}` : '')).join('\n')}\n` : `${s.n}. ${s.text}`;
    })
    .join('\n');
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

export default function GuideView({ guide, imageUrl, onSeekVideo, notes = {}, onNote = null }: GuideViewProps) {
  const steps = guide.steps;
  const sections = useMemo(() => groupSections(steps), [steps]);
  const [active, setActive] = useState(0);
  const [zoom, setZoom] = useState<number | null>(null);
  const [copied, setCopied] = useState(false);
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
  const closeZoom = useCallback(() => { setZoom(null); lastFocus.current?.focus(); }, []);

  const copyMarkdown = async () => {
    try { await navigator.clipboard.writeText(guideMarkdown(guide, notes)); setCopied(true); setTimeout(() => setCopied(false), 2000); }
    catch { setCopied(false); }
  };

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
          <button type="button" className="ui-btn ui-btn-ghost gd-copy" onClick={copyMarkdown}>
            <Icon name={copied ? 'check' : 'copy'} size={16} />{copied ? 'Tersalin' : 'Salin sebagai Markdown'}
          </button>
        </div>

        {sections.map((sec, si) => (
          <section className="gd-section" key={si} aria-label={sec.title || pagePath(sec.url)}>
            {(sec.url || sec.title) && (
              <h2 className="gd-section-head">
                <span className="gd-section-title">{sec.title || pagePath(sec.url)}</span>
                {sec.url && /^https?:/i.test(sec.url) && (
                  <a className="gd-section-link" href={sec.url} target="_blank" rel="noopener noreferrer" aria-label={`Buka halaman ${sec.title || pagePath(sec.url)} di tab baru`} title={sec.url}>
                    <Icon name="external" size={14} />
                  </a>
                )}
              </h2>
            )}
            {sec.steps.map(s => {
              const i = s.n - 1;
              return (
                <section key={s.n} className="gd-step" data-i={i} ref={el => { stepEls.current[i] = el; }} aria-labelledby={`gd-s${s.n}`}>
                  <div className="gd-step-head">
                    <span className="gd-num" aria-hidden="true">{s.n}</span>
                    <p className="gd-text" id={`gd-s${s.n}`}>{s.text}</p>
                    {(onNote || onSeekVideo) && (
                      <div className="gd-step-actions">
                        {onNote && editing !== i && (
                          <button type="button" className="ui-btn ui-btn-ghost gd-seek" ref={el => { noteBtns.current[i] = el; }} onClick={() => setEditing(i)} aria-label={`${notes[i] ? 'Edit' : 'Tambah'} deskripsi langkah ${s.n}`}>
                            <Icon name="edit" size={14} />{notes[i] ? 'Edit deskripsi' : 'Tambah deskripsi'}
                          </button>
                        )}
                        {onSeekVideo && <button type="button" className="ui-btn ui-btn-ghost gd-seek" onClick={() => onSeekVideo(s)} aria-label={`Lihat langkah ${s.n} di video`}><Icon name="play-fill" size={14} />Lihat di video</button>}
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

      <Lightbox steps={steps} index={zoom} imageUrl={imageUrl} onIndex={setZoom} onClose={closeZoom} />
    </div>
  );
}
