import { defineConfig, devices } from '@playwright/test';

// End-to-end tests run against a production build and the local services from
// infra/local/dev-services.sh (Supabase Auth, Mailpit, PostgreSQL).
const PORT = Number(process.env.E2E_PORT ?? 3100);

export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: true,
  workers: process.env.CI ? 2 : 3,
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: 'off',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'mobile', use: { ...devices['Pixel 7'] } },
    {
      name: 'mobile-small',
      use: { browserName: 'chromium', viewport: { width: 375, height: 667 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 },
    },
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1366, height: 860 } } },
  ],
  webServer: [
    {
      // TEST-ONLY eBay stand-in (responses shaped per eBay's spec, synthetic values).
      command: 'node e2e/mock-ebay.mjs',
      url: 'http://127.0.0.1:3199/health',
      reuseExistingServer: !process.env.CI,
      timeout: 20_000,
      ignoreHTTPSErrors: true,
    },
    {
      command: `pnpm build && pnpm start -p ${PORT}`,
      url: `http://localhost:${PORT}/login`,
      reuseExistingServer: !process.env.CI,
      timeout: 240_000,
      env: {
        EBAY_CLIENT_ID: 'e2e-client',
        EBAY_CLIENT_SECRET: 'e2e-secret',
        EBAY_API_BASE_URL: 'http://127.0.0.1:3199',
        MARKETPLACE_HASH_KEY: 'e2e-hash-key-0123456789',
        EBAY_REFRESH_MIN_AGE_MINUTES: '1',
        // Development billing simulator: no payment provider, no money moves.
        EBAY_VERIFICATION_TOKEN: 'e2e_verification_token_0123456789abcdef',
        EBAY_DELETION_ENDPOINT_URL: `http://localhost:${PORT}/api/ebay/account-deletion`,
        BILLING_MODE: 'simulated',
        // `next start` runs with NODE_ENV=production; the test server is a staging-like environment.
        BILLING_ALLOW_SIMULATED_IN_PRODUCTION: 'yes',
      },
    },
  ],
});
