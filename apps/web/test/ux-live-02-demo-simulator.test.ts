import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SANDBOX_DISTRIBUTOR_ID } from "@voltquote/schema";
import { POST as simulatorPost } from "../../app/api/demo/inbound-simulator/route";
import { POST as emailPost } from "../../app/api/webhooks/email/inbound/route";
import { POST as whatsappPost } from "../../app/api/webhooks/whatsapp/route";
import {
  DEMO_FIXTURE_VOICE_MEDIA_ID,
  buildDemoEmailFixture,
  buildDemoWhatsAppPhotoFixture,
  buildDemoWhatsAppVoiceFixture,
} from "../src/lib/demo-inbound-fixtures";
import {
  PERSONAL_SESSION_COOKIE,
  signPersonalSession,
} from "../src/lib/demo-session";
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
  CURSOR_APP_ID: process.env.CURSOR_APP_ID,
  VOLTQUOTE_SESSION_SECRET: process.env.VOLTQUOTE_SESSION_SECRET,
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
  delete process.env.CURSOR_APP_ID;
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

  it("keeps public webhooks fail-closed when provider secrets are unset, even on a file-store production server", async () => {
    delete process.env.POSTMARK_WEBHOOK_SECRET;
    delete process.env.WHATSAPP_APP_SECRET;
    process.env.VOLTQUOTE_STORE = "file";
    process.env.NODE_ENV = "production";
    delete process.env.VERCEL;
    delete process.env.CURSOR_APP_ID;

    const body = JSON.stringify({
      From: "compras@cliente.mx",
      To: "cotizaciones+electrica-del-norte-demo@inbound.voltquote.mx",
      OriginalRecipient: "cotizaciones+electrica-del-norte-demo@inbound.voltquote.mx",
      Subject: "Solicitud demo mostrador",
      MessageID: "<ux-live-02-unconfigured@demo.voltquote.invalid>",
      TextBody: "3 pastillas QO de 20",
      Attachments: [],
    });
    const forged = createHmac("sha256", "voltquote-demo-fixture-postmark").update(body).digest("hex");
    const response = await emailPost(
      jsonRequest("http://voltquote.local/api/webhooks/email/inbound", body, {
        "x-postmark-signature": forged,
      }),
    );
    expect(response.status).toBe(401);
    const envelope = (await response.json()) as { error?: { message?: string } };
    expect(envelope.error?.message).toMatch(/no configurado/i);

    const whatsappBody = JSON.stringify({
      object: "whatsapp_business_account",
      entry: [
        {
          changes: [
            {
              value: {
                messaging_product: "whatsapp",
                metadata: { phone_number_id: WA_PHONE },
                messages: [
                  {
                    from: "5218100000099",
                    id: "wamid.unconfigured",
                    type: "text",
                    text: { body: "3 pastillas QO de 20" },
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    const whatsapp = await whatsappPost(
      jsonRequest("http://voltquote.local/api/webhooks/whatsapp", whatsappBody, {
        "x-hub-signature-256": `sha256=${createHmac("sha256", "voltquote-demo-fixture-whatsapp").update(whatsappBody).digest("hex")}`,
      }),
    );
    expect(whatsapp.status).toBe(401);
    const whatsappEnvelope = (await whatsapp.json()) as { error?: { code?: string; message?: string } };
    expect(whatsappEnvelope.error?.code).toBe("WEBHOOK_UNAUTHORIZED");
    expect(whatsappEnvelope.error?.message).toMatch(/no configurado/i);

    const simulator = await simulatorPost(
      jsonRequest("http://voltquote.local/api/demo/inbound-simulator", JSON.stringify({ scenario: "email" })),
    );
    expect(simulator.status).toBe(503);
    const simulatorEnvelope = (await simulator.json()) as { error?: { code?: string; message?: string } };
    expect(simulatorEnvelope.error?.code).toBe("WEBHOOK_UNCONFIGURED");
    expect(simulatorEnvelope.error?.message).toMatch(/firma del webhook/i);

    const whatsappSimulator = await simulatorPost(
      jsonRequest("http://voltquote.local/api/demo/inbound-simulator", JSON.stringify({ scenario: "whatsapp_voice" })),
    );
    expect(whatsappSimulator.status).toBe(503);
  });

  it("rejects a fixture-secret signature aimed at tenant B when the real Postmark secret is unset", async () => {
    delete process.env.POSTMARK_WEBHOOK_SECRET;
    process.env.VOLTQUOTE_STORE = "file";
    process.env.NODE_ENV = "production";
    delete process.env.VERCEL;

    const body = JSON.stringify({
      From: "compras@cliente.mx",
      To: "cotizaciones+otro-tenant-demo@inbound.voltquote.mx",
      OriginalRecipient: "cotizaciones+otro-tenant-demo@inbound.voltquote.mx",
      Subject: "Solicitud tenant B",
      MessageID: "<ux-live-02-tenant-b@demo.voltquote.invalid>",
      TextBody: "3 pastillas QO de 20",
      Attachments: [],
    });
    const forged = createHmac("sha256", "voltquote-demo-fixture-postmark").update(body).digest("hex");
    const response = await emailPost(
      jsonRequest("http://voltquote.local/api/webhooks/email/inbound", body, {
        "x-postmark-signature": forged,
      }),
    );
    expect(response.status).toBe(401);
    expect(await lookupInboundMessage("EMAIL", TENANT_B_ID, "<ux-live-02-tenant-b@demo.voltquote.invalid>")).toBeNull();
    const otherInbox = await listRfqs(tenantB(), {});
    expect(otherInbox.some((item) => item.rfq.raw_message?.includes("3 pastillas QO de 20"))).toBe(false);

    delete process.env.WHATSAPP_APP_SECRET;
    const whatsappBody = JSON.stringify({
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
                    id: "wamid.tenant-b-forged",
                    type: "text",
                    text: { body: "3 pastillas QO de 20" },
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    const forgedWhatsApp = await whatsappPost(
      jsonRequest("http://voltquote.local/api/webhooks/whatsapp", whatsappBody, {
        "x-hub-signature-256": `sha256=${createHmac("sha256", "voltquote-demo-fixture-whatsapp").update(whatsappBody).digest("hex")}`,
      }),
    );
    expect(forgedWhatsApp.status).toBe(401);
    expect(await lookupInboundMessage("WHATSAPP", TENANT_B_ID, "wamid.tenant-b-forged")).toBeNull();
    expect((await listRfqs(tenantB(), {})).some((item) => item.rfq.id && item.rfq.raw_message?.includes("3 pastillas QO de 20"))).toBe(
      false,
    );

    process.env.POSTMARK_WEBHOOK_SECRET = POSTMARK_SECRET;
    process.env.WHATSAPP_APP_SECRET = WA_SECRET;
    const oldFixtureEmail = await emailPost(
      jsonRequest("http://voltquote.local/api/webhooks/email/inbound", body, {
        "x-postmark-signature": forged,
      }),
    );
    expect(oldFixtureEmail.status).toBe(401);
    expect(await lookupInboundMessage("EMAIL", TENANT_B_ID, "<ux-live-02-tenant-b@demo.voltquote.invalid>")).toBeNull();
  });

  it("does not enable fixture secrets on Vercel or CURSOR_APP_ID when provider secrets are missing", async () => {
    delete process.env.POSTMARK_WEBHOOK_SECRET;
    process.env.VOLTQUOTE_STORE = "file";
    process.env.VERCEL = "1";
    const vercelResponse = await emailPost(
      jsonRequest("http://voltquote.local/api/webhooks/email/inbound", JSON.stringify({ TextBody: "hola" }), {
        "x-postmark-signature": "00".repeat(32),
      }),
    );
    expect(vercelResponse.status).toBe(401);
    const vercelEnvelope = (await vercelResponse.json()) as { error?: { message?: string } };
    expect(vercelEnvelope.error?.message).toMatch(/no configurado/i);

    delete process.env.VERCEL;
    process.env.CURSOR_APP_ID = "ux-live-02-hosted";
    const hostedResponse = await emailPost(
      jsonRequest("http://voltquote.local/api/webhooks/email/inbound", JSON.stringify({ TextBody: "hola" }), {
        "x-postmark-signature": "00".repeat(32),
      }),
    );
    expect(hostedResponse.status).toBe(401);
    const hostedEnvelope = (await hostedResponse.json()) as { error?: { message?: string } };
    expect(hostedEnvelope.error?.message).toMatch(/no configurado/i);
  });

  it("refuses a non-demo personal-login viewer on the simulator API", async () => {
    process.env.CURSOR_APP_ID = "ux-live-02-hosted";
    process.env.VOLTQUOTE_SESSION_SECRET = "ux-live-02-session-secret";
    const cookie = signPersonalSession("otp:ventas-norte", "ventas@norte.demo");
    const response = await simulatorPost(
      jsonRequest("http://voltquote.local/api/demo/inbound-simulator", JSON.stringify({ scenario: "email" }), {
        cookie: `${PERSONAL_SESSION_COOKIE}=${cookie}`,
      }),
    );
    expect(response.status).toBe(403);
    const envelope = (await response.json()) as { error?: { code?: string; message?: string } };
    expect(envelope.error?.code).toBe("DEMO_SIMULATOR_FORBIDDEN");
    expect(envelope.error?.message).toMatch(/demo/i);
  });

  it("returns 401 for an unauthenticated hosted simulator request", async () => {
    process.env.CURSOR_APP_ID = "ux-live-02-hosted";
    const response = await simulatorPost(
      jsonRequest("http://voltquote.local/api/demo/inbound-simulator", JSON.stringify({ scenario: "email" })),
    );
    expect(response.status).toBe(401);
    const envelope = (await response.json()) as { error?: { code?: string } };
    expect(envelope.error?.code).toBe("UNAUTHENTICATED");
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
