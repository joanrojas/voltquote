import { createHmac } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { SANDBOX_DISTRIBUTOR_ID } from "@voltquote/schema";
import { POST as emailPost } from "../../app/api/webhooks/email/inbound/route";
import { resetResendReceivingClient, setResendReceivingClient } from "../src/lib/inbound/resend-client";
import { lookupInboundByMessageId, lookupInboundMessage, recordInboundMessage } from "../src/lib/inbound/idempotency";
import { getWorkspace, listRfqs } from "../src/lib/quote-service";
import { hydrateStore, resetPostgresPool, resetStore } from "../src/lib/store";
import { TENANT_B_ID } from "../src/lib/types";
import { resetAll, sandboxTenant, tenantB } from "./helpers";

const POSTMARK_SECRET = "postmark-em03-secret";
const RESEND_SECRET_BYTES = Buffer.from("resend-em03-secret-bytes");
const RESEND_SECRET = `whsec_${RESEND_SECRET_BYTES.toString("base64")}`;
const SANDBOX_RECIPIENT = "cotizaciones+electrica-del-norte-demo@inbound.voltquote.mx";
const TENANT_B_RECIPIENT = "cotizaciones+otro-tenant-demo@inbound.voltquote.mx";

const ORIGINAL_ENV = {
  POSTMARK_WEBHOOK_SECRET: process.env.POSTMARK_WEBHOOK_SECRET,
  RESEND_WEBHOOK_SECRET: process.env.RESEND_WEBHOOK_SECRET,
  RESEND_API_KEY: process.env.RESEND_API_KEY,
  INBOUND_SENDER_ALLOWLIST: process.env.INBOUND_SENDER_ALLOWLIST,
  INBOUND_DEFAULT_DISTRIBUTOR_ID: process.env.INBOUND_DEFAULT_DISTRIBUTOR_ID,
};

function restoreEnv(name: string, value: string | undefined) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

function postmarkSignature(body: string): string {
  return createHmac("sha256", POSTMARK_SECRET).update(body).digest("hex");
}

function svixHeaders(body: string, timestamp = Math.floor(Date.now() / 1000), id = "msg_em03_1") {
  const signed = `${id}.${timestamp}.${body}`;
  const digest = createHmac("sha256", RESEND_SECRET_BYTES).update(signed).digest("base64");
  return {
    "svix-id": id,
    "svix-timestamp": String(timestamp),
    "svix-signature": `v1,${digest}`,
  };
}

function jsonRequest(body: string, headers: Record<string, string>): Request {
  return new Request("http://voltquote.local/api/webhooks/email/inbound", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body,
  });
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
  return emailPost(jsonRequest(body, { "x-postmark-signature": postmarkSignature(body) }));
}

async function emailRfqCount() {
  const items = await listRfqs(await sandboxTenant(), { channel: "EMAIL" });
  return items.filter((item) => !item.golden_rfq_id).length;
}

describe("EM-03 email thread deduplication and revision linking", () => {
  beforeEach(() => {
    resetAll();
    resetResendReceivingClient();
    process.env.POSTMARK_WEBHOOK_SECRET = POSTMARK_SECRET;
    process.env.RESEND_WEBHOOK_SECRET = RESEND_SECRET;
    process.env.RESEND_API_KEY = "re_test_em03_key";
    delete process.env.INBOUND_SENDER_ALLOWLIST;
    delete process.env.INBOUND_DEFAULT_DISTRIBUTOR_ID;
  });

  afterEach(() => {
    resetResendReceivingClient();
    for (const [key, value] of Object.entries(ORIGINAL_ENV)) {
      restoreEnv(key, value);
    }
  });

  it("deduplicates a repeated Message-ID without creating a second RFQ", async () => {
    const before = await emailRfqCount();
    const first = await postPostmark(postmarkPayload());
    expect(first.status).toBe(200);
    const firstJson = (await first.json()) as { rfq_id: string; duplicate: boolean };
    expect(firstJson.duplicate).toBe(false);

    const second = await postPostmark(
      postmarkPayload({
        MessageID: "  <rfq-em03-1@cliente.mx>  ",
        Headers: [{ Name: "Message-ID", Value: "<RFQ-EM03-1@CLIENTE.MX>" }],
      }),
    );
    expect(second.status).toBe(200);
    const secondJson = (await second.json()) as { rfq_id: string; duplicate: boolean };
    expect(secondJson.duplicate).toBe(true);
    expect(secondJson.rfq_id).toBe(firstJson.rfq_id);
    expect(await emailRfqCount()).toBe(before + 1);
  });

  it("keeps provider_message_id as the webhook retry guard for Resend email.received", async () => {
    let fetches = 0;
    const emailId = "11111111-1111-4111-8111-111111111111";
    setResendReceivingClient({
      async fetchReceivedEmail() {
        fetches += 1;
        return {
          email_id: emailId,
          message_id: "<rfq-em03-resend@cliente.mx>",
          from: "compras@cliente.mx",
          to: [SANDBOX_RECIPIENT],
          subject: "RFQ obra Torre Norte",
          text: "3 pastillas QO de 20",
          html: "",
          plain_text: "3 pastillas QO de 20",
          attachments: [],
        };
      },
    });
    const payload = {
      type: "email.received",
      data: {
        email_id: emailId,
        from: "compras@cliente.mx",
        to: [SANDBOX_RECIPIENT],
        subject: "RFQ obra Torre Norte",
        message_id: "<rfq-em03-resend@cliente.mx>",
      },
    };
    const body = JSON.stringify(payload);
    const first = await emailPost(jsonRequest(body, svixHeaders(body, undefined, "msg_retry_1")));
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ ok: true, id: emailId, deduplicated: false });
    const second = await emailPost(jsonRequest(body, svixHeaders(body, undefined, "msg_retry_2")));
    expect(second.status).toBe(200);
    expect(await second.json()).toEqual({ ok: true, id: emailId, deduplicated: true });
    expect(fetches).toBe(1);
  });

  it("deduplicates the same Message-ID even when the Resend email_id changes", async () => {
    const firstId = "22222222-2222-4222-8222-222222222222";
    const secondId = "33333333-3333-4333-8333-333333333333";
    setResendReceivingClient({
      async fetchReceivedEmail(event) {
        return {
          email_id: event.email_id,
          message_id: "<rfq-em03-shared@cliente.mx>",
          from: "compras@cliente.mx",
          to: [SANDBOX_RECIPIENT],
          subject: "RFQ obra Torre Norte",
          text: "3 pastillas QO de 20",
          html: "",
          plain_text: "3 pastillas QO de 20",
          attachments: [],
        };
      },
    });

    const before = await emailRfqCount();
    const firstBody = JSON.stringify({
      type: "email.received",
      data: {
        email_id: firstId,
        from: "compras@cliente.mx",
        to: [SANDBOX_RECIPIENT],
        message_id: "<rfq-em03-shared@cliente.mx>",
      },
    });
    const first = await emailPost(jsonRequest(firstBody, svixHeaders(firstBody, undefined, "msg_shared_1")));
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ ok: true, id: firstId, deduplicated: false });

    const secondBody = JSON.stringify({
      type: "email.received",
      data: {
        email_id: secondId,
        from: "compras@cliente.mx",
        to: [SANDBOX_RECIPIENT],
        message_id: "<rfq-em03-shared@cliente.mx>",
      },
    });
    const second = await emailPost(jsonRequest(secondBody, svixHeaders(secondBody, undefined, "msg_shared_2")));
    expect(second.status).toBe(200);
    expect(await second.json()).toEqual({ ok: true, id: secondId, deduplicated: true });
    expect(await emailRfqCount()).toBe(before + 1);

    const original = await lookupInboundMessage("EMAIL", SANDBOX_DISTRIBUTOR_ID, firstId);
    const retry = await lookupInboundMessage("EMAIL", SANDBOX_DISTRIBUTOR_ID, secondId);
    expect(original?.rfq_id).toBeTruthy();
    expect(retry?.rfq_id).toBe(original?.rfq_id);
  });

  it("links an In-Reply-To revision to the existing buyer/obra RFQ thread", async () => {
    const first = await postPostmark(postmarkPayload());
    const firstJson = (await first.json()) as { rfq_id: string };
    const reply = await postPostmark(
      postmarkPayload({
        MessageID: "<rfq-em03-2@cliente.mx>",
        Subject: "Re: RFQ obra Torre Norte",
        TextBody: "4 pastillas QO de 20\n120 metros del cable 12 negro THW Condumex rollo 100m",
        Headers: [
          { Name: "Message-ID", Value: "<rfq-em03-2@cliente.mx>" },
          { Name: "In-Reply-To", Value: "<rfq-em03-1@cliente.mx>" },
        ],
      }),
    );
    expect(reply.status).toBe(200);
    const replyJson = (await reply.json()) as { rfq_id: string; thread_rfq_id: string | null; duplicate: boolean };
    expect(replyJson.duplicate).toBe(false);
    expect(replyJson.thread_rfq_id).toBe(firstJson.rfq_id);
    expect(replyJson.rfq_id).not.toBe(firstJson.rfq_id);

    const original = await getWorkspace(await sandboxTenant(), firstJson.rfq_id);
    expect(original.rfq_lines.length).toBeGreaterThan(0);
    const recorded = await lookupInboundByMessageId(SANDBOX_DISTRIBUTOR_ID, "<rfq-em03-2@cliente.mx>");
    expect(recorded?.thread_rfq_id).toBe(firstJson.rfq_id);
    expect(recorded?.in_reply_to).toBe("<rfq-em03-1@cliente.mx>");
  });

  it("links a forwarded revision through References and buyer/obra cues", async () => {
    const first = await postPostmark(postmarkPayload());
    const firstJson = (await first.json()) as { rfq_id: string };

    const forwarded = await postPostmark(
      postmarkPayload({
        MessageID: "<rfq-em03-fwd@cliente.mx>",
        Subject: "Fwd: RFQ obra Torre Norte",
        TextBody: [
          "Lista revisada: 5 pastillas QO de 20",
          "",
          "---------- Mensaje reenviado ----------",
          "From: compras@cliente.mx",
          "Subject: RFQ obra Torre Norte",
          "Message-ID: <rfq-em03-1@cliente.mx>",
          "3 pastillas QO de 20",
        ].join("\n"),
        Headers: [
          { Name: "Message-ID", Value: "<rfq-em03-fwd@cliente.mx>" },
          { Name: "References", Value: "<rfq-em03-1@cliente.mx>" },
        ],
      }),
    );
    expect(forwarded.status).toBe(200);
    const forwardedJson = (await forwarded.json()) as { rfq_id: string; thread_rfq_id: string | null };
    expect(forwardedJson.thread_rfq_id).toBe(firstJson.rfq_id);
    expect(forwardedJson.rfq_id).not.toBe(firstJson.rfq_id);

    const buyerObraForward = await postPostmark(
      postmarkPayload({
        MessageID: "<rfq-em03-fwd-2@cliente.mx>",
        Subject: "RV: RFQ obra Torre Norte",
        TextBody: "Ajuste final: 6 pastillas QO de 20\n----- Mensaje reenviado -----\nFrom: compras@cliente.mx",
        Headers: [{ Name: "Message-ID", Value: "<rfq-em03-fwd-2@cliente.mx>" }],
      }),
    );
    const buyerObraJson = (await buyerObraForward.json()) as { thread_rfq_id: string | null; rfq_id: string };
    expect(buyerObraJson.thread_rfq_id).toBe(firstJson.rfq_id);
    expect(buyerObraJson.rfq_id).not.toBe(firstJson.rfq_id);
  });

  it("opens a distinct RFQ for an unrelated Message-ID on the mapped distributor", async () => {
    const first = await postPostmark(postmarkPayload());
    const firstJson = (await first.json()) as { rfq_id: string };
    const unrelated = await postPostmark(
      postmarkPayload({
        MessageID: "<rfq-em03-other@cliente.mx>",
        Subject: "RFQ obra Plaza Sur",
        TextBody: "2 interruptores QO 30A",
        Headers: [{ Name: "Message-ID", Value: "<rfq-em03-other@cliente.mx>" }],
      }),
    );
    const unrelatedJson = (await unrelated.json()) as { rfq_id: string; thread_rfq_id: string | null; duplicate: boolean };
    expect(unrelatedJson.duplicate).toBe(false);
    expect(unrelatedJson.rfq_id).not.toBe(firstJson.rfq_id);
    expect(unrelatedJson.thread_rfq_id).toBeNull();

    const tenantBMail = await postPostmark(
      postmarkPayload({
        To: TENANT_B_RECIPIENT,
        OriginalRecipient: TENANT_B_RECIPIENT,
        MessageID: "<rfq-em03-tenant-b@cliente.mx>",
        Headers: [{ Name: "Message-ID", Value: "<rfq-em03-tenant-b@cliente.mx>" }],
      }),
    );
    const tenantBJson = (await tenantBMail.json()) as { rfq_id: string };
    const tenantBItems = await listRfqs(tenantB(), { channel: "EMAIL" });
    expect(tenantBItems.some((item) => item.rfq.id === tenantBJson.rfq_id)).toBe(true);
    const sandboxItems = await listRfqs(await sandboxTenant(), { channel: "EMAIL" });
    expect(sandboxItems.some((item) => item.rfq.id === tenantBJson.rfq_id)).toBe(false);
  });
});

const migrationsDir = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "packages", "schema", "migrations");
const TEST_DB = "voltquote_em03_pg_test";
const TEST_USER = "voltquote_em03";
const TEST_PASSWORD = "voltquote_em03";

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
    return false;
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
    const first = await postPostmark(postmarkPayload({ MessageID: "<pg-em03-1@cliente.mx>", Headers: [{ Name: "Message-ID", Value: "<pg-em03-1@cliente.mx>" }] }));
    expect(first.status).toBe(200);
    const firstJson = (await first.json()) as { rfq_id: string };
    const second = await postPostmark(postmarkPayload({ MessageID: "<pg-em03-1@cliente.mx>", Headers: [{ Name: "Message-ID", Value: "<pg-em03-1@cliente.mx>" }] }));
    expect(((await second.json()) as { duplicate: boolean }).duplicate).toBe(true);

    expect(query(`SELECT count(*) FROM inbound_events WHERE distributor_id = '${SANDBOX_DISTRIBUTOR_ID}'`)).toBe("1");
    expect(query(`SELECT rfq_id FROM inbound_events WHERE provider_message_id = '<pg-em03-1@cliente.mx>'`)).toBe(firstJson.rfq_id);
    expect(query(`SELECT payload_jsonb->>'message_id' FROM inbound_events WHERE provider_message_id = '<pg-em03-1@cliente.mx>'`)).toBe(
      "<pg-em03-1@cliente.mx>",
    );

    query(`SET ROLE voltquote_app; SELECT set_config('app.distributor_id', '${TENANT_B_ID}', false);`);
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

  it("rolls back inbound_events when the append-only insert cannot commit", async () => {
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
    const revisionBefore = query(
      `SELECT payload->>'revision' FROM workspace_snapshot WHERE distributor_id = '${SANDBOX_DISTRIBUTOR_ID}' AND snapshot_key = 'default'`,
    );

    await expect(
      recordInboundMessage({
        channel: "EMAIL",
        distributor_id: SANDBOX_DISTRIBUTOR_ID,
        provider_message_id: "   ",
        message_id: "<pg-em03-stale@cliente.mx>",
        rfq_id: "55555555-5555-4555-8555-555555555555",
        in_reply_to: null,
        thread_rfq_id: null,
        created_at: Date.now(),
      }),
    ).rejects.toBeTruthy();

    expect(query(`SELECT count(*) FROM inbound_events WHERE payload_jsonb->>'message_id' = '<pg-em03-stale@cliente.mx>'`)).toBe("0");
    expect(query(`SELECT count(*) FROM inbound_events WHERE provider_message_id = '<pg-em03-rollback@cliente.mx>'`)).toBe("1");
    expect(
      query(
        `SELECT payload->>'revision' FROM workspace_snapshot WHERE distributor_id = '${SANDBOX_DISTRIBUTOR_ID}' AND snapshot_key = 'default'`,
      ),
    ).toBe(revisionBefore);
  });
});
