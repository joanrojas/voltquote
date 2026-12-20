import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const migrationsDir = join(dirname(fileURLToPath(import.meta.url)), "..", "migrations");
const TEST_DB = "voltquote_rls_test";

function databaseUrl(): string | undefined {
  const value = process.env.DATABASE_URL?.trim();
  return value ? value : undefined;
}

function commandExists(command: string, args: string[]): boolean {
  try {
    execFileSync(command, args, { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function localPostgresAvailable(): boolean {
  return commandExists("pg_isready", ["-q"]);
}

function canRunRlsTests(): boolean {
  if (process.env.CI && !databaseUrl()) {
    throw new Error("CI requires DATABASE_URL so Postgres RLS tests run against the service container");
  }
  if (databaseUrl()) {
    if (!commandExists("psql", ["--version"])) {
      throw new Error("DATABASE_URL is set but the psql client is not installed");
    }
    return true;
  }
  return localPostgresAvailable();
}

function urlWithDatabase(url: string, database: string): string {
  const parsed = new URL(url);
  parsed.pathname = `/${database}`;
  return parsed.toString();
}

function psqlLocal(db: string, sql: string): string {
  return execFileSync(
    "sudo",
    ["-u", "postgres", "psql", "-d", db, "-v", "ON_ERROR_STOP=1", "-t", "-A", "-c", sql],
    { encoding: "utf8" },
  ).trim();
}

function psqlUrl(url: string, extra: string[]): string {
  return execFileSync("psql", [url, "-v", "ON_ERROR_STOP=1", ...extra], {
    encoding: "utf8",
    env: process.env,
  }).trim();
}

function adminSql(sql: string): void {
  const url = databaseUrl();
  if (url) {
    psqlUrl(urlWithDatabase(url, "postgres"), ["-c", sql]);
    return;
  }
  execFileSync("sudo", ["-u", "postgres", "psql", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-c", sql], {
    encoding: "utf8",
  });
}

function applyMigrations(): void {
  const files = readdirSync(migrationsDir).filter((f) => f.endsWith(".sql")).sort();
  const url = databaseUrl();
  for (const file of files) {
    const path = join(migrationsDir, file);
    if (url) {
      psqlUrl(urlWithDatabase(url, TEST_DB), ["-f", path]);
      continue;
    }
    execFileSync("sudo", ["-u", "postgres", "psql", "-d", TEST_DB, "-v", "ON_ERROR_STOP=1", "-f", path], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  }
}

function query(sql: string): string {
  const url = databaseUrl();
  if (url) {
    return psqlUrl(urlWithDatabase(url, TEST_DB), ["-t", "-A", "-c", sql]);
  }
  return psqlLocal(TEST_DB, sql);
}

function asApp(distributorId: string, sql: string): string {
  return query(`SET ROLE voltquote_app; SET app.distributor_id = '${distributorId}'; ${sql}`)
    .split("\n")
    .filter((line) => line !== "SET")
    .join("\n");
}

describe.skipIf(!canRunRlsTests())("Postgres RLS tenant isolation", () => {
  it("prevents Tenant A from reading or writing Tenant B catalog rows", () => {
    adminSql(`DROP DATABASE IF EXISTS ${TEST_DB};`);
    adminSql(`CREATE DATABASE ${TEST_DB};`);
    applyMigrations();

    query(`
      INSERT INTO distributor (id, slug, legal_name, rfc, erp_type, fx_usd_mxn)
      VALUES
        ('00000000-0000-4000-8000-00000000000a', 'tenant-a', 'Tenant A', 'AAA010101AAA', 'MICROSIP', 20.45),
        ('00000000-0000-4000-8000-00000000000b', 'tenant-b', 'Tenant B', 'BBB010101BBB', 'CONTPAQI', 20.45);
      INSERT INTO sku (distributor_id, erp_sku_id, erp_code, mpn, raw_description, selling_uom, base_uom, pack_conversion_factor)
      VALUES
        ('00000000-0000-4000-8000-00000000000a', 'SKU-A', 'A', 'A', 'SKU A', 'PZA', 'PZA', 1),
        ('00000000-0000-4000-8000-00000000000b', 'SKU-B', 'B', 'B', 'SKU B', 'PZA', 'PZA', 1);
    `);

    const visibleA = asApp("00000000-0000-4000-8000-00000000000a", "SELECT erp_sku_id FROM sku ORDER BY erp_sku_id;");
    expect(visibleA).toBe("SKU-A");

    const visibleB = asApp("00000000-0000-4000-8000-00000000000b", "SELECT erp_sku_id FROM sku ORDER BY erp_sku_id;");
    expect(visibleB).toBe("SKU-B");

    expect(() =>
      asApp(
        "00000000-0000-4000-8000-00000000000a",
        `INSERT INTO sku (distributor_id, erp_sku_id, erp_code, mpn, raw_description, selling_uom, base_uom, pack_conversion_factor)
         VALUES ('00000000-0000-4000-8000-00000000000b', 'HACK', 'H', 'H', 'HACK', 'PZA', 'PZA', 1);`,
      ),
    ).toThrow();

    const stillB = asApp("00000000-0000-4000-8000-00000000000b", "SELECT count(*) FROM sku;");
    expect(stillB).toBe("1");
  });

  it("isolates lost_sale_events by distributor_id and keeps sku_code leading zeros", () => {
    adminSql(`DROP DATABASE IF EXISTS ${TEST_DB};`);
    adminSql(`CREATE DATABASE ${TEST_DB};`);
    applyMigrations();

    query(`
      INSERT INTO distributor (id, slug, legal_name, rfc, erp_type, fx_usd_mxn)
      VALUES
        ('00000000-0000-4000-8000-00000000000a', 'tenant-a', 'Tenant A', 'AAA010101AAA', 'MICROSIP', 20.45),
        ('00000000-0000-4000-8000-00000000000b', 'tenant-b', 'Tenant B', 'BBB010101BBB', 'CONTPAQI', 20.45);
    `);

    asApp(
      "00000000-0000-4000-8000-00000000000a",
      `INSERT INTO lost_sale_events (
         distributor_id, rfq_id, quote_id, line_id, sku_code, reason,
         lost_amount_centavos, actor_id, scope, buyer_key, buyer_name
       ) VALUES (
         '00000000-0000-4000-8000-00000000000a',
         '00000000-0000-4000-8000-0000000000a1',
         '00000000-0000-4000-8000-0000000000a2',
         '00000000-0000-4000-8000-0000000000a3',
         '00120',
         'SIN_STOCK',
         154075,
         'viewer-a',
         'LINE',
         'CLI-A',
         'Comprador A'
       );`,
    );
    asApp(
      "00000000-0000-4000-8000-00000000000b",
      `INSERT INTO lost_sale_events (
         distributor_id, rfq_id, quote_id, sku_code, reason,
         lost_amount_centavos, actor_id, scope, buyer_key, buyer_name
       ) VALUES (
         '00000000-0000-4000-8000-00000000000b',
         '00000000-0000-4000-8000-0000000000b1',
         '00000000-0000-4000-8000-0000000000b2',
         'QO120',
         'PRECIO',
         99000,
         'viewer-b',
         'QUOTE',
         'CLI-B',
         'Comprador B'
       );`,
    );

    const visibleA = asApp(
      "00000000-0000-4000-8000-00000000000a",
      "SELECT sku_code || ':' || lost_amount_centavos FROM lost_sale_events;",
    );
    expect(visibleA).toBe("00120:154075");

    const visibleB = asApp(
      "00000000-0000-4000-8000-00000000000b",
      "SELECT sku_code || ':' || lost_amount_centavos FROM lost_sale_events;",
    );
    expect(visibleB).toBe("QO120:99000");

    expect(() =>
      asApp(
        "00000000-0000-4000-8000-00000000000a",
        `INSERT INTO lost_sale_events (
           distributor_id, rfq_id, quote_id, sku_code, reason,
           lost_amount_centavos, actor_id, scope, buyer_key, buyer_name
         ) VALUES (
           '00000000-0000-4000-8000-00000000000b',
           '00000000-0000-4000-8000-0000000000c1',
           '00000000-0000-4000-8000-0000000000c2',
           'HACK',
           'OTRO',
           1,
           'viewer-a',
           'QUOTE',
           'CLI-X',
           'Hack'
         );`,
      ),
    ).toThrow();

    expect(() =>
      asApp(
        "00000000-0000-4000-8000-00000000000a",
        "UPDATE lost_sale_events SET lost_amount_centavos = 1;",
      ),
    ).toThrow();

    const stillB = asApp("00000000-0000-4000-8000-00000000000b", "SELECT count(*) FROM lost_sale_events;");
    expect(stillB).toBe("1");

    asApp(
      "00000000-0000-4000-8000-000000000001",
      `INSERT INTO lost_sale_events (
         distributor_id, rfq_id, quote_id, sku_code, reason,
         lost_amount_centavos, actor_id, scope, buyer_key, buyer_name
       ) VALUES (
         '00000000-0000-4000-8000-000000000001',
         '00000000-0000-4000-8000-0000000000d1',
         '00000000-0000-4000-8000-0000000000d2',
         'SQD-QO120',
         'PRECIO',
         48462,
         'local-dev',
         'QUOTE',
         'CLI-0482',
         'Demo'
       );`,
    );
    const sandboxVisible = asApp(
      "00000000-0000-4000-8000-000000000001",
      "SELECT count(*) FROM lost_sale_events;",
    );
    expect(sandboxVisible).toBe("1");
  });
});
