import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { SANDBOX_DISTRIBUTOR_ID } from "@voltquote/schema";
import { setDocumentVisionExtractor } from "../src/lib/inbound/vision-extractor";
import { createRfq, getRfqSourceFile } from "../src/lib/quote-service";
import { getStore, hydrateStore, persistStore, readRfqSourceFile, resetStore } from "../src/lib/store";
import { TENANT_B_ID } from "../src/lib/types";
import { resetAll, sandboxTenant } from "./helpers";

const migrationsDir = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "packages", "schema", "migrations");
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from("foto de prueba")]);
const TEST_DB = "voltquote_source_pg_test";
const TEST_USER = "voltquote_source";
const TEST_PASSWORD = "voltquote_source";

function commandExists(command: string, args: string[]): boolean {
  try {
    execFileSync(command, args, { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function canRunPostgresTests(): boolean {
  if (process.env.CI && !process.env.DATABASE_URL?.trim()) {
    throw new Error("CI requires DATABASE_URL so Postgres source-file tests run against the service container");
  }
  if (process.env.DATABASE_URL?.trim()) {
    return commandExists("psql", ["--version"]);
  }
  return commandExists("pg_isready", ["-q"]);
}

function urlWithDatabase(url: string, database: string): string {
  const parsed = new URL(url);
  parsed.pathname = `/${database}`;
  return parsed.toString();
}

function adminSql(sql: string): void {
  const url = process.env.DATABASE_URL?.trim();
  if (url) {
    execFileSync("psql", [urlWithDatabase(url, "postgres"), "-v", "ON_ERROR_STOP=1", "-c", sql], {
      encoding: "utf8",
      env: process.env,
    });
    return;
  }
  execFileSync("sudo", ["-u", "postgres", "psql", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-c", sql], {
    encoding: "utf8",
  });
}

function applyMigrations(databaseUrl: string): void {
  const files = readdirSync(migrationsDir).filter((file) => file.endsWith(".sql")).sort();
  for (const file of files) {
    execFileSync("psql", [databaseUrl, "-v", "ON_ERROR_STOP=1", "-f", join(migrationsDir, file)], {
      encoding: "utf8",
      env: process.env,
    });
  }
}

function localDatabaseUrl(): string {
  adminSql(
    `DO $$ BEGIN CREATE USER ${TEST_USER} WITH PASSWORD '${TEST_PASSWORD}' SUPERUSER; EXCEPTION WHEN duplicate_object THEN NULL; END $$;`,
  );
  return `postgresql://${TEST_USER}:${TEST_PASSWORD}@127.0.0.1:5432/${TEST_DB}`;
}

function query(sql: string): string {
  return execFileSync("psql", [process.env.DATABASE_URL!, "-v", "ON_ERROR_STOP=1", "-q", "-t", "-A", "-c", sql], {
    encoding: "utf8",
    env: process.env,
  }).trim();
}

describe.skipIf(!canRunPostgresTests())("Postgres-backed RFQ source files", () => {
  const previousDatabaseUrl = process.env.DATABASE_URL;
  const previousStore = process.env.VOLTQUOTE_STORE;

  beforeAll(() => {
    adminSql(`DROP DATABASE IF EXISTS ${TEST_DB};`);
    adminSql(`CREATE DATABASE ${TEST_DB};`);
    const databaseUrl = previousDatabaseUrl?.trim()
      ? urlWithDatabase(previousDatabaseUrl, TEST_DB)
      : localDatabaseUrl();
    applyMigrations(databaseUrl);
    process.env.DATABASE_URL = databaseUrl;
    delete process.env.VOLTQUOTE_STORE;
    resetStore(SANDBOX_DISTRIBUTOR_ID);
  });

  afterAll(() => {
    if (previousDatabaseUrl) process.env.DATABASE_URL = previousDatabaseUrl;
    else delete process.env.DATABASE_URL;
    if (previousStore) process.env.VOLTQUOTE_STORE = previousStore;
    else process.env.VOLTQUOTE_STORE = "file";
  });

  beforeEach(() => {
    resetAll();
    delete process.env.VOLTQUOTE_STORE;
    setDocumentVisionExtractor({
      extract: async () => [
        {
          description: "pastilla QO 20",
          quantity: 3,
          unit: null,
          rawLine: "3 pastillas QO de 20",
          confidence: 0.98,
          region: null,
        },
      ],
    });
  });

  const upload = async () =>
    createRfq(
      await sandboxTenant(),
      { files: [{ name: "lista.jpg", mime: "image/jpeg", buffer: JPEG }], customer_erp_id: "CLI-0482" },
      `pg-photo-${crypto.randomUUID()}`,
    );

  it("stores the original outside the snapshot, append-only and isolated by tenant", async () => {
    const created = await upload();
    const id = created.rfq.id;
    resetStore(SANDBOX_DISTRIBUTOR_ID);
    const file = await getRfqSourceFile(await sandboxTenant(), id);
    expect(Buffer.from(file.content).equals(JPEG)).toBe(true);
    expect(file.mime).toBe("image/jpeg");
    expect(query("SELECT count(*) FROM distributor;")).toBe("0");

    // The same id under tenant B's RLS context returns nothing.
    expect(await readRfqSourceFile(TENANT_B_ID, id)).toBeNull();
    const asTenantB = `SET ROLE voltquote_app; SET app.distributor_id = '${TENANT_B_ID}';`;
    expect(query(`${asTenantB} SELECT count(*) FROM rfq_source_file;`)).toBe("0");
    expect(() =>
      query(`${asTenantB} INSERT INTO rfq_source_file (distributor_id, rfq_id, file_name, mime, content)
        VALUES ('${SANDBOX_DISTRIBUTOR_ID}', gen_random_uuid(), 'x.jpg', 'image/jpeg', 'x');`),
    ).toThrow(/row-level security/);
    const asOwner = `SET ROLE voltquote_app; SET app.distributor_id = '${SANDBOX_DISTRIBUTOR_ID}';`;
    expect(() => query(`${asOwner} DELETE FROM rfq_source_file;`)).toThrow(/permission denied/);
    expect(() => query(`${asOwner} UPDATE rfq_source_file SET file_name = 'x';`)).toThrow(/permission denied/);
  });

  it("rolls back the original and the snapshot together on STALE_STORE_REVISION", async () => {
    await upload();
    await hydrateStore(SANDBOX_DISTRIBUTOR_ID);
    const before = query("SELECT count(*) FROM rfq_source_file;");
    const revision = getStore(SANDBOX_DISTRIBUTOR_ID).revision;
    query(`
      UPDATE workspace_snapshot
         SET payload = jsonb_set(payload, '{revision}', to_jsonb(((payload->>'revision')::int + 1)))
       WHERE distributor_id = '${SANDBOX_DISTRIBUTOR_ID}' AND snapshot_key = 'default';
    `);
    await expect(
      persistStore(SANDBOX_DISTRIBUTOR_ID, {
        rfq_id: crypto.randomUUID(),
        file_name: "lista.jpg",
        mime: "image/jpeg",
        content: JPEG,
      }),
    ).rejects.toMatchObject({ status: 409, code: "STALE_STORE_REVISION" });
    expect(getStore(SANDBOX_DISTRIBUTOR_ID).revision).toBe(revision);
    expect(query("SELECT count(*) FROM rfq_source_file;")).toBe(before);

    const retry = await upload();
    expect(await readRfqSourceFile(SANDBOX_DISTRIBUTOR_ID, retry.rfq.id)).not.toBeNull();
  });

  it("rolls back the snapshot when the original cannot be stored", async () => {
    const created = await upload();
    await hydrateStore(SANDBOX_DISTRIBUTOR_ID);
    const revisionSql = `SELECT payload->>'revision' FROM workspace_snapshot
      WHERE distributor_id = '${SANDBOX_DISTRIBUTOR_ID}' AND snapshot_key = 'default';`;
    const before = query(revisionSql);
    await expect(
      persistStore(SANDBOX_DISTRIBUTOR_ID, {
        rfq_id: created.rfq.id,
        file_name: "duplicado.jpg",
        mime: "image/jpeg",
        content: JPEG,
      }),
    ).rejects.toThrow();
    expect(query(revisionSql)).toBe(before);
  });
});
