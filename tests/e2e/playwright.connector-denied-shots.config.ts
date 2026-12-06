import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  testMatch: 'connectorDeniedRecoveryShots.ts',
  reporter: 'list',
  workers: 1,
  timeout: 90_000,
  use: {
    baseURL: process.env.NEO_CONNECTOR_SHOTS_URL,
    channel: process.env.E2E_BROWSER_CHANNEL,
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
    trace: 'retain-on-failure',
  },
});
