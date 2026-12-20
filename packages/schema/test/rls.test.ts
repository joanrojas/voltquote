import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const migrationsDir = join(dirname(fileURLToPath(import.meta.url)), "..", "migrations");

function psqlAvailable(): boolean {
  try {
    execFileSync("pg_isready", ["-q"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function psql(db: string, sql: string, user = "postgres"): string {
  return execFileSync(
    "sudo",
    ["-u", user, "psql", "-d", db, "-v", "ON_ERROR_STOP=1", "-t", "-A", "-c", sql],
    { encoding: "utf8" },
  ).trim();
}

function applyMigrations(db: string) {
  const files = readdirSync(migrationsDir).filter((f) => f.endsWith(".sql")).sort();
  for (const file of files) {
    execFileSync("sudo", ["-u", "postgres", "psql", "-d", db, "-v", "ON_ERROR_STOP=1", "-f", join(migrationsDir, file)], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  }
}

describe.skipIf(!psqlAvailable())("Postgres RLS tenant isolation", () => {
  it("prevents Tenant A from reading or writing Tenant B catalog rows", () => {
    const db = "voltquote_rls_test";
    execFileSync("sudo", ["-u", "postgres", "psql", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-c", `DROP DATABASE IF EXISTS ${db};`]);
    execFileSync("sudo", ["-u", "postgres", "psql", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-c", `CREATE DATABASE ${db};`]);
    applyMigrations(db);

    psql(
      db,
      `
      INSERT INTO distributor (id, slug, legal_name, rfc, erp_type, fx_usd_mxn)
      VALUES
        ('00000000-0000-4000-8000-00000000000a', 'tenant-a', 'Tenant A', 'AAA010101AAA', 'MICROSIP', 20.45),
        ('00000000-0000-4000-8000-00000000000b', 'tenant-b', 'Tenant B', 'BBB010101BBB', 'CONTPAQI', 20.45);
      INSERT INTO sku (distributor_id, erp_sku_id, erp_code, mpn, raw_description, selling_uom, base_uom, pack_conversion_factor)
      VALUES
        ('00000000-0000-4000-8000-00000000000a', 'SKU-A', 'A', 'A', 'SKU A', 'PZA', 'PZA', 1),
        ('00000000-0000-4000-8000-00000000000b', 'SKU-B', 'B', 'B', 'SKU B', 'PZA', 'PZA', 1);
      `,
    );

    const asApp = (distributorId: string, sql: string) =>
      execFileSync(
        "sudo",
        [
          "-u",
          "postgres",
          "psql",
          "-d",
          db,
          "-v",
          "ON_ERROR_STOP=1",
          "-t",
          "-A",
          "-c",
          `SET ROLE voltquote_app; SET app.distributor_id = '${distributorId}'; ${sql}`,
        ],
        { encoding: "utf8" },
      )
        .trim()
        .split("\n")
        .filter((line) => line !== "SET")
        .join("\n");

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
});
