import type { CatalogEntry, Hasil, ReportData, ReportSummary, ScenarioRow, Sighting, SkemaInput } from './types.ts';
import { RUN_TITLE_MAX } from './catalog.ts';

const ORDER: Record<Hasil, number> = { failed: 0, flaky: 1, skipped: 2, passed: 3 };
const SEP = ' › ';
/** "Tidak stabil" looks at this many newest attempts of a scenario, the latest included; skipped ones do not count. */
export const FLAKY_WINDOW = 5;

function toHasil(status: string): Hasil {
  if (status === 'passed') return 'passed';
  if (status === 'skipped') return 'skipped';
  return 'failed';
}

/** Start as an instant, because startedAt may carry any UTC offset. Missing or unreadable = oldest, as in Riwayat. */
function startedMs(a: SkemaInput): number {
  const ms = Date.parse(a.startedAt || '');
  return Number.isFinite(ms) ? ms : -Infinity;
}

export function summarize(rows: { hasil: Hasil }[]): ReportSummary {
  const n = (h: Hasil) => rows.filter((r) => r.hasil === h).length;
  const passed = n('passed');
  const skipped = n('skipped');
  const counted = rows.length - skipped;
  return {
    total: rows.length,
    passed,
    failed: n('failed'),
    flaky: n('flaky'),
    skipped,
    judged: counted,
    rate: counted ? Math.round((passed / counted) * 1000) / 10 : 0,
  };
}

/**
 * Group attempts by scenario title, keep the newest, mark flaky when it passed but another of the last FLAKY_WINDOW failed.
 * `inputs` come most recently received first: attempts with the same (or no) start time keep that order.
 * Catalog scenarios (Import skenario) without any attempt become "not run" rows (hasil 'skipped', no run);
 * a run without skema steps falls back to the catalog's planned steps.
 * firstSeenAt is the earliest of `sightings`; callers pass none when the reader may not know it.
 */
export function buildReport(
  projectId: string,
  projectName: string,
  inputs: SkemaInput[],
  catalog: CatalogEntry[] = [],
  sightings: Sighting[] = [],
  now = new Date(),
): ReportData {
  const groups = new Map<string, SkemaInput[]>();
  for (const r of inputs) groups.set(r.title, [...(groups.get(r.title) ?? []), r]);
  // Catalog titles are cut to the length uploads keep; compare on that prefix so a long title matches its runs
  // even where run titles were not cut (local collect.py runs in dev mode).
  const key = (title: string) => title.slice(0, RUN_TITLE_MAX);
  const planned = new Map(catalog.map((c) => [key(c.title), c]));
  const ran = new Set([...groups.keys()].map(key));
  // Compared as numbers: startedAt comes from the uploader and may carry any UTC offset.
  const firstSeen = new Map<string, number>();
  for (const { title, at } of sightings) {
    const ms = Date.parse(at || '');
    if (Number.isFinite(ms)) firstSeen.set(key(title), Math.min(ms, firstSeen.get(key(title)) ?? Infinity));
  }
  const firstSeenAt = (title: string) => {
    const ms = firstSeen.get(key(title));
    return ms === undefined ? null : new Date(ms).toISOString();
  };
  const rows: Omit<ScenarioRow, 'id'>[] = [];
  const split = (title: string) => {
    const parts = title.split(SEP);
    return { name: parts[parts.length - 1], file: parts[0] };
  };
  for (const [title, attempts] of groups) {
    attempts.sort((a, b) => startedMs(b) - startedMs(a) || 0); // || 0: two undated attempts give NaN
    const latest = attempts[0];
    let hasil = toHasil(latest.status);
    const recent = attempts.map((a) => toHasil(a.status)).filter((h) => h !== 'skipped').slice(0, FLAKY_WINDOW);
    if (hasil === 'passed' && recent.includes('failed')) hasil = 'flaky';
    const plan = planned.get(key(title));
    const langkah = latest.langkah.length || !plan ? latest.langkah : plan.langkah;
    rows.push({ ...latest, langkah, hasil, firstSeenAt: firstSeenAt(title), ...split(title) });
  }
  for (const c of catalog) {
    if (ran.has(key(c.title))) continue;
    rows.push({
      runId: '', title: c.title, status: 'skipped', startedAt: null, duration: null,
      langkah: c.langkah, ekspektasi: [], bukti: null, hasSkema: false,
      hasil: 'skipped', notRun: true, firstSeenAt: firstSeenAt(c.title), ...split(c.title),
    });
  }
  rows.sort((a, b) => ORDER[a.hasil] - ORDER[b.hasil] || a.name.localeCompare(b.name));
  const scenarios = rows.map((r, i) => ({ ...r, id: `ID-${String(i + 1).padStart(3, '0')}` }));
  return { projectId, projectName, generatedAt: now.toISOString(), summary: summarize(scenarios), scenarios };
}

export interface Skema {
  langkah: string[];
  ekspektasi: string[];
  bukti: string | null;
}

/** Validate untrusted skema input (upload body / skema.json): short strings only, bounded. */
export function cleanSkema(v: unknown): Skema | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  const list = (x: unknown) => (Array.isArray(x) ? x.filter((s): s is string => typeof s === 'string').slice(0, 200).map((s) => s.slice(0, 500)) : []);
  return { langkah: list(o.langkah), ekspektasi: list(o.ekspektasi), bukti: typeof o.bukti === 'string' ? o.bukti.slice(0, 1000) : null };
}
