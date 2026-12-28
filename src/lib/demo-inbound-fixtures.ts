import { AsyncLocalStorage } from "node:async_hooks";
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { SANDBOX_DISTRIBUTOR_ID } from "@voltquote/schema";
import { ApiError } from "./errors";

/**
 * Deterministic inbound fixtures for the demo tenant only.
 * They never skip webhook signature checks and never target another distributor.
 */

export const DEMO_FIXTURE_EMAIL_RECIPIENT =
  "cotizaciones+electrica-del-norte-demo@inbound.voltquote.mx";
export const DEMO_FIXTURE_EMAIL_SENDER = "compras.demo@cliente.invalid";
export const DEMO_FIXTURE_WHATSAPP_PHONE = "vq-demo-whatsapp-sandbox";
export const DEMO_FIXTURE_WHATSAPP_SENDER = "5218100000099";
export const DEMO_FIXTURE_VOICE_MEDIA_ID = "vq-demo-fixture-voice";
export const DEMO_FIXTURE_PHOTO_MEDIA_ID = "vq-demo-fixture-photo";
export const DEMO_FIXTURE_POSTMARK_SECRET = "voltquote-demo-fixture-postmark";
export const DEMO_FIXTURE_WHATSAPP_SECRET = "voltquote-demo-fixture-whatsapp";
export const DEMO_FIXTURE_RESEND_SECRET = `whsec_${Buffer.from("voltquote-demo-fixture-resend").toString("base64")}`;

export const DEMO_EMAIL_RFQ_TEXT = [
  "Buen día, me cotizan porfa:",
  "3 pastillas QO de 20",
  "100 metros del cable 12 negro THW Condumex rollo 100m",
].join("\n");

export const DEMO_VOICE_TRANSCRIPT = [
  "necesito tres pastillas QO de veinte",
  "y cien metros de cable doce negro THW Condumex",
].join(" ");

export const DEMO_PHOTO_LINES = [
  { rawLine: "3 pastillas QO de 20", description: "pastillas QO de 20", quantity: 3, unit: "pza" },
  {
    rawLine: "100 m cable 12 negro THW Condumex",
    description: "cable 12 negro THW Condumex",
    quantity: 100,
    unit: "m",
  },
] as const;

export const DEMO_EMAIL_CSV = ["Cantidad,U.M.,Descripcion", "3,PZA,pastilla QO 20A", "100,M,cable 12 negro THW Condumex"].join(
  "\n",
);

/** 1×1 JPEG so photo intake magic-byte checks pass without a live camera. */
export const DEMO_PHOTO_JPEG = Buffer.from(
  "ffd8ffe000104a46494600010100000100010000ffdb004300080606070605080707070909080a0c140d0c0b0b0c1912130f141d1a1f1e1d1a1c1c20242e2720222c231c1c2837292c30313434341f27393d38323c2e333432ffc0000b080001000101011100ffc40014000100000000000000000000000000000003ffc40014100100000000000000000000000000000000ffda0008010100003f007fffd9",
  "hex",
);

/** Placeholder Ogg bytes. Fixture transcription never decodes audio. */
export const DEMO_VOICE_OGG = Buffer.concat([Buffer.from("OggS"), Buffer.from("vq-demo-fixture-voice-note")]);

export type DemoInboundScenario = "email" | "whatsapp_voice" | "whatsapp_photo";

export interface DemoFixtureMedia {
  buffer: Buffer;
  mime: string;
  filename?: string;
}

interface DemoFixtureScope {
  distributor_id: string;
}

const demoFixtureAls = new AsyncLocalStorage<DemoFixtureScope>();

function isVercelDeploy(): boolean {
  return Boolean(process.env.VERCEL?.trim() || process.env.VERCEL_ENV?.trim());
}

/**
 * Production-parity file-store servers (Playwright `next start`) may use
 * deterministic webhook secrets when the real provider secrets are unset.
 * Vitest keeps NODE_ENV=test, so missing-secret webhook checks stay fail-closed.
 * Hosted Vercel never takes this path.
 */
export function demoInboundFixtureHarnessEnabled(): boolean {
  if (isVercelDeploy()) return false;
  if (process.env.VOLTQUOTE_STORE?.trim() !== "file") return false;
  return process.env.NODE_ENV === "production";
}

export function demoFixtureEmailSecret(): string | undefined {
  return demoInboundFixtureHarnessEnabled() ? DEMO_FIXTURE_POSTMARK_SECRET : undefined;
}

export function demoFixtureResendSecret(): string | undefined {
  return demoInboundFixtureHarnessEnabled() ? DEMO_FIXTURE_RESEND_SECRET : undefined;
}

export function demoFixtureWhatsAppSecret(): string | undefined {
  return demoInboundFixtureHarnessEnabled() ? DEMO_FIXTURE_WHATSAPP_SECRET : undefined;
}

export function resolveDemoPostmarkSecret(): string {
  const configured = process.env.POSTMARK_WEBHOOK_SECRET?.trim() ?? "";
  if (configured) return configured;
  const fallback = demoFixtureEmailSecret();
  if (fallback) return fallback;
  throw new ApiError(
    503,
    "WEBHOOK_UNCONFIGURED",
    "No se puede simular el correo: falta la firma del webhook. Pide al administrador que configure el canal.",
  );
}

export function resolveDemoWhatsAppSecret(): string {
  const configured = process.env.WHATSAPP_APP_SECRET?.trim() ?? "";
  if (configured) return configured;
  const fallback = demoFixtureWhatsAppSecret();
  if (fallback) return fallback;
  throw new ApiError(
    503,
    "WEBHOOK_UNCONFIGURED",
    "No se puede simular WhatsApp: falta la firma del webhook. Pide al administrador que configure el canal.",
  );
}

export function resolveDemoWhatsAppPhoneNumberId(): string {
  const configured = process.env.WHATSAPP_PHONE_NUMBER_ID?.trim() ?? "";
  if (configured) return configured;
  if (demoInboundFixtureHarnessEnabled()) return DEMO_FIXTURE_WHATSAPP_PHONE;
  throw new ApiError(
    503,
    "WHATSAPP_UNCONFIGURED",
    "No se puede simular WhatsApp: falta el número receptor de la demo. Pide al administrador que configure el canal.",
  );
}

export function assertDemoSimulatorTenant(distributorId: string): void {
  if (distributorId.trim().toLowerCase() !== SANDBOX_DISTRIBUTOR_ID) {
    throw new ApiError(
      403,
      "DEMO_SIMULATOR_FORBIDDEN",
      "El simulador solo funciona en Distribuidora Eléctrica del Norte — Demo.",
    );
  }
}

export function isDemoFixtureMediaId(mediaId: string | null | undefined): boolean {
  const id = mediaId?.trim() ?? "";
  return id === DEMO_FIXTURE_VOICE_MEDIA_ID || id === DEMO_FIXTURE_PHOTO_MEDIA_ID;
}

export function lookupDemoFixtureMedia(mediaId: string): DemoFixtureMedia | null {
  if (mediaId === DEMO_FIXTURE_VOICE_MEDIA_ID) {
    return { buffer: Buffer.from(DEMO_VOICE_OGG), mime: "audio/ogg", filename: "nota-voz-demo.ogg" };
  }
  if (mediaId === DEMO_FIXTURE_PHOTO_MEDIA_ID) {
    return { buffer: Buffer.from(DEMO_PHOTO_JPEG), mime: "image/jpeg", filename: "lista-demo.jpg" };
  }
  return null;
}

export function isDemoVoiceFixtureBuffer(buffer: Buffer): boolean {
  return buffer.equals(DEMO_VOICE_OGG);
}

export function isDemoPhotoFixtureBuffer(buffer: Buffer): boolean {
  return buffer.equals(DEMO_PHOTO_JPEG);
}

export function currentDemoFixtureScope(): DemoFixtureScope | undefined {
  return demoFixtureAls.getStore();
}

export function assertDemoFixtureScope(): DemoFixtureScope {
  const scope = demoFixtureAls.getStore();
  if (!scope || scope.distributor_id !== SANDBOX_DISTRIBUTOR_ID) {
    throw new ApiError(
      403,
      "DEMO_FIXTURE_FORBIDDEN",
      "Los medios de prueba solo se aceptan en la demo de Distribuidora Eléctrica del Norte.",
    );
  }
  return scope;
}

export async function withDemoFixtureInbound<T>(distributorId: string, fn: () => Promise<T>): Promise<T> {
  return demoFixtureAls.run({ distributor_id: distributorId }, fn);
}

export function demoPhotoFixtureLines(): Array<{
  description: string;
  quantity: number | null;
  unit: string | null;
  rawLine: string;
  confidence: number;
  region: null;
}> {
  return DEMO_PHOTO_LINES.map((line) => ({
    description: line.description,
    quantity: line.quantity,
    unit: line.unit,
    rawLine: line.rawLine,
    confidence: 0.96,
    region: null,
  }));
}

export function signPostmarkFixture(body: string, secret: string): string {
  return createHmac("sha256", secret).update(body).digest("hex");
}

export function signWhatsAppFixture(body: string, secret: string): string {
  return `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
}

export function signaturesMatch(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  if (a.length === 0 || a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export function buildDemoEmailFixture(nonce = randomUUID()): {
  body: string;
  headers: Record<string, string>;
  messageId: string;
} {
  const messageId = `<ux-live-02-${nonce}@demo.voltquote.invalid>`;
  const payload = {
    From: DEMO_FIXTURE_EMAIL_SENDER,
    FromFull: { Email: DEMO_FIXTURE_EMAIL_SENDER },
    To: DEMO_FIXTURE_EMAIL_RECIPIENT,
    OriginalRecipient: DEMO_FIXTURE_EMAIL_RECIPIENT,
    Subject: "Solicitud demo mostrador",
    MessageID: messageId,
    TextBody: `${DEMO_EMAIL_RFQ_TEXT}\nRef ${nonce}`,
    HtmlBody: "",
    Headers: [
      { Name: "Message-ID", Value: messageId },
      { Name: "In-Reply-To", Value: "" },
    ],
    Attachments: [
      {
        Name: "lista-demo.csv",
        Content: Buffer.from(DEMO_EMAIL_CSV, "utf8").toString("base64"),
        ContentType: "text/csv",
        ContentLength: Buffer.byteLength(DEMO_EMAIL_CSV),
      },
    ],
  };
  const body = JSON.stringify(payload);
  return {
    body,
    messageId,
    headers: {
      "content-type": "application/json",
      "x-postmark-signature": signPostmarkFixture(body, resolveDemoPostmarkSecret()),
    },
  };
}

function whatsappEnvelope(message: Record<string, unknown>, phoneNumberId: string) {
  return {
    object: "whatsapp_business_account",
    entry: [
      {
        id: "demo-waba",
        changes: [
          {
            field: "messages",
            value: {
              messaging_product: "whatsapp",
              metadata: {
                display_phone_number: "5215550001111",
                phone_number_id: phoneNumberId,
              },
              messages: [message],
            },
          },
        ],
      },
    ],
  };
}

export function buildDemoWhatsAppVoiceFixture(nonce = randomUUID()): {
  body: string;
  headers: Record<string, string>;
  messageId: string;
} {
  const phoneNumberId = resolveDemoWhatsAppPhoneNumberId();
  const messageId = `wamid.demo.voice.${nonce}`;
  const payload = whatsappEnvelope(
    {
      from: DEMO_FIXTURE_WHATSAPP_SENDER,
      id: messageId,
      timestamp: "1710000000",
      type: "audio",
      audio: {
        id: DEMO_FIXTURE_VOICE_MEDIA_ID,
        mime_type: "audio/ogg",
        voice: true,
      },
    },
    phoneNumberId,
  );
  const body = JSON.stringify(payload);
  return {
    body,
    messageId,
    headers: {
      "content-type": "application/json",
      "x-hub-signature-256": signWhatsAppFixture(body, resolveDemoWhatsAppSecret()),
    },
  };
}

export function buildDemoWhatsAppPhotoFixture(nonce = randomUUID()): {
  body: string;
  headers: Record<string, string>;
  messageId: string;
} {
  const phoneNumberId = resolveDemoWhatsAppPhoneNumberId();
  const messageId = `wamid.demo.photo.${nonce}`;
  const payload = whatsappEnvelope(
    {
      from: DEMO_FIXTURE_WHATSAPP_SENDER,
      id: messageId,
      timestamp: "1710000000",
      type: "image",
      image: {
        id: DEMO_FIXTURE_PHOTO_MEDIA_ID,
        mime_type: "image/jpeg",
      },
    },
    phoneNumberId,
  );
  const body = JSON.stringify(payload);
  return {
    body,
    messageId,
    headers: {
      "content-type": "application/json",
      "x-hub-signature-256": signWhatsAppFixture(body, resolveDemoWhatsAppSecret()),
    },
  };
}

export function buildDemoInboundFixture(scenario: DemoInboundScenario): {
  body: string;
  headers: Record<string, string>;
  messageId: string;
  path: "/api/webhooks/email/inbound" | "/api/webhooks/whatsapp";
} {
  if (scenario === "email") {
    return { ...buildDemoEmailFixture(), path: "/api/webhooks/email/inbound" };
  }
  if (scenario === "whatsapp_voice") {
    return { ...buildDemoWhatsAppVoiceFixture(), path: "/api/webhooks/whatsapp" };
  }
  return { ...buildDemoWhatsAppPhotoFixture(), path: "/api/webhooks/whatsapp" };
}
