import { defineConfig, devices } from '@playwright/test';

// The browser tests run against their own API and throwaway database (apps/api/scripts/
// e2e-server.mjs), never the dev ones, so they need Docker running like pnpm test:db.
const WEB_PORT = 5174;
const API_PORT = 3100;

export default defineConfig({
  testDir: './e2e',
  forbidOnly: !!process.env.CI,
  // The sync tests share one database and one set of PCs: one at a time.
  workers: 1,
  timeout: 60_000,
  use: {
    baseURL: `http://localhost:${WEB_PORT}`,
    // CI keeps these as an artifact, so a failure there can be replayed step by step.
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: [
    {
      command:
        'pnpm --filter "@divhelp/api..." build && node --env-file-if-exists=../../.env ../api/scripts/e2e-server.mjs',
      url: `http://localhost:${API_PORT}/health`,
      env: { E2E_API_PORT: String(API_PORT) },
      reuseExistingServer: false,
      timeout: 180_000,
    },
    {
      // --bypass-lock: the tests run their own Vite on another port while `pnpm dev` may be open.
      command: `npx vite --port ${WEB_PORT} --strictPort --bypass-lock`,
      url: `http://localhost:${WEB_PORT}`,
      env: { DIVHELP_API_URL: `http://localhost:${API_PORT}` },
      reuseExistingServer: false,
    },
  ],
});
