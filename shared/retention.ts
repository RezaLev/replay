/** Automatic cleanup limits, shared by the server (workers/lib/retention.ts) and the UI. */

/** Per-folder choices in days; 0 (Mati) turns it off. */
export const RETENTION_DAYS = [30, 60, 90, 180, 365] as const;
/** Days a recording stays in Tempat sampah before it is deleted for good. */
export const TRASH_DAYS = 30;

export const DAY_MS = 24 * 60 * 60 * 1000;
