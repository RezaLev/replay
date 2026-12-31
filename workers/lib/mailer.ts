import type { EmailMessage, EmailSender, WorkerEnv } from '../env.d.ts';
import { httpError } from './types.ts';

export interface Brand {
  name: string;
  org: string | null;
}

/** Self-hosters set APP_NAME / APP_ORG; nothing about a specific company is baked into the code. */
export function brandFromEnv(env: Pick<WorkerEnv, 'APP_NAME' | 'APP_ORG'>): Brand {
  const name = (env.APP_NAME || '').trim().slice(0, 60) || 'Replay';
  const org = (env.APP_ORG || '').trim().slice(0, 80) || null;
  return { name, org };
}

/** Sends through Resend's HTTP API, which works from Workers (no SMTP sockets) and from Node. */
export function createResendMailer(apiKey: string, from: string, fetchImpl: typeof fetch = fetch): EmailSender {
  return {
    async send(message: EmailMessage): Promise<void> {
      const res = await fetchImpl('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from, to: [message.to], subject: message.subject, text: message.text, html: message.html, headers: message.headers }),
      });
      if (!res.ok) {
        const detail = (await res.text().catch(() => '')).slice(0, 300);
        console.error(`[mail] Resend rejected the message (${res.status}): ${detail}`);
        throw httpError(502, 'Email gagal dikirim. Coba lagi nanti atau hubungi administrator.');
      }
    },
  };
}

/** Returns env with MAILER filled from RESEND_API_KEY when no mailer was injected (Workers have no SMTP). */
export function withMailerFromEnv<T extends WorkerEnv>(env: T): T {
  if (env.MAILER || !env.RESEND_API_KEY) return env;
  const from = (env.MAIL_FROM || '').trim() || `${brandFromEnv(env).name} <onboarding@resend.dev>`;
  return { ...env, MAILER: createResendMailer(env.RESEND_API_KEY, from) };
}
