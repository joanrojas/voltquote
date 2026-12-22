import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { NextRequest } from "next/server";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as emailPost } from "../../../app/api/webhooks/email/inbound/route";
import { GET as whatsappGet, POST as whatsappPost } from "../../../app/api/webhooks/whatsapp/route";
import { GET as getRfqs } from "../../../app/api/rfqs/route";
import { GET as getSession } from "../../../app/api/session/route";
import PerdidasPage from "../../../app/perdidas/page";
import { ActorIdentity } from "../../../src/components/actor-identity";
import { DEMO_SESSION_COOKIE, signDemoSession } from "../../../src/lib/demo-session";
import { json, withTenant } from "../../../src/lib/http";
import {
  isHostedViewerProtectedApiPath,
  isPublicWebhookIngressPath,
  resolveViewerActor,
} from "../../../src/lib/viewer-identity";
import { middleware } from "../../middleware";
import { resetAll, sandboxTenant } from "./helpers";
import { getWorkspace } from "../../../src/lib/quote-service";

vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({
    set: () => undefined,
  }),
}));

vi.mock("next/navigation", () => ({
  redirect: (path: string) => {
    throw new Error(`redirect:${path}`);
  },
}));

const POSTMARK_SECRET = "postmark-ingress-secret";
const RESEND_SECRET_BYTES = Buffer.from("resend-ingress-secret");
const RESEND_SECRET = `whsec_${RESEND_SECRET_BYTES.toString("base64")}`;
const WA_SECRET = "whatsapp-ingress-secret";
const WA_VERIFY = "whatsapp-ingress-verify";
const WA_PHONE = "phone-sandbox-1";
const SESSION_SECRET = "hosted-ingress-session-secret";
const ACCESS_CODE = "hosted-ingress-access-code";

const ORIGINAL_ENV = {
  VERCEL: process.env.VERCEL,
  CURSOR_APP_ID: process.env.CURSOR_APP_ID,
  POSTMARK_WEBHOOK_SECRET: process.env.POSTMARK_WEBHOOK_SECRET,
  RESEND_WEBHOOK_SECRET: process.env.RESEND_WEBHOOK_SECRET,
  WHATSAPP_APP_SECRET: process.env.WHATSAPP_APP_SECRET,
  WHATSAPP_VERIFY_TOKEN: process.env.WHATSAPP_VERIFY_TOKEN,
  WHATSAPP_PHONE_NUMBER_ID: process.env.WHATSAPP_PHONE_NUMBER_ID,
  VOLTQUOTE_DEMO_ACCESS_CODE: process.env.VOLTQUOTE_DEMO_ACCESS_CODE,
  VOLTQUOTE_SESSION_SECRET: process.env.VOLTQUOTE_SESSION_SECRET,
  INBOUND_DEFAULT_DISTRIBUTOR_ID: process.env.INBOUND_DEFAULT_DISTRIBUTOR_ID,
  INBOUND_SENDER_ALLOWLIST: process.env.INBOUND_SENDER_ALLOWLIST,
};

function restoreEnv(name: keyof typeof ORIGINAL_ENV, value: string | undefined) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

function hostedWebhookEnv() {
  process.env.VERCEL = "1";
  delete process.env.CURSOR_APP_ID;
  process.env.POSTMARK_WEBHOOK_SECRET = POSTMARK_SECRET;
  process.env.RESEND_WEBHOOK_SECRET = RESEND_SECRET;
  process.env.WHATSAPP_APP_SECRET = WA_SECRET;
  process.env.WHATSAPP_VERIFY_TOKEN = WA_VERIFY;
  process.env.WHATSAPP_PHONE_NUMBER_ID = WA_PHONE;
  process.env.VOLTQUOTE_DEMO_ACCESS_CODE = ACCESS_CODE;
  process.env.VOLTQUOTE_SESSION_SECRET = SESSION_SECRET;
  delete process.env.INBOUND_DEFAULT_DISTRIBUTOR_ID;
  delete process.env.INBOUND_SENDER_ALLOWLIST;
}

function postmarkSignature(body: string): string {
  return createHmac("sha256", POSTMARK_SECRET).update(body).digest("hex");
}

function svixHeaders(body: string, timestamp = Math.floor(Date.now() / 1000), id = "msg_ingress_1") {
  const signed = `${id}.${timestamp}.${body}`;
  const digest = createHmac("sha256", RESEND_SECRET_BYTES).update(signed).digest("base64");
  return {
    "svix-id": id,
    "svix-timestamp": String(timestamp),
    "svix-signature": `v1,${digest}`,
  };
}

function whatsappSignature(body: string): string {
  return `sha256=${createHmac("sha256", WA_SECRET).update(body).digest("hex")}`;
}

function jsonRequest(url: string, body: string, headers: Record<string, string> = {}): Request {
  return new Request(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body,
  });
}

function postmarkPayload(overrides: Record<string, unknown> = {}) {
  return {
    From: "compras@cliente.mx",
    FromFull: { Email: "compras@cliente.mx" },
    To: "cotizaciones+electrica-del-norte-demo@inbound.voltquote.mx",
    OriginalRecipient: "cotizaciones+electrica-del-norte-demo@inbound.voltquote.mx",
    Subject: "RFQ obra",
    MessageID: "<ingress-1@cliente.mx>",
    TextBody: "3 pastillas QO de 20",
    HtmlBody: "",
    Headers: [{ Name: "Message-ID", Value: "<ingress-1@cliente.mx>" }],
    Attachments: [],
    ...overrides,
  };
}

function whatsappTextPayload(id = "wamid.INGRESS1") {
  return {
    object: "whatsapp_business_account",
    entry: [
      {
        changes: [
          {
            value: {
              messaging_product: "whatsapp",
              metadata: { phone_number_id: WA_PHONE, display_phone_number: "5215550001111" },
              messages: [
                {
                  from: "5215550002222",
                  id,
                  timestamp: "1710000000",
                  type: "text",
                  text: { body: "3 pastillas QO de 20" },
                },
              ],
            },
          },
        ],
      },
    ],
  };
}

function demoCookie(): string {
  return `${DEMO_SESSION_COOKIE}=${signDemoSession("demo:ingress-viewer")}`;
}

async function spanishError(response: Response) {
  const body = (await response.json()) as { error?: { code?: string; message?: string } };
  expect(body.error?.code).toBeTruthy();
  expect(body.error?.message).toMatch(/[A-Za-záéíóúñÁÉÍÓÚÑ]/);
  return body;
}

describe("IN-01 public signed webhook ingress on hosted Vercel", () => {
  beforeEach(() => {
    resetAll();
    hostedWebhookEnv();
  });

  afterEach(() => {
    for (const [key, value] of Object.entries(ORIGINAL_ENV)) {
      restoreEnv(key as keyof typeof ORIGINAL_ENV, value);
    }
  });

  it("classifies webhook paths as signature-only and other APIs as viewer-protected", () => {
    expect(isPublicWebhookIngressPath("/api/webhooks/email/inbound")).toBe(true);
    expect(isPublicWebhookIngressPath("/api/webhooks/whatsapp")).toBe(true);
    expect(isHostedViewerProtectedApiPath("/api/rfqs")).toBe(true);
    expect(isHostedViewerProtectedApiPath("/api/webhooks/whatsapp")).toBe(false);
    expect(isHostedViewerProtectedApiPath("/api/health")).toBe(false);
  });

  it("lets middleware pass webhook and SSR paths without HTTP 401", async () => {
    const webhook = await middleware(
      new NextRequest("http://voltquote.local/api/webhooks/email/inbound", { method: "POST" }),
    );
    expect(webhook.status).not.toBe(401);
    expect(webhook.headers.get("x-middleware-next")).toBe("1");

    const whatsapp = await middleware(new NextRequest("http://voltquote.local/api/webhooks/whatsapp"));
    expect(whatsapp.status).not.toBe(401);

    const home = await middleware(new NextRequest("http://voltquote.local/"));
    expect(home.status).not.toBe(401);

    const entrar = await middleware(new NextRequest("http://voltquote.local/entrar"));
    expect(entrar.status).not.toBe(401);

    const health = await middleware(new NextRequest("http://voltquote.local/api/health"));
    expect(health.status).not.toBe(401);
    expect(health.headers.get("x-middleware-next")).toBe("1");
  });

  it("rejects unsigned email and WhatsApp POSTs under VERCEL=1 without falling back to viewer auth", async () => {
    const emailBody = JSON.stringify(postmarkPayload());
    const unsignedEmail = await emailPost(
      jsonRequest("http://voltquote.local/api/webhooks/email/inbound", emailBody),
    );
    expect(unsignedEmail.status).toBe(401);
    const emailError = await spanishError(unsignedEmail);
    expect(emailError.error?.code).toBe("WEBHOOK_UNAUTHORIZED");

    const waBody = JSON.stringify(whatsappTextPayload());
    const unsignedWa = await whatsappPost(
      jsonRequest("http://voltquote.local/api/webhooks/whatsapp", waBody),
    );
    expect(unsignedWa.status).toBe(401);
    const waError = await spanishError(unsignedWa);
    expect(waError.error?.code).toBe("WEBHOOK_UNAUTHORIZED");
  });

  it("rejects invalid provider signatures under VERCEL=1", async () => {
    const emailBody = JSON.stringify(postmarkPayload({ MessageID: "<ingress-bad@cliente.mx>" }));
    const invalidEmail = await emailPost(
      jsonRequest("http://voltquote.local/api/webhooks/email/inbound", emailBody, {
        "x-postmark-signature": "00".repeat(32),
      }),
    );
    expect(invalidEmail.status).toBe(401);
    expect((await spanishError(invalidEmail)).error?.code).toBe("WEBHOOK_UNAUTHORIZED");

    const waBody = JSON.stringify(whatsappTextPayload("wamid.BADSIG"));
    const invalidWa = await whatsappPost(
      jsonRequest("http://voltquote.local/api/webhooks/whatsapp", waBody, {
        "x-hub-signature-256": `sha256=${"ab".repeat(32)}`,
      }),
    );
    expect(invalidWa.status).toBe(401);
    expect((await spanishError(invalidWa)).error?.code).toBe("WEBHOOK_UNAUTHORIZED");
  });

  it("fails closed when webhook secrets are unset under VERCEL=1", async () => {
    delete process.env.RESEND_WEBHOOK_SECRET;
    const resendBody = JSON.stringify({ type: "email.received", data: { email_id: "email-nosecret" } });
    const resend = await emailPost(
      jsonRequest("http://voltquote.local/api/webhooks/email/inbound", resendBody, {
        "svix-id": "msg_nosecret",
        "svix-timestamp": String(Math.floor(Date.now() / 1000)),
        "svix-signature": "v1,AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
      }),
    );
    expect(resend.status).toBe(401);
    const resendUnconfigured = await spanishError(resend);
    expect(resendUnconfigured.error?.message).toMatch(/no configurado/i);
    expect(JSON.stringify(resendUnconfigured)).not.toMatch(
      /POSTMARK_WEBHOOK_SECRET|RESEND_WEBHOOK_SECRET|WHATSAPP_APP_SECRET|WHATSAPP_VERIFY_TOKEN/,
    );
    process.env.RESEND_WEBHOOK_SECRET = RESEND_SECRET;

    delete process.env.POSTMARK_WEBHOOK_SECRET;
    const emailBody = JSON.stringify(postmarkPayload({ MessageID: "<ingress-nosecret@cliente.mx>" }));
    const email = await emailPost(
      jsonRequest("http://voltquote.local/api/webhooks/email/inbound", emailBody, {
        "x-postmark-signature": postmarkSignature(emailBody),
      }),
    );
    expect(email.status).toBe(401);
    const emailUnconfigured = await spanishError(email);
    expect(emailUnconfigured.error?.message).toMatch(/no configurado/i);
    expect(JSON.stringify(emailUnconfigured)).not.toMatch(
      /POSTMARK_WEBHOOK_SECRET|RESEND_WEBHOOK_SECRET|WHATSAPP_APP_SECRET|WHATSAPP_VERIFY_TOKEN/,
    );

    delete process.env.WHATSAPP_APP_SECRET;
    const waBody = JSON.stringify(whatsappTextPayload("wamid.NOSECRET"));
    const wa = await whatsappPost(
      jsonRequest("http://voltquote.local/api/webhooks/whatsapp", waBody, {
        "x-hub-signature-256": whatsappSignature(waBody),
      }),
    );
    expect(wa.status).toBe(401);
    const waUnconfigured = await spanishError(wa);
    expect(waUnconfigured.error?.message).toMatch(/no configurado/i);
    expect(JSON.stringify(waUnconfigured)).not.toMatch(
      /POSTMARK_WEBHOOK_SECRET|RESEND_WEBHOOK_SECRET|WHATSAPP_APP_SECRET|WHATSAPP_VERIFY_TOKEN/,
    );
  });

  it("accepts a valid provider signature with no viewer cookie or identity header", async () => {
    const emailBody = JSON.stringify(postmarkPayload({ MessageID: "<ingress-ok@cliente.mx>" }));
    const email = await emailPost(
      jsonRequest("http://voltquote.local/api/webhooks/email/inbound", emailBody, {
        "x-postmark-signature": postmarkSignature(emailBody),
      }),
    );
    expect(email.status).toBe(200);
    const emailJson = (await email.json()) as { rfq_id: string; duplicate: boolean; channel: string };
    expect(emailJson.duplicate).toBe(false);
    expect(emailJson.channel).toBe("EMAIL");
    const workspace = await getWorkspace(await sandboxTenant(), emailJson.rfq_id);
    expect(workspace.rfq.channel).toBe("EMAIL");

    const waBody = JSON.stringify(whatsappTextPayload("wamid.INGRESS-OK"));
    const wa = await whatsappPost(
      jsonRequest("http://voltquote.local/api/webhooks/whatsapp", waBody, {
        "x-hub-signature-256": whatsappSignature(waBody),
      }),
    );
    expect(wa.status).toBe(200);
    const waJson = (await wa.json()) as { results: Array<{ rfq_id: string; duplicate: boolean }> };
    expect(waJson.results[0]?.duplicate).toBe(false);
  });

  it("does not let a demo session cookie authorize an unsigned webhook", async () => {
    const emailBody = JSON.stringify(postmarkPayload({ MessageID: "<ingress-cookie@cliente.mx>" }));
    const email = await emailPost(
      jsonRequest("http://voltquote.local/api/webhooks/email/inbound", emailBody, {
        cookie: demoCookie(),
      }),
    );
    expect(email.status).toBe(401);
    expect((await spanishError(email)).error?.code).toBe("WEBHOOK_UNAUTHORIZED");

    const waBody = JSON.stringify(whatsappTextPayload("wamid.COOKIE"));
    const wa = await whatsappPost(
      jsonRequest("http://voltquote.local/api/webhooks/whatsapp", waBody, {
        cookie: demoCookie(),
        "x-cursor-identity-v2": "not-a-provider-signature",
      }),
    );
    expect(wa.status).toBe(401);
    expect((await spanishError(wa)).error?.code).toBe("WEBHOOK_UNAUTHORIZED");
  });

  it("never authorizes webhook ingress through withTenant viewer fallback", async () => {
    const response = await withTenant(
      new Request("http://voltquote.local/api/webhooks/email/inbound", {
        headers: { cookie: demoCookie() },
      }),
      async () => json({ ok: true }),
    );
    expect(response.status).toBe(401);
    expect((await spanishError(response)).error?.code).toBe("UNAUTHENTICATED");
  });

  it("verifies the Meta GET challenge and rejects invalid or unset tokens with 403", async () => {
    const ok = await whatsappGet(
      new Request(
        `http://voltquote.local/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=${WA_VERIFY}&hub.challenge=reto-meta`,
      ),
    );
    expect(ok.status).toBe(200);
    expect(await ok.text()).toBe("reto-meta");

    const bad = await whatsappGet(
      new Request(
        "http://voltquote.local/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=reto-meta",
      ),
    );
    expect(bad.status).toBe(403);
    expect((await spanishError(bad)).error?.code).toBe("WEBHOOK_FORBIDDEN");

    delete process.env.WHATSAPP_VERIFY_TOKEN;
    const unset = await whatsappGet(
      new Request(
        `http://voltquote.local/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=${WA_VERIFY}&hub.challenge=reto-meta`,
      ),
    );
    expect(unset.status).toBe(403);
    const unsetBody = await spanishError(unset);
    expect(unsetBody.error?.message).toMatch(/no configurado/i);
    expect(JSON.stringify(unsetBody)).not.toMatch(
      /POSTMARK_WEBHOOK_SECRET|RESEND_WEBHOOK_SECRET|WHATSAPP_APP_SECRET|WHATSAPP_VERIFY_TOKEN/,
    );
  });

  it("keeps non-webhook APIs fail-closed under VERCEL=1 even when webhook headers are sent", async () => {
    const rfqs = await getRfqs(
      new Request("http://voltquote.local/api/rfqs", {
        headers: {
          "x-hub-signature-256": `sha256=${"cd".repeat(32)}`,
          "x-postmark-signature": "11".repeat(32),
          "svix-signature": "v1,ZmFrZQ==",
        },
      }),
    );
    expect(rfqs.status).toBe(401);
    const rfqsBody = await spanishError(rfqs);
    expect(rfqsBody.error?.code).toBe("UNAUTHENTICATED");

    const session = await getSession(
      new Request("http://voltquote.local/api/session", {
        headers: { cookie: `${DEMO_SESSION_COOKIE}=tampered` },
      }),
    );
    expect(session.status).toBe(401);
  });

  it("renders SSR signed-out identity without HTTP 401 under VERCEL=1", async () => {
    await expect(resolveViewerActor(new Headers())).rejects.toMatchObject({
      status: 401,
      code: "UNAUTHENTICATED",
    });

    const identityMarkup = renderToStaticMarkup(await ActorIdentity());
    expect(identityMarkup).toContain("Sin sesión");
    expect(identityMarkup).not.toMatch(/401/);

    const perdidas = await PerdidasPage();
    const perdidasMarkup = renderToStaticMarkup(perdidas);
    expect(perdidasMarkup).toContain("Inicia sesión");
    expect(perdidasMarkup).not.toMatch(/UNAUTHENTICATED/);
  });

  it("deduplicates provider retries and returns a Spanish 400 envelope for invalid payloads", async () => {
    const emailBody = JSON.stringify(postmarkPayload({ MessageID: "<ingress-dup@cliente.mx>" }));
    const headers = { "x-postmark-signature": postmarkSignature(emailBody) };
    const first = await emailPost(
      jsonRequest("http://voltquote.local/api/webhooks/email/inbound", emailBody, headers),
    );
    expect(first.status).toBe(200);
    const firstJson = (await first.json()) as { rfq_id: string };
    const second = await emailPost(
      jsonRequest("http://voltquote.local/api/webhooks/email/inbound", emailBody, headers),
    );
    expect(second.status).toBe(200);
    const secondJson = (await second.json()) as { duplicate: boolean; rfq_id: string };
    expect(secondJson.duplicate).toBe(true);
    expect(secondJson.rfq_id).toBe(firstJson.rfq_id);

    const invalidEmailBody = "{no-es-json";
    const invalidEmail = await emailPost(
      jsonRequest("http://voltquote.local/api/webhooks/email/inbound", invalidEmailBody, {
        "x-postmark-signature": postmarkSignature(invalidEmailBody),
      }),
    );
    expect(invalidEmail.status).toBe(400);
    const invalidEmailJson = await spanishError(invalidEmail);
    expect(invalidEmailJson.error?.code).toBe("VALIDATION_ERROR");
    expect(invalidEmailJson.error?.message).toMatch(/JSON/i);

    const invalidWaPayload = JSON.stringify({ object: "whatsapp_business_account", entry: "no-es-lista" });
    const invalidWa = await whatsappPost(
      jsonRequest("http://voltquote.local/api/webhooks/whatsapp", invalidWaPayload, {
        "x-hub-signature-256": whatsappSignature(invalidWaPayload),
      }),
    );
    expect(invalidWa.status).toBe(400);
    const invalidWaJson = await spanishError(invalidWa);
    expect(invalidWaJson.error?.code).toBe("VALIDATION_ERROR");
    expect(invalidWaJson.error?.message).toMatch(/WhatsApp|inválido/i);

    const resendBody = JSON.stringify({
      type: "email.received",
      data: {
        from: "compras@cliente.mx",
        to: ["cotizaciones+electrica-del-norte-demo@inbound.voltquote.mx"],
        message_id: "<ingress-resend@cliente.mx>",
        text: "3 pastillas QO de 20",
      },
    });
    const stale = Math.floor(Date.now() / 1000) - 1_000;
    const replayed = await emailPost(
      jsonRequest("http://voltquote.local/api/webhooks/email/inbound", resendBody, svixHeaders(resendBody, stale)),
    );
    expect(replayed.status).toBe(401);
    expect((await spanishError(replayed)).error?.message).toMatch(/ventana|firma/i);
  });

  it("keeps webhook route handlers free of hosted viewer auth imports", () => {
    const emailRoute = readFileSync(
      resolve(__dirname, "../../../app/api/webhooks/email/inbound/route.ts"),
      "utf8",
    );
    const waRoute = readFileSync(resolve(__dirname, "../../../app/api/webhooks/whatsapp/route.ts"), "utf8");
    for (const source of [emailRoute, waRoute]) {
      expect(source).not.toMatch(/withTenant|requireIdentity|resolveViewerActor|resolveDemoSessionActor/);
      expect(source).toMatch(/readSignedWebhookBytes/);
    }
  });
});
