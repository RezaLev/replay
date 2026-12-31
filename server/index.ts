import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createNodeAppHandler, createNodeHttpListener } from './app.ts';
import { createSmtpMailerFromEnv, readSmtpConfigFromEnv } from './email.ts';
import { createResendMailer } from '../workers/lib/mailer.ts';
import { createPostgresD1Adapter, createPostgresPoolFromEnv, ensurePostgresSchema } from './postgres.ts';
import { createS3R2Bucket, readS3ConfigFromEnv } from './s3.ts';
import { sweepBatchEmails } from '../workers/lib/notify.ts';
import { sweepExpiredUploads } from '../workers/lib/storage.ts';
import { sweepRetention } from '../workers/lib/retention.ts';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const distDir = path.resolve(process.env.REPLAY_DIST_DIR || path.join(rootDir, 'dist'));
const port = Number(process.env.PORT || 3000);
const host = process.env.HOST || '0.0.0.0';

async function main() {
  const pool = createPostgresPoolFromEnv(process.env);
  await ensurePostgresSchema(pool);

  const s3Config = readS3ConfigFromEnv(process.env);
  const bucket = createS3R2Bucket(s3Config);
  // RESEND_API_KEY wins over SMTP_* when both are set.
  const mailer = process.env.RESEND_API_KEY
    ? createResendMailer(process.env.RESEND_API_KEY, (process.env.MAIL_FROM || '').trim() || `${process.env.APP_NAME || 'Replay'} <onboarding@resend.dev>`)
    : readSmtpConfigFromEnv(process.env)
      ? createSmtpMailerFromEnv(process.env)
      : undefined; // no mailer: the UI hides email-only actions
  const db = createPostgresD1Adapter(pool);

  const handler = createNodeAppHandler({
    distDir,
    env: {
      DB: db,
      BUCKET: bucket,
      MAILER: mailer,
      SHARE_PUBLIC_URL: process.env.SHARE_PUBLIC_URL,
      R2_ENDPOINT: s3Config.endpoint,
      R2_REGION: s3Config.region,
      R2_BUCKET_NAME: s3Config.bucketName,
      R2_ACCESS_KEY_ID: s3Config.accessKeyId,
      R2_SECRET_ACCESS_KEY: s3Config.secretAccessKey,
      R2_MAX_BYTES: process.env.R2_MAX_BYTES,
      APP_NAME: process.env.APP_NAME,
      APP_ORG: process.env.APP_ORG,
      GOOGLE_CLIENT_ID: process.env.GOOGLE_CLIENT_ID,
      GOOGLE_CLIENT_SECRET: process.env.GOOGLE_CLIENT_SECRET,
      TIMEBOX_TOKEN_KEY: process.env.TIMEBOX_TOKEN_KEY,
      TIMEBOX_BASE_URL: process.env.TIMEBOX_BASE_URL,
    },
  });

  // Same sweep as the Worker cron: expired upload sessions and the objects PUT to their presigned URLs.
  const sweepMs = Math.max(60_000, Number(process.env.UPLOAD_SWEEP_INTERVAL_MS) || 30 * 60 * 1000);
  const sweep = () =>
    sweepExpiredUploads({ DB: db, BUCKET: bucket })
      .then((r) => r.rows && console.log(`sweepExpiredUploads: ${r.rows} sesi, ${r.objects} objek`))
      .catch((err) => console.error('sweepExpiredUploads gagal:', err));
  const sweepTimer = setInterval(sweep, sweepMs);
  sweepTimer.unref();

  // Automatic cleanup: old recordings to the trash, old trash deleted for good.
  const retentionTimer = setInterval(
    () =>
      sweepRetention({ DB: db, BUCKET: bucket })
        .then((r) => (r.trashed || r.purged) && console.log(`sweepRetention: ${r.trashed} ke Tempat sampah, ${r.purged} dihapus permanen`))
        .catch((err) => console.error('sweepRetention gagal:', err)),
    sweepMs,
  );
  retentionTimer.unref();

  // "Notifikasi email" for finished batches with failures, every 5 minutes like the Worker cron. Links come from
  // SHARE_PUBLIC_URL only: there is no request here to take the origin from.
  const emailSweepMs = Math.max(1000, Number(process.env.BATCH_EMAIL_SWEEP_INTERVAL_MS) || 5 * 60 * 1000);
  const emailSweep = () =>
    sweepBatchEmails(
      { DB: db, MAILER: mailer, SHARE_PUBLIC_URL: process.env.SHARE_PUBLIC_URL, APP_NAME: process.env.APP_NAME, BATCH_EMAIL_QUIET_MS: process.env.BATCH_EMAIL_QUIET_MS },
      { batches: 20, emails: 50 },
    )
      .then((r) => (r.sent || r.failed) && console.log(`sweepBatchEmails: ${r.sent} terkirim, ${r.failed} gagal`))
      .catch((err) => console.error('sweepBatchEmails gagal:', err));
  const emailSweepTimer = setInterval(emailSweep, emailSweepMs);
  emailSweepTimer.unref();

  const server = http.createServer(createNodeHttpListener(handler, process.env.SHARE_PUBLIC_URL));
  server.listen(port, host, () => {
    console.log(`Replay server listening on http://${host}:${port} (bucket=${s3Config.bucketName})`);
  });

  const shutdown = (signal: string) => {
    console.log(`Received ${signal}, shutting down...`);
    clearInterval(sweepTimer);
    clearInterval(retentionTimer);
    clearInterval(emailSweepTimer);
    server.close(async () => {
      await pool.end().catch(() => undefined);
      process.exit(0);
    });
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch((err) => {
  console.error('Failed to start Replay server:', err);
  process.exit(1);
});
