import { defineConfig, devices } from '@playwright/test';

import { E2E_ANALYTICS, E2E_API, PORT } from './e2e/env';

/**
 * The marketing site's happy paths, against the real static export.
 *
 * The build points the API at a port nothing listens on, so pricing comes from
 * the committed snapshot and every browser call to the API is answered by the
 * test (`page.route`): the suite needs no database, API or network. Analytics
 * is configured with a fake host so the consent flow can be exercised.
 */
export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['github'], ['list']] : 'list',
  timeout: 30_000,
  use: { baseURL: `http://localhost:${PORT}`, trace: 'on-first-retry' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: `pnpm build && node scripts/serve-out.mjs ${PORT}`,
    url: `http://localhost:${PORT}/`,
    reuseExistingServer: !process.env.CI,
    timeout: 300_000,
    env: {
      NEXT_PUBLIC_SITE_URL: `http://localhost:${PORT}`,
      NEXT_PUBLIC_APP_URL: 'http://localhost:3000',
      NEXT_PUBLIC_API_URL: E2E_API,
      MARKETING_API_URL: E2E_API,
      NEXT_PUBLIC_PLAUSIBLE_DOMAIN: 'e2e.talentflow.test',
      NEXT_PUBLIC_PLAUSIBLE_SCRIPT: E2E_ANALYTICS,
      NEXT_PUBLIC_TURNSTILE_SITE_KEY: '',
      MARKETING_INDEXABLE: 'true',
    },
  },
});
