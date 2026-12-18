import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createNodeAppHandler, createNodeHttpListener } from './app.ts';
import { createSmtpMailerFromEnv } from './email.ts';
import { createPostgresD1Adapter, createPostgresPoolFromEnv, ensurePostgresSchema } from './postgres.ts';
import { createS3R2Bucket, readS3ConfigFromEnv } from './s3.ts';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const distDir = path.resolve(process.env.REPLAY_DIST_DIR || path.join(rootDir, 'dist'));
const port = Number(process.env.PORT || 3000);
const host = process.env.HOST || '0.0.0.0';

async function main() {
  const pool = createPostgresPoolFromEnv(process.env);
  await ensurePostgresSchema(pool);

  const s3Config = readS3ConfigFromEnv(process.env);
  const bucket = createS3R2Bucket(s3Config);
  const mailer = createSmtpMailerFromEnv(process.env);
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
    },
  });

  const server = http.createServer(createNodeHttpListener(handler, process.env.SHARE_PUBLIC_URL));
  server.listen(port, host, () => {
    console.log(`Replay server listening on http://${host}:${port} (bucket=${s3Config.bucketName})`);
  });

  const shutdown = (signal: string) => {
    console.log(`Received ${signal}, shutting down...`);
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
