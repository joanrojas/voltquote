import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SANDBOX_DISTRIBUTOR_ID } from "@voltquote/schema";
import { ensureSeededInbox, listRfqs } from "../../../src/lib/quote-service";
import {
  cloneStore,
  getStore,
  hydrateStore,
  persistStore,
  resetPostgresPool,
  resetStore,
} from "../../../src/lib/store";
import { resetAll, sandboxTenant } from "./helpers";

const migrationsDir = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "packages", "schema", "migrations");
const TEST_DB = "voltquote_seed_pg_test";
const TEST_USER = "voltquote_seed";
const TEST_PASSWORD = "voltquote_seed";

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
    throw new Error("CI requires DATABASE_URL so Postgres seed tests run against the service container");
  }
  if (process.env.DATABASE_URL?.trim()) {
    return commandExists("psql", ["--version"]);
  }
  return commandExists("pg_isready", ["-q"]) || commandExists("psql", ["--version"]);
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
  execFileSync(
    "sudo",
    [
      "-u",
      "postgres",
      "psql",
      "-d",
      "postgres",
      "-v",
      "ON_ERROR_STOP=1",
      "-c",
      `DO $$ BEGIN CREATE USER ${TEST_USER} WITH PASSWORD '${TEST_PASSWORD}' SUPERUSER; EXCEPTION WHEN duplicate_object THEN NULL; END $$;`,
    ],
    { encoding: "utf8" },
  );
  return `postgresql://${TEST_USER}:${TEST_PASSWORD}@127.0.0.1:5432/${TEST_DB}`;
}

function query(sql: string): string {
  return execFileSync("psql", [process.env.DATABASE_URL!, "-v", "ON_ERROR_STOP=1", "-t", "-A", "-c", sql], {
    encoding: "utf8",
    env: process.env,
  }).trim();
}

describe.skipIf(!canRunPostgresTests())("Postgres workspace seed persistence", () => {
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

  afterAll(async () => {
    await resetPostgresPool();
    if (previousDatabaseUrl) process.env.DATABASE_URL = previousDatabaseUrl;
    else delete process.env.DATABASE_URL;
    if (previousStore) process.env.VOLTQUOTE_STORE = previousStore;
    else process.env.VOLTQUOTE_STORE = "file";
  });

  it("seeds an empty workspace_snapshot in at most two writes", async () => {
    resetAll();
    delete process.env.VOLTQUOTE_STORE;
    query(`DELETE FROM workspace_snapshot WHERE distributor_id = '${SANDBOX_DISTRIBUTOR_ID}';`);
    resetStore(SANDBOX_DISTRIBUTOR_ID);

    const tenant = await sandboxTenant();
    await ensureSeededInbox(tenant);

    expect(query(`SELECT count(*) FROM workspace_snapshot WHERE distributor_id = '${SANDBOX_DISTRIBUTOR_ID}';`)).toBe(
      "1",
    );
    const revision = Number(
      query(
        `SELECT payload->>'revision' FROM workspace_snapshot WHERE distributor_id = '${SANDBOX_DISTRIBUTOR_ID}' AND snapshot_key = 'default';`,
      ),
    );
    expect(revision).toBeGreaterThan(0);
    expect(revision).toBeLessThanOrEqual(2);
    const rfqCount = Number(
      query(
        `SELECT jsonb_array_length(payload->'rfqs') FROM workspace_snapshot WHERE distributor_id = '${SANDBOX_DISTRIBUTOR_ID}';`,
      ),
    );
    expect(rfqCount).toBeGreaterThanOrEqual(50);
  });

  it("hydrates concurrent first loads without 409 STALE_STORE_REVISION", async () => {
    resetAll();
    delete process.env.VOLTQUOTE_STORE;
    query(`DELETE FROM workspace_snapshot WHERE distributor_id = '${SANDBOX_DISTRIBUTOR_ID}';`);
    resetStore(SANDBOX_DISTRIBUTOR_ID);

    const tenant = await sandboxTenant();
    const results = await Promise.all([listRfqs(tenant, {}), listRfqs(tenant, {}), listRfqs(tenant, {})]);
    for (const inbox of results) {
      expect(inbox.length).toBeGreaterThanOrEqual(50);
    }
    expect(query(`SELECT count(*) FROM workspace_snapshot WHERE distributor_id = '${SANDBOX_DISTRIBUTOR_ID}';`)).toBe(
      "1",
    );
  });

  it("rolls back a revision conflict without leaving a partial snapshot", async () => {
    resetAll();
    delete process.env.VOLTQUOTE_STORE;
    const tenant = await sandboxTenant();
    await ensureSeededInbox(tenant);
    await hydrateStore(SANDBOX_DISTRIBUTOR_ID);
    const before = query(
      `SELECT payload->>'revision' FROM workspace_snapshot WHERE distributor_id = '${SANDBOX_DISTRIBUTOR_ID}';`,
    );
    const folio = [...getStore(SANDBOX_DISTRIBUTOR_ID).rfqs.values()][0]?.quote.folio;
    expect(folio).toBeTruthy();

    query(`
      UPDATE workspace_snapshot
         SET payload = jsonb_set(payload, '{revision}', to_jsonb(((payload->>'revision')::int + 1)))
       WHERE distributor_id = '${SANDBOX_DISTRIBUTOR_ID}' AND snapshot_key = 'default';
    `);

    const next = cloneStore(getStore(SANDBOX_DISTRIBUTOR_ID));
    next.folioSeq += 1;
    getStore(SANDBOX_DISTRIBUTOR_ID).folioSeq = next.folioSeq;
    await expect(persistStore(SANDBOX_DISTRIBUTOR_ID)).rejects.toMatchObject({
      status: 409,
      code: "STALE_STORE_REVISION",
    });

    const afterConflict = query(
      `SELECT payload->>'revision' FROM workspace_snapshot WHERE distributor_id = '${SANDBOX_DISTRIBUTOR_ID}';`,
    );
    expect(Number(afterConflict)).toBe(Number(before) + 1);
    await hydrateStore(SANDBOX_DISTRIBUTOR_ID);
    expect([...getStore(SANDBOX_DISTRIBUTOR_ID).rfqs.values()][0]?.quote.folio).toBe(folio);

    await persistStore(SANDBOX_DISTRIBUTOR_ID);
    const recovered = query(
      `SELECT payload->>'revision' FROM workspace_snapshot WHERE distributor_id = '${SANDBOX_DISTRIBUTOR_ID}';`,
    );
    expect(Number(recovered)).toBe(Number(afterConflict) + 1);
  });
});
