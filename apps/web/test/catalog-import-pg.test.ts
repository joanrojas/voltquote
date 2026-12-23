import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { SANDBOX_DISTRIBUTOR_ID } from "@voltquote/schema";
import type { CatalogMapping } from "../src/lib/catalog-fields";
import { commitCatalogUpload, livePriceSnapshot, previewCatalogUpload } from "../src/lib/catalog-import";
import { dropCatalogOverlayCache, refreshCatalogOverlay } from "../src/lib/catalog-overlay";
import { commitCatalogEntries } from "../src/lib/catalog-store";
import { listRfqs } from "../src/lib/quote-service";
import { loadSandboxCatalog } from "../src/lib/sandbox-data";
import { cloneStore, getStore, hydrateStore, readLostSaleEvents, resetPostgresPool, resetStore } from "../src/lib/store";
import { TENANT_B_ID } from "../src/lib/types";
import { resetAll, sandboxTenant, tenantB } from "./helpers";

const migrationsDir = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "packages", "schema", "migrations");
const TEST_DB = "voltquote_catalog_pg_test";
const TEST_USER = "voltquote_catalog";
const TEST_PASSWORD = "voltquote_catalog";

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
    throw new Error("CI requires DATABASE_URL so Postgres catalog tests run against the service container");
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

const csv = (price: string, date = "14/12/2026") => ({
  name: "catalogo.csv",
  bytes: Buffer.from(
    [
      "Clave,Descripcion,Marca,Unidad,PrecioLista,Moneda,Costo,Existencia,Sucursal,FechaPrecio",
      `VQPG1,GABINETE POSTGRES,GENERICO,PZA,${price},MXN,140.00,18,CEDIS_MTY,${date}`,
    ].join("\n"),
    "utf8",
  ),
});

const stateOf = (distributorId: string) =>
  query(`SELECT revision FROM catalog_import_state WHERE distributor_id = '${distributorId}';`);
const priceOf = (distributorId: string) =>
  query(`SELECT price->>'list_price' FROM catalog_import_sku
          WHERE distributor_id = '${distributorId}' AND erp_sku_id = 'VQPG1';`);
const auditCount = () =>
  query(`SELECT count(*) FROM workspace_snapshot, jsonb_array_elements(payload->'audit') AS event
          WHERE distributor_id = '${SANDBOX_DISTRIBUTOR_ID}' AND event->>'action' = 'SYNC_CATALOG';`);

describe.skipIf(!canRunPostgresTests())("Postgres-backed catalog imports", () => {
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
    dropCatalogOverlayCache();
    if (previousDatabaseUrl) process.env.DATABASE_URL = previousDatabaseUrl;
    else delete process.env.DATABASE_URL;
    if (previousStore) process.env.VOLTQUOTE_STORE = previousStore;
    else process.env.VOLTQUOTE_STORE = "file";
  });

  beforeEach(() => {
    query("TRUNCATE catalog_refresh_event, catalog_refresh_pending, catalog_import_sku, catalog_import_state, workspace_snapshot;");
    resetAll();
    delete process.env.VOLTQUOTE_STORE;
    resetStore(SANDBOX_DISTRIBUTOR_ID);
  });

  it("keeps an import and its price date after a restart, outside the snapshot", async () => {
    const tenant = await sandboxTenant();
    await commitCatalogUpload(tenant, csv("199.90"), "pg-keep");
    resetAll();
    expect((await loadSandboxCatalog()).priceBySku.get("VQPG1")).toMatchObject({
      list_price: 199.9,
      price_updated_at: "2026-12-14T00:00:00-06:00",
    });
    expect(query("SELECT count(*) FROM distributor;")).toBe("0");
    expect(auditCount()).toBe("1");
    expect(query("SELECT count(*) FROM workspace_snapshot WHERE payload::text LIKE '%GABINETE POSTGRES%';")).toBe("0");

    // Same price in a later file: the date stays and only synced_at moves.
    await commitCatalogUpload(tenant, csv("199.90", "20/12/2026"), "pg-keep-2");
    expect((await livePriceSnapshot(tenant, "VQPG1"))?.price_updated_at).toBe("2026-12-14T00:00:00-06:00");
    expect(stateOf(SANDBOX_DISTRIBUTOR_ID)).toBe("2");
  });

  it("reads what another instance wrote", async () => {
    await commitCatalogUpload(await sandboxTenant(), csv("199.90"), "pg-other");
    expect((await loadSandboxCatalog()).priceBySku.get("VQPG1")?.list_price).toBe(199.9);
    query(`
      UPDATE catalog_import_sku SET revision = 2, price = jsonb_set(price, '{list_price}', '205.55')
       WHERE distributor_id = '${SANDBOX_DISTRIBUTOR_ID}';
      UPDATE catalog_import_state SET revision = 2 WHERE distributor_id = '${SANDBOX_DISTRIBUTOR_ID}';
    `);
    expect((await loadSandboxCatalog()).priceBySku.get("VQPG1")?.list_price).toBe(205.55);
  });

  it("fails closed when the catalog cannot be read", async () => {
    await commitCatalogUpload(await sandboxTenant(), csv("199.90"), "pg-closed");
    await loadSandboxCatalog();
    query("ALTER TABLE catalog_import_state RENAME TO catalog_import_state_off;");
    try {
      await expect(loadSandboxCatalog()).rejects.toMatchObject({ status: 503 });
    } finally {
      query("ALTER TABLE catalog_import_state_off RENAME TO catalog_import_state;");
    }
    expect((await loadSandboxCatalog()).skuById.has("VQPG1")).toBe(true);
  });

  it("rolls back rows, audit and memory together on STALE_STORE_REVISION", async () => {
    const tenant = await sandboxTenant();
    await commitCatalogUpload(tenant, csv("199.90"), "pg-stale");
    const overlay = await refreshCatalogOverlay(SANDBOX_DISTRIBUTOR_ID);
    const store = await hydrateStore(SANDBOX_DISTRIBUTOR_ID);
    const snapshotSql = `SELECT payload->>'revision' FROM workspace_snapshot
      WHERE distributor_id = '${SANDBOX_DISTRIBUTOR_ID}';`;
    const snapshotRevision = query(snapshotSql);
    const entry = {
      erp_sku_id: "VQPG1",
      sku: overlay.skus.get("VQPG1")!,
      price: { ...overlay.prices.get("VQPG1")!, list_price: 1 },
      stock: [],
    };

    const staleWorkspace = cloneStore(store);
    staleWorkspace.revision -= 1;
    await expect(
      commitCatalogEntries(SANDBOX_DISTRIBUTOR_ID, staleWorkspace, {
        expectedRevision: overlay.revision,
        entries: [entry],
      }),
    ).rejects.toMatchObject({ status: 409, code: "STALE_STORE_REVISION" });
    // The snapshot is written before the catalog check, so it must roll back too.
    await expect(
      commitCatalogEntries(SANDBOX_DISTRIBUTOR_ID, cloneStore(store), {
        expectedRevision: overlay.revision - 1,
        entries: [entry],
      }),
    ).rejects.toMatchObject({ status: 409, code: "STALE_STORE_REVISION" });

    expect(priceOf(SANDBOX_DISTRIBUTOR_ID)).toBe("199.9");
    expect(stateOf(SANDBOX_DISTRIBUTOR_ID)).toBe("1");
    expect(query(snapshotSql)).toBe(snapshotRevision);
    expect(getStore(SANDBOX_DISTRIBUTOR_ID)).toBe(store);

    await commitCatalogUpload(tenant, csv("210.00"), "pg-stale-retry");
    expect((await livePriceSnapshot(tenant, "VQPG1"))?.list_price).toBe(210);
    expect(auditCount()).toBe("2");
  });

  it("rolls back a refresh confirmation with the catalog write on STALE_STORE_REVISION", async () => {
    const tenant = await sandboxTenant();
    await commitCatalogUpload(tenant, csv("199.90"), "pg-refresh-stale");
    const overlay = await refreshCatalogOverlay(SANDBOX_DISTRIBUTOR_ID);
    const store = await hydrateStore(SANDBOX_DISTRIBUTOR_ID);
    const staleWorkspace = cloneStore(store);
    staleWorkspace.revision -= 1;
    await expect(
      commitCatalogEntries(SANDBOX_DISTRIBUTOR_ID, staleWorkspace, {
        expectedRevision: overlay.revision,
        entries: [
          {
            erp_sku_id: "VQPG1",
            sku: overlay.skus.get("VQPG1")!,
            price: { ...overlay.prices.get("VQPG1")!, list_price: 1 },
            stock: [],
          },
        ],
      }),
    ).rejects.toMatchObject({ status: 409, code: "STALE_STORE_REVISION" });
    expect(priceOf(SANDBOX_DISTRIBUTOR_ID)).toBe("199.9");
    expect((await livePriceSnapshot(tenant, "VQPG1"))?.price_updated_at).toBe("2026-12-14T00:00:00-06:00");
  });

  it("isolates tenants with RLS and never lets the app role delete", async () => {
    await commitCatalogUpload(await sandboxTenant(), csv("199.90"), "pg-a");
    expect((await refreshCatalogOverlay(TENANT_B_ID)).skus.size).toBe(0);
    await commitCatalogUpload(tenantB(), csv("50.00"), "pg-b");
    expect(priceOf(SANDBOX_DISTRIBUTOR_ID)).toBe("199.9");
    expect(priceOf(TENANT_B_ID)).toBe("50");
    expect((await loadSandboxCatalog()).priceBySku.get("VQPG1")?.list_price).toBe(199.9);

    const asTenantB = `SET ROLE voltquote_app; SET app.distributor_id = '${TENANT_B_ID}';`;
    for (const table of ["catalog_import_sku", "catalog_import_state"]) {
      expect(query(`${asTenantB} SELECT DISTINCT distributor_id FROM ${table};`)).toBe(TENANT_B_ID);
      expect(() => query(`${asTenantB} DELETE FROM ${table};`)).toThrow(/permission denied/);
    }
    for (const table of ["catalog_refresh_pending", "catalog_refresh_event"]) {
      const seen = query(`${asTenantB} SELECT DISTINCT distributor_id FROM ${table};`);
      expect(seen === "" || seen === TENANT_B_ID).toBe(true);
    }
    expect(() => query(`${asTenantB} DELETE FROM catalog_refresh_event;`)).toThrow(/permission denied/);
    expect(() =>
      query(`${asTenantB} INSERT INTO catalog_import_sku (distributor_id, erp_sku_id, revision, sku)
        VALUES ('${SANDBOX_DISTRIBUTOR_ID}', 'X', 1, '{}');`),
    ).toThrow(/row-level security/);
  });

  it("remembers the chosen columns per tenant", async () => {
    const tenant = await sandboxTenant();
    const file = { name: "propio.csv", bytes: Buffer.from("Cod,Que es,Vale\nPG-OWN,GABINETE PROPIO,12.50\n", "utf8") };
    const mapping: CatalogMapping = {
      columns: { erp_sku_id: "Cod", raw_description: "Que es", list_price: "Vale" },
      currency: "USD",
      selling_uom: "PZA",
    };
    await commitCatalogUpload(tenant, file, "pg-map", mapping);
    await commitCatalogUpload(tenant, csv("199.90"), "pg-map-2");
    dropCatalogOverlayCache();
    expect(await previewCatalogUpload(tenant, file)).toMatchObject({ mapping_source: "SAVED", mapping });
    expect(await previewCatalogUpload(tenantB(), file)).toMatchObject({ needs_mapping: true });
  });

  it("seeds concurrent first loads over an imported catalog without exhausting the pool", async () => {
    const tenant = await sandboxTenant();
    await commitCatalogUpload(tenant, csv("199.90"), "pg-seed");
    dropCatalogOverlayCache();
    const inboxes = await Promise.all([listRfqs(tenant, {}), listRfqs(tenant, {}), listRfqs(tenant, {})]);
    for (const inbox of inboxes) expect(inbox.length).toBeGreaterThanOrEqual(50);
    expect(auditCount()).toBe("1");
  });

  it("creates one two-client pool when the first queries are concurrent", async () => {
    await resetPostgresPool();
    const startedAt = query("SELECT clock_timestamp();");
    await Promise.all(Array.from({ length: 6 }, () => readLostSaleEvents(SANDBOX_DISTRIBUTOR_ID)));
    const opened = Number(
      query(`SELECT count(*) FROM pg_stat_activity
        WHERE datname = '${TEST_DB}' AND pid <> pg_backend_pid() AND backend_start > '${startedAt}';`),
    );
    expect(opened).toBeGreaterThan(0);
    expect(opened).toBeLessThanOrEqual(2);
  });

  it("shows a committed import to reads that start while older reads are running", async () => {
    const tenant = await sandboxTenant();
    await commitCatalogUpload(tenant, csv("199.90"), "pg-join");
    dropCatalogOverlayCache();
    const early = Array.from({ length: 5 }, () => loadSandboxCatalog());
    await commitCatalogUpload(tenant, csv("210.00"), "pg-join-2");
    const late = await Promise.all(Array.from({ length: 5 }, () => loadSandboxCatalog()));
    for (const catalog of late) expect(catalog.priceBySku.get("VQPG1")?.list_price).toBe(210);
    await Promise.all(early);
    expect((await loadSandboxCatalog()).priceBySku.get("VQPG1")?.list_price).toBe(210);
  });
});
