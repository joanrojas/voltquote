import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as whatsappGet, POST as whatsappPost } from "../../app/api/webhooks/whatsapp/route";
import {
  inspectWhatsAppCloudReadiness,
  isWhatsAppLiveSmokeEnabled,
  readinessOmitsSecretValues,
  WHATSAPP_CLOUD_ENV_KEYS,
} from "../src/lib/inbound/whatsapp-config";
import { MAX_UPLOAD_BYTES } from "../src/lib/upload-limits";
import { resetAll } from "./helpers";

const WA_SECRET = "wa01-app-secret-value";
const WA_VERIFY = "wa01-verify-token-value";
const WA_PHONE = "phone-sandbox-1";
const WA_ACCESS = "wa01-access-token-value";

const ORIGINAL_ENV = {
  WHATSAPP_APP_SECRET: process.env.WHATSAPP_APP_SECRET,
  WHATSAPP_VERIFY_TOKEN: process.env.WHATSAPP_VERIFY_TOKEN,
  WHATSAPP_PHONE_NUMBER_ID: process.env.WHATSAPP_PHONE_NUMBER_ID,
  WHATSAPP_ACCESS_TOKEN: process.env.WHATSAPP_ACCESS_TOKEN,
  WHATSAPP_LIVE_SMOKE: process.env.WHATSAPP_LIVE_SMOKE,
  WHATSAPP_GRAPH_VERSION: process.env.WHATSAPP_GRAPH_VERSION,
  BAILEYS_SESSION: process.env.BAILEYS_SESSION,
  EVOLUTION_API_URL: process.env.EVOLUTION_API_URL,
};

const HOST_LIVE_SMOKE_ENABLED = isWhatsAppLiveSmokeEnabled({ ...ORIGINAL_ENV });

function restoreEnv(name: keyof typeof ORIGINAL_ENV, value: string | undefined) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

function applyReadyEnv() {
  process.env.WHATSAPP_APP_SECRET = WA_SECRET;
  process.env.WHATSAPP_VERIFY_TOKEN = WA_VERIFY;
  process.env.WHATSAPP_PHONE_NUMBER_ID = WA_PHONE;
  process.env.WHATSAPP_ACCESS_TOKEN = WA_ACCESS;
  delete process.env.WHATSAPP_LIVE_SMOKE;
  delete process.env.BAILEYS_SESSION;
  delete process.env.EVOLUTION_API_URL;
}

function whatsappSignature(body: string, secret = WA_SECRET): string {
  return `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
}

function jsonRequest(url: string, body: string, headers: Record<string, string> = {}): Request {
  return new Request(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body,
  });
}

function whatsappTextPayload(id = "wamid.WA01") {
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

async function spanishError(response: Response) {
  const body = (await response.json()) as { error?: { code?: string; message?: string } };
  expect(body.error?.code).toBeTruthy();
  expect(body.error?.message).toMatch(/[A-Za-záéíóúñÁÉÍÓÚÑ]/);
  return body;
}

function assertNoSecretLeak(payload: unknown) {
  const serialized = JSON.stringify(payload);
  expect(serialized).not.toContain(WA_SECRET);
  expect(serialized).not.toContain(WA_VERIFY);
  expect(serialized).not.toContain(WA_ACCESS);
}

describe("WA-01 official Meta WhatsApp Cloud API readiness and webhook", () => {
  beforeEach(() => {
    resetAll();
    applyReadyEnv();
  });

  afterEach(() => {
    for (const [key, value] of Object.entries(ORIGINAL_ENV)) {
      restoreEnv(key as keyof typeof ORIGINAL_ENV, value);
    }
    vi.restoreAllMocks();
  });

  it("reports config presence without logging or returning secret values", () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const ready = inspectWhatsAppCloudReadiness();
    expect(ready.provider).toBe("meta_whatsapp_business_cloud_api");
    expect(ready.unofficial_clients_forbidden).toBe(true);
    expect(ready.webhook_ready).toBe(true);
    expect(ready.routing_ready).toBe(true);
    expect(ready.media_ready).toBe(true);
    expect(ready.sandbox_ready).toBe(true);
    expect(ready.live_smoke_enabled).toBe(false);
    expect(ready.whatsapp_cloud_gate).toBe("pending");
    expect(ready.missing).toEqual([]);
    expect(ready.present).toEqual({
      WHATSAPP_VERIFY_TOKEN: true,
      WHATSAPP_APP_SECRET: true,
      WHATSAPP_PHONE_NUMBER_ID: true,
      WHATSAPP_ACCESS_TOKEN: true,
    });
    expect(readinessOmitsSecretValues(ready)).toBe(true);
    assertNoSecretLeak(ready);
    expect(ready.diagnostics.join(" ")).toMatch(/WHATSAPP-CLOUD|sandbox oficial/i);

    for (const spy of [info, log, warn, error]) {
      for (const call of spy.mock.calls) {
        assertNoSecretLeak(call);
      }
    }
  });

  it("fails closed with Spanish diagnostics when Cloud API credentials are absent", () => {
    for (const key of WHATSAPP_CLOUD_ENV_KEYS) {
      delete process.env[key];
    }
    const missing = inspectWhatsAppCloudReadiness();
    expect(missing.sandbox_ready).toBe(false);
    expect(missing.webhook_ready).toBe(false);
    expect(missing.live_smoke_enabled).toBe(false);
    expect(missing.missing).toEqual([...WHATSAPP_CLOUD_ENV_KEYS]);
    expect(missing.diagnostics.join(" ")).toMatch(/WHATSAPP_VERIFY_TOKEN/);
    expect(missing.diagnostics.join(" ")).toMatch(/WHATSAPP_APP_SECRET/);
    expect(missing.diagnostics.join(" ")).toMatch(/WHATSAPP_PHONE_NUMBER_ID/);
    expect(missing.diagnostics.join(" ")).toMatch(/WHATSAPP_ACCESS_TOKEN/);
    expect(readinessOmitsSecretValues(missing)).toBe(true);
    assertNoSecretLeak(missing);
  });

  it("keeps live Meta sandbox smoke gated until credentials and WHATSAPP_LIVE_SMOKE=1", () => {
    expect(isWhatsAppLiveSmokeEnabled()).toBe(false);

    delete process.env.WHATSAPP_ACCESS_TOKEN;
    process.env.WHATSAPP_LIVE_SMOKE = "1";
    expect(isWhatsAppLiveSmokeEnabled()).toBe(false);

    applyReadyEnv();
    process.env.WHATSAPP_LIVE_SMOKE = "1";
    expect(isWhatsAppLiveSmokeEnabled()).toBe(true);
  });

  it("does not call the live Graph API when smoke credentials are absent", async () => {
    applyReadyEnv();
    delete process.env.WHATSAPP_LIVE_SMOKE;
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    expect(isWhatsAppLiveSmokeEnabled()).toBe(false);
    if (isWhatsAppLiveSmokeEnabled()) {
      await fetch("https://graph.facebook.com/v21.0/should-not-run");
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("rejects unofficial WhatsApp client configuration fail-closed", async () => {
    process.env.BAILEYS_SESSION = "qr-session-should-never-run";
    const readiness = inspectWhatsAppCloudReadiness();
    expect(readiness.sandbox_ready).toBe(false);
    expect(readiness.unofficial_env).toContain("BAILEYS_SESSION");
    expect(JSON.stringify(readiness)).not.toContain("qr-session-should-never-run");

    const challenge = await whatsappGet(
      new Request(
        `http://voltquote.local/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=${WA_VERIFY}&hub.challenge=abc123`,
      ),
    );
    expect(challenge.status).toBe(403);
    const challengeError = await spanishError(challenge);
    expect(challengeError.error?.code).toBe("WHATSAPP_UNOFFICIAL_FORBIDDEN");
    expect(JSON.stringify(challengeError)).not.toContain("qr-session-should-never-run");

    const body = JSON.stringify(whatsappTextPayload("wamid.UNOFFICIAL"));
    const post = await whatsappPost(
      jsonRequest("http://voltquote.local/api/webhooks/whatsapp", body, {
        "x-hub-signature-256": whatsappSignature(body),
      }),
    );
    expect(post.status).toBe(403);
    expect((await spanishError(post)).error?.code).toBe("WHATSAPP_UNOFFICIAL_FORBIDDEN");
  });

  it("accepts a valid Meta GET challenge and rejects invalid verification queries", async () => {
    const ok = await whatsappGet(
      new Request(
        `http://voltquote.local/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=${WA_VERIFY}&hub.challenge=reto-wa01`,
      ),
    );
    expect(ok.status).toBe(200);
    expect(await ok.text()).toBe("reto-wa01");

    const badToken = await whatsappGet(
      new Request(
        "http://voltquote.local/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=reto-wa01",
      ),
    );
    expect(badToken.status).toBe(403);
    expect((await spanishError(badToken)).error?.code).toBe("WEBHOOK_FORBIDDEN");

    const badMode = await whatsappGet(
      new Request(
        `http://voltquote.local/api/webhooks/whatsapp?hub.mode=unsubscribe&hub.verify_token=${WA_VERIFY}&hub.challenge=reto-wa01`,
      ),
    );
    expect(badMode.status).toBe(400);
    expect((await spanishError(badMode)).error?.code).toBe("VALIDATION_ERROR");

    const missingChallenge = await whatsappGet(
      new Request(
        `http://voltquote.local/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=${WA_VERIFY}`,
      ),
    );
    expect(missingChallenge.status).toBe(400);
    expect((await spanishError(missingChallenge)).error?.message).toMatch(/verificación|inválida/i);
  });

  it("fails closed on GET when WHATSAPP_VERIFY_TOKEN is unset", async () => {
    delete process.env.WHATSAPP_VERIFY_TOKEN;
    const unset = await whatsappGet(
      new Request(
        `http://voltquote.local/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=${WA_VERIFY}&hub.challenge=reto-wa01`,
      ),
    );
    expect(unset.status).toBe(403);
    const body = await spanishError(unset);
    expect(body.error?.message).toMatch(/no configurado/i);
    expect(JSON.stringify(body)).not.toContain(WA_VERIFY);
    expect(JSON.stringify(body)).not.toMatch(/WHATSAPP_VERIFY_TOKEN|WHATSAPP_APP_SECRET/);
  });

  it("accepts a valid X-Hub-Signature-256 and rejects missing or tampered signatures", async () => {
    const body = JSON.stringify(whatsappTextPayload("wamid.SIG-OK"));
    const valid = await whatsappPost(
      jsonRequest("http://voltquote.local/api/webhooks/whatsapp", body, {
        "x-hub-signature-256": whatsappSignature(body),
      }),
    );
    expect(valid.status).toBe(200);

    const missing = await whatsappPost(jsonRequest("http://voltquote.local/api/webhooks/whatsapp", body));
    expect(missing.status).toBe(401);
    expect((await spanishError(missing)).error?.code).toBe("WEBHOOK_UNAUTHORIZED");

    const tamperedBody = JSON.stringify(whatsappTextPayload("wamid.SIG-TAMPER"));
    const tampered = await whatsappPost(
      jsonRequest("http://voltquote.local/api/webhooks/whatsapp", tamperedBody, {
        "x-hub-signature-256": whatsappSignature(body),
      }),
    );
    expect(tampered.status).toBe(401);
    expect((await spanishError(tampered)).error?.code).toBe("WEBHOOK_UNAUTHORIZED");

    const truncated = await whatsappPost(
      jsonRequest("http://voltquote.local/api/webhooks/whatsapp", body, {
        "x-hub-signature-256": "sha256=abcd",
      }),
    );
    expect(truncated.status).toBe(401);
  });

  it("fails closed on POST when WHATSAPP_APP_SECRET is unset", async () => {
    delete process.env.WHATSAPP_APP_SECRET;
    const body = JSON.stringify(whatsappTextPayload("wamid.NOSECRET"));
    const response = await whatsappPost(
      jsonRequest("http://voltquote.local/api/webhooks/whatsapp", body, {
        "x-hub-signature-256": whatsappSignature(body),
      }),
    );
    expect(response.status).toBe(401);
    const envelope = await spanishError(response);
    expect(envelope.error?.message).toMatch(/no configurado/i);
    expect(JSON.stringify(envelope)).not.toContain(WA_SECRET);
    expect(JSON.stringify(envelope)).not.toMatch(/WHATSAPP_APP_SECRET|WHATSAPP_VERIFY_TOKEN/);
  });

  it("rejects WhatsApp POST bodies over 5 MB even without Content-Length", async () => {
    const payload = Buffer.alloc(MAX_UPLOAD_BYTES + 1, 65);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(payload);
        controller.close();
      },
    });
    const request = new Request("http://voltquote.local/api/webhooks/whatsapp", {
      method: "POST",
      body: stream,
      duplex: "half",
    } as RequestInit);
    expect(request.headers.get("content-length")).toBeNull();
    const response = await whatsappPost(request);
    expect(response.status).toBe(413);
    expect((await spanishError(response)).error?.code).toBe("PAYLOAD_TOO_LARGE");
  });

  it("rejects unofficial webhook objects and invalid JSON with Spanish 400 envelopes", async () => {
    const unofficial = JSON.stringify({ object: "page", entry: [] });
    const unofficialResponse = await whatsappPost(
      jsonRequest("http://voltquote.local/api/webhooks/whatsapp", unofficial, {
        "x-hub-signature-256": whatsappSignature(unofficial),
      }),
    );
    expect(unofficialResponse.status).toBe(400);
    expect((await spanishError(unofficialResponse)).error?.message).toMatch(/oficial|Cloud API/i);

    const missingObject = JSON.stringify({ entry: [] });
    const missingObjectResponse = await whatsappPost(
      jsonRequest("http://voltquote.local/api/webhooks/whatsapp", missingObject, {
        "x-hub-signature-256": whatsappSignature(missingObject),
      }),
    );
    expect(missingObjectResponse.status).toBe(400);

    const invalidJson = "{no-es-json";
    const invalid = await whatsappPost(
      jsonRequest("http://voltquote.local/api/webhooks/whatsapp", invalidJson, {
        "x-hub-signature-256": whatsappSignature(invalidJson),
      }),
    );
    expect(invalid.status).toBe(400);
    expect((await spanishError(invalid)).error?.message).toMatch(/JSON/i);
  });

  it("keeps unofficial WhatsApp clients out of package manifests", () => {
    const manifests = [
      resolve(__dirname, "../../../package.json"),
      resolve(__dirname, "../../../apps/web/package.json"),
      resolve(__dirname, "../../../package-lock.json"),
    ];
    const forbidden = /baileys|evolution-api|whatsapp-web\.js|wppconnect|venom-bot|@whiskeysockets/i;
    for (const file of manifests) {
      expect(readFileSync(file, "utf8")).not.toMatch(forbidden);
    }
  });

  it("keeps P1-WA gated on WHATSAPP-CLOUD and does not treat sandbox setup as live send", () => {
    const backlog = JSON.parse(readFileSync(resolve(__dirname, "../../../roadmap/BACKLOG.json"), "utf8")) as {
      gates: Array<{ id: string; status: string }>;
      tasks: Array<{ id: string; status: string; gates?: string[]; evidence?: string[] }>;
    };
    const gate = backlog.gates.find((entry) => entry.id === "WHATSAPP-CLOUD");
    const live = backlog.tasks.find((entry) => entry.id === "P1-WA");
    const sandbox = backlog.tasks.find((entry) => entry.id === "WA-01");
    expect(gate?.status).toBe("pending");
    expect(live?.gates).toContain("WHATSAPP-CLOUD");
    expect(live?.status).not.toBe("done");
    expect(sandbox?.status).toBe("done");
    expect(sandbox?.evidence?.join(" ")).toMatch(/WHATSAPP-CLOUD remains pending/);
    expect(sandbox?.evidence?.join(" ")).toMatch(/\+1 \(555\) 634-7164/);
    expect(sandbox?.evidence?.join(" ")).not.toMatch(/EAAG[A-Za-z0-9]+/);
  });
});

describe.skipIf(!HOST_LIVE_SMOKE_ENABLED)("WA-01 live Meta sandbox smoke", () => {
  it("reads the official Cloud API test phone number metadata without logging secrets", async () => {
    const phoneNumberId = ORIGINAL_ENV.WHATSAPP_PHONE_NUMBER_ID?.trim() ?? "";
    const accessToken = ORIGINAL_ENV.WHATSAPP_ACCESS_TOKEN?.trim() ?? "";
    const version = ORIGINAL_ENV.WHATSAPP_GRAPH_VERSION?.trim() || "v21.0";
    expect(phoneNumberId).toBeTruthy();
    expect(accessToken).toBeTruthy();

    const response = await fetch(
      `https://graph.facebook.com/${version}/${encodeURIComponent(phoneNumberId)}?fields=id,display_phone_number`,
      { headers: { Authorization: `Bearer ${accessToken}` } },
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as { id?: string };
    expect(body.id).toBe(phoneNumberId);
    expect(JSON.stringify(body)).not.toContain(accessToken);
  });
});
