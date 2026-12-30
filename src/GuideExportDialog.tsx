import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { GuideData, GuideNotes } from '../shared/guide.ts';
import { Icon } from './icons.tsx';
import UiDialog from './UiDialog.tsx';
import { bakeStepImage, guideHtml, guideMarkdown, guideSections, guideSkill, sectionHead, skillName, type GuideExportMeta } from './guideExport.ts';
import type { GuideImageUrl } from './GuideView.tsx';

interface Props {
  open: boolean;
  onClose: () => void;
  guide: GuideData;
  notes: GuideNotes;
  imageUrl: GuideImageUrl;
  meta: GuideExportMeta;
}

type Busy = null | { what: 'html' | 'pdf'; done: number; total: number };

// Baked images per guide (highlight drawn in); exports after the first are instant.
const bakedCache = new WeakMap<GuideData, Map<number, string | null>>();

async function bakeAll(guide: GuideData, imageUrl: GuideImageUrl, onProgress: (done: number, total: number) => void): Promise<(string | null)[]> {
  let cache = bakedCache.get(guide);
  if (!cache) { cache = new Map(); bakedCache.set(guide, cache); }
  const todo = guide.steps.map((_, i) => i).filter(i => guide.steps[i].image && !cache!.has(i));
  const total = guide.steps.filter(s => s.image).length;
  let done = total - todo.length;
  onProgress(done, total);
  // A few at a time: fast enough, without decoding 60 large screenshots at once.
  for (let k = 0; k < todo.length; k += 4) {
    await Promise.all(todo.slice(k, k + 4).map(async i => {
      const s = guide.steps[i];
      cache!.set(i, await bakeStepImage(s, imageUrl(s.image!)).catch(() => null));
      onProgress(++done, total);
    }));
  }
  return guide.steps.map((_, i) => cache!.get(i) ?? null);
}

function download(name: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const fmtDate = (iso: string | undefined) => {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('id-ID', { day: 'numeric', month: 'long', year: 'numeric' });
};

/** Print-only document (cover + steps) rendered into <body>; the browser's print dialog saves it as PDF. */
function GuidePrint({ guide, notes, meta, images }: { guide: GuideData; notes: GuideNotes; meta: GuideExportMeta; images: (string | null)[] }) {
  const recorded = fmtDate(guide.steps.find(s => s.waktu)?.waktu);
  // ponytail: <img> of the favicon, not the CSS-mask Icon: masks/backgrounds drop out of print without color-adjust.
  const brand = <span className="gdp-brand"><img src="/favicon.svg" alt="" />Replay</span>;
  return createPortal(
    <div className="gd-print-root">
      <section className="gdp-cover">
        {brand}
        <p className="gdp-eyebrow">Panduan · {guide.steps.length} langkah</p>
        <h1 className="gdp-title">{meta.title}</h1>
        <p className="gdp-desc">Langkah demi langkah dari rekaman tes{meta.project ? ` di folder ${meta.project}` : ''}, lengkap dengan tangkapan layar tiap langkah.</p>
        <hr className="gdp-rule" />
        <div className="gdp-meta">
          <div><small>Folder</small><span>{meta.project || '—'}</span></div>
          <div><small>Direkam</small><span>{recorded || '—'}</span></div>
          <div><small>Versi terbaru</small>{meta.sourceUrl ? <a href={meta.sourceUrl}>Buka rekaman</a> : <span>—</span>}</div>
        </div>
      </section>
      <header className="gdp-running">{brand}<span className="gdp-running-title">{meta.title}</span></header>
      {guideSections(guide).map((sec, si) => (
        <section className="gdp-section" key={si}>
          {sectionHead(sec) && <h2 className="gdp-section-head">{sectionHead(sec)}</h2>}
          {sec.steps.map(({ step, index }) => (
            <article className="gdp-step" key={index}>
              <div className="gdp-step-text">
                <span className="gdp-num">{step.n}</span>
                <div>
                  <p className="gdp-text">{step.text}</p>
                  {notes[index] && <p className="gdp-note">{notes[index]}</p>}
                </div>
              </div>
              {images[index] && <img className="gdp-img" src={images[index]!} alt="" />}
            </article>
          ))}
        </section>
      ))}
    </div>,
    document.body,
  );
}

export default function GuideExportDialog({ open, onClose, guide, notes, imageUrl, meta }: Props) {
  const [format, setFormat] = useState<'html' | 'markdown'>('html');
  const [busy, setBusy] = useState<Busy>(null);
  const [done, setDone] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [printImages, setPrintImages] = useState<(string | null)[] | null>(null);
  const doneTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const flash = (key: string) => {
    setDone(key);
    clearTimeout(doneTimer.current);
    doneTimer.current = setTimeout(() => setDone(null), 2000);
  };
  useEffect(() => () => clearTimeout(doneTimer.current), []);
  useEffect(() => { if (!open) { setError(''); setDone(null); } }, [open]);

  const skill = () => guideSkill(guide, notes, meta);
  const copyText = async (text: string, key: string) => {
    setError('');
    try { await navigator.clipboard.writeText(text); flash(key); }
    catch { setError('Gagal menyalin ke clipboard.'); }
  };

  const copyFormatted = async () => {
    setError('');
    if (format === 'markdown') return copyText(guideMarkdown(guide, notes, meta), 'copy');
    const markdown = guideMarkdown(guide, notes, meta);
    if (typeof ClipboardItem === 'undefined') return copyText(markdown, 'copy');
    // The clipboard write must start inside the click; the HTML (with baked images) resolves later.
    const html = bakeAll(guide, imageUrl, (d, t) => setBusy({ what: 'html', done: d, total: t }))
      .then(images => new Blob([guideHtml(guide, notes, meta, images)], { type: 'text/html' }));
    try {
      await navigator.clipboard.write([new ClipboardItem({ 'text/html': html, 'text/plain': new Blob([markdown], { type: 'text/plain' }) })]);
      flash('copy');
    } catch {
      setError('Gagal menyalin HTML. Coba format Markdown.');
    } finally {
      setBusy(null);
    }
  };

  const downloadPdf = async () => {
    setError('');
    try {
      const images = await bakeAll(guide, imageUrl, (d, t) => setBusy({ what: 'pdf', done: d, total: t }));
      setBusy(null);
      onClose();
      setPrintImages(images);
    } catch {
      setBusy(null);
      setError('Gagal menyiapkan PDF.');
    }
  };

  // Once the print document is in the DOM (and its images decoded), open the print dialog.
  useEffect(() => {
    if (!printImages) return;
    let cancelled = false;
    const prevTitle = document.title;
    const cleanup = () => {
      document.body.classList.remove('gd-printing');
      document.title = prevTitle;
      setPrintImages(null);
    };
    (async () => {
      await new Promise(r => requestAnimationFrame(() => r(null)));
      const imgs = Array.from(document.querySelectorAll<HTMLImageElement>('.gd-print-root img'));
      await Promise.all(imgs.map(i => i.decode().catch(() => undefined)));
      if (cancelled) return;
      document.body.classList.add('gd-printing');
      document.title = meta.title; // becomes the suggested PDF file name
      window.addEventListener('afterprint', cleanup, { once: true });
      window.print();
    })();
    return () => { cancelled = true; };
  }, [printImages, meta.title]);

  const progress = (what: 'html' | 'pdf') =>
    busy?.what === what ? `Menyiapkan gambar ${busy.done}/${busy.total}…` : null;

  return <>
    <UiDialog open={open} className="ui-dialog gd-export" aria-label="Ekspor panduan" onClose={onClose}>
      <div className="ui-dialog-head">
        <div><span className="ui-dialog-eyebrow">Panduan</span><h2>Ekspor</h2></div>
        <button type="button" className="gd-lb-btn" aria-label="Tutup" onClick={onClose}><Icon name="close" size={18} /></button>
      </div>
      <div className="gd-export-body">
        <div className="gd-export-row">
          <div className="gd-export-info">
            <h3>Ekspor sebagai skill</h3>
            <p>Beri agen AI instruksi langkah demi langkah yang bisa diikuti. Simpan sebagai <code>{skillName(meta.title)}/SKILL.md</code> di folder skills agen.</p>
          </div>
          <div className="gd-export-actions">
            <button type="button" className="ui-btn ui-btn-ghost" onClick={() => { download('SKILL.md', skill(), 'text/markdown;charset=utf-8'); flash('skill-dl'); }}>
              <Icon name={done === 'skill-dl' ? 'check' : 'download'} size={16} />{done === 'skill-dl' ? 'Diunduh' : 'Unduh'}
            </button>
            <button type="button" className="ui-btn ui-btn-ghost" onClick={() => copyText(skill(), 'skill-copy')}>
              <Icon name={done === 'skill-copy' ? 'check' : 'copy'} size={16} />{done === 'skill-copy' ? 'Tersalin' : 'Salin'}
            </button>
          </div>
        </div>

        <div className="gd-export-row">
          <div className="gd-export-info">
            <h3>Salin HTML atau Markdown</h3>
            <p>Tempel panduan berformat ke Word, Google Docs, atau Notion. HTML menyertakan gambar dengan sorotan.</p>
            {progress('html') && <p className="gd-export-progress" role="status">{progress('html')}</p>}
          </div>
          <div className="gd-export-actions">
            <select className="ui-input gd-export-select" aria-label="Format salinan" value={format} onChange={e => setFormat(e.target.value as 'html' | 'markdown')}>
              <option value="html">HTML</option>
              <option value="markdown">Markdown</option>
            </select>
            <button type="button" className="ui-btn ui-btn-ghost" disabled={!!busy} onClick={copyFormatted}>
              <Icon name={done === 'copy' ? 'check' : 'copy'} size={16} />{done === 'copy' ? 'Tersalin' : 'Salin'}
            </button>
          </div>
        </div>

        <div className="gd-export-row">
          <div className="gd-export-info">
            <h3>Unduh PDF</h3>
            <p>Sampul, semua langkah, dan gambar dengan sorotan. Pilih <b>Simpan sebagai PDF</b> di dialog cetak.</p>
            {progress('pdf') && <p className="gd-export-progress" role="status">{progress('pdf')}</p>}
          </div>
          <div className="gd-export-actions">
            <button type="button" className="ui-btn ui-btn-primary" disabled={!!busy} onClick={downloadPdf}>
              <Icon name="download" size={16} />Unduh
            </button>
          </div>
        </div>
        {error && <p className="rp-note-error" role="alert">{error}</p>}
      </div>
    </UiDialog>
    {printImages && <GuidePrint guide={guide} notes={notes} meta={meta} images={printImages} />}
  </>;
}
