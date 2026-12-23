import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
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

function migrationFiles(): string[] {
  return readdirSync(migrationsDir).filter((f) => f.endsWith(".sql")).sort();
}

function applyMigrationFile(file: string): void {
  const path = join(migrationsDir, file);
  const url = databaseUrl();
  if (url) {
    psqlUrl(urlWithDatabase(url, TEST_DB), ["-f", path]);
    return;
  }
  execFileSync("sudo", ["-u", "postgres", "psql", "-d", TEST_DB, "-v", "ON_ERROR_STOP=1", "-f", path], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function applyMigrations(options?: { through?: string }): void {
  for (const file of migrationFiles()) {
    applyMigrationFile(file);
    if (options?.through && file === options.through) {
      return;
    }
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

function stripPsqlNoise(output: string): string {
  return output
    .split("\n")
    .filter((line) => line !== "SET" && line !== "BEGIN" && line !== "COMMIT" && line !== "ROLLBACK")
    .join("\n");
}

function asAppLocal(distributorId: string | null, sql: string): string {
  const tenantSql =
    distributorId === null
      ? ""
      : `SET LOCAL app.distributor_id = '${distributorId}';`;
  return stripPsqlNoise(
    query(`
      BEGIN;
      SET LOCAL ROLE voltquote_app;
      ${tenantSql}
      ${sql}
      COMMIT;
    `),
  );
}

function resetTestDatabase(): void {
  adminSql(`DROP DATABASE IF EXISTS ${TEST_DB};`);
  adminSql(`CREATE DATABASE ${TEST_DB};`);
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

  it("applies 008_inbound_channel_events cleanly and rolls it back in a transaction", () => {
    resetTestDatabase();
    applyMigrations({ through: "007_lost_sale_events.sql" });

    expect(query("SELECT to_regclass('public.channel_routes') IS NULL;")).toBe("t");
    expect(query("SELECT to_regclass('public.inbound_events') IS NULL;")).toBe("t");

    const migrationSql = readFileSync(join(migrationsDir, "008_inbound_channel_events.sql"), "utf8");
    query(`
      BEGIN;
      ${migrationSql}
      SELECT to_regclass('public.channel_routes') IS NOT NULL
         AND to_regclass('public.inbound_events') IS NOT NULL;
      ROLLBACK;
    `);

    expect(query("SELECT to_regclass('public.channel_routes') IS NULL;")).toBe("t");
    expect(query("SELECT to_regclass('public.inbound_events') IS NULL;")).toBe("t");

    applyMigrationFile("008_inbound_channel_events.sql");
    expect(query("SELECT to_regclass('public.channel_routes') IS NOT NULL;")).toBe("t");
    expect(query("SELECT to_regclass('public.inbound_events') IS NOT NULL;")).toBe("t");
    expect(
      query(`
        SELECT relrowsecurity AND relforcerowsecurity
        FROM pg_class
        WHERE relname IN ('channel_routes', 'inbound_events')
        ORDER BY relname;
      `),
    ).toBe("t\nt");
  });

  it("renames inbound_events.external_message_id to provider_message_id and rolls 009 back", () => {
    resetTestDatabase();
    applyMigrations({ through: "008_inbound_channel_events.sql" });

    expect(
      query(`
        SELECT column_name
        FROM information_schema.columns
        WHERE table_name = 'inbound_events' AND column_name = 'external_message_id';
      `),
    ).toBe("external_message_id");

    const migrationSql = readFileSync(join(migrationsDir, "009_inbound_provider_message_id.sql"), "utf8");
    query(`
      BEGIN;
      ${migrationSql}
      SELECT column_name
      FROM information_schema.columns
      WHERE table_name = 'inbound_events' AND column_name = 'provider_message_id';
      ROLLBACK;
    `);

    expect(
      query(`
        SELECT column_name
        FROM information_schema.columns
        WHERE table_name = 'inbound_events' AND column_name = 'external_message_id';
      `),
    ).toBe("external_message_id");

    applyMigrationFile("009_inbound_provider_message_id.sql");
    expect(
      query(`
        SELECT column_name
        FROM information_schema.columns
        WHERE table_name = 'inbound_events' AND column_name = 'provider_message_id';
      `),
    ).toBe("provider_message_id");
    expect(
      query(`
        SELECT indexname
        FROM pg_indexes
        WHERE tablename = 'inbound_events' AND indexname = 'inbound_events_provider_message_uidx';
      `),
    ).toBe("inbound_events_provider_message_uidx");
  });

  it("isolates channel_routes and inbound_events by distributor_id under voltquote_app", () => {
    resetTestDatabase();
    applyMigrations();

    const tenantA = "00000000-0000-4000-8000-00000000000a";
    const tenantB = "00000000-0000-4000-8000-00000000000b";

    asAppLocal(
      tenantA,
      `INSERT INTO channel_routes (distributor_id, channel, address_or_phone_id)
       VALUES ('${tenantA}', 'email', 'cotizaciones+norte@inbound.voltquote.mx');
       INSERT INTO inbound_events (distributor_id, channel, provider_message_id, sender_handle, subject, payload_jsonb)
       VALUES ('${tenantA}', 'email', '<msg-a@obra.mx>', 'compras@obra.mx', 'RFQ A', '{"ok":true}'::jsonb);`,
    );
    asAppLocal(
      tenantB,
      `INSERT INTO channel_routes (distributor_id, channel, address_or_phone_id)
       VALUES ('${tenantB}', 'whatsapp', '109876543210');
       INSERT INTO inbound_events (distributor_id, channel, provider_message_id, sender_handle, payload_jsonb)
       VALUES ('${tenantB}', 'whatsapp', 'wamid.tenant-b-1', '5218111111111', '{"ok":true}'::jsonb);`,
    );

    expect(asAppLocal(tenantA, "SELECT address_or_phone_id FROM channel_routes;")).toBe(
      "cotizaciones+norte@inbound.voltquote.mx",
    );
    expect(asAppLocal(tenantB, "SELECT address_or_phone_id FROM channel_routes;")).toBe("109876543210");
    expect(asAppLocal(tenantA, "SELECT provider_message_id FROM inbound_events;")).toBe("<msg-a@obra.mx>");
    expect(asAppLocal(tenantB, "SELECT provider_message_id FROM inbound_events;")).toBe("wamid.tenant-b-1");

    expect(asAppLocal(tenantA, "SELECT count(*) FROM channel_routes WHERE distributor_id = '" + tenantB + "';")).toBe(
      "0",
    );
    expect(asAppLocal(tenantA, "SELECT count(*) FROM inbound_events WHERE distributor_id = '" + tenantB + "';")).toBe(
      "0",
    );

    expect(() =>
      asAppLocal(
        tenantA,
        `INSERT INTO channel_routes (distributor_id, channel, address_or_phone_id)
         VALUES ('${tenantB}', 'email', 'hack@inbound.voltquote.mx');`,
      ),
    ).toThrow();
    expect(() =>
      asAppLocal(
        tenantA,
        `INSERT INTO inbound_events (distributor_id, channel, provider_message_id, payload_jsonb)
         VALUES ('${tenantB}', 'email', '<hack@obra.mx>', '{}'::jsonb);`,
      ),
    ).toThrow();
    asAppLocal(
      tenantA,
      `UPDATE channel_routes SET active = FALSE WHERE distributor_id = '${tenantB}';
       UPDATE inbound_events SET status = 'FAILED' WHERE distributor_id = '${tenantB}';`,
    );

    expect(asAppLocal(tenantB, "SELECT count(*) FROM channel_routes;")).toBe("1");
    expect(asAppLocal(tenantB, "SELECT active FROM channel_routes;")).toBe("t");
    expect(asAppLocal(tenantB, "SELECT count(*) FROM inbound_events;")).toBe("1");
    expect(asAppLocal(tenantB, "SELECT status FROM inbound_events;")).toBe("RECEIVED");
  });

  it("fails closed when app.distributor_id is unset for channel_routes and inbound_events", () => {
    resetTestDatabase();
    applyMigrations();

    const tenantA = "00000000-0000-4000-8000-00000000000a";
    asAppLocal(
      tenantA,
      `INSERT INTO channel_routes (distributor_id, channel, address_or_phone_id)
       VALUES ('${tenantA}', 'email', 'cotizaciones@inbound.voltquote.mx');
       INSERT INTO inbound_events (distributor_id, channel, provider_message_id, payload_jsonb)
       VALUES ('${tenantA}', 'email', '<unset-check@obra.mx>', '{}'::jsonb);`,
    );

    expect(asAppLocal(null, "SELECT count(*) FROM channel_routes;")).toBe("0");
    expect(asAppLocal(null, "SELECT count(*) FROM inbound_events;")).toBe("0");

    expect(() =>
      asAppLocal(
        null,
        `INSERT INTO channel_routes (distributor_id, channel, address_or_phone_id)
         VALUES ('${tenantA}', 'whatsapp', '100000000000');`,
      ),
    ).toThrow();
    expect(() =>
      asAppLocal(
        null,
        `INSERT INTO inbound_events (distributor_id, channel, provider_message_id, payload_jsonb)
         VALUES ('${tenantA}', 'email', '<denied@obra.mx>', '{}'::jsonb);`,
      ),
    ).toThrow();

    expect(asAppLocal(tenantA, "SELECT count(*) FROM channel_routes;")).toBe("1");
    expect(asAppLocal(tenantA, "SELECT count(*) FROM inbound_events;")).toBe("1");
  });

  it("rejects duplicate inbound_events retries for the same distributor, channel, and provider_message_id", () => {
    resetTestDatabase();
    applyMigrations();

    const tenantA = "00000000-0000-4000-8000-00000000000a";
    const tenantB = "00000000-0000-4000-8000-00000000000b";
    const messageId = "<retry-1@obra.mx>";

    asAppLocal(
      tenantA,
      `INSERT INTO inbound_events (distributor_id, channel, provider_message_id, payload_jsonb)
       VALUES ('${tenantA}', 'email', '${messageId}', '{"attempt":1}'::jsonb);`,
    );

    expect(() =>
      asAppLocal(
        tenantA,
        `INSERT INTO inbound_events (distributor_id, channel, provider_message_id, payload_jsonb)
         VALUES ('${tenantA}', 'email', '${messageId}', '{"attempt":2}'::jsonb);`,
      ),
    ).toThrow();

    expect(asAppLocal(tenantA, "SELECT count(*) FROM inbound_events;")).toBe("1");
    expect(asAppLocal(tenantA, "SELECT payload_jsonb->>'attempt' FROM inbound_events;")).toBe("1");

    asAppLocal(
      tenantA,
      `INSERT INTO inbound_events (distributor_id, channel, provider_message_id, payload_jsonb)
       VALUES ('${tenantA}', 'whatsapp', '${messageId}', '{"attempt":1}'::jsonb);`,
    );
    asAppLocal(
      tenantB,
      `INSERT INTO inbound_events (distributor_id, channel, provider_message_id, payload_jsonb)
       VALUES ('${tenantB}', 'email', '${messageId}', '{"attempt":1}'::jsonb);`,
    );
    expect(asAppLocal(tenantA, "SELECT count(*) FROM inbound_events;")).toBe("2");
    expect(asAppLocal(tenantB, "SELECT count(*) FROM inbound_events;")).toBe("1");

    query(`
      DO $$
      BEGIN
        INSERT INTO inbound_events (distributor_id, channel, provider_message_id, payload_jsonb)
        VALUES ('${tenantA}', 'email', '<rollback@obra.mx>', '{"attempt":1}'::jsonb);
        BEGIN
          INSERT INTO inbound_events (distributor_id, channel, provider_message_id, payload_jsonb)
          VALUES ('${tenantA}', 'email', '<rollback@obra.mx>', '{"attempt":2}'::jsonb);
          RAISE EXCEPTION 'duplicate inbound retry should have failed';
        EXCEPTION
          WHEN unique_violation THEN
            NULL;
        END;
      END $$;
    `);
    expect(
      query(`SELECT count(*) FROM inbound_events WHERE provider_message_id = '<rollback@obra.mx>';`),
    ).toBe("1");
    expect(
      query(`SELECT payload_jsonb->>'attempt' FROM inbound_events WHERE provider_message_id = '<rollback@obra.mx>';`),
    ).toBe("1");
  });

  it("rejects cross-tenant channel_routes collisions from case or whitespace variants", () => {
    resetTestDatabase();
    applyMigrations();

    const tenantA = "00000000-0000-4000-8000-00000000000a";
    const tenantB = "00000000-0000-4000-8000-00000000000b";
    const email = "cotizaciones+norte@inbound.voltquote.mx";
    const phoneId = "109876543210";

    asAppLocal(
      tenantA,
      `INSERT INTO channel_routes (distributor_id, channel, address_or_phone_id)
       VALUES
         ('${tenantA}', 'email', '${email}'),
         ('${tenantA}', 'whatsapp', '${phoneId}');`,
    );

    for (const address of [email, "Cotizaciones+Norte@inbound.voltquote.mx", ` ${email} `, ` ${email}`]) {
      expect(() =>
        asAppLocal(
          tenantB,
          `INSERT INTO channel_routes (distributor_id, channel, address_or_phone_id)
           VALUES ('${tenantB}', 'email', '${address}');`,
        ),
      ).toThrow();
    }

    for (const address of [phoneId, ` ${phoneId} `, `${phoneId} `]) {
      expect(() =>
        asAppLocal(
          tenantB,
          `INSERT INTO channel_routes (distributor_id, channel, address_or_phone_id)
           VALUES ('${tenantB}', 'whatsapp', '${address}');`,
        ),
      ).toThrow();
    }

    expect(() =>
      asAppLocal(
        tenantA,
        `INSERT INTO inbound_events (distributor_id, channel, provider_message_id, payload_jsonb)
         VALUES ('${tenantA}', 'email', ' <retry-ws@obra.mx> ', '{}'::jsonb);`,
      ),
    ).toThrow();

    asAppLocal(
      tenantA,
      `INSERT INTO inbound_events (distributor_id, channel, provider_message_id, payload_jsonb)
       VALUES ('${tenantA}', 'whatsapp', 'wamid.CASE', '{}'::jsonb);`,
    );
    asAppLocal(
      tenantA,
      `INSERT INTO inbound_events (distributor_id, channel, provider_message_id, payload_jsonb)
       VALUES ('${tenantA}', 'whatsapp', 'wamid.case', '{}'::jsonb);`,
    );

    expect(asAppLocal(tenantA, "SELECT count(*) FROM channel_routes;")).toBe("2");
    expect(asAppLocal(tenantB, "SELECT count(*) FROM channel_routes;")).toBe("0");
    expect(asAppLocal(tenantA, "SELECT count(*) FROM inbound_events;")).toBe("2");
  });

  it("denies inbound_events deletes and tenant reassignment under voltquote_app", () => {
    resetTestDatabase();
    applyMigrations();

    const tenantA = "00000000-0000-4000-8000-00000000000a";
    const tenantB = "00000000-0000-4000-8000-00000000000b";

    asAppLocal(
      tenantA,
      `INSERT INTO channel_routes (distributor_id, channel, address_or_phone_id)
       VALUES ('${tenantA}', 'email', 'cotizaciones@inbound.voltquote.mx');
       INSERT INTO inbound_events (distributor_id, channel, provider_message_id, payload_jsonb)
       VALUES ('${tenantA}', 'email', '<keep@obra.mx>', '{}'::jsonb);`,
    );

    expect(() => asAppLocal(tenantA, "DELETE FROM inbound_events;")).toThrow();
    expect(() =>
      asAppLocal(
        tenantA,
        `UPDATE channel_routes SET distributor_id = '${tenantB}';`,
      ),
    ).toThrow();
    expect(() =>
      asAppLocal(
        tenantA,
        `UPDATE inbound_events SET distributor_id = '${tenantB}';`,
      ),
    ).toThrow();

    expect(asAppLocal(tenantA, "SELECT count(*) FROM channel_routes;")).toBe("1");
    expect(asAppLocal(tenantA, "SELECT count(*) FROM inbound_events;")).toBe("1");
    expect(asAppLocal(tenantB, "SELECT count(*) FROM channel_routes;")).toBe("0");
    expect(asAppLocal(tenantB, "SELECT count(*) FROM inbound_events;")).toBe("0");
  });

  it("tightens brand_equivalent, channel_routes, and audit_event writes", () => {
    resetTestDatabase();
    applyMigrations();

    const tenantA = "00000000-0000-4000-8000-00000000000a";
    const tenantB = "00000000-0000-4000-8000-00000000000b";

    query(`
      INSERT INTO distributor (id, slug, legal_name, rfc, erp_type, fx_usd_mxn)
      VALUES
        ('${tenantA}', 'tenant-a', 'Tenant A', 'AAA010101AAA', 'MICROSIP', 20.45),
        ('${tenantB}', 'tenant-b', 'Tenant B', 'BBB010101BBB', 'CONTPAQI', 20.45);
      INSERT INTO brand_equivalent (
        distributor_id, source_brand, source_mpn, target_brand, target_mpn, equivalence_type
      ) VALUES
        (NULL, 'SQUARE D', 'QO120', 'SIEMENS', 'Q120', 'FUNCTIONAL_CHECK_MOUNT');
    `);

    expect(asAppLocal(tenantA, "SELECT source_mpn FROM brand_equivalent WHERE distributor_id IS NULL;")).toBe(
      "QO120",
    );
    expect(() =>
      asAppLocal(
        tenantA,
        `INSERT INTO brand_equivalent (
           distributor_id, source_brand, source_mpn, target_brand, target_mpn, equivalence_type
         ) VALUES (NULL, 'SQUARE D', 'QO120', 'EATON', 'BR120', 'FUNCTIONAL_CHECK_MOUNT');`,
      ),
    ).toThrow();
    asAppLocal(
      tenantA,
      `INSERT INTO brand_equivalent (
         distributor_id, source_brand, source_mpn, target_brand, target_mpn, equivalence_type
       ) VALUES ('${tenantA}', 'SQUARE D', 'QO120', 'ABB', 'S201', 'FUNCTIONAL_CHECK_MOUNT');`,
    );
    asAppLocal(tenantA, "UPDATE brand_equivalent SET is_verified = TRUE WHERE distributor_id IS NULL;");
    expect(query("SELECT is_verified FROM brand_equivalent WHERE distributor_id IS NULL;")).toBe("f");
    expect(asAppLocal(tenantB, "SELECT count(*) FROM brand_equivalent WHERE distributor_id IS NOT NULL;")).toBe("0");

    asAppLocal(
      tenantA,
      `INSERT INTO channel_routes (distributor_id, channel, address_or_phone_id)
       VALUES ('${tenantA}', 'email', 'cotizaciones@inbound.voltquote.mx');`,
    );
    expect(() =>
      asAppLocal(
        tenantA,
        `INSERT INTO channel_routes (distributor_id, channel, address_or_phone_id)
         VALUES ('${tenantB}', 'email', 'hack@inbound.voltquote.mx');`,
      ),
    ).toThrow();
    expect(asAppLocal(null, "SELECT count(*) FROM channel_routes;")).toBe("0");

    asAppLocal(
      tenantA,
      `INSERT INTO audit_event (distributor_id, entity_type, entity_id, action, payload, actor_id)
       VALUES ('${tenantA}', 'quote', '00000000-0000-4000-8000-0000000000a1', 'EXPORT_PDF', '{"folio":"COT-2026-0001"}'::jsonb, 'viewer-a');`,
    );
    expect(asAppLocal(tenantA, "SELECT actor_id FROM audit_event;")).toBe("viewer-a");
    expect(asAppLocal(tenantB, "SELECT count(*) FROM audit_event;")).toBe("0");
    expect(() =>
      asAppLocal(
        tenantA,
        `INSERT INTO audit_event (distributor_id, entity_type, entity_id, action, payload, actor_id)
         VALUES ('${tenantB}', 'quote', '00000000-0000-4000-8000-0000000000b1', 'EXPORT_PDF', '{}'::jsonb, 'viewer-a');`,
      ),
    ).toThrow();
    expect(() => asAppLocal(tenantA, "UPDATE audit_event SET action = 'HACK';")).toThrow();
    expect(() => asAppLocal(tenantA, "DELETE FROM audit_event;")).toThrow();
    expect(asAppLocal(tenantA, "SELECT count(*) FROM audit_event;")).toBe("1");
  });

  it("applies 013_workspace_rows cleanly and rolls it back in a transaction", () => {
    resetTestDatabase();
    applyMigrations({ through: "012_catalog_import.sql" });

    expect(query("SELECT to_regclass('public.workspace_quote') IS NULL;")).toBe("t");

    const migrationSql = readFileSync(join(migrationsDir, "013_workspace_rows.sql"), "utf8");
    query(`
      BEGIN;
      ${migrationSql}
      SELECT to_regclass('public.workspace_quote') IS NOT NULL
         AND to_regclass('public.workspace_quote_line') IS NOT NULL
         AND to_regclass('public.workspace_customer') IS NOT NULL
         AND to_regclass('public.workspace_audit_event') IS NOT NULL
         AND to_regclass('public.workspace_state') IS NOT NULL
         AND to_regclass('public.workspace_lost_sale') IS NOT NULL;
      ROLLBACK;
    `);

    expect(query("SELECT to_regclass('public.workspace_quote') IS NULL;")).toBe("t");
    applyMigrationFile("013_workspace_rows.sql");
    expect(query("SELECT to_regclass('public.workspace_quote') IS NOT NULL;")).toBe("t");
    expect(
      query(`
        SELECT relrowsecurity AND relforcerowsecurity
        FROM pg_class
        WHERE relname IN (
          'workspace_customer',
          'workspace_quote',
          'workspace_quote_line',
          'workspace_audit_event',
          'workspace_state',
          'workspace_lost_sale'
        )
        ORDER BY relname;
      `),
    ).toBe("t\nt\nt\nt\nt\nt");
    expect(
      query(`
        SELECT count(*)
        FROM information_schema.table_constraints
        WHERE constraint_type = 'FOREIGN KEY'
          AND table_name IN (
            'workspace_customer',
            'workspace_quote',
            'workspace_quote_line',
            'workspace_audit_event',
            'workspace_state',
            'workspace_lost_sale'
          )
          AND constraint_name IN (
            SELECT constraint_name
            FROM information_schema.constraint_column_usage
            WHERE table_name = 'distributor'
          );
      `),
    ).toBe("0");
  });

  it("isolates workspace quote, line, customer, and audit rows by distributor_id", () => {
    resetTestDatabase();
    applyMigrations();

    const tenantA = "00000000-0000-4000-8000-00000000000a";
    const tenantB = "00000000-0000-4000-8000-00000000000b";
    const customerA = "cust-CLI-A";
    const customerB = "cust-CLI-B";
    const rfqA = "00000000-0000-4000-8000-0000000000a2";
    const rfqB = "00000000-0000-4000-8000-0000000000b2";
    const quoteA = "00000000-0000-4000-8000-0000000000a3";
    const quoteB = "00000000-0000-4000-8000-0000000000b3";
    const lineA = "00000000-0000-4000-8000-0000000000a4";
    const lineB = "00000000-0000-4000-8000-0000000000b4";
    const rfqLineA = "00000000-0000-4000-8000-0000000000a5";
    const rfqLineB = "00000000-0000-4000-8000-0000000000b5";
    const auditA = "00000000-0000-4000-8000-0000000000a6";
    const auditB = "00000000-0000-4000-8000-0000000000b6";

    const insertTenant = (tenant: string, customer: string, rfq: string, quote: string, line: string, rfqLine: string, audit: string, folio: string) => {
      asAppLocal(
        tenant,
        `INSERT INTO workspace_customer (
           distributor_id, id, erp_customer_id, commercial_name, commercial_terms, default_discount_pct,
           segment, price_list_code, credit_status, payment_terms_days, created_at, source, payload
         ) VALUES (
           '${tenant}', '${customer}', 'CLI-${folio}', 'Cliente ${folio}', 'CONTADO', 0,
           'MOSTRADOR', 'LISTA', 'ACTIVE', 0, NOW(), 'MANUAL', '{}'::jsonb
         );
         INSERT INTO workspace_quote (
           distributor_id, rfq_id, quote_id, customer_id, channel, rfq_status, received_at, folio,
           version, currency, fx_rate_applied, subtotal, iva_amount, grand_total, overall_margin_pct,
           valid_until, quote_status, line_count, payload
         ) VALUES (
           '${tenant}', '${rfq}', '${quote}', '${customer}', 'WEB', 'IN_REVIEW', NOW(), '${folio}',
           1, 'MXN', 20.45, 100.00, 16.00, 116.00, 20, DATE '2026-12-31', 'DRAFT', 1, '{}'::jsonb
         );
         INSERT INTO workspace_quote_line (
           distributor_id, id, rfq_id, quote_id, rfq_line_id, line_number, match_type, traffic_light,
           quoted_qty, quoted_uom, unit_list_price, discount_pct, unit_net_price, unit_cost, line_total,
           line_margin_pct, status_override, raw_text, requested_qty, requested_uom, payload
         ) VALUES (
           '${tenant}', '${line}', '${rfq}', '${quote}', '${rfqLine}', 1, 'EXACT', 'GREEN',
           1, 'PZA', 100, 0, 100, 80, 100, 20, 'ACTIVE', 'linea', 1, 'PZA', '{}'::jsonb
         );
         INSERT INTO workspace_audit_event (
           distributor_id, id, entity_type, entity_id, action, payload, created_at, event
         ) VALUES (
           '${tenant}', '${audit}', 'quote', '${quote}', 'CREATE', '{}'::jsonb, NOW(), '{}'::jsonb
         );
         INSERT INTO workspace_state (
           distributor_id, folio_seq, seeded, customers_seeded, revision, golden_index, idempotency, payload
         ) VALUES (
           '${tenant}', 2, TRUE, TRUE, 3, '[]'::jsonb, '[]'::jsonb, '{}'::jsonb
         );
         INSERT INTO workspace_lost_sale (
           distributor_id, id, rfq_id, quote_id, sku_code, reason, lost_amount_centavos,
           actor_id, recorded_at, scope, buyer_key, buyer_name, payload
         ) VALUES (
           '${tenant}', '${audit}', '${rfq}', '${quote}', 'QO120', 'PRECIO', 1000,
           'viewer', NOW(), 'QUOTE', 'CLI', 'Cliente', '{}'::jsonb
         );`,
      );
    };

    insertTenant(tenantA, customerA, rfqA, quoteA, lineA, rfqLineA, auditA, "COT-A");
    insertTenant(tenantB, customerB, rfqB, quoteB, lineB, rfqLineB, auditB, "COT-B");

    expect(asAppLocal(tenantA, "SELECT folio FROM workspace_quote;")).toBe("COT-A");
    expect(asAppLocal(tenantB, "SELECT folio FROM workspace_quote;")).toBe("COT-B");
    expect(asAppLocal(tenantA, "SELECT count(*) FROM workspace_quote_line;")).toBe("1");
    expect(asAppLocal(tenantA, "SELECT commercial_name FROM workspace_customer;")).toBe("Cliente COT-A");
    expect(asAppLocal(tenantB, "SELECT count(*) FROM workspace_audit_event;")).toBe("1");
    expect(asAppLocal(tenantA, "SELECT folio_seq FROM workspace_state;")).toBe("2");
    expect(asAppLocal(tenantB, "SELECT count(*) FROM workspace_lost_sale;")).toBe("1");
    expect(asAppLocal(null, "SELECT count(*) FROM workspace_quote;")).toBe("0");
    expect(asAppLocal(null, "SELECT count(*) FROM workspace_state;")).toBe("0");

    expect(() =>
      asAppLocal(
        tenantA,
        `INSERT INTO workspace_customer (
           distributor_id, id, erp_customer_id, commercial_name, commercial_terms, default_discount_pct,
           segment, price_list_code, credit_status, payment_terms_days, created_at, source, payload
         ) VALUES (
           '${tenantB}', 'cust-HACK', 'HACK', 'Hack', 'CONTADO', 0,
           'MOSTRADOR', 'LISTA', 'ACTIVE', 0, NOW(), 'MANUAL', '{}'::jsonb
         );`,
      ),
    ).toThrow();

    asAppLocal(tenantA, `UPDATE workspace_quote SET title = 'Hack' WHERE distributor_id = '${tenantB}';`);
    expect(asAppLocal(tenantB, "SELECT title IS NULL FROM workspace_quote;")).toBe("t");
    expect(() => asAppLocal(tenantA, "UPDATE workspace_audit_event SET action = 'HACK';")).toThrow();
    expect(() => asAppLocal(tenantA, "DELETE FROM workspace_audit_event;")).toThrow();
    expect(asAppLocal(tenantB, "SELECT count(*) FROM workspace_quote;")).toBe("1");
  });
});


