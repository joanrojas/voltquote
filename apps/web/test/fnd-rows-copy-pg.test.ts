import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { SANDBOX_DISTRIBUTOR_ID } from "@voltquote/schema";
import { pendingReviewFlags } from "../src/lib/exception-review";
import { approveQuote, createRfq, ensureSeededInbox, getWorkspace, patchQuoteLine } from "../src/lib/quote-service";
import { markQuoteSent } from "../src/lib/lost-sales";
import { reviseQuote } from "../src/lib/quote-revisions";
import { persistStore, resetPostgresPool, resetStore } from "../src/lib/store";
import { TENANT_B_ID } from "../src/lib/types";
import { resetAll, sandboxTenant } from "./helpers";
import {
  compareWorkspaceRows,
  copyWorkspaceRows,
  parseArgs,
  runCopyAndCompare,
} from "../../../scripts/copy-workspace-rows.mjs";
import pg from "pg";

const migrationsDir = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "packages", "schema", "migrations");
const TEST_DB = "voltquote_rows_copy_pg_test";
const TEST_USER = "voltquote_rows_copy";
const TEST_PASSWORD = "voltquote_rows_copy";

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
    throw new Error("CI requires DATABASE_URL so Postgres row-copy tests run against the service container");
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

function query(sql: string): string {
  return execFileSync("psql", [process.env.DATABASE_URL!, "-v", "ON_ERROR_STOP=1", "-t", "-A", "-c", sql], {
    encoding: "utf8",
    env: process.env,
  })
    .split("\n")
    .filter((line) => line !== "SET")
    .join("\n")
    .trim();
}

async function withClient<T>(fn: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

async function seedSentQuote() {
  const tenant = await sandboxTenant();
  await ensureSeededInbox(tenant);
  const created = await createRfq(
    tenant,
    { pasted_text: "3 pastillas QO de 20", customer_erp_id: "CLI-0482" },
    `rows-copy-${crypto.randomUUID()}`,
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
  const approved = await approveQuote(tenant, created.rfq.id, version, `rows-copy-approve-${crypto.randomUUID()}`);
  await markQuoteSent(tenant, approved.rfq.id, `rows-copy-send-${crypto.randomUUID()}`);
  const sent = await getWorkspace(tenant, approved.rfq.id);
  await persistStore(SANDBOX_DISTRIBUTOR_ID);
  return { tenant, sent };
}

async function seedDemoWorkspace() {
  const { tenant, sent } = await seedSentQuote();
  await reviseQuote(
    tenant,
    sent.rfq.id,
    { expected_quote_version: sent.quote.version },
    `rows-copy-revise-${crypto.randomUUID()}`,
  );
  await persistStore(SANDBOX_DISTRIBUTOR_ID);
}

describe.skipIf(!canRunPostgresTests())("Postgres workspace row copy", () => {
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
  });

  afterAll(async () => {
    await resetPostgresPool();
    if (previousDatabaseUrl) process.env.DATABASE_URL = previousDatabaseUrl;
    else delete process.env.DATABASE_URL;
    if (previousStore) process.env.VOLTQUOTE_STORE = previousStore;
    else process.env.VOLTQUOTE_STORE = "file";
  });

  beforeEach(() => {
    query(`
      TRUNCATE workspace_quote_line, workspace_quote, workspace_customer, workspace_audit_event,
               workspace_lost_sale, workspace_state, workspace_snapshot;
    `);
    resetAll();
    delete process.env.VOLTQUOTE_STORE;
    resetStore(SANDBOX_DISTRIBUTOR_ID);
    resetStore(TENANT_B_ID);
  });

  it("copies demo quotes once, stays idempotent on a second run, and leaves workspace_snapshot unchanged", async () => {
    await seedDemoWorkspace();
    const snapshotBefore = query(
      `SELECT md5(payload::text) FROM workspace_snapshot WHERE distributor_id = '${SANDBOX_DISTRIBUTOR_ID}';`,
    );

    const first = await runCopyAndCompare({ distributorId: SANDBOX_DISTRIBUTOR_ID });
    expect(first.output).toContain("comparison: match");
    expect(first.output).toContain(`tenant ${SANDBOX_DISTRIBUTOR_ID}`);
    expect(first.report.tenants[0]?.counts.quotes).toBeGreaterThan(0);
    expect(first.report.tenants[0]?.quotes.some((quote) => quote.line_count > 0)).toBe(true);

    const countsAfterFirst = query(`
      SELECT
        (SELECT count(*) FROM workspace_quote WHERE distributor_id = '${SANDBOX_DISTRIBUTOR_ID}') || ':' ||
        (SELECT count(*) FROM workspace_quote_line WHERE distributor_id = '${SANDBOX_DISTRIBUTOR_ID}') || ':' ||
        (SELECT count(*) FROM workspace_customer WHERE distributor_id = '${SANDBOX_DISTRIBUTOR_ID}') || ':' ||
        (SELECT count(*) FROM workspace_audit_event WHERE distributor_id = '${SANDBOX_DISTRIBUTOR_ID}');
    `);

    const second = await runCopyAndCompare({ distributorId: SANDBOX_DISTRIBUTOR_ID });
    expect(second.output).toContain("comparison: match");
    expect(second.report.tenants[0]?.counts.golden).toBeGreaterThan(0);
    expect(second.output).toContain("workspace folio_seq=");
    expect(
      query(`
        SELECT folio_seq || ':' || CASE WHEN seeded THEN 'true' ELSE 'false' END || ':' ||
               CASE WHEN customers_seeded THEN 'true' ELSE 'false' END || ':' || revision
          FROM workspace_state WHERE distributor_id = '${SANDBOX_DISTRIBUTOR_ID}';
      `),
    ).toBe(
      query(`
        SELECT (payload->>'folioSeq') || ':' || (payload->>'seeded') || ':' ||
               (payload->>'customersSeeded') || ':' || (payload->>'revision')
          FROM workspace_snapshot WHERE distributor_id = '${SANDBOX_DISTRIBUTOR_ID}';
      `),
    );
    expect(
      query(`SELECT jsonb_array_length(golden_index) FROM workspace_state WHERE distributor_id = '${SANDBOX_DISTRIBUTOR_ID}';`),
    ).toBe(
      query(`
        SELECT jsonb_array_length(payload->'goldenIndex')
          FROM workspace_snapshot WHERE distributor_id = '${SANDBOX_DISTRIBUTOR_ID}';
      `),
    );
    expect(
      query(`
        SELECT
          (SELECT count(*) FROM workspace_quote WHERE distributor_id = '${SANDBOX_DISTRIBUTOR_ID}') || ':' ||
          (SELECT count(*) FROM workspace_quote_line WHERE distributor_id = '${SANDBOX_DISTRIBUTOR_ID}') || ':' ||
          (SELECT count(*) FROM workspace_customer WHERE distributor_id = '${SANDBOX_DISTRIBUTOR_ID}') || ':' ||
          (SELECT count(*) FROM workspace_audit_event WHERE distributor_id = '${SANDBOX_DISTRIBUTOR_ID}');
      `),
    ).toBe(countsAfterFirst);

    expect(
      query(`SELECT md5(payload::text) FROM workspace_snapshot WHERE distributor_id = '${SANDBOX_DISTRIBUTOR_ID}';`),
    ).toBe(snapshotBefore);

    expect(
      query(`
        SELECT count(*) FROM workspace_quote
         WHERE distributor_id = '${SANDBOX_DISTRIBUTOR_ID}'
           AND jsonb_array_length(revisions) > 0;
      `),
    ).not.toBe("0");
    expect(
      query(`
        SELECT count(*) FROM (
          SELECT rfq_id FROM workspace_quote
           WHERE distributor_id = '${SANDBOX_DISTRIBUTOR_ID}'
           GROUP BY rfq_id HAVING count(*) > 1
        ) dup;
      `),
    ).toBe("0");
  });

  it("stops the comparison when a copied total differs from workspace_snapshot", async () => {
    await seedDemoWorkspace();
    await withClient((client) => copyWorkspaceRows(client, { distributorId: SANDBOX_DISTRIBUTOR_ID }));
    query(`
      UPDATE workspace_quote
         SET grand_total = grand_total + 1
       WHERE distributor_id = '${SANDBOX_DISTRIBUTOR_ID}';
    `);

    await expect(withClient((client) => compareWorkspaceRows(client, { distributorId: SANDBOX_DISTRIBUTOR_ID }))).resolves.toMatchObject({
      differences: expect.arrayContaining([expect.stringContaining("grand_total")]),
    });

    await expect(runCopyAndCompare({ distributorId: SANDBOX_DISTRIBUTOR_ID, compareOnly: true })).rejects.toThrow(
      /comparison found differences/,
    );
  });

  it("keeps Tenant A from reading or changing Tenant B rows", async () => {
    await seedDemoWorkspace();
    await persistStore(TENANT_B_ID);
    query(`
      INSERT INTO workspace_snapshot (distributor_id, snapshot_key, payload)
      VALUES (
        '${TENANT_B_ID}',
        'default',
        '{
          "rfqs": [],
          "customers": [[
            "cust-CLI-B",
            {
              "id": "cust-CLI-B",
              "distributor_id": "${TENANT_B_ID}",
              "erp_customer_id": "CLI-B",
              "commercial_name": "Cliente B",
              "rfc": null,
              "commercial_terms": "CONTADO",
              "default_discount_pct": 0,
              "contact_name": null,
              "whatsapp_phone": null,
              "email": null,
              "segment": "MOSTRADOR",
              "price_list_code": "LISTA",
              "brand_discounts": {},
              "credit_status": "ACTIVE",
              "payment_terms_days": 0,
              "created_at": "2026-12-20T12:00:00-06:00",
              "source": "MANUAL"
            }
          ]],
          "goldenIndex": [],
          "audit": [],
          "idempotency": [],
          "lostSaleEvents": [],
          "folioSeq": 1,
          "seeded": true,
          "customersSeeded": true,
          "revision": 1
        }'::jsonb
      )
      ON CONFLICT (distributor_id, snapshot_key) DO UPDATE SET payload = EXCLUDED.payload;
    `);

    await withClient((client) => copyWorkspaceRows(client));

    const asTenantB = `SET ROLE voltquote_app; SET app.distributor_id = '${TENANT_B_ID}';`;
    expect(query(`${asTenantB} SELECT count(*) FROM workspace_quote;`)).toBe("0");
    expect(query(`${asTenantB} SELECT commercial_name FROM workspace_customer;`)).toBe("Cliente B");
    expect(
      query(
        `SET ROLE voltquote_app; SET app.distributor_id = '${SANDBOX_DISTRIBUTOR_ID}'; SELECT count(*) FROM workspace_customer WHERE distributor_id = '${TENANT_B_ID}';`,
      ),
    ).toBe("0");

    expect(() =>
      query(`
        SET ROLE voltquote_app;
        SET app.distributor_id = '${SANDBOX_DISTRIBUTOR_ID}';
        UPDATE workspace_customer SET commercial_name = 'Hack' WHERE distributor_id = '${TENANT_B_ID}';
      `),
    ).not.toThrow();
    expect(query(`${asTenantB} SELECT commercial_name FROM workspace_customer;`)).toBe("Cliente B");

    expect(() =>
      query(`
        SET ROLE voltquote_app;
        SET app.distributor_id = '${SANDBOX_DISTRIBUTOR_ID}';
        INSERT INTO workspace_customer (
          distributor_id, id, erp_customer_id, commercial_name, commercial_terms, default_discount_pct,
          segment, price_list_code, credit_status, payment_terms_days, created_at, source, payload
        ) VALUES (
          '${TENANT_B_ID}', 'cust-HACK', 'HACK', 'Hack', 'CONTADO', 0,
          'MOSTRADOR', 'LISTA', 'ACTIVE', 0, NOW(), 'MANUAL', '{}'::jsonb
        );
      `),
    ).toThrow();
  });

  it("rolls back a failed copy so the row tables stay empty", async () => {
    await seedDemoWorkspace();
    query(`
      UPDATE workspace_snapshot
         SET payload = jsonb_set(payload, '{rfqs,0,1,rfq,id}', '"not-a-uuid"')
       WHERE distributor_id = '${SANDBOX_DISTRIBUTOR_ID}';
    `);

    await expect(withClient((client) => copyWorkspaceRows(client, { distributorId: SANDBOX_DISTRIBUTOR_ID }))).rejects.toThrow();
    expect(query(`SELECT count(*) FROM workspace_customer;`)).toBe("0");
    expect(query(`SELECT count(*) FROM workspace_quote;`)).toBe("0");
  });

  it("copies again after reviseQuote without unique line collisions", async () => {
    const { tenant, sent } = await seedSentQuote();
    await withClient((client) => copyWorkspaceRows(client, { distributorId: SANDBOX_DISTRIBUTOR_ID }));
    const beforeIds = query(`
      SELECT string_agg(id::text, ',' ORDER BY line_number)
        FROM workspace_quote_line
       WHERE distributor_id = '${SANDBOX_DISTRIBUTOR_ID}' AND rfq_id = '${sent.rfq.id}';
    `);

    await reviseQuote(
      tenant,
      sent.rfq.id,
      { expected_quote_version: sent.quote.version },
      `rows-copy-revise-after-${crypto.randomUUID()}`,
    );
    await persistStore(SANDBOX_DISTRIBUTOR_ID);

    const second = await runCopyAndCompare({ distributorId: SANDBOX_DISTRIBUTOR_ID });
    expect(second.output).toContain("comparison: match");
    const afterIds = query(`
      SELECT string_agg(id::text, ',' ORDER BY line_number)
        FROM workspace_quote_line
       WHERE distributor_id = '${SANDBOX_DISTRIBUTOR_ID}' AND rfq_id = '${sent.rfq.id}';
    `);
    expect(afterIds).not.toBe(beforeIds);
    expect(
      query(`
        SELECT count(*) FROM workspace_quote_line
         WHERE distributor_id = '${SANDBOX_DISTRIBUTOR_ID}' AND rfq_id = '${sent.rfq.id}';
      `),
    ).toBe(String(sent.quote_lines.length));
  });

  it("rejects a missing or flag-like --distributor-id and records a missing snapshot", async () => {
    expect(() => parseArgs(["--distributor-id"])).toThrow(/requires a distributor UUID/);
    expect(() => parseArgs(["--distributor-id", "--compare-only"])).toThrow(/requires a distributor UUID/);
    expect(parseArgs(["--distributor-id", SANDBOX_DISTRIBUTOR_ID, "--compare-only"])).toEqual({
      distributorId: SANDBOX_DISTRIBUTOR_ID,
      compareOnly: true,
      help: false,
    });

    const missingId = "00000000-0000-4000-8000-00000000dead";
    const report = await withClient((client) => compareWorkspaceRows(client, { distributorId: missingId }));
    expect(report.differences).toEqual(
      expect.arrayContaining([expect.stringContaining(`${missingId} missing workspace_snapshot`)]),
    );
    await expect(runCopyAndCompare({ distributorId: missingId, compareOnly: true })).rejects.toMatchObject({
      message: "workspace row comparison found differences",
      output: expect.stringContaining("comparison: difference"),
    });
  });

  it("copies twice as voltquote_app and keeps workspace-level fields", async () => {
    await seedDemoWorkspace();
    adminSql(`
      DO $$ BEGIN
        CREATE USER voltquote_rows_app WITH PASSWORD 'voltquote_rows_app' NOSUPERUSER;
      EXCEPTION WHEN duplicate_object THEN NULL;
      END $$;
      GRANT voltquote_app TO voltquote_rows_app;
    `);
    query(`GRANT CONNECT ON DATABASE ${TEST_DB} TO voltquote_rows_app;`);
    const appUrl = process.env.DATABASE_URL!.replace(/\/\/[^@]+@/, "//voltquote_rows_app:voltquote_rows_app@");

    const first = await withAppRoleClient(appUrl, (client) =>
      copyWorkspaceRows(client, { distributorId: SANDBOX_DISTRIBUTOR_ID }),
    );
    expect(first.tenants).toEqual([SANDBOX_DISTRIBUTOR_ID]);
    const second = await withAppRoleClient(appUrl, (client) =>
      copyWorkspaceRows(client, { distributorId: SANDBOX_DISTRIBUTOR_ID }),
    );
    expect(second.tenants).toEqual([SANDBOX_DISTRIBUTOR_ID]);

    const report = await withAppRoleClient(appUrl, (client) =>
      compareWorkspaceRows(client, { distributorId: SANDBOX_DISTRIBUTOR_ID }),
    );
    expect(report.differences).toEqual([]);
    expect(report.tenants[0]?.counts.quotes).toBeGreaterThan(0);
    expect(
      query(`SELECT count(*) FROM workspace_state WHERE distributor_id = '${SANDBOX_DISTRIBUTOR_ID}';`),
    ).toBe("1");
    expect(
      query(`SELECT revision FROM workspace_state WHERE distributor_id = '${SANDBOX_DISTRIBUTOR_ID}';`),
    ).toBe(
      query(`SELECT payload->>'revision' FROM workspace_snapshot WHERE distributor_id = '${SANDBOX_DISTRIBUTOR_ID}';`),
    );
  });
});

async function withAppRoleClient<T>(url: string, fn: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}
