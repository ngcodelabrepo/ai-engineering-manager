import { defineConfig, devices } from "@playwright/test";

/**
 * End-to-end suite. Expects the API and the web app already running in test-auth mode
 * (see the "Web e2e" job in .github/workflows/ci.yml and the README).
 */
export default defineConfig({
  testDir: "./e2e",
  timeout: 30_000,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["list"]] : [["list"], ["html", { open: "never" }]],
  use: {
    baseURL: process.env.WEB_URL ?? "http://127.0.0.1:3000",
    trace: "retain-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
});
