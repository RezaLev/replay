import { redactText } from './redactText.ts';

// Text of the Timebox task for a failed recording. Built on the server (with the stored error message); in local dev
// mode the browser builds it from run.json. Every value in it goes through redactText.

export const TASK_TITLE_MAX = 500; // Timebox: "the title, 1-500 characters"
export const TASK_DESCRIPTION_MAX = 10_000;
/** Timebox: the estimate in hours, 0.1 to 8 in steps of 0.1. */
export const POINT_MIN = 0.1;
export const POINT_MAX = 8;
const MAX_STEPS = 30;
const MAX_REQUESTS = 5;
const MAX_CONSOLE = 3;

export interface TaskDraft {
  title: string;
  description: string;
}

export interface TaskDraftInput {
  /** Full recording title: "file.spec.ts › Suite › test". */
  title: string;
  projectName?: string;
  /** Short reason of the failure (Skema "Bukti"). */
  error?: string | null;
  events?: unknown[];
  /** Absolute address of the recording. */
  link: string;
}

interface EventLike {
  langkah?: unknown;
  waktu?: string;
  timestamp?: string;
  time?: string;
  metode?: string;
  url?: string;
  status?: number;
  type?: string;
  jenis?: string;
  level?: string;
  message?: unknown;
  pesan?: unknown;
}

/** One redacted line. Redacts before cutting, so a cut can never leave half a secret that no pattern matches. */
const line = (value: unknown, max: number): string => {
  const text = redactText(value && typeof value === 'object' ? JSON.stringify(value) : String(value ?? '')).replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
};

/** Address without query and hash: enough to find the request, nothing to leak. */
const address = (url: string): string => {
  try {
    const u = new URL(url);
    return u.origin + u.pathname;
  } catch {
    return url.split(/[?#]/)[0];
  }
};

const at = (e: EventLike) => Date.parse(String(e.waktu || e.timestamp || e.time || '')) || 0;

export function buildTaskDraft(input: TaskDraftInput): TaskDraft {
  const events = (Array.isArray(input.events) ? input.events : [])
    .filter((e): e is EventLike => Boolean(e) && typeof e === 'object')
    .sort((a, b) => at(a) - at(b));
  const name = input.title.split('›').pop()?.trim() || input.title;

  const steps = events.filter((e) => typeof e.langkah === 'string').map((e) => line(e.langkah, 200));
  const skipped = Math.max(0, steps.length - MAX_STEPS);
  const requests = events
    .filter((e) => e.metode && e.url && (e.status ?? 0) >= 400)
    .map((e) => `- ${line(`${e.metode} ${address(String(e.url))}`, 200)} → ${Number(e.status)}`);
  // The console only stands in for a missing error message; next to one it is mostly noise.
  const consoleErrors = input.error
    ? []
    : events.filter((e) => (e.type === 'console' || e.jenis === 'console') && e.level === 'error').map((e) => line(e.message || e.pesan, 200)).filter(Boolean);
  const error = input.error ? line(input.error, 500) : [...new Set(consoleErrors)].slice(-MAX_CONSOLE).join('\n');

  const parts = [
    [`Tes: ${line(input.title, 300)}`, ...(input.projectName ? [`Folder: ${line(input.projectName, 100)}`] : []), `Rekaman: ${input.link}`].join('\n'),
    // A fence keeps the message from being read as Markdown (links, images, headings).
    error && `**Error**\n\`\`\`\n${error.replaceAll('```', "'''")}\n\`\`\``,
    steps.length > 0 && `**Langkah sampai gagal**\n${skipped ? `(${skipped} langkah awal tidak ditampilkan)\n` : ''}${steps.slice(skipped).map((s, i) => `${skipped + i + 1}. ${s}`).join('\n')}`,
    requests.length > 0 && `**Request gagal**\n${requests.slice(-MAX_REQUESTS).join('\n')}${requests.length > MAX_REQUESTS ? `\n(${requests.length - MAX_REQUESTS} lainnya ada di rekaman)` : ''}`,
  ];
  return {
    title: line(`Tes gagal: ${name}`, 200),
    description: parts.filter(Boolean).join('\n\n').slice(0, TASK_DESCRIPTION_MAX),
  };
}

/** What "Salin untuk Timebox" puts on the clipboard. */
export const taskClipboardText = (task: TaskDraft): string => `${task.title.trim()}\n\n${task.description.trim()}\n`;
