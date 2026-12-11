import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests/e2e',
  timeout: 30_000,
  fullyParallel: false,
  workers: 1,
  use: {
    channel: 'chrome',
    headless: true,
    viewport: { width: 390, height: 844 },
    baseURL: 'http://127.0.0.1:4173'
  },
  webServer: {
    command: 'node scripts/serve.mjs',
    url: 'http://127.0.0.1:4173',
    reuseExistingServer: true
  }
});
