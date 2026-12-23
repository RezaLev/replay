/** Scenario catalog (Import skenario): the planned tests of a folder, run or not. Shared by the Worker and dev server. */
import type { CatalogEntry } from './types.ts';

export const CATALOG_MAX_SCENARIOS = 2000;
export const CATALOG_MAX_TITLE = 500;
/** Length uploads keep of a run title (workers/lib/storage.ts initUpload). Catalog titles match runs on this prefix. */
export const RUN_TITLE_MAX = 200;
export const CATALOG_MAX_FILE = 300;
export const CATALOG_MAX_STEPS = 50;
export const CATALOG_MAX_STEP = 300;
export const CATALOG_MAX_TAGS = 20;
export const CATALOG_MAX_TAG = 60;

export type CatalogMode = 'replace' | 'merge';

/** Validate an untrusted scenario list; duplicate titles keep the first entry. Returns an error message (Indonesian) when invalid. */
export function cleanCatalog(input: unknown): CatalogEntry[] | { error: string } {
  if (!Array.isArray(input)) return { error: 'scenarios wajib berupa daftar skenario.' };
  if (input.length > CATALOG_MAX_SCENARIOS) return { error: `Maksimal ${CATALOG_MAX_SCENARIOS} skenario per import.` };
  const strings = (v: unknown, max: number, len: number, what: string): string[] | string => {
    if (v === undefined || v === null) return [];
    if (!Array.isArray(v) || v.length > max) return `${what} maksimal ${max} butir.`;
    const out: string[] = [];
    for (const s of v) {
      if (typeof s !== 'string' || s.length > len) return `Tiap ${what} berupa teks maksimal ${len} karakter.`;
      if (s.trim()) out.push(s.trim());
    }
    return out;
  };
  const seen = new Set<string>();
  const out: CatalogEntry[] = [];
  for (const [i, raw] of input.entries()) {
    const at = `Skenario ke-${i + 1}`;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: `${at} tidak valid.` };
    const o = raw as Record<string, unknown>;
    const title = typeof o.title === 'string' ? o.title.trim() : '';
    if (!title || title.length > CATALOG_MAX_TITLE) return { error: `${at}: judul wajib diisi dan maksimal ${CATALOG_MAX_TITLE} karakter.` };
    if (o.file !== undefined && o.file !== null && (typeof o.file !== 'string' || o.file.length > CATALOG_MAX_FILE)) {
      return { error: `${at}: file maksimal ${CATALOG_MAX_FILE} karakter.` };
    }
    let line: number | null = null;
    if (o.line !== undefined && o.line !== null) {
      if (typeof o.line !== 'number' || !Number.isInteger(o.line) || o.line < 0 || o.line > 10_000_000) return { error: `${at}: line harus bilangan bulat.` };
      line = o.line;
    }
    const langkah = strings(o.langkah, CATALOG_MAX_STEPS, CATALOG_MAX_STEP, 'langkah');
    if (typeof langkah === 'string') return { error: `${at}: ${langkah}` };
    const tags = strings(o.tags, CATALOG_MAX_TAGS, CATALOG_MAX_TAG, 'tag');
    if (typeof tags === 'string') return { error: `${at}: ${tags}` };
    // Run titles are cut to 200 characters at upload (initUpload): cut the same way so they still match.
    const key = title.slice(0, RUN_TITLE_MAX);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ title: key, file: typeof o.file === 'string' ? o.file.trim() : '', line, langkah, tags });
  }
  return out;
}

export function cleanCatalogMode(v: unknown): CatalogMode | null {
  if (v === undefined || v === null || v === '') return 'replace';
  return v === 'replace' || v === 'merge' ? v : null;
}
