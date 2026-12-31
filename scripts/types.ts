import type { FailureAnalysis } from '../shared/failureAnalysis.ts';

export type ApiScope = 'read' | 'write' | 'share';

export interface PublicUser {
  id: string;
  email: string;
}

export interface AuthCredential {
  user: PublicUser;
  scopes: ApiScope[];
  keyId?: string;
  via: 'key' | 'session';
}

export interface ShareRecord {
  visibility: 'public' | 'private';
  tokenHash: string;
  expiresAt: string | null;
}

export interface RunRecord {
  id: string;
  projectId: string;
  title: string;
  reportTitle?: string;
  /** One test invocation (collect.py call / CI job); see shared/batch.ts. */
  batchId?: string;
  batchLabel?: string;
  status: string;
  startedAt?: string;
  duration?: number;
  approximate?: boolean;
  videoStart?: string | null;
  video?: string | null;
  events?: unknown[];
  annotations?: Record<string, string>;
  /** Descriptions for Panduan steps, keyed by guide step index. */
  guideNotes?: Record<string, string>;
  /** Suspected cause written by an AI agent (MCP save_failure_analysis); never shown on public pages. */
  failureAnalysis?: FailureAnalysis;
  archivedAt?: string;
  share?: ShareRecord;
}

export interface RunSummary extends Omit<RunRecord, 'events' | 'share' | 'failureAnalysis'> {
  /** When Replay received the recording (list order: status, then this, newest first). */
  createdAt?: string;
  eventCount?: number;
  noteCount?: number;
  shareVisibility?: 'public' | 'private';
  shareExpiresAt?: string | null;
  deleted?: boolean;
}

export interface ProjectMeta {
  id: string;
  name: string;
  path: string;
  publicVisibility?: 'public' | 'private';
  publicExpiresAt?: string | null;
  publicLink?: string;
  sharedWithCount?: number;
}

export interface ProjectWithRuns extends ProjectMeta {
  runs: RunSummary[];
  trash: RunSummary[];
}

export interface HttpError extends Error {
  status?: number;
  code?: string;
}

export function httpError(status: number, message: string): HttpError {
  return Object.assign(new Error(message), { status });
}

export function errCode(err: unknown): string | undefined {
  return (err as { code?: string } | null)?.code;
}

export function errStatus(err: unknown): number | undefined {
  return (err as { status?: number } | null)?.status;
}
