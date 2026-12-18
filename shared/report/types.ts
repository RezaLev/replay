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

export interface ScenarioRow extends SkemaInput {
  id: string; // ID-001
  name: string; // test title (last segment of title)
  file: string;
  hasil: Hasil;
}

export interface ReportSummary {
  total: number;
  passed: number;
  failed: number;
  flaky: number;
  skipped: number;
  rate: number; // percent, 1 decimal
}

export interface ReportData {
  projectId: string;
  projectName: string;
  generatedAt: string;
  summary: ReportSummary;
  scenarios: ScenarioRow[];
}
