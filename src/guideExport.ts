/// <reference lib="dom" />
// Panduan export: Markdown, Agent Skill (SKILL.md), formatted HTML and baked step images.
// Pure builders (no DOM) so they can be unit-tested; only bakeStepImage touches the browser.
import type { GuideData, GuideNotes, GuideStep } from '../shared/guide.ts';

export interface GuideExportMeta {
  title: string;
  /** Folder / project name. */
  project?: string;
  /** Link back to this guide in Replay. */
  sourceUrl?: string;
}

const PRIMARY = '#7c3aed'; // --primary (shadcn violet-600)

// ---------- geometry shared with the on-screen view ----------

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

/** What to draw over a step's screenshot, in viewport pixels. */
export function highlightGeometry(step: GuideStep): {
  box: { x: number; y: number; w: number; h: number } | null;
  point: { x: number; y: number } | null;
  /** No element box, only the click point: mark the point with a ring. */
  ring: boolean;
} {
  const vp = step.viewport;
  if (!vp) return { box: null, point: null, ring: false };
  const pad = 4;
  let box = null;
  if (step.box) {
    const x = Math.max(0, step.box.x - pad), y = Math.max(0, step.box.y - pad);
    const w = Math.min(vp.w - x, step.box.w + pad * 2), h = Math.min(vp.h - y, step.box.h + pad * 2);
    if (w > 0 && h > 0) box = { x, y, w, h };
  }
  const pointer = step.action === 'click' || step.action === 'dblclick' || step.action === 'hover' || step.action === 'longpress';
  const point = step.point && pointer ? step.point : null;
  return { box, point, ring: !box && !!point };
}

// ---------- text builders ----------

const pathOf = (url: string | null): string => {
  if (!url) return '';
  try { return new URL(url).pathname || '/'; } catch { return url; }
};
const pageKey = (url: string | null): string => {
  if (!url) return '';
  try { const u = new URL(url); return u.origin + u.pathname; } catch { return url; }
};
const hostOf = (url: string | null | undefined): string => {
  if (!url) return '';
  try { return new URL(url).host; } catch { return ''; }
};

const MASKED = /\[disembunyikan\]|%5Bdisembunyikan%5D/i;

/** Loopback / private-network / mDNS host: a test server address that means nothing (or the wrong thing) to readers. */
export function isLocalHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '');
  if (h === 'localhost' || h === '::1' || h === '0.0.0.0' || h.endsWith('.localhost') || h.endsWith('.local')) return true;
  const m = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(h);
  if (!m) return false;
  const a = Number(m[1]), b = Number(m[2]);
  return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
}

/**
 * True when a recorded page URL may be offered as a link: http(s), not a loopback/private test host and
 * without a masked secret (a link with `token=[disembunyikan]` opens a broken page).
 */
export function isLinkableUrl(url: string | null | undefined): url is string {
  if (!url || MASKED.test(url)) return false;
  try {
    const u = new URL(url);
    return (u.protocol === 'http:' || u.protocol === 'https:') && !isLocalHost(u.hostname);
  } catch { return false; }
}

/** Path (+ query) of a page URL for display; the origin is dropped. */
export const displayPath = (url: string | null): string => {
  if (!url) return '';
  try { const u = new URL(url); return decodeURIComponent((u.pathname || '/') + u.search); } catch { return url; }
};

export interface GuideSection { url: string | null; title: string; group: boolean; steps: { step: GuideStep; index: number }[] }

/**
 * Sections of a guide. When the capture recorded the enclosing test.step of each step (`group`), steps are
 * grouped by it, so the Panduan follows the same outline as the video timeline; otherwise consecutive steps on the
 * same page form a section (older recordings).
 */
export function guideSections(guide: GuideData): GuideSection[] {
  const grouped = guide.steps.some(s => s.group);
  const out: (GuideSection & { key: string })[] = [];
  guide.steps.forEach((step, index) => {
    const key = grouped ? `g:${step.group || ''}` : pageKey(step.url);
    const last = out[out.length - 1];
    if (last && last.key === key) {
      last.steps.push({ step, index });
      if (!last.title && !grouped && step.pageTitle) last.title = step.pageTitle;
    } else {
      out.push({ key, url: step.url, title: (grouped ? step.group : step.pageTitle) || '', group: grouped, steps: [{ step, index }] });
    }
  });
  return out;
}

/** Heading text of a section: its title, else the page path. */
export const sectionHead = (sec: GuideSection): string => sec.title || pathOf(sec.url);

const indent = (text: string, pad: string) => text.split('\n').map(l => (l ? pad + l : '')).join('\n');

/** Numbered step list; a description is indented under its step so it stays inside that list item. */
export function guideMarkdown(guide: GuideData, notes: GuideNotes = {}, meta?: GuideExportMeta): string {
  const body = guide.steps
    .map((s, i) => (notes[i] ? `${s.n}. ${s.text}\n\n${indent(notes[i], '   ')}\n` : `${s.n}. ${s.text}`))
    .join('\n');
  return meta?.title ? `# ${meta.title}\n\n${body}` : body;
}

/** Agent Skill name: lowercase letters, digits and hyphens, at most 64 characters. */
export function skillName(title: string): string {
  const slug = title
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  // Max 64 characters, cut at a word boundary when possible.
  const head = slug.slice(0, 65);
  const dash = head.lastIndexOf('-');
  const cut = slug.length <= 64 ? slug : dash > 0 ? head.slice(0, dash) : slug.slice(0, 64);
  return cut.replace(/-+$/g, '') || 'panduan-replay';
}

/**
 * A SKILL.md (Agent Skills format: YAML front matter with name + description, then instructions)
 * that lets an AI agent repeat the recorded flow in a browser.
 */
export function guideSkill(guide: GuideData, notes: GuideNotes = {}, meta: GuideExportMeta): string {
  const title = meta.title.trim() || 'Panduan Replay';
  const start = guide.steps.find(s => s.url)?.url || null;
  const host = hostOf(start);
  const description = `Langkah demi langkah untuk "${title}"${host ? ` di ${host}` : ''}. Gunakan saat diminta menjalankan alur ini di browser.`.slice(0, 1024);
  const lines: string[] = [
    '---',
    `name: ${skillName(title)}`,
    `description: ${JSON.stringify(description)}`,
    '---',
    '',
    `# ${title}`,
    '',
    `Instruksi ini dibuat oleh Replay dari rekaman pengujian end-to-end${meta.project ? ` (folder ${meta.project})` : ''}. Ikuti langkahnya berurutan di browser.`,
    '',
    '## Sebelum mulai',
    '',
    ...(start ? [isLinkableUrl(start) ? `- Buka ${start}` : `- Buka halaman ${displayPath(start)} di aplikasi yang diuji (rekaman dibuat di server uji ${hostOf(start) || 'lokal'}; sesuaikan alamatnya, dan minta nilai yang disamarkan ke pengguna).`] : []),
    '- Nilai yang disamarkan (`••••`) adalah rahasia: minta ke pengguna, jangan menebak.',
    '- Setelah setiap langkah, pastikan halaman berubah sesuai harapan sebelum lanjut. Jika elemen tidak ditemukan, berhenti dan laporkan nomor langkahnya.',
    '',
    '## Langkah',
  ];
  for (const sec of guideSections(guide)) {
    const page = sec.url ? (isLinkableUrl(sec.url) ? sec.url : displayPath(sec.url)) : '';
    const where = sec.title && page ? `${sec.title} (${page})` : sec.title || page;
    lines.push('', where ? (sec.group ? `### ${where}` : `### Halaman: ${where}`) : '### Langkah', '');
    for (const { step, index } of sec.steps) {
      lines.push(`${step.n}. ${step.text}`);
      if (notes[index]) lines.push(indent(`Catatan: ${notes[index]}`, '   '));
    }
  }
  if (meta.sourceUrl) lines.push('', '---', '', `Sumber: ${meta.sourceUrl}`);
  return lines.join('\n') + '\n';
}

export const escapeHtml = (s: string): string =>
  s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/**
 * Formatted HTML for pasting into Word / Google Docs. Inline styles only (editors drop <style>);
 * images are data URLs so they paste without a login. `images[i]` belongs to guide.steps[i].
 */
export function guideHtml(guide: GuideData, notes: GuideNotes, meta: GuideExportMeta, images: (string | null)[]): string {
  const font = "font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;";
  const parts: string[] = [
    `<div style="${font}color:#18181b">`,
    `<h1 style="font-size:24px;margin:0 0 4px">${escapeHtml(meta.title)}</h1>`,
    `<p style="color:#71717a;margin:0 0 16px">${guide.steps.length} langkah${meta.project ? ` · ${escapeHtml(meta.project)}` : ''}</p>`,
  ];
  for (const sec of guideSections(guide)) {
    const head = sectionHead(sec);
    if (head) parts.push(`<h2 style="font-size:16px;margin:20px 0 8px;color:#3f3f46">${escapeHtml(head)}</h2>`);
    for (const { step, index } of sec.steps) {
      parts.push(`<p style="font-size:15px;margin:14px 0 6px"><b style="color:${PRIMARY}">${step.n}.</b> ${escapeHtml(step.text)}</p>`);
      if (notes[index]) parts.push(`<p style="margin:0 0 8px;color:#52525b;white-space:pre-line">${escapeHtml(notes[index])}</p>`);
      const img = images[index];
      if (img) parts.push(`<p style="margin:0 0 8px"><img src="${img}" alt="${escapeHtml(step.text)}" width="560" style="max-width:100%;border:1px solid #e4e4e7;border-radius:8px"></p>`);
    }
  }
  if (meta.sourceUrl) parts.push(`<p style="color:#71717a;font-size:12px;margin-top:20px">Sumber: <a href="${escapeHtml(meta.sourceUrl)}">${escapeHtml(meta.sourceUrl)}</a></p>`);
  parts.push('</div>');
  return parts.join('\n');
}

// ---------- browser-only ----------

/**
 * Draws the step screenshot with its highlight baked in (and the same auto-zoom crop as on
 * screen), as a JPEG data URL. Exports need this: pasted HTML and PDFs cannot use DOM overlays.
 */
export async function bakeStepImage(step: GuideStep, src: string, maxWidth = 1200): Promise<string | null> {
  const img = new Image();
  img.src = src;
  try { await img.decode(); } catch { return null; }
  const vp = step.viewport ?? { w: img.naturalWidth, h: img.naturalHeight };
  const scale = img.naturalWidth / vp.w; // screenshot pixels per viewport pixel (2 for DPR-2 renders)
  const zm = guideZoom(step);
  const crop = zm ? { x: zm.left, y: zm.top, w: vp.w / zm.z, h: vp.h / zm.z } : { x: 0, y: 0, w: vp.w, h: vp.h };
  const outW = Math.round(Math.min(maxWidth, crop.w * scale));
  const k = outW / crop.w; // output pixels per viewport pixel
  const outH = Math.round(crop.h * k);
  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, outW, outH);
  ctx.drawImage(img, crop.x * scale, crop.y * scale, crop.w * scale, crop.h * scale, 0, 0, outW, outH);

  const g = highlightGeometry(step);
  const u = Math.max(1, outW / 640); // line unit: keeps strokes visible on large crops
  const toX = (x: number) => (x - crop.x) * k, toY = (y: number) => (y - crop.y) * k;
  if (g.box) {
    const x = toX(g.box.x), y = toY(g.box.y), w = g.box.w * k, h = g.box.h * k;
    ctx.lineJoin = 'round';
    ctx.strokeStyle = 'rgba(124,58,237,.25)';
    ctx.lineWidth = 8 * u;
    ctx.beginPath(); ctx.roundRect(x - 2 * u, y - 2 * u, w + 4 * u, h + 4 * u, 8 * u); ctx.stroke();
    ctx.strokeStyle = PRIMARY;
    ctx.lineWidth = 2.5 * u;
    ctx.beginPath(); ctx.roundRect(x, y, w, h, 6 * u); ctx.stroke();
  } else if (g.ring && g.point) {
    const cx = toX(g.point.x), cy = toY(g.point.y), r = 22 * u;
    ctx.fillStyle = 'rgba(124,58,237,.14)';
    ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.fill();
    ctx.lineWidth = 6 * u;
    ctx.strokeStyle = 'rgba(124,58,237,.25)';
    ctx.beginPath(); ctx.arc(cx, cy, r + 6 * u, 0, Math.PI * 2); ctx.stroke();
    ctx.lineWidth = 3 * u;
    ctx.strokeStyle = PRIMARY;
    ctx.beginPath(); ctx.arc(cx, cy, r + 1.5 * u, 0, Math.PI * 2); ctx.stroke();
    ctx.strokeStyle = '#fff';
    ctx.beginPath(); ctx.arc(cx, cy, r - 1.5 * u, 0, Math.PI * 2); ctx.stroke();
  }
  return canvas.toDataURL('image/jpeg', 0.85);
}
