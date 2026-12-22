import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GET as getHealth } from "../../../app/api/health/route";
import { GET as getRfqs } from "../../../app/api/rfqs/route";
import { GET as getCustomers } from "../../../app/api/customers/route";
import nextConfig from "../../next.config";
import { resetPostgresPool } from "../../../src/lib/store";
import { isHostedViewerProtectedApiPath, isPublicHealthPath } from "../../../src/lib/viewer-identity";

const ORIGINAL_ENV = {
  VERCEL: process.env.VERCEL,
  CURSOR_APP_ID: process.env.CURSOR_APP_ID,
  DATABASE_URL: process.env.DATABASE_URL,
  VOLTQUOTE_STORE: process.env.VOLTQUOTE_STORE,
};

function restoreEnv(name: keyof typeof ORIGINAL_ENV, value: string | undefined) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

describe("public health probe and security headers", () => {
  beforeEach(() => {
    process.env.VERCEL = "1";
    delete process.env.CURSOR_APP_ID;
    delete process.env.DATABASE_URL;
    process.env.VOLTQUOTE_STORE = "file";
  });

  afterEach(async () => {
    restoreEnv("VERCEL", ORIGINAL_ENV.VERCEL);
    restoreEnv("CURSOR_APP_ID", ORIGINAL_ENV.CURSOR_APP_ID);
    restoreEnv("DATABASE_URL", ORIGINAL_ENV.DATABASE_URL);
    restoreEnv("VOLTQUOTE_STORE", ORIGINAL_ENV.VOLTQUOTE_STORE);
    await resetPostgresPool();
  });

  it("returns 200 JSON from /api/health without a viewer cookie", async () => {
    expect(isPublicHealthPath("/api/health")).toBe(true);
    expect(isHostedViewerProtectedApiPath("/api/health")).toBe(false);

    const response = await getHealth();
    expect(response.status).toBe(200);
    const body = (await response.json()) as { ok?: boolean; status?: string; store?: string };
    expect(body).toMatchObject({ ok: true, status: "ok" });
    expect(JSON.stringify(body)).not.toMatch(/postgres(ql)?:\/\/|password|secret|token/i);
  });

  it("keeps other hosted APIs fail-closed 401 without a viewer cookie", async () => {
    const rfqs = await getRfqs(new Request("http://voltquote.local/api/rfqs"));
    expect(rfqs.status).toBe(401);
    const customers = await getCustomers(new Request("http://voltquote.local/api/customers"));
    expect(customers.status).toBe(401);
  });

  it("returns 503 from /api/health when DATABASE_URL is set but unreachable", async () => {
    process.env.DATABASE_URL = "postgresql://voltquote:secret@127.0.0.1:1/voltquote";
    process.env.VOLTQUOTE_STORE = "postgres";
    const response = await getHealth();
    expect(response.status).toBe(503);
    const body = (await response.json()) as { ok?: boolean; status?: string };
    expect(body).toEqual({ ok: false, status: "unhealthy" });
    expect(JSON.stringify(body)).not.toMatch(/postgresql:\/\/|secret|127\.0\.0\.1/);
  });

  it("disables x-powered-by and sets standard browser security headers", async () => {
    expect(nextConfig.poweredByHeader).toBe(false);
    const headers = await nextConfig.headers?.();
    const flat = (headers ?? []).flatMap((entry) => entry.headers);
    expect(flat).toEqual(
      expect.arrayContaining([
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "X-Frame-Options", value: "DENY" },
        { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
      ]),
    );

    const source = readFileSync(resolve(__dirname, "../../../next.config.ts"), "utf8");
    expect(source).toMatch(/poweredByHeader:\s*false/);
  });
});
