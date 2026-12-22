import { X509Certificate } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { SANDBOX_DISTRIBUTOR_ID } from "@voltquote/schema";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as getHealth } from "../../app/api/health/route";
import {
  getStore,
  hydrateStore,
  persistStore,
  pingPostgres,
  poolConfigForUrl,
  postgresStoreEnabled,
  readLostSaleEvents,
  resetStore,
  sslConfigForUrl,
} from "../src/lib/store";
import { SUPABASE_ROOT_2021_CA } from "../src/lib/supabase-ca";

const POOLER = "postgresql://app.ref:s%40cret@aws-0-us-east-1.pooler.supabase.com:6543/postgres";
const DIRECT = "postgresql://app:secret@db.abcdefgh.supabase.co:5432/postgres";
const PEM = "-----BEGIN CERTIFICATE-----\nZmFrZQ==\n-----END CERTIFICATE-----";

/** What node-postgres will actually hand to tls.connect. */
function effectiveSsl(url: string): unknown {
  const client = new pg.Client(poolConfigForUrl(url)) as unknown as {
    connectionParameters: { ssl: unknown };
  };
  return client.connectionParameters.ssl;
}

beforeEach(() => {
  vi.stubEnv("DATABASE_CA_CERT", "");
  vi.stubEnv("PGSSLROOTCERT", "");
  vi.stubEnv("PGSSLMODE", "");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("Postgres TLS trust", () => {
  it("bundles the Supabase Root 2021 CA", () => {
    const cert = new X509Certificate(SUPABASE_ROOT_2021_CA);
    expect(cert.subject).toContain("CN=Supabase Root 2021 CA");
    expect(cert.ca).toBe(true);
    expect(cert.fingerprint256).toBe(
      "80:70:25:AD:50:D4:ED:21:9D:2C:9C:7D:29:9C:00:4F:82:4E:B0:0C:F7:F6:5A:FE:F6:07:D0:7B:72:E6:CA:FA",
    );
  });

  it("verifies Supabase hosts against the bundled CA", () => {
    const expected = { rejectUnauthorized: true, ca: SUPABASE_ROOT_2021_CA };
    expect(sslConfigForUrl(POOLER)).toEqual(expected);
    expect(sslConfigForUrl(DIRECT)).toEqual(expected);
    expect(sslConfigForUrl(`${DIRECT}?sslmode=disable`)).toEqual(expected);
    expect(sslConfigForUrl("postgresql://a:b@supabase.co.example.org/db?sslmode=require")).toEqual({
      rejectUnauthorized: true,
    });
  });

  it.each(["require", "verify-full", "prefer", "no-verify", "disable"])(
    "keeps the CA in node-postgres when the URL says sslmode=%s",
    (mode) => {
      expect(effectiveSsl(`${POOLER}?sslmode=${mode}`)).toEqual({
        rejectUnauthorized: true,
        ca: SUPABASE_ROOT_2021_CA,
      });
    },
  );

  it("strips only SSL parameters and leaves credentials byte for byte", () => {
    expect(poolConfigForUrl(`${POOLER}?sslmode=require&application_name=vq&ssl=0`).connectionString).toBe(
      `${POOLER}?application_name=vq`,
    );
  });

  it("accepts DATABASE_CA_CERT inline PEM with literal \\n escapes", () => {
    vi.stubEnv("DATABASE_CA_CERT", PEM.replace(/\n/g, "\\n"));
    expect(effectiveSsl(`${DIRECT}?sslmode=require`)).toEqual({ rejectUnauthorized: true, ca: PEM });
  });

  it("reads PGSSLROOTCERT and fails closed when the file is unreadable", () => {
    const dir = mkdtempSync(join(tmpdir(), "vq-ca-"));
    try {
      const path = join(dir, "root.crt");
      writeFileSync(path, PEM);
      vi.stubEnv("PGSSLROOTCERT", path);
      expect(sslConfigForUrl(DIRECT)).toEqual({ rejectUnauthorized: true, ca: PEM });
      vi.stubEnv("PGSSLROOTCERT", join(dir, "missing.crt"));
      expect(() => sslConfigForUrl(DIRECT)).toThrow(/base de datos/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("leaves local non-TLS development URLs untouched", () => {
    const url = "postgresql://voltquote@localhost:5432/voltquote?sslmode=disable";
    expect(sslConfigForUrl(url)).toBeUndefined();
    expect(poolConfigForUrl(url)).toEqual({ connectionString: url });
  });
});

describe.each([
  ["NODE_ENV=production", { NODE_ENV: "production", VERCEL: "" }],
  ["VERCEL=1", { NODE_ENV: "test", VERCEL: "1" }],
])("store without DATABASE_URL under %s", (_label, env) => {
  let dir = "";

  beforeEach(() => {
    dir = join(tmpdir(), `vq-failclosed-${process.pid}-${Date.now()}`);
    vi.stubEnv("VOLTQUOTE_STORE_DIR", dir);
    vi.stubEnv("DATABASE_URL", "");
    vi.stubEnv("VOLTQUOTE_STORE", "");
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("fails closed on reads, writes and health", async () => {
    const unavailable = { status: 503, code: "STORE_UNAVAILABLE" };
    expect(() => postgresStoreEnabled()).toThrow(/configuración/);
    await expect(hydrateStore()).rejects.toMatchObject(unavailable);
    await expect(persistStore()).rejects.toMatchObject(unavailable);
    await expect(readLostSaleEvents(SANDBOX_DISTRIBUTOR_ID)).rejects.toMatchObject(unavailable);
    expect(existsSync(dir)).toBe(false);
    expect(await pingPostgres()).toBe(false);
    expect((await getHealth()).status).toBe(503);
  });

  it("allows the file store only when VOLTQUOTE_STORE=file is explicit", async () => {
    vi.stubEnv("VOLTQUOTE_STORE", "file");
    resetStore();
    await persistStore();
    expect((await hydrateStore()).revision).toBe(getStore().revision);
    expect(await pingPostgres()).toBe(true);
    expect((await getHealth()).status).toBe(200);
  });
});

describe("store without DATABASE_URL outside production", () => {
  it("falls back to the file store", async () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("VERCEL", "");
    vi.stubEnv("DATABASE_URL", "");
    vi.stubEnv("VOLTQUOTE_STORE", "");
    expect(postgresStoreEnabled()).toBe(false);
    expect(await pingPostgres()).toBe(true);
  });
});
