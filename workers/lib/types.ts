import type { FailureAnalysis } from '../../shared/failureAnalysis.ts';

export type ApiScope = 'read' | 'write' | 'share';
export type UserRole = 'admin' | 'user';
export type UserStatus = 'pending' | 'active' | 'blocked';
/** public: anyone may sign up (limited to the allowlist when it has entries). private: accounts only via admin invite. */
export type RegistrationMode = 'public' | 'private';

export interface PublicUser {
  id: string;
  email: string;
  role: UserRole;
  status: UserStatus;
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
  deletedAt?: string;
  /** Trash only: when the automatic cleanup deletes it for good. */
  purgeAt?: string;
  access?: 'owner' | 'shared' | 'admin';
  ownerEmail?: string;
}

export interface ProjectMeta {
  id: string;
  name: string;
  path: string;
  ownerUserId?: string;
  ownerEmail?: string;
  access?: 'owner' | 'shared' | 'admin';
  /** Folder-level public link (owner/admin only; the link itself is never returned). */
  publicVisibility?: 'public' | 'private';
  publicExpiresAt?: string | null;
  /** Full public URL, owner only, so it can be copied again from the Bagikan dialog. */
  publicLink?: string;
  /** Number of users this folder is shared with. */
  sharedWithCount?: number;
  /** Automatic cleanup, owner only: days until recordings move to the trash, 0 = off. */
  retentionDays?: number;
  /**
   * true when the actor sees this folder only through recording shares (no folder access): `runs` then holds just
   * the shared recordings, and folder-level views (e.g. the batch playlist) stay hidden.
   */
  recordingsOnly?: boolean;
}

export interface ProjectWithRuns extends ProjectMeta {
  runs: RunSummary[];
  trash: RunSummary[];
}

export interface HttpError extends Error {
  status?: number;
}

export function httpError(status: number, message: string): HttpError {
  return Object.assign(new Error(message), { status });
}

export function errStatus(err: unknown): number | undefined {
  return (err as { status?: number } | null)?.status;
}

export function jsonResponse(data: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...headers,
    },
  });
}

export function base64UrlEncode(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) out += bytes[i].toString(16).padStart(2, '0');
  return out;
}

export function randomToken(byteLength = 32): string {
  const buf = new Uint8Array(byteLength);
  crypto.getRandomValues(buf);
  return base64UrlEncode(buf);
}

export function randomHex(byteLength: number): string {
  const buf = new Uint8Array(byteLength);
  crypto.getRandomValues(buf);
  return bytesToHex(buf);
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return bytesToHex(new Uint8Array(digest));
}

export function timingSafeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// Same names as SECRET in scripts/trace_capture.py (a test compares them); share links keep session names visible.
export const SECRET_KEY_RE = /password|authorization|token|cookie|secret|api[_-]?key|session|card[_-]?(?:number|num$|no$|exp|cvv|cvc)|(?:^|[_-])(?:cvv|cvc|csc)2?$|exp(?:iry|iration)?[_-]?(?:month|year)/i;
export const PUBLIC_SECRET_RE = /password|authorization|token|cookie|secret|api[_-]?key|card[_-]?(?:number|num$|no$|exp|cvv|cvc)|(?:^|[_-])(?:cvv|cvc|csc)2?$|exp(?:iry|iration)?[_-]?(?:month|year)/i;

export function scrubUploaded(value: unknown): unknown {
  if (Array.isArray(value)) return value.slice(0, 2000).map(scrubUploaded);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, SECRET_KEY_RE.test(k) ? '[disembunyikan]' : scrubUploaded(v)]),
    );
  }
  if (typeof value === 'string') return value.slice(0, 16384);
  return value;
}

export function redactForShare(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactForShare);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, PUBLIC_SECRET_RE.test(key) ? '[disembunyikan]' : redactForShare(item)]),
    );
  }
  if (typeof value === 'string') {
    const text = value.replace(/(bearer\s+)[A-Za-z0-9._~+/-]+/gi, '$1[disembunyikan]');
    try {
      const u = new URL(text);
      for (const key of u.searchParams.keys()) if (PUBLIC_SECRET_RE.test(key)) u.searchParams.set(key, '[disembunyikan]');
      return u.toString();
    } catch {
      return text;
    }
  }
  return value;
}

export function parseByteRange(rangeHeader: string | null, totalSize: number): { start: number; end: number } | 'invalid' | null {
  if (!rangeHeader) return null;
  const m = /^bytes=(\d+)-(\d*)$/.exec(rangeHeader);
  if (!m) return 'invalid';
  const start = Number(m[1]);
  const end = m[2] ? Math.min(Number(m[2]), totalSize - 1) : totalSize - 1;
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= totalSize) return 'invalid';
  return { start, end };
}

export async function readBodyText(request: Request, maxBytes: number): Promise<string | null> {
  const len = Number(request.headers.get('content-length') || 0);
  if (len > maxBytes) return null;
  if (!request.body) return '';
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          return null;
        }
        chunks.push(value);
      }
    }
  } catch {
    return null;
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.byteLength;
  }
  return new TextDecoder().decode(merged);
}
