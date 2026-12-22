import { defineConfig, devices } from "@playwright/test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const port = process.env.VOLTQUOTE_E2E_PORT?.trim() || "3000";
const baseURL = process.env.VOLTQUOTE_E2E_URL?.trim() || `http://127.0.0.1:${port}`;
const e2ePin = process.env.VOLTQUOTE_SUPERVISOR_PIN?.trim() || `e2e-${Date.now()}`;

// The runner creates one store folder; workers inherit it through the environment.
if (!process.env.VOLTQUOTE_E2E_STORE_DIR) {
  const dir = mkdtempSync(join(tmpdir(), "voltquote-e2e-"));
  process.env.VOLTQUOTE_E2E_STORE_DIR = dir;
  process.on("exit", () => {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // Windows can still hold a file while the server shuts down.
    }
  });
}
const storeDir = process.env.VOLTQUOTE_E2E_STORE_DIR;

export default defineConfig({
  testDir: "./tests/e2e",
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
    permissions: ["clipboard-read", "clipboard-write"],
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: process.env.VOLTQUOTE_E2E_URL
    ? undefined
    : {
        command: "npm run build && npm start",
        url: baseURL,
        reuseExistingServer: false,
        timeout: 420_000,
        env: {
          ...process.env,
          PORT: port,
          VOLTQUOTE_SUPERVISOR_PIN: e2ePin,
          VOLTQUOTE_STORE: "file",
          VOLTQUOTE_STORE_DIR: storeDir,
        },
      },
});
