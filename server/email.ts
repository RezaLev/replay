import nodemailer from 'nodemailer';
import type { EmailMessage, EmailSender } from '../workers/env.d.ts';
import { httpError } from '../workers/lib/types.ts';

export interface SmtpConfig {
  host: string;
  port: number;
  secure: boolean;
  user?: string;
  pass?: string;
  from: string;
}

export function readSmtpConfigFromEnv(env: Record<string, string | undefined> = process.env): SmtpConfig | null {
  const host = (env.SMTP_HOST || '').trim();
  if (!host) return null;
  const port = env.SMTP_PORT ? Number(env.SMTP_PORT) : 587;
  const secure = env.SMTP_SECURE ? env.SMTP_SECURE.toLowerCase() === 'true' : port === 465;
  const user = (env.SMTP_USER || '').trim() || undefined;
  const pass = env.SMTP_PASS || undefined;
  const from = (env.MAIL_FROM || env.SMTP_FROM || user || 'no-reply@replay.local').trim();
  return { host, port: Number.isFinite(port) && port > 0 ? port : 587, secure, user, pass, from };
}

export function createSmtpMailerFromEnv(env: Record<string, string | undefined> = process.env): EmailSender {
  const cfg = readSmtpConfigFromEnv(env);
  if (!cfg) {
    return {
      async send() {
        throw httpError(503, 'Layanan email SMTP belum dikonfigurasi oleh administrator.');
      },
    };
  }

  const transporter = nodemailer.createTransport({
    host: cfg.host,
    port: cfg.port,
    secure: cfg.secure,
    ...(cfg.user ? { auth: { user: cfg.user, pass: cfg.pass || '' } } : {}),
  });

  return {
    async send(message: EmailMessage): Promise<void> {
      await transporter.sendMail({
        from: cfg.from,
        to: message.to,
        subject: message.subject,
        text: message.text,
        html: message.html,
        ...(message.headers ? { headers: message.headers } : {}),
      });
    },
  };
}
