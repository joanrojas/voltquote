import { defineConfig, devices } from "@playwright/test";

const baseURL = process.env.VOLTQUOTE_E2E_URL?.trim() || "http://127.0.0.1:3000";
const e2ePin = process.env.VOLTQUOTE_SUPERVISOR_PIN?.trim() || `e2e-${Date.now()}`;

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
        command:
          "rm -rf /tmp/voltquote-e2e-store && mkdir -p /tmp/voltquote-e2e-store && npm run build && npm start",
        url: baseURL,
        reuseExistingServer: !process.env.CI,
        timeout: 180_000,
        env: {
          ...process.env,
          PORT: "3000",
          VOLTQUOTE_SUPERVISOR_PIN: e2ePin,
          VOLTQUOTE_STORE: "file",
          VOLTQUOTE_STORE_DIR: "/tmp/voltquote-e2e-store",
          // Throwaway secrets for the production-parity server. Never used as a
          // missing-secret fallback in the public webhook verifier.
          POSTMARK_WEBHOOK_SECRET:
            process.env.POSTMARK_WEBHOOK_SECRET?.trim() || "voltquote-e2e-postmark-secret",
          WHATSAPP_APP_SECRET: process.env.WHATSAPP_APP_SECRET?.trim() || "voltquote-e2e-whatsapp-secret",
          WHATSAPP_VERIFY_TOKEN:
            process.env.WHATSAPP_VERIFY_TOKEN?.trim() || "voltquote-e2e-whatsapp-verify",
          WHATSAPP_PHONE_NUMBER_ID:
            process.env.WHATSAPP_PHONE_NUMBER_ID?.trim() || "phone-e2e-sandbox",
        },
      },
});
