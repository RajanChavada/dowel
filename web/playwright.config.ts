import { defineConfig, devices } from '@playwright/test';

// Every test runs twice: against the Pages build at /dowel/ and the same site built for /.
export default defineConfig({
  testDir: 'tests',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  reporter: 'list',
  use: { ...devices['Desktop Chrome'], trace: 'retain-on-failure' },
  webServer: {
    command: 'node scripts/serve.mjs',
    url: 'http://127.0.0.1:4400/dowel/',
    reuseExistingServer: !process.env.CI,
  },
  projects: [
    { name: 'dowel', use: { baseURL: 'http://127.0.0.1:4400/dowel/' } },
    { name: 'root', use: { baseURL: 'http://127.0.0.1:4400/' } },
  ],
});
