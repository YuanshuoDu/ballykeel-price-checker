import { defineConfig, devices } from '@playwright/test';

const port = process.env.WDI_TEST_PORT ?? '8799';
const baseURL = `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: '.',
  testMatch: '**/*.e2e.ts',
  outputDir: '../../test-results',
  workers: 1,
  use: {
    ...devices['Desktop Chrome'],
    baseURL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: {
    cwd: process.cwd(),
    command: 'node tests/e2e/start-worker.mjs',
    env: { WDI_TEST_PORT: port, WRANGLER_HIDE_BANNER: 'true' },
    url: baseURL,
    reuseExistingServer: false,
    // Allow a cold Wrangler start and first-time D1 setup on a Windows machine.
    timeout: 180_000,
  },
});
