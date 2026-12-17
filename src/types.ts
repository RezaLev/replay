export interface AuthUser {
  id: string;
  email: string;
}

export interface RunSummary {
  id: string;
  projectId: string;
  title: string;
  reportTitle?: string;
  status: string;
  startedAt?: string;
  duration?: number;
  video?: string | null;
  archivedAt?: string;
  deleted?: boolean;
  eventCount?: number;
  noteCount?: number;
  shareVisibility?: 'public' | 'private';
  shareExpiresAt?: string | null;
}

export interface Project {
  id: string;
  name: string;
  path: string;
  runs: RunSummary[];
  trash?: RunSummary[];
}

export interface ReplayEvent {
  waktu?: string;
  timestamp?: string;
  time?: string;
  langkah?: string;
  metode?: string;
  url?: string;
  status?: number;
  payload?: unknown;
  response?: unknown;
  type?: string;
  jenis?: string;
  level?: string;
  message?: string;
  pesan?: string;
  [key: string]: unknown;
}

export type FolderModalTarget =
  | { action: 'create'; project?: undefined }
  | { action: 'rename' | 'delete'; project: Project };
