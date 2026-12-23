import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { SANDBOX_DISTRIBUTOR_ID } from "@voltquote/schema";
import { pendingReviewFlags } from "../src/lib/exception-review";
import { approveQuote, createRfq, getWorkspace, patchQuoteLine } from "../src/lib/quote-service";
import { markQuoteSent } from "../src/lib/lost-sales";
import { addQuoteLines, getQuoteRevision, reviseQuote } from "../src/lib/quote-revisions";
import * as storeModule from "../src/lib/store";
import { getStore, resetStore } from "../src/lib/store";
import { resetAll, sandboxTenant } from "./helpers";

const migrationsDir = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "packages", "schema", "migrations");
const TEST_DB = "voltquote_revision_pg_test";
const TEST_USER = "voltquote_revision";
const TEST_PASSWORD = "voltquote_revision";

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
    throw new Error("CI requires DATABASE_URL so Postgres quote revision tests run against the service container");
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

async function sentPricedQuote() {
  const tenant = await sandboxTenant();
  const created = await createRfq(
    tenant,
    { pasted_text: "3 pastillas QO de 20", customer_erp_id: "CLI-0482" },
    `pg-idem-${crypto.randomUUID()}`,
  );
  let version = created.quote.version;
  for (const line of created.quote_lines) {
    const patch = {
      confirm_uom: line.flags.includes("UOM_CONVERTED") || undefined,
      confirm_equivalent_nom_disclaimer: line.match_type === "EQUIVALENT" || undefined,
      confirm_stale_copper: line.flags.includes("STALE_COPPER") || undefined,
      confirm_review: pendingReviewFlags(line).length > 0 || undefined,
    };
    if (!Object.values(patch).some(Boolean)) continue;
    version = (await patchQuoteLine(tenant, created.rfq.id, line.id, { expected_quote_version: version, ...patch }))
      .quote_version;
  }
  const approved = await approveQuote(tenant, created.rfq.id, version, `pg-approve-${crypto.randomUUID()}`);
  await markQuoteSent(tenant, approved.rfq.id, `pg-send-${crypto.randomUUID()}`);
  return { tenant, workspace: await getWorkspace(tenant, approved.rfq.id) };
}

function query(sql: string): string {
  return execFileSync("psql", [process.env.DATABASE_URL!, "-v", "ON_ERROR_STOP=1", "-t", "-A", "-c", sql], {
    encoding: "utf8",
    env: process.env,
  }).trim();
}

/** Another server instance saves between this request's read and its write. */
function loseTheNextWrite() {
  const commit = storeModule.commitStoreWith;
  vi.spyOn(storeModule, "commitStoreWith").mockImplementationOnce((...args) => {
    query(`
      UPDATE workspace_snapshot
         SET payload = jsonb_set(payload, '{revision}', to_jsonb(((payload->>'revision')::int + 1)))
       WHERE distributor_id = '${SANDBOX_DISTRIBUTOR_ID}' AND snapshot_key = 'default';
    `);
    return commit(...args);
  });
}

function savedPayload(rfqId: string): string {
  return query(`
    SELECT md5((payload - 'revision')::text) || ' ' || (payload::text LIKE '%${rfqId}%')::text
      FROM workspace_snapshot
     WHERE distributor_id = '${SANDBOX_DISTRIBUTOR_ID}' AND snapshot_key = 'default';
  `);
}

describe.skipIf(!canRunPostgresTests())("Postgres-backed quote revisions", () => {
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

  afterEach(() => vi.restoreAllMocks());

  afterAll(() => {
    if (previousDatabaseUrl) process.env.DATABASE_URL = previousDatabaseUrl;
    else delete process.env.DATABASE_URL;
    if (previousStore) process.env.VOLTQUOTE_STORE = previousStore;
    else process.env.VOLTQUOTE_STORE = "file";
  });

  it("rolls back a revision on STALE_STORE_REVISION and lets the same request succeed later", async () => {
    resetAll();
    delete process.env.VOLTQUOTE_STORE;
    const { tenant, workspace } = await sentPricedQuote();
    const id = workspace.rfq.id;
    const input = { expected_quote_version: workspace.quote.version };
    const before = structuredClone(getStore(SANDBOX_DISTRIBUTOR_ID).rfqs.get(id));
    const saved = savedPayload(id);
    expect(saved).toMatch(/ true$/);

    loseTheNextWrite();
    await expect(reviseQuote(tenant, id, input, "pg-revise")).rejects.toMatchObject({
      status: 409,
      code: "STALE_STORE_REVISION",
    });
    expect(savedPayload(id)).toBe(saved);
    resetStore(SANDBOX_DISTRIBUTOR_ID);
    expect(await getWorkspace(tenant, id)).toMatchObject({ revision: 1, quote: { status: "SENT" } });
    expect(getStore(SANDBOX_DISTRIBUTOR_ID).rfqs.get(id)).toEqual(before);

    const revised = await reviseQuote(tenant, id, input, "pg-revise");
    expect(revised).toMatchObject({ revision: 2, quote: { status: "DRAFT" } });
    resetStore(SANDBOX_DISTRIBUTOR_ID);
    expect(await getWorkspace(tenant, id)).toMatchObject({ revision: 2, revisions: [{ revision: 1 }] });
    expect((await getQuoteRevision(tenant, id, 1)).quote).toEqual(workspace.quote);
  });

  it("rolls back added lines on STALE_STORE_REVISION and adds them once on retry", async () => {
    resetAll();
    delete process.env.VOLTQUOTE_STORE;
    const tenant = await sandboxTenant();
    const draft = await createRfq(
      tenant,
      { pasted_text: "3 pastillas QO de 20", customer_erp_id: "CLI-0482" },
      `pg-draft-${crypto.randomUUID()}`,
    );
    const id = draft.rfq.id;
    const input = {
      source: "TEXT" as const,
      text: "2 pastillas QO de 20",
      expected_quote_version: draft.quote.version,
    };
    const saved = savedPayload(id);

    loseTheNextWrite();
    await expect(addQuoteLines(tenant, id, input, "pg-add")).rejects.toMatchObject({ code: "STALE_STORE_REVISION" });
    expect(savedPayload(id)).toBe(saved);
    expect((await getWorkspace(tenant, id)).quote_lines).toHaveLength(1);

    await addQuoteLines(tenant, id, input, "pg-add");
    await addQuoteLines(tenant, id, input, "pg-add");
    resetStore(SANDBOX_DISTRIBUTOR_ID);
    expect((await getWorkspace(tenant, id)).quote_lines).toHaveLength(2);
  });
});
