import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { SANDBOX_DISTRIBUTOR_ID } from "@voltquote/schema";
import {
  addTeamPerson,
  ensureTeamDirectoryLoaded,
  listTeamPeople,
  resetTeamDirectory,
  writeTeamDirectoryOverlay,
} from "../src/lib/user-directory";
import { resetPostgresPool } from "../src/lib/store";
import { resetAll } from "./helpers";

const migrationsDir = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "packages", "schema", "migrations");
const TEST_DB = "voltquote_team_directory_pg_test";
const TEST_USER = "voltquote_team_directory";
const TEST_PASSWORD = "voltquote_team_directory";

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
    throw new Error("CI requires DATABASE_URL so Postgres team-directory tests run against the service container");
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

describe.skipIf(!canRunPostgresTests())("Postgres team directory writes", () => {
  const previousDatabaseUrl = process.env.DATABASE_URL;
  const previousStore = process.env.VOLTQUOTE_STORE;
  const previousStub = process.env.VOLTQUOTE_AUTH_STUB;

  beforeAll(() => {
    adminSql(`DROP DATABASE IF EXISTS ${TEST_DB};`);
    adminSql(`CREATE DATABASE ${TEST_DB};`);
    const databaseUrl = previousDatabaseUrl?.trim()
      ? urlWithDatabase(previousDatabaseUrl, TEST_DB)
      : localDatabaseUrl();
    applyMigrations(databaseUrl);
    process.env.DATABASE_URL = databaseUrl;
    delete process.env.VOLTQUOTE_STORE;
    process.env.VOLTQUOTE_AUTH_STUB = "1";
  });

  afterAll(async () => {
    await resetPostgresPool();
    if (previousDatabaseUrl) process.env.DATABASE_URL = previousDatabaseUrl;
    else delete process.env.DATABASE_URL;
    if (previousStore) process.env.VOLTQUOTE_STORE = previousStore;
    else process.env.VOLTQUOTE_STORE = "file";
    if (previousStub) process.env.VOLTQUOTE_AUTH_STUB = previousStub;
    else delete process.env.VOLTQUOTE_AUTH_STUB;
  });

  beforeEach(() => {
    query("TRUNCATE workspace_snapshot;");
    resetAll();
    resetTeamDirectory();
    delete process.env.VOLTQUOTE_STORE;
    process.env.VOLTQUOTE_AUTH_STUB = "1";
  });

  it("rolls back a stale team revision with 409 and keeps the committed overlay", async () => {
    await addTeamPerson(SANDBOX_DISTRIBUTOR_ID, {
      email: "uno@norte.demo",
      full_name: "Uno Demo",
      role: "REP",
      max_discount_override_pct: 1,
    });
    const revision = query(
      `SELECT payload->>'revision' FROM workspace_snapshot
        WHERE distributor_id = '${SANDBOX_DISTRIBUTOR_ID}' AND snapshot_key = 'team_directory';`,
    );
    expect(revision).toBe("1");

    await ensureTeamDirectoryLoaded();
    const people = listTeamPeople(SANDBOX_DISTRIBUTOR_ID);
    query(
      `UPDATE workspace_snapshot
          SET payload = jsonb_set(payload, '{revision}', '9')
        WHERE distributor_id = '${SANDBOX_DISTRIBUTOR_ID}' AND snapshot_key = 'team_directory';`,
    );
    await expect(
      writeTeamDirectoryOverlay(SANDBOX_DISTRIBUTOR_ID, {
        revision: 2,
        people: [
          ...people,
          {
            id: "00000000-0000-4000-8000-000000000188",
            distributor_id: SANDBOX_DISTRIBUTOR_ID,
            email: "dos@norte.demo",
            full_name: "Dos Demo",
            role: "REP",
            max_discount_override_pct: 1,
            active: true,
            identity_subs: [],
          },
        ],
      }),
    ).rejects.toMatchObject({ status: 409, code: "STALE_STORE_REVISION" });

    const emails = query(
      `SELECT payload->'people' FROM workspace_snapshot
        WHERE distributor_id = '${SANDBOX_DISTRIBUTOR_ID}' AND snapshot_key = 'team_directory';`,
    );
    expect(emails).toContain("uno@norte.demo");
    expect(emails).not.toContain("dos@norte.demo");
    const keptRevision = query(
      `SELECT payload->>'revision' FROM workspace_snapshot
        WHERE distributor_id = '${SANDBOX_DISTRIBUTOR_ID}' AND snapshot_key = 'team_directory';`,
    );
    expect(keptRevision).toBe("9");
  });

  it("lets only one of two concurrent first writes commit", async () => {
    await ensureTeamDirectoryLoaded();
    const base = listTeamPeople(SANDBOX_DISTRIBUTOR_ID);
    const first = writeTeamDirectoryOverlay(SANDBOX_DISTRIBUTOR_ID, {
      revision: 1,
      people: [
        ...base,
        {
          id: "00000000-0000-4000-8000-000000000181",
          distributor_id: SANDBOX_DISTRIBUTOR_ID,
          email: "alpha@norte.demo",
          full_name: "Alpha Demo",
          role: "REP",
          max_discount_override_pct: 1,
          active: true,
          identity_subs: [],
        },
      ],
    });
    const second = writeTeamDirectoryOverlay(SANDBOX_DISTRIBUTOR_ID, {
      revision: 1,
      people: [
        ...base,
        {
          id: "00000000-0000-4000-8000-000000000182",
          distributor_id: SANDBOX_DISTRIBUTOR_ID,
          email: "beta@norte.demo",
          full_name: "Beta Demo",
          role: "REP",
          max_discount_override_pct: 1,
          active: true,
          identity_subs: [],
        },
      ],
    });
    const results = await Promise.allSettled([first, second]);
    const fulfilled = results.filter((result) => result.status === "fulfilled");
    const rejected = results.filter((result) => result.status === "rejected");
    expect(fulfilled.length).toBe(1);
    expect(rejected.length).toBe(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toMatchObject({
      status: 409,
      code: "STALE_STORE_REVISION",
    });
    const payload = query(
      `SELECT payload::text FROM workspace_snapshot
        WHERE distributor_id = '${SANDBOX_DISTRIBUTOR_ID}' AND snapshot_key = 'team_directory';`,
    );
    const hasAlpha = payload.includes("alpha@norte.demo");
    const hasBeta = payload.includes("beta@norte.demo");
    expect(hasAlpha !== hasBeta).toBe(true);
  });
});
