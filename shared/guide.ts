/**
 * Panduan langkah (Tango-style step guide) — shared contract between
 * capture (scripts/trace_capture.py + collect.py), storage backends
 * (scripts/recordings.ts, workers/*) and the UI (src/Player*).
 *
 * Files per run:
 *   guide.json          -> GuideData (without `images`)
 *   guide/001.webp ...  -> screenshot per step: WebP rendered from the DOM snapshot at 2x
 *   guide/001.jpg  ...  -> or JPEG screencast frame (fallback / older recordings)
 *
 * Mobile recordings (Appium) use the same files; the viewport is the phone's screen, usually portrait.
 *
 * Coordinates: `box` and `point` are in page CSS pixels of the viewport
 * ({viewport.w, viewport.h}); the image covers the whole viewport, so the UI
 * positions the highlight with percentages (box.x / viewport.w * 100 ...).
 */

export type GuideAction = 'click' | 'dblclick' | 'fill' | 'select' | 'check' | 'uncheck' | 'press' | 'hover' | 'upload' | 'goto'
  | 'longpress' | 'swipe'; // mobile (scripts/collect_mobile.py); a tap is 'click'

export interface GuideBox { x: number; y: number; w: number; h: number }

export interface GuideStep {
  n: number;                 // 1-based
  text: string;              // Indonesian instruction, already scrubbed
  action: GuideAction;
  waktu: string;             // ISO time of the action (same clock as events[].waktu)
  url: string | null;        // page URL (query secrets scrubbed)
  pageTitle: string | null;  // document title if known
  image: string | null;      // "001.webp" or "001.jpg" (file under guide/), null if no image
  viewport: { w: number; h: number } | null;
  box: GuideBox | null;      // target element bounding box
  point: { x: number; y: number } | null; // click point
  group?: string | null;     // title of the enclosing test.step (Panduan sections follow the video timeline)
  inVideo?: boolean;         // false: happened in another browser window than the video (no "Lihat di video"); missing = true
  failed?: boolean;          // true: the action that made the test fail
  // Video highlight precision (kit >= this version; optional, older recordings lack them — see shared/highlight.ts):
  frame?: { w: number; h: number }; // px size of the screencast frames the viewport was recorded at (the video shows
                                    // them at its top-left, padded to the video size)
  videoBox?: GuideBox | null; // where the video shows the target when that is not `box` (the picture may be scrolled
                             // differently); null: the video never shows it (no highlight)
  videoViewport?: { w: number; h: number }; // size videoBox is measured in, when the video shows more than the picture
                             // (a Windows app: all its windows; the picture has one)
  outline?: number;          // ms: the video itself shows an outline around the target, from this long before `waktu` until it
  boxFrom?: string;          // ISO: first video frame where the target is at `box` (it was scrolled into view / moving / appearing)
  boxUntil?: string;         // ISO: first video frame without the target (the action removed it or loaded another page)
}

export interface GuideData {
  v: 1;
  steps: GuideStep[];
}

/**
 * Upload payload (commit body field `guide`): guide plus, optionally, base64 images (JPEG/WebP) keyed by
 * file name. Without `images` (or for names missing from it) the server looks for the image the client
 * PUT to the presigned `guideUploadUrls[name]` returned by upload init; a step whose image is in neither
 * place is kept with `image: null`.
 */
export interface GuideUpload extends GuideData {
  images?: Record<string, string>;
}

export const GUIDE_MAX_STEPS = 300;
export const GUIDE_MAX_IMAGE_BYTES = 1024 * 1024;       // decoded, per image
/** One recording: its video and all its guide images together. */
export const RECORDING_MAX_BYTES = 500 * 1024 * 1024;
export const mb = (bytes: number): string => `${bytes / 1024 / 1024} MB`;
export const GUIDE_IMAGE_RE = /^\d{3}\.(?:jpg|webp)$/;

/** Content-Type for a guide image file name (already validated by GUIDE_IMAGE_RE). */
export const guideImageType = (name: string): string => (name.endsWith('.webp') ? 'image/webp' : 'image/jpeg');

/** At most this many guide images can be requested as presigned PUT URLs in one upload session. */
export const GUIDE_MAX_UPLOAD_IMAGES = GUIDE_MAX_STEPS;

/**
 * Validates the `guideImages` list of an upload init (file names to receive presigned PUT URLs).
 * Returns the de-duplicated names, or an error message (Indonesian) when the list is invalid.
 */
export function parseGuideImageNames(input: unknown): string[] | { error: string } {
  if (input === undefined || input === null) return [];
  if (!Array.isArray(input)) return { error: 'guideImages harus berupa array nama file (mis. ["001.webp"]).' };
  const names = new Set<string>();
  for (const name of input) {
    if (typeof name !== 'string' || !GUIDE_IMAGE_RE.test(name)) {
      return { error: `Nama gambar panduan tidak valid: ${String(name).slice(0, 40)} (format NNN.webp atau NNN.jpg).` };
    }
    names.add(name);
  }
  if (names.size > GUIDE_MAX_UPLOAD_IMAGES) return { error: `guideImages maksimal ${GUIDE_MAX_UPLOAD_IMAGES} file.` };
  return [...names];
}

/** True when the first bytes match the file extension (RIFF....WEBP for .webp, FF D8 for .jpg). */
export function imageMagicOk(name: string, b: Uint8Array): boolean {
  if (name.endsWith('.webp')) {
    // RIFF....WEBP
    return b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50;
  }
  return b.length >= 4 && b[0] === 0xff && b[1] === 0xd8;
}

const ACTIONS: ReadonlySet<string> = new Set(['click', 'dblclick', 'fill', 'select', 'check', 'uncheck', 'press', 'hover', 'upload', 'goto', 'longpress', 'swipe']);

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v: unknown, max: number): string | null => (typeof v === 'string' && v.trim() ? v.slice(0, max) : null);

const isoTime = (v: unknown): string | null => (typeof v === 'string' && v.length <= 40 && Number.isFinite(Date.parse(v)) ? v : null);

function frameSize(v: unknown): { w: number; h: number } | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  const w = num(o.w), h = num(o.h);
  return w && h && w > 0 && h > 0 && w <= 16384 && h <= 16384 ? { w, h } : null;
}

function box(v: unknown): GuideBox | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  const x = num(o.x), y = num(o.y), w = num(o.w), h = num(o.h);
  return x === null || y === null || w === null || h === null || w < 0 || h < 0 ? null : { x, y, w, h };
}

/** Validate/normalise untrusted guide JSON. Returns null when there is nothing usable. */
export function cleanGuide(input: unknown): GuideData | null {
  if (!input || typeof input !== 'object') return null;
  const raw = (input as { steps?: unknown }).steps;
  if (!Array.isArray(raw)) return null;
  const steps: GuideStep[] = [];
  for (const item of raw.slice(0, GUIDE_MAX_STEPS)) {
    if (!item || typeof item !== 'object') continue;
    const s = item as Record<string, unknown>;
    const text = str(s.text, 500);
    if (!text) continue;
    const vp = s.viewport && typeof s.viewport === 'object' ? (s.viewport as Record<string, unknown>) : null;
    const vw = num(vp?.w), vh = num(vp?.h);
    const pt = s.point && typeof s.point === 'object' ? (s.point as Record<string, unknown>) : null;
    const px = num(pt?.x), py = num(pt?.y);
    const image = typeof s.image === 'string' && GUIDE_IMAGE_RE.test(s.image) ? s.image : null;
    steps.push({
      n: steps.length + 1,
      text,
      action: typeof s.action === 'string' && ACTIONS.has(s.action) ? (s.action as GuideAction) : 'click',
      waktu: str(s.waktu, 40) || '',
      url: str(s.url, 2048),
      pageTitle: str(s.pageTitle, 300),
      image,
      viewport: vw && vh && vw > 0 && vh > 0 ? { w: vw, h: vh } : null,
      box: box(s.box),
      point: px !== null && py !== null ? { x: px, y: py } : null,
      ...(str(s.group, 200) ? { group: str(s.group, 200) } : {}),
      ...(s.inVideo === false ? { inVideo: false } : {}),
      ...(s.failed === true ? { failed: true } : {}),
      ...(frameSize(s.frame) ? { frame: frameSize(s.frame)! } : {}),
      ...(s.videoBox === null || box(s.videoBox) ? { videoBox: box(s.videoBox) } : {}),
      ...(frameSize(s.videoViewport) ? { videoViewport: frameSize(s.videoViewport)! } : {}),
      ...(num(s.outline) && num(s.outline)! > 0 && num(s.outline)! <= 10000 ? { outline: num(s.outline)! } : {}),
      ...(isoTime(s.boxFrom) ? { boxFrom: isoTime(s.boxFrom)! } : {}),
      ...(isoTime(s.boxUntil) ? { boxUntil: isoTime(s.boxUntil)! } : {}),
    });
  }
  return steps.length ? { v: 1, steps } : null;
}

/** Decode the `images` map of an upload, enforcing name and size limits; `budget` = what the video left of RECORDING_MAX_BYTES. */
export function decodeGuideImages(input: unknown, referenced: GuideData, budget = RECORDING_MAX_BYTES): Map<string, Uint8Array> {
  const out = new Map<string, Uint8Array>();
  if (!input || typeof input !== 'object') return out;
  const wanted = new Set(referenced.steps.map(s => s.image).filter((x): x is string => !!x));
  let total = 0;
  for (const [name, b64] of Object.entries(input as Record<string, unknown>)) {
    if (!GUIDE_IMAGE_RE.test(name) || !wanted.has(name) || typeof b64 !== 'string') continue;
    let bytes: Uint8Array;
    try {
      const bin = atob(b64);
      bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    } catch {
      continue;
    }
    if (!imageMagicOk(name, bytes)) continue; // must match the extension's magic bytes
    if (bytes.length > GUIDE_MAX_IMAGE_BYTES) continue;
    total += bytes.length;
    if (total > budget) break;
    out.set(name, bytes);
  }
  return out;
}

// Per-step descriptions written by people in the Panduan view, keyed by the step's index
// (0-based, matching guide.steps). Stored in run.json so they survive a re-upload of the run.
export type GuideNotes = Record<string, string>;
export const GUIDE_NOTE_MAX = 2000;

export function validGuideNote(index: unknown, note: unknown): index is number {
  return typeof index === 'number' && Number.isInteger(index) && index >= 0 && index < GUIDE_MAX_STEPS
    && typeof note === 'string' && note.length <= GUIDE_NOTE_MAX;
}

/** Returns the notes with `index` set to `note` (or removed when blank); undefined when none remain. */
export function withGuideNote(notes: GuideNotes | undefined, index: number, note: string): GuideNotes | undefined {
  const next: GuideNotes = { ...(notes || {}) };
  const text = note.trim();
  if (text) next[index] = text; else delete next[index];
  return Object.keys(next).length ? next : undefined;
}

/** Keeps only well-formed entries (numeric index in range, non-empty string within the size limit). */
export function cleanGuideNotes(input: unknown): GuideNotes {
  const out: GuideNotes = {};
  if (!input || typeof input !== 'object' || Array.isArray(input)) return out;
  for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
    const i = Number(k);
    if (!/^\d+$/.test(k) || i >= GUIDE_MAX_STEPS || typeof v !== 'string') continue;
    const text = v.trim().slice(0, GUIDE_NOTE_MAX);
    if (text) out[k] = text;
  }
  return out;
}

/** Compact Panduan step list for agents (MCP get_recording): what each step says, whether it has an image, and its description. */
export function guideOutline(
  guide: GuideData | null,
  notes: GuideNotes | undefined,
): { index: number; text: string; image: boolean; note?: string }[] | undefined {
  if (!guide) return undefined;
  return guide.steps.map((s, index) => ({ index, text: s.text, image: Boolean(s.image), ...(notes?.[index] ? { note: notes[index] } : {}) }));
}
