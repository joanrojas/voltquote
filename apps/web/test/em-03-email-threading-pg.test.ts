import { createHmac } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { SANDBOX_DISTRIBUTOR_ID } from "@voltquote/schema";
import { POST as emailPost } from "../../../app/api/webhooks/email/inbound/route";
import { recordInboundMessage } from "../../../src/lib/inbound/idempotency";
import { getStore, hydrateStore, resetPostgresPool, resetStore } from "../../../src/lib/store";
import { TENANT_B_ID } from "../../../src/lib/types";
import { resetAll } from "./helpers";

const POSTMARK_SECRET = "postmark-em03-pg-secret";
const SANDBOX_RECIPIENT = "cotizaciones+electrica-del-norte-demo@inbound.voltquote.mx";
const migrationsDir = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "packages", "schema", "migrations");
const TEST_DB = "voltquote_em03_pg_test";
const TEST_USER = "voltquote_em03";
const TEST_PASSWORD = "voltquote_em03";

function postmarkSignature(body: string): string {
  return createHmac("sha256", POSTMARK_SECRET).update(body).digest("hex");
}

function postmarkPayload(overrides: Record<string, unknown> = {}) {
  return {
    From: "compras@cliente.mx",
    FromFull: { Email: "compras@cliente.mx" },
    To: SANDBOX_RECIPIENT,
    OriginalRecipient: SANDBOX_RECIPIENT,
    Subject: "RFQ obra Torre Norte",
    MessageID: "<rfq-em03-1@cliente.mx>",
    TextBody: "3 pastillas QO de 20\n100 metros del cable 12 negro THW Condumex rollo 100m",
    HtmlBody: "",
    Headers: [
      { Name: "Message-ID", Value: "<rfq-em03-1@cliente.mx>" },
      { Name: "In-Reply-To", Value: "" },
    ],
    Attachments: [],
    ...overrides,
  };
}

async function postPostmark(payload: Record<string, unknown>) {
  const body = JSON.stringify(payload);
  return emailPost(
    new Request("http://voltquote.local/api/webhooks/email/inbound", {
      method: "POST",
      headers: { "content-type": "application/json", "x-postmark-signature": postmarkSignature(body) },
      body,
    }),
  );
}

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
    throw new Error("CI requires DATABASE_URL so Postgres EM-03 inbound_events tests run against the service container");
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

describe.skipIf(!canRunPostgresTests())("EM-03 Postgres inbound_events Message-ID dedup", () => {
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
    resetAll();
    delete process.env.VOLTQUOTE_STORE;
    process.env.POSTMARK_WEBHOOK_SECRET = POSTMARK_SECRET;
    resetStore(SANDBOX_DISTRIBUTOR_ID);
    resetStore(TENANT_B_ID);
  });

  it("persists inbound_events under RLS and treats a provider retry as one row", async () => {
    const first = await postPostmark(
      postmarkPayload({
        MessageID: "<pg-em03-1@cliente.mx>",
        Headers: [{ Name: "Message-ID", Value: "<pg-em03-1@cliente.mx>" }],
      }),
    );
    expect(first.status).toBe(200);
    const firstJson = (await first.json()) as { rfq_id: string };
    const second = await postPostmark(
      postmarkPayload({
        MessageID: "<pg-em03-1@cliente.mx>",
        Headers: [{ Name: "Message-ID", Value: "<pg-em03-1@cliente.mx>" }],
      }),
    );
    expect(((await second.json()) as { duplicate: boolean }).duplicate).toBe(true);

    expect(query(`SELECT count(*) FROM inbound_events WHERE distributor_id = '${SANDBOX_DISTRIBUTOR_ID}'`)).toBe("1");
    expect(query(`SELECT rfq_id FROM inbound_events WHERE provider_message_id = '<pg-em03-1@cliente.mx>'`)).toBe(firstJson.rfq_id);
    expect(query(`SELECT payload_jsonb->>'message_id' FROM inbound_events WHERE provider_message_id = '<pg-em03-1@cliente.mx>'`)).toBe(
      "<pg-em03-1@cliente.mx>",
    );

    expect(
      execFileSync(
        "psql",
        [
          process.env.DATABASE_URL!,
          "-v",
          "ON_ERROR_STOP=1",
          "-t",
          "-A",
          "-c",
          `SET ROLE voltquote_app; SELECT set_config('app.distributor_id', '${TENANT_B_ID}', false); SELECT count(*) FROM inbound_events;`,
        ],
        { encoding: "utf8" },
      )
        .trim()
        .split("\n")
        .at(-1),
    ).toBe("0");
  });

  it("rolls back inbound_events and workspace_snapshot together on STALE_STORE_REVISION", async () => {
    await hydrateStore(SANDBOX_DISTRIBUTOR_ID);
    await recordInboundMessage({
      channel: "EMAIL",
      distributor_id: SANDBOX_DISTRIBUTOR_ID,
      provider_message_id: "<pg-em03-rollback@cliente.mx>",
      message_id: "<pg-em03-rollback@cliente.mx>",
      rfq_id: "44444444-4444-4444-8444-444444444444",
      in_reply_to: null,
      thread_rfq_id: null,
      created_at: Date.now(),
    });
    expect(query(`SELECT count(*) FROM inbound_events WHERE provider_message_id = '<pg-em03-rollback@cliente.mx>'`)).toBe("1");
    const memoryKeysBefore = [...getStore(SANDBOX_DISTRIBUTOR_ID).idempotency.keys()].sort();
    const memoryRevisionBefore = getStore(SANDBOX_DISTRIBUTOR_ID).revision;

    query(`
      UPDATE workspace_snapshot
         SET payload = jsonb_set(payload, '{revision}', to_jsonb(((payload->>'revision')::int + 1)))
       WHERE distributor_id = '${SANDBOX_DISTRIBUTOR_ID}' AND snapshot_key = 'default';
    `);

    await expect(
      recordInboundMessage({
        channel: "EMAIL",
        distributor_id: SANDBOX_DISTRIBUTOR_ID,
        provider_message_id: "<pg-em03-stale@cliente.mx>",
        message_id: "<pg-em03-stale@cliente.mx>",
        rfq_id: "55555555-5555-4555-8555-555555555555",
        in_reply_to: null,
        thread_rfq_id: null,
        created_at: Date.now(),
      }),
    ).rejects.toMatchObject({
      status: 409,
      code: "STALE_STORE_REVISION",
    });

    expect(query(`SELECT count(*) FROM inbound_events WHERE provider_message_id = '<pg-em03-stale@cliente.mx>'`)).toBe("0");
    expect(query(`SELECT count(*) FROM inbound_events WHERE provider_message_id = '<pg-em03-rollback@cliente.mx>'`)).toBe("1");
    expect([...getStore(SANDBOX_DISTRIBUTOR_ID).idempotency.keys()].sort()).toEqual(memoryKeysBefore);
    expect(getStore(SANDBOX_DISTRIBUTOR_ID).revision).toBe(memoryRevisionBefore);
    expect(
      [...getStore(SANDBOX_DISTRIBUTOR_ID).idempotency.values()].some(
        (entry) => (entry.body as { provider_message_id?: string }).provider_message_id === "<pg-em03-stale@cliente.mx>",
      ),
    ).toBe(false);

    await hydrateStore(SANDBOX_DISTRIBUTOR_ID);
    await recordInboundMessage({
      channel: "EMAIL",
      distributor_id: SANDBOX_DISTRIBUTOR_ID,
      provider_message_id: "<pg-em03-stale@cliente.mx>",
      message_id: "<pg-em03-stale@cliente.mx>",
      rfq_id: "55555555-5555-4555-8555-555555555555",
      in_reply_to: null,
      thread_rfq_id: null,
      created_at: Date.now(),
    });
    expect(query(`SELECT count(*) FROM inbound_events WHERE provider_message_id = '<pg-em03-stale@cliente.mx>'`)).toBe("1");
    expect(
      Number(
        query(
          `SELECT payload->>'revision' FROM workspace_snapshot WHERE distributor_id = '${SANDBOX_DISTRIBUTOR_ID}' AND snapshot_key = 'default'`,
        ),
      ),
    ).toBeGreaterThan(memoryRevisionBefore);
  });

  it("persists INBOUND_EMAIL_REVISION_LINKED audit events across hydrateStore", async () => {
    const first = await postPostmark(
      postmarkPayload({
        MessageID: "<pg-em03-audit-1@cliente.mx>",
        Headers: [{ Name: "Message-ID", Value: "<pg-em03-audit-1@cliente.mx>" }],
      }),
    );
    const firstJson = (await first.json()) as { rfq_id: string };
    const reply = await postPostmark(
      postmarkPayload({
        MessageID: "<pg-em03-audit-2@cliente.mx>",
        Subject: "Re: RFQ obra Torre Norte",
        TextBody: "4 pastillas QO de 20",
        Headers: [
          { Name: "Message-ID", Value: "<pg-em03-audit-2@cliente.mx>" },
          { Name: "In-Reply-To", Value: "<pg-em03-audit-1@cliente.mx>" },
        ],
      }),
    );
    const replyJson = (await reply.json()) as { rfq_id: string; thread_rfq_id: string | null };
    expect(replyJson.thread_rfq_id).toBe(firstJson.rfq_id);

    resetStore(SANDBOX_DISTRIBUTOR_ID);
    await hydrateStore(SANDBOX_DISTRIBUTOR_ID);
    const audit = getStore(SANDBOX_DISTRIBUTOR_ID).audit.find(
      (event) => event.action === "INBOUND_EMAIL_REVISION_LINKED" && event.entity_id === replyJson.rfq_id,
    );
    expect(audit?.payload.thread_rfq_id).toBe(firstJson.rfq_id);
  });
});
