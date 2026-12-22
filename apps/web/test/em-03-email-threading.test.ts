import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SANDBOX_DISTRIBUTOR_ID } from "@voltquote/schema";
import { POST as emailPost } from "../../../app/api/webhooks/email/inbound/route";
import { resetResendReceivingClient, setResendReceivingClient } from "../../../src/lib/inbound/resend-client";
import { lookupInboundByMessageId, lookupInboundMessage } from "../../../src/lib/inbound/idempotency";
import { getWorkspace, listRfqs } from "../../../src/lib/quote-service";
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

  it("links References when In-Reply-To points to an unseen intermediate message", async () => {
    const first = await postPostmark(postmarkPayload());
    const firstJson = (await first.json()) as { rfq_id: string };
    const chained = await postPostmark(
      postmarkPayload({
        MessageID: "<rfq-em03-3@cliente.mx>",
        Subject: "Re: RFQ obra Torre Norte",
        TextBody: "7 pastillas QO de 20",
        Headers: [
          { Name: "Message-ID", Value: "<rfq-em03-3@cliente.mx>" },
          { Name: "In-Reply-To", Value: "<rfq-em03-mid@cliente.mx>" },
          { Name: "References", Value: "<rfq-em03-1@cliente.mx> <rfq-em03-mid@cliente.mx>" },
        ],
      }),
    );
    expect(chained.status).toBe(200);
    const chainedJson = (await chained.json()) as { rfq_id: string; thread_rfq_id: string | null };
    expect(chainedJson.thread_rfq_id).toBe(firstJson.rfq_id);
    expect(chainedJson.rfq_id).not.toBe(firstJson.rfq_id);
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
