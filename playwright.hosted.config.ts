import { defineConfig, devices } from "@playwright/test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.VOLTQUOTE_HOSTED_E2E = "1";
process.env.VERCEL = process.env.VERCEL?.trim() || "1";

const port = process.env.VOLTQUOTE_HOSTED_E2E_PORT?.trim() || "3001";
const baseURL = process.env.VOLTQUOTE_HOSTED_E2E_URL?.trim() || `http://127.0.0.1:${port}`;
const accessCode = process.env.VOLTQUOTE_DEMO_ACCESS_CODE?.trim() || "hosted-e2e-access-code";
const sessionSecret = process.env.VOLTQUOTE_SESSION_SECRET?.trim() || "hosted-e2e-session-secret";
const e2ePin = process.env.VOLTQUOTE_SUPERVISOR_PIN?.trim() || `hosted-e2e-${Date.now()}`;

process.env.VOLTQUOTE_DEMO_ACCESS_CODE = accessCode;
process.env.VOLTQUOTE_SESSION_SECRET = sessionSecret;

// The runner creates one store folder; workers inherit it through the environment.
if (!process.env.VOLTQUOTE_HOSTED_E2E_STORE_DIR) {
  const dir = mkdtempSync(join(tmpdir(), "voltquote-e2e-"));
  process.env.VOLTQUOTE_HOSTED_E2E_STORE_DIR = dir;
  process.on("exit", () => {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // Windows can still hold a file while the server shuts down.
    }
  });
}
const storeDir = process.env.VOLTQUOTE_HOSTED_E2E_STORE_DIR;

export default defineConfig({
  testDir: "./tests/e2e",
  testMatch: "hosted-entry.spec.ts",
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  timeout: 90_000,
  expect: { timeout: 20_000 },
  reporter: process.env.CI ? [["github"], ["list"]] : "list",
  use: {
    baseURL,
    trace: "on-first-retry",
    screenshot: "only-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: process.env.VOLTQUOTE_HOSTED_E2E_URL
    ? undefined
    : {
        command: "npm run seed && npm run build && npm start",
        url: baseURL,
        reuseExistingServer: false,
        timeout: 420_000,
        env: {
          ...process.env,
          PORT: port,
          VERCEL: "1",
          VOLTQUOTE_HOSTED_E2E: "1",
          VOLTQUOTE_DEMO_ACCESS_CODE: accessCode,
          VOLTQUOTE_SESSION_SECRET: sessionSecret,
          VOLTQUOTE_SUPERVISOR_PIN: e2ePin,
          VOLTQUOTE_STORE: "file",
          VOLTQUOTE_STORE_DIR: storeDir,
        },
      },
});
