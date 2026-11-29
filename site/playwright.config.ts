import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "e2e",
  // desktop and phone share one D1; the open-count test needs exclusive access.
  workers: 1,
  globalSetup: "./e2e/global-setup.ts",
  use: { baseURL: "http://localhost:8787" },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"] } },
    { name: "phone", use: { ...devices["iPhone 13"], browserName: "chromium" } },
  ],
  // /mc answers 403 without D1, so readiness never depends on the seed.
  // Access vars go on the command line: wrangler reads .dev.vars once at startup, before globalSetup runs.
  webServer: {
    command: "npm run preview -- --var ACCESS_TEAM_DOMAIN:e2e.cloudflareaccess.com --var ACCESS_AUD:e2e-aud --var OWNER_EMAIL:owner@example.com",
    url: "http://localhost:8787/mc",
    reuseExistingServer: false,
    timeout: 120_000,
    // Server logs are noisy and wrangler keeps console output in its local observability store, not stdout.
    stdout: process.env.CI ? "pipe" : "ignore",
    stderr: process.env.CI ? "pipe" : "ignore",
  },
});
