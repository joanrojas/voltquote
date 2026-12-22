import { pendingReviewFlags } from "../src/lib/exception-review";
import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SANDBOX_DISTRIBUTOR_ID } from "@voltquote/schema";
import { approveQuote, createRfq, getWorkspace, patchQuoteLine } from "../src/lib/quote-service";
import { getLostSalesSummary, markQuoteSent, recordLostSale, snapshotPesosToCentavos } from "../src/lib/lost-sales";
import { cloneStore, commitLostSaleStore, getStore, hydrateStore, resetStore } from "../src/lib/store";
import { TENANT_B_ID } from "../src/lib/types";
import { resetAll, sandboxTenant, tenantB } from "./helpers";

const migrationsDir = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "packages", "schema", "migrations");
const TEST_DB = "voltquote_lost_pg_test";
const TEST_USER = "voltquote_lost";
const TEST_PASSWORD = "voltquote_lost";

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
    throw new Error("CI requires DATABASE_URL so Postgres lost-sale tests run against the service container");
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
    const patch: {
      expected_quote_version: number;
      confirm_uom?: boolean;
      confirm_equivalent_nom_disclaimer?: boolean;
      confirm_stale_copper?: boolean;
      confirm_review?: boolean;
      status_override?: "POR_COTIZAR";
    } = { expected_quote_version: version };
    if (line.flags.includes("UOM_CONVERTED")) patch.confirm_uom = true;
    if (line.match_type === "EQUIVALENT") patch.confirm_equivalent_nom_disclaimer = true;
    if (line.flags.includes("STALE_COPPER")) patch.confirm_stale_copper = true;
    if (pendingReviewFlags(line).length > 0) patch.confirm_review = true;
    if ((!line.matched_sku_id || line.traffic_light === "RED") && !line.flags.includes("BELOW_MARGIN_FLOOR")) {
      patch.status_override = "POR_COTIZAR";
    }
    if (patch.confirm_uom || patch.confirm_equivalent_nom_disclaimer || patch.confirm_stale_copper || patch.confirm_review || patch.status_override) {
      const updated = await patchQuoteLine(tenant, created.rfq.id, line.id, patch);
      version = updated.quote_version;
    }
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

describe.skipIf(!canRunPostgresTests())("Postgres-backed lost-sale persistence", () => {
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

  it("records SENT -> LOST without a distributor FK row and keeps summary aligned with Postgres", async () => {
    resetAll();
    delete process.env.VOLTQUOTE_STORE;
    const { tenant, workspace } = await sentPricedQuote();
    const expected = snapshotPesosToCentavos(workspace.totals.grand_total);

    const recorded = await recordLostSale(
      tenant,
      workspace.rfq.id,
      { scope: "QUOTE", reason: "PRECIO" },
      `pg-lost-${crypto.randomUUID()}`,
    );
    expect(recorded.quote_status).toBe("LOST");
    expect(recorded.event.lost_amount_centavos).toBe(expected);

    resetStore(SANDBOX_DISTRIBUTOR_ID);
    await hydrateStore(SANDBOX_DISTRIBUTOR_ID);
    const restored = await getWorkspace(tenant, workspace.rfq.id);
    expect(restored.quote.status).toBe("LOST");

    const summary = await getLostSalesSummary(tenant);
    expect(summary.total_lost_centavos).toBe(expected);
    expect(summary.by_reason.find((row) => row.reason === "PRECIO")?.lost_amount_centavos).toBe(expected);
    expect(query("SELECT count(*) FROM distributor;")).toBe("0");
  });

  it("rolls back lost_sale_events and workspace_snapshot together on STALE_STORE_REVISION", async () => {
    resetAll();
    delete process.env.VOLTQUOTE_STORE;
    const { tenant, workspace } = await sentPricedQuote();
    await hydrateStore(SANDBOX_DISTRIBUTOR_ID);
    const next = cloneStore(getStore(SANDBOX_DISTRIBUTOR_ID));
    const stored = next.rfqs.get(workspace.rfq.id)!;
    stored.quote = { ...stored.quote, status: "LOST", loss_reason: "SIN_STOCK" };
    stored.rfq = { ...stored.rfq, status: "LOST" };
    const event = {
      id: crypto.randomUUID(),
      distributor_id: SANDBOX_DISTRIBUTOR_ID,
      rfq_id: workspace.rfq.id,
      quote_id: workspace.quote.id,
      line_id: null,
      sku_code: "SQD-QO120",
      reason: "SIN_STOCK" as const,
      competitor_price_centavos: null,
      note: null,
      lost_amount_centavos: snapshotPesosToCentavos(workspace.totals.grand_total),
      actor_id: tenant.actor_id,
      recorded_at: new Date().toISOString(),
      scope: "QUOTE" as const,
      brand: "Schneider Electric / Square D",
      family: "breaker",
      buyer_key: "CLI-0482",
      buyer_name: "Tableros Eléctricos Industriales del Norte S.A. de C.V.",
    };
    next.lostSaleEvents.push(event);

    query(`
      UPDATE workspace_snapshot
         SET payload = jsonb_set(payload, '{revision}', to_jsonb(((payload->>'revision')::int + 1)))
       WHERE distributor_id = '${SANDBOX_DISTRIBUTOR_ID}' AND snapshot_key = 'default';
    `);

    await expect(commitLostSaleStore(SANDBOX_DISTRIBUTOR_ID, next, event)).rejects.toMatchObject({
      status: 409,
      code: "STALE_STORE_REVISION",
    });

    expect(query(`SELECT count(*) FROM lost_sale_events WHERE rfq_id = '${workspace.rfq.id}';`)).toBe("0");
    await hydrateStore(SANDBOX_DISTRIBUTOR_ID);
    const stillSent = await getWorkspace(tenant, workspace.rfq.id);
    expect(stillSent.quote.status).toBe("SENT");
    const retry = await recordLostSale(
      tenant,
      workspace.rfq.id,
      { scope: "QUOTE", reason: "SIN_STOCK" },
      `pg-retry-${crypto.randomUUID()}`,
    );
    expect(retry.quote_status).toBe("LOST");
    expect(query(`SELECT count(*) FROM lost_sale_events WHERE rfq_id = '${workspace.rfq.id}';`)).toBe("1");
  });

  it("reads getLostSalesSummary from lost_sale_events and isolates tenant B", async () => {
    resetAll();
    delete process.env.VOLTQUOTE_STORE;
    const { tenant, workspace } = await sentPricedQuote();
    const recorded = await recordLostSale(
      tenant,
      workspace.rfq.id,
      { scope: "QUOTE", reason: "PRECIO" },
      `pg-summary-${crypto.randomUUID()}`,
    );

    query(`
      UPDATE workspace_snapshot
         SET payload = jsonb_set(payload, '{lostSaleEvents}', '[]'::jsonb)
       WHERE distributor_id = '${SANDBOX_DISTRIBUTOR_ID}' AND snapshot_key = 'default';
    `);
    query(`
      SET ROLE voltquote_app;
      SET app.distributor_id = '${TENANT_B_ID}';
      INSERT INTO lost_sale_events (
        distributor_id, rfq_id, quote_id, sku_code, reason,
        lost_amount_centavos, actor_id, scope, buyer_key, buyer_name
      ) VALUES (
        '${TENANT_B_ID}',
        '00000000-0000-4000-8000-0000000000b1',
        '00000000-0000-4000-8000-0000000000b2',
        'QO120',
        'OTRO',
        11111,
        'viewer-b',
        'QUOTE',
        'CLI-B',
        'Comprador B'
      );
    `);

    resetStore(SANDBOX_DISTRIBUTOR_ID);
    const summary = await getLostSalesSummary(tenant);
    expect(summary.total_lost_centavos).toBeGreaterThanOrEqual(recorded.event.lost_amount_centavos);
    expect(summary.by_reason.find((row) => row.reason === "OTRO")?.lost_amount_centavos ?? 0).toBe(0);

    const other = await getLostSalesSummary(tenantB());
    expect(other.total_lost_centavos).toBe(11111);
    expect(other.by_reason.find((row) => row.reason === "OTRO")?.lost_amount_centavos).toBe(11111);
  });
});
