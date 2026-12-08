import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  workers: process.env.TEST_MODE === 'desktop' ? 2 : undefined,
  use: { baseURL: 'http://127.0.0.1:4173', browserName: 'chromium', headless: true },
  webServer: process.env.TEST_MODE === 'desktop' ? undefined : {
    command: 'cross-env VITE_COVERAGE=true vite --host 127.0.0.1 --port 4173 --strictPort',
    url: 'http://127.0.0.1:4173',
    reuseExistingServer: false,
    timeout: 120000,
  },
});
