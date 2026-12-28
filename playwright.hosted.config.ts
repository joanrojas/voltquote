import { defineConfig, devices } from "@playwright/test";

process.env.VOLTQUOTE_HOSTED_E2E = "1";
process.env.VERCEL = process.env.VERCEL?.trim() || "1";

const port = process.env.VOLTQUOTE_HOSTED_E2E_PORT?.trim() || "3001";
const baseURL = process.env.VOLTQUOTE_HOSTED_E2E_URL?.trim() || `http://127.0.0.1:${port}`;
const accessCode = process.env.VOLTQUOTE_DEMO_ACCESS_CODE?.trim() || "hosted-e2e-access-code";
const sessionSecret = process.env.VOLTQUOTE_SESSION_SECRET?.trim() || "hosted-e2e-session-secret";
const e2ePin = process.env.VOLTQUOTE_SUPERVISOR_PIN?.trim() || `hosted-e2e-${Date.now()}`;

process.env.VOLTQUOTE_DEMO_ACCESS_CODE = accessCode;
process.env.VOLTQUOTE_SESSION_SECRET = sessionSecret;

export default defineConfig({
  testDir: "./tests/e2e",
  testMatch: ["hosted-entry.spec.ts", "personal-login.spec.ts"],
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
        command:
          "rm -rf /tmp/voltquote-hosted-e2e-store && mkdir -p /tmp/voltquote-hosted-e2e-store && npm run seed && npm run build && npm start",
        url: baseURL,
        reuseExistingServer: !process.env.CI,
        timeout: 240_000,
        env: {
          ...process.env,
          PORT: port,
          // Hosted mode without VERCEL so the local stub inbox can run. Real Vercel deploys set VERCEL and refuse the stub.
          VERCEL: "",
          VERCEL_ENV: "",
          CURSOR_APP_ID: "voltquote-hosted-e2e",
          VOLTQUOTE_HOSTED_E2E: "1",
          VOLTQUOTE_DEMO_ACCESS_CODE: accessCode,
          VOLTQUOTE_SESSION_SECRET: sessionSecret,
          VOLTQUOTE_SUPERVISOR_PIN: e2ePin,
          VOLTQUOTE_STORE: "file",
          VOLTQUOTE_STORE_DIR: "/tmp/voltquote-hosted-e2e-store",
          VOLTQUOTE_AUTH_STUB: "1",
        },
      },
});
