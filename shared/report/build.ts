import type { Hasil, ReportData, ReportSummary, ScenarioRow, SkemaInput } from './types.ts';

const ORDER: Record<Hasil, number> = { failed: 0, flaky: 1, skipped: 2, passed: 3 };
const SEP = ' › ';

function toHasil(status: string): Hasil {
  if (status === 'passed') return 'passed';
  if (status === 'skipped') return 'skipped';
  return 'failed';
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
    rate: counted ? Math.round((passed / counted) * 1000) / 10 : 0,
  };
}

/** Group attempts by scenario title, keep the newest, mark flaky when an earlier attempt failed. */
export function buildReport(projectId: string, projectName: string, inputs: SkemaInput[], now = new Date()): ReportData {
  const groups = new Map<string, SkemaInput[]>();
  for (const r of inputs) groups.set(r.title, [...(groups.get(r.title) ?? []), r]);
  const rows: Omit<ScenarioRow, 'id'>[] = [];
  for (const [title, attempts] of groups) {
    attempts.sort((a, b) => (b.startedAt || '').localeCompare(a.startedAt || ''));
    const latest = attempts[0];
    let hasil = toHasil(latest.status);
    if (hasil === 'passed' && attempts.slice(1).some((a) => toHasil(a.status) === 'failed')) hasil = 'flaky';
    const parts = title.split(SEP);
    rows.push({ ...latest, hasil, name: parts[parts.length - 1], file: parts[0] });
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
