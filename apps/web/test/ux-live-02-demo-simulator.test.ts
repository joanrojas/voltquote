import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SANDBOX_DISTRIBUTOR_ID } from "@voltquote/schema";
import { POST as simulatorPost } from "../../app/api/demo/inbound-simulator/route";
import { POST as emailPost } from "../../app/api/webhooks/email/inbound/route";
import { POST as whatsappPost } from "../../app/api/webhooks/whatsapp/route";
import {
  DEMO_FIXTURE_PHOTO_MEDIA_ID,
  DEMO_FIXTURE_VOICE_MEDIA_ID,
  DEMO_FIXTURE_WHATSAPP_PHONE,
  buildDemoEmailFixture,
  buildDemoWhatsAppPhotoFixture,
  buildDemoWhatsAppVoiceFixture,
} from "../src/lib/demo-inbound-fixtures";
import { lookupInboundMessage } from "../src/lib/inbound/idempotency";
import { resetChannelRouteTable } from "../src/lib/inbound/channel-routes";
import { getWorkspace, listRfqs } from "../src/lib/quote-service";
import { TENANT_B_ID } from "../src/lib/types";
import { MAX_UPLOAD_BYTES } from "../src/lib/upload-limits";
import { resetAll, sandboxTenant, tenantB } from "./helpers";

const POSTMARK_SECRET = "postmark-ux-live-02-secret";
const WA_SECRET = "whatsapp-ux-live-02-secret";
const WA_PHONE = "phone-sandbox-ux-live-02";
const WA_PHONE_B = "phone-tenant-b-ux-live-02";

const ORIGINAL_ENV = {
  POSTMARK_WEBHOOK_SECRET: process.env.POSTMARK_WEBHOOK_SECRET,
  RESEND_WEBHOOK_SECRET: process.env.RESEND_WEBHOOK_SECRET,
  WHATSAPP_APP_SECRET: process.env.WHATSAPP_APP_SECRET,
  WHATSAPP_PHONE_NUMBER_ID: process.env.WHATSAPP_PHONE_NUMBER_ID,
  WHATSAPP_PHONE_NUMBER_ID_TENANT_B: process.env.WHATSAPP_PHONE_NUMBER_ID_TENANT_B,
  WHATSAPP_ACCESS_TOKEN: process.env.WHATSAPP_ACCESS_TOKEN,
  VOLTQUOTE_STORE: process.env.VOLTQUOTE_STORE,
  VERCEL: process.env.VERCEL,
  NODE_ENV: process.env.NODE_ENV,
  TRANSCRIPTION_API_URL: process.env.TRANSCRIPTION_API_URL,
  VISION_API_URL: process.env.VISION_API_URL,
};

function restoreEnv(name: keyof typeof ORIGINAL_ENV, value: string | undefined) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

function applyTestEnv() {
  process.env.POSTMARK_WEBHOOK_SECRET = POSTMARK_SECRET;
  process.env.WHATSAPP_APP_SECRET = WA_SECRET;
  process.env.WHATSAPP_PHONE_NUMBER_ID = WA_PHONE;
  process.env.WHATSAPP_PHONE_NUMBER_ID_TENANT_B = WA_PHONE_B;
  delete process.env.WHATSAPP_ACCESS_TOKEN;
  delete process.env.TRANSCRIPTION_API_URL;
  delete process.env.VISION_API_URL;
  delete process.env.VERCEL;
}

function installFetchGuard() {
  const original = globalThis.fetch;
  const blocked = /graph\.facebook\.com|lookaside\.fbsbx\.com|api\.resend\.com|api\.postmarkapp\.com|api\.openai\.com|api\.anthropic\.com/i;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (blocked.test(url)) {
      throw new Error(`unexpected external fetch ${url}`);
    }
    return original(input, init);
  }) as typeof fetch;
  return () => {
    globalThis.fetch = original;
  };
}

function jsonRequest(url: string, body: string, headers: Record<string, string> = {}): Request {
  return new Request(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body,
  });
}

describe("UX-LIVE-02 demo simulator and signed inbound fixtures", () => {
  let restoreFetch: (() => void) | undefined;

  beforeEach(() => {
    resetAll();
    resetChannelRouteTable();
    applyTestEnv();
    restoreFetch = installFetchGuard();
  });

  afterEach(() => {
    restoreFetch?.();
    resetChannelRouteTable();
    for (const [key, value] of Object.entries(ORIGINAL_ENV)) {
      restoreEnv(key as keyof typeof ORIGINAL_ENV, value);
    }
  });

  it("accepts signed email, WhatsApp voice, and WhatsApp photo fixtures into the demo inbox with no live provider calls", async () => {
    const email = await simulatorPost(
      jsonRequest("http://voltquote.local/api/demo/inbound-simulator", JSON.stringify({ scenario: "email" })),
    );
    expect(email.status).toBe(200);
    const emailBody = (await email.json()) as { rfq_id: string; channel: string; line_count: number | null };
    expect(emailBody.channel).toBe("EMAIL");
    expect(emailBody.line_count).toBeGreaterThan(0);

    const voice = await simulatorPost(
      jsonRequest("http://voltquote.local/api/demo/inbound-simulator", JSON.stringify({ scenario: "whatsapp_voice" })),
    );
    expect(voice.status).toBe(200);
    const voiceBody = (await voice.json()) as { rfq_id: string; channel: string };

    const photo = await simulatorPost(
      jsonRequest("http://voltquote.local/api/demo/inbound-simulator", JSON.stringify({ scenario: "whatsapp_photo" })),
    );
    expect(photo.status).toBe(200);
    const photoBody = (await photo.json()) as { rfq_id: string; channel: string };

    const tenant = await sandboxTenant();
    const inbox = await listRfqs(tenant, {});
    const ids = new Set(inbox.map((item) => item.rfq.id));
    expect(ids.has(emailBody.rfq_id)).toBe(true);
    expect(ids.has(voiceBody.rfq_id)).toBe(true);
    expect(ids.has(photoBody.rfq_id)).toBe(true);

    const emailWorkspace = await getWorkspace(tenant, emailBody.rfq_id);
    expect(emailWorkspace.rfq.channel).toBe("EMAIL");
    expect(emailWorkspace.rfq.distributor_id).toBe(SANDBOX_DISTRIBUTOR_ID);
    expect(emailWorkspace.rfq.customer_id).toBeNull();

    const voiceWorkspace = await getWorkspace(tenant, voiceBody.rfq_id);
    expect(voiceWorkspace.rfq.channel).toBe("WHATSAPP");
    const photoWorkspace = await getWorkspace(tenant, photoBody.rfq_id);
    expect(photoWorkspace.rfq.channel).toBe("WHATSAPP");
    expect(photoWorkspace.rfq_lines.length).toBeGreaterThan(0);
  });

  it("fails closed with 401 when fixture signatures are invalid", async () => {
    const emailFixture = buildDemoEmailFixture("bad-email");
    const email = await emailPost(
      jsonRequest("http://voltquote.local/api/webhooks/email/inbound", emailFixture.body, {
        "x-postmark-signature": "00".repeat(32),
      }),
    );
    expect(email.status).toBe(401);

    const voiceFixture = buildDemoWhatsAppVoiceFixture("bad-voice");
    const voice = await whatsappPost(
      jsonRequest("http://voltquote.local/api/webhooks/whatsapp", voiceFixture.body, {
        "x-hub-signature-256": `sha256=${"11".repeat(32)}`,
      }),
    );
    expect(voice.status).toBe(401);

    const photoFixture = buildDemoWhatsAppPhotoFixture("bad-photo");
    const photo = await whatsappPost(
      jsonRequest("http://voltquote.local/api/webhooks/whatsapp", photoFixture.body, {
        "x-hub-signature-256": "sha256=deadbeef",
      }),
    );
    expect(photo.status).toBe(401);
  });

  it("keeps simulator-created inbound events inside the demo tenant", async () => {
    const created = await simulatorPost(
      jsonRequest("http://voltquote.local/api/demo/inbound-simulator", JSON.stringify({ scenario: "email" })),
    );
    expect(created.status).toBe(200);
    const body = (await created.json()) as { rfq_id: string };

    const other = tenantB();
    const otherInbox = await listRfqs(other, {});
    expect(otherInbox.some((item) => item.rfq.id === body.rfq_id)).toBe(false);

    const rejected = await simulatorPost(
      jsonRequest(
        "http://voltquote.local/api/demo/inbound-simulator",
        JSON.stringify({ scenario: "whatsapp_voice", distributor_id: TENANT_B_ID, phone_number_id: WA_PHONE_B }),
      ),
    );
    expect(rejected.status).toBe(400);

    const { runDemoInboundSimulator } = await import("../src/lib/demo-inbound-simulator");
    await expect(runDemoInboundSimulator(other, "email")).rejects.toMatchObject({
      status: 403,
      code: "DEMO_SIMULATOR_FORBIDDEN",
    });
  });

  it("refuses demo fixture media on another tenant's WhatsApp receiving number", async () => {
    const payload = {
      object: "whatsapp_business_account",
      entry: [
        {
          changes: [
            {
              value: {
                messaging_product: "whatsapp",
                metadata: { phone_number_id: WA_PHONE_B },
                messages: [
                  {
                    from: "5218100000099",
                    id: "wamid.cross-tenant-fixture",
                    type: "audio",
                    audio: { id: DEMO_FIXTURE_VOICE_MEDIA_ID, mime_type: "audio/ogg", voice: true },
                  },
                ],
              },
            },
          ],
        },
      ],
    };
    const body = JSON.stringify(payload);
    const signature = `sha256=${createHmac("sha256", WA_SECRET).update(body).digest("hex")}`;
    const response = await whatsappPost(
      jsonRequest("http://voltquote.local/api/webhooks/whatsapp", body, {
        "x-hub-signature-256": signature,
      }),
    );
    expect(response.status).toBe(403);
    expect(await lookupInboundMessage("WHATSAPP", TENANT_B_ID, "wamid.cross-tenant-fixture")).toBeNull();
    expect(await lookupInboundMessage("WHATSAPP", SANDBOX_DISTRIBUTOR_ID, "wamid.cross-tenant-fixture")).toBeNull();
  });

  it("uses file-store fixture secrets only when provider secrets are unset, and still verifies HMAC", async () => {
    delete process.env.POSTMARK_WEBHOOK_SECRET;
    delete process.env.WHATSAPP_APP_SECRET;
    delete process.env.WHATSAPP_PHONE_NUMBER_ID;
    process.env.VOLTQUOTE_STORE = "file";
    process.env.NODE_ENV = "production";

    const unsigned = await emailPost(
      jsonRequest("http://voltquote.local/api/webhooks/email/inbound", buildDemoEmailFixture("unsigned").body, {
        "x-postmark-signature": "00".repeat(32),
      }),
    );
    expect(unsigned.status).toBe(401);

    const created = await simulatorPost(
      jsonRequest("http://voltquote.local/api/demo/inbound-simulator", JSON.stringify({ scenario: "whatsapp_photo" })),
    );
    expect(created.status).toBe(200);
    const photo = (await created.json()) as { rfq_id: string };
    const workspace = await getWorkspace(await sandboxTenant(), photo.rfq_id);
    expect(workspace.rfq.distributor_id).toBe(SANDBOX_DISTRIBUTOR_ID);
    expect(DEMO_FIXTURE_WHATSAPP_PHONE).toBe("vq-demo-whatsapp-sandbox");
    expect(DEMO_FIXTURE_PHOTO_MEDIA_ID).toBe("vq-demo-fixture-photo");
  });

  it("does not enable fixture secrets on Vercel when provider secrets are missing", async () => {
    delete process.env.POSTMARK_WEBHOOK_SECRET;
    process.env.VOLTQUOTE_STORE = "file";
    process.env.VERCEL = "1";
    const response = await emailPost(
      jsonRequest("http://voltquote.local/api/webhooks/email/inbound", JSON.stringify({ TextBody: "hola" }), {
        "x-postmark-signature": "00".repeat(32),
      }),
    );
    expect(response.status).toBe(401);
    const envelope = (await response.json()) as { error?: { message?: string } };
    expect(envelope.error?.message).toMatch(/no configurado/i);
  });

  it("enforces the 5 MB simulator body cap even without Content-Length", async () => {
    const oversized = new Uint8Array(MAX_UPLOAD_BYTES + 1).fill(123);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(oversized);
        controller.close();
      },
    });
    const response = await simulatorPost(
      new Request("http://voltquote.local/api/demo/inbound-simulator", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: stream,
        duplex: "half",
      } as RequestInit),
    );
    expect(response.status).toBe(413);
  });
});
