import { defineConfig } from "@playwright/test";
import { AUTH_STATE, ORIGIN } from "./e2e/env";

export default defineConfig({
  testDir: "./e2e",
  globalSetup: "./e2e/global-setup.ts",
  // One shared workspace and one server: tests run in file order, one at a time.
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 45_000,
  reporter: [["list"]],
  use: { baseURL: ORIGIN, storageState: AUTH_STATE, trace: "retain-on-failure", viewport: { width: 1100, height: 900 } },
  projects: [{ name: "chromium", use: { browserName: "chromium" } }],
});
