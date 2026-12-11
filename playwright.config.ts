import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'e2e',
  // Screenshots and traces stay in this git-ignored folder (never in the repo).
  outputDir: 'test-results',
  webServer: { command: 'pnpm dev', url: 'http://localhost:1420', reuseExistingServer: true },
  use: {
    baseURL: 'http://localhost:1420',
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
  },
});
