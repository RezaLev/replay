export type UserRole = 'admin' | 'user';
export type UserStatus = 'pending' | 'active' | 'blocked';
/** public: anyone may sign up (limited to the allowlist when it has entries). private: accounts only via admin invite. */
export type RegistrationMode = 'public' | 'private';
export type ResourceAccess = 'owner' | 'shared' | 'admin';

export interface AuthUser {
  id: string;
  email: string;
  role: UserRole;
  status?: UserStatus;
}

export interface RunSummary {
  id: string;
  /** When Replay received the recording (list order: status, then this, newest first). */
  createdAt?: string;
  projectId: string;
  title: string;
  reportTitle?: string;
  batchId?: string;
  batchLabel?: string;
  status: string;
  startedAt?: string;
  duration?: number;
  video?: string | null;
  /** Public pages only (their video URL has no extension); elsewhere see shared/recordingKind.ts. */
  appium?: boolean;
  archivedAt?: string;
  deleted?: boolean;
  /** Trash only: when it is deleted for good. Missing in dev mode (no automatic cleanup). */
  purgeAt?: string;
  eventCount?: number;
  noteCount?: number;
  shareVisibility?: 'public' | 'private';
  shareExpiresAt?: string | null;
  access?: ResourceAccess;
  ownerEmail?: string;
}

export interface Project {
  id: string;
  name: string;
  path: string;
  ownerUserId?: string;
  ownerEmail?: string;
  access?: ResourceAccess;
  /** Owner-only: folder-level public link status (the link itself is never returned). */
  publicVisibility?: 'public' | 'private';
  publicExpiresAt?: string | null;
  publicLink?: string;
  sharedWithCount?: number;
  /** Automatic cleanup, owner only: days until recordings move to the trash, 0 = off. Missing in dev mode. */
  retentionDays?: number;
  /** Visible only through recording shares (runs = just those recordings): no folder-level views such as the batch playlist. */
  recordingsOnly?: boolean;
  runs: RunSummary[];
  trash?: RunSummary[];
}

export interface ReplayEvent {
  waktu?: string;
  timestamp?: string;
  time?: string;
  langkah?: string;
  /** false: an action in another browser window than the video (seeking would show the wrong moment). */
  inVideo?: boolean;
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
  | { action: 'rename' | 'delete' | 'share' | 'notify'; project: Project };
