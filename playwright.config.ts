import { defineConfig, devices } from '@playwright/test';

// Stack e2e: scripts/e2e-server.sh (Node + Postgres replay_e2e + MinIO + Mailpit). Lihat docs/operations.md → "E2E lokal".
const port = Number(process.env.E2E_PORT || 3100);
const record = !!process.env.REPLAY_RECORD;
// collect.py hanya membaca video/trace yang berada di bawah folder report.json,
// jadi report JSON ditulis di dalam outputDir (ditulis setelah run, aman dari pembersihan outputDir).
const outputDir = process.env.E2E_OUTPUT_DIR || 'test-results';

export default defineConfig({
  testDir: './e2e',
  outputDir,
  fullyParallel: false,
  workers: 1, // satu database bersama; tes berjalan berurutan
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [['list'], ['json', { outputFile: `${outputDir}/report.json` }]],
  globalSetup: './e2e/global-setup.ts',
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    actionTimeout: 10_000,
    navigationTimeout: 20_000,
    viewport: { width: 1280, height: 720 },
    video: record ? { mode: 'on', size: { width: 1280, height: 720 } } : 'retain-on-failure',
    trace: record ? 'on' : 'on-first-retry',
    locale: 'id-ID',
    timezoneId: 'Asia/Jakarta',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 720 } } }],
  webServer: {
    command: 'bash scripts/e2e-server.sh',
    url: `http://127.0.0.1:${port}/healthz`,
    env: { E2E_PORT: String(port) },
    reuseExistingServer: false, // selalu stack bersih
    timeout: 240_000,
    stdout: 'pipe',
    stderr: 'pipe',
  },
});
