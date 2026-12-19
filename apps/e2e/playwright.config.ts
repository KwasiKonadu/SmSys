import { defineConfig, devices } from '@playwright/test';

/** Run through `pnpm test:browser`, which starts the applications and sets these. */
export default defineConfig({
  testDir: './tests',
  // The scenarios share one throwaway database and some run in sequence, so one worker at a time.
  workers: 1,
  fullyParallel: false,
  timeout: 90_000,
  expect: { timeout: 10_000 },
  reporter: [['list']],
  outputDir: './test-results',
  use: {
    baseURL: process.env.E2E_BASE_URL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
