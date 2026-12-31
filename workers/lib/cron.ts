// Must match [triggers] crons in workers/wrangler.app.toml (tested). Not in app.ts: the Workers runtime refuses an
// entry module that exports anything but handlers, functions and classes.
export const EMAIL_CRON = '*/5 * * * *';
export const CLEANUP_CRON = '7,37 * * * *';
