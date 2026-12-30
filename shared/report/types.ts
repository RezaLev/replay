export type ReportFormat = 'pdf' | 'xlsx' | 'csv' | 'md';

/** One recorded attempt, as stored per run (skema.json / D1 scenarios row). */
export interface SkemaInput {
  runId: string;
  title: string;
  status: string;
  startedAt?: string | null;
  duration?: number | null;
  langkah: string[];
  ekspektasi: string[];
  bukti: string | null;
  hasSkema: boolean;
}

export type Hasil = 'passed' | 'failed' | 'flaky' | 'skipped';

/** One planned scenario of a folder (scenario_catalog row / catalog.json entry), imported from `playwright test --list`. */
export interface CatalogEntry {
  title: string; // same format as run titles: file › describe › test
  file?: string;
  line?: number | null;
  langkah: string[]; // planned steps (test.step titles)
  tags?: string[];
}

/** One moment Replay saw a scenario: an import of its title or a recorded run. */
export interface Sighting {
  title: string;
  at: string | null | undefined;
}

export interface ScenarioRow extends SkemaInput {
  id: string; // ID-001
  name: string; // test title (last segment of title)
  file: string;
  hasil: Hasil;
  /** Catalog scenario that was never run: runId is '' (no replay/log), hasil 'skipped', langkah = planned steps. */
  notRun?: boolean;
  /** Earliest known import or run (ISO), not when the test was written. null = unknown or not shown to this reader. */
  firstSeenAt: string | null;
}

export interface ReportSummary {
  total: number;
  passed: number;
  failed: number;
  flaky: number;
  skipped: number;
  /** passed + failed + flaky: rows that count toward rate. 0 (e.g. a folder with only a catalog) → show rate as "—". */
  judged: number;
  rate: number; // percent, 1 decimal; 0 when judged is 0
}

export interface ReportData {
  projectId: string;
  projectName: string;
  generatedAt: string;
  summary: ReportSummary;
  scenarios: ScenarioRow[];
}
