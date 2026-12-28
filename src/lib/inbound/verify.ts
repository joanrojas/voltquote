import { createHmac, timingSafeEqual } from "node:crypto";
import {
  demoFixtureEmailSecret,
  demoFixtureResendSecret,
  demoFixtureWhatsAppSecret,
} from "../demo-inbound-fixtures";
import { ApiError } from "../errors";
import { assertOfficialWhatsAppCloudOnly, parseWhatsAppChallengeQuery } from "./whatsapp-config";

const SVIX_TOLERANCE_SECONDS = 300;
const UNAUTHORIZED = "Firma de webhook inválida o ausente";

export function unauthorizedWebhook(message = UNAUTHORIZED): ApiError {
  return new ApiError(401, "WEBHOOK_UNAUTHORIZED", message);
}

export function forbiddenWebhook(message = UNAUTHORIZED): ApiError {
  return new ApiError(403, "WEBHOOK_FORBIDDEN", message);
}

function headerValue(headers: Headers, name: string): string | null {
  const value = headers.get(name);
  if (value === null) return null;
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

function timingSafeEqualBytes(left: Buffer, right: Buffer): boolean {
  if (left.length === 0 || right.length === 0) return false;
  if (left.length !== right.length) {
    timingSafeEqual(left, left);
    return false;
  }
  return timingSafeEqual(left, right);
}

export function timingSafeEqualText(left: string, right: string): boolean {
  return timingSafeEqualBytes(Buffer.from(left), Buffer.from(right));
}

function hmacSha256(secret: Buffer | string, payload: Buffer | string): Buffer {
  return createHmac("sha256", secret).update(payload).digest();
}

function decodeFlexibleDigest(value: string): Buffer | null {
  const trimmed = value.trim();
  if (/^[0-9a-f]+$/i.test(trimmed) && trimmed.length % 2 === 0) {
    return Buffer.from(trimmed, "hex");
  }
  try {
    const decoded = Buffer.from(trimmed, "base64");
    return decoded.length > 0 ? decoded : null;
  } catch {
    return null;
  }
}

const WEBHOOK_UNCONFIGURED = "Webhook no configurado. Contacta al administrador.";

function requireSecret(value: string | undefined, fixtureFallback?: string): string {
  const secret = value?.trim() ?? "";
  if (secret) return secret;
  const fallback = fixtureFallback?.trim() ?? "";
  if (fallback) return fallback;
  throw unauthorizedWebhook(WEBHOOK_UNCONFIGURED);
}

function verifyHmacDigest(rawBody: Uint8Array, secret: string, provided: string): boolean {
  const expected = hmacSha256(secret, Buffer.from(rawBody));
  const candidate = decodeFlexibleDigest(provided.replace(/^sha256=/i, ""));
  if (!candidate) return false;
  return timingSafeEqualBytes(expected, candidate);
}

function svixSecretBytes(secret: string): Buffer {
  const raw = secret.startsWith("whsec_") ? secret.slice("whsec_".length) : secret;
  const decoded = Buffer.from(raw, "base64");
  if (decoded.length === 0) {
    throw unauthorizedWebhook("Secreto Svix inválido");
  }
  return decoded;
}

function headerAny(headers: Headers, names: string[]): string | null {
  for (const name of names) {
    const value = headerValue(headers, name);
    if (value) return value;
  }
  return null;
}

export function verifySvixSignature(args: {
  rawBody: Uint8Array;
  headers: Headers;
  secret: string;
  nowSeconds?: number;
}): void {
  const id = headerAny(args.headers, ["svix-id", "webhook-id"]);
  const timestamp = headerAny(args.headers, ["svix-timestamp", "webhook-timestamp"]);
  const signatureHeader = headerAny(args.headers, ["svix-signature", "webhook-signature"]);
  if (!id || !timestamp || !signatureHeader) {
    throw unauthorizedWebhook();
  }

  if (!/^\d+$/.test(timestamp)) {
    throw unauthorizedWebhook("Timestamp de webhook inválido");
  }
  const ts = Number(timestamp);
  const now = args.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (Math.abs(now - ts) > SVIX_TOLERANCE_SECONDS) {
    throw unauthorizedWebhook("Timestamp de webhook fuera de la ventana permitida");
  }

  const signed = Buffer.concat([
    Buffer.from(`${id}.${timestamp}.`, "utf8"),
    Buffer.from(args.rawBody),
  ]);
  const expected = hmacSha256(svixSecretBytes(args.secret), signed);
  const parts = signatureHeader.split(/\s+/).filter(Boolean);
  let matched = false;
  for (const part of parts) {
    const comma = part.indexOf(",");
    const version = comma >= 0 ? part.slice(0, comma) : "";
    const digest = comma >= 0 ? part.slice(comma + 1) : part;
    if (version && version !== "v1") continue;
    const candidate = decodeFlexibleDigest(digest);
    if (candidate && timingSafeEqualBytes(expected, candidate)) {
      matched = true;
    }
  }
  if (!matched) throw unauthorizedWebhook();
}

function postmarkProvidedSecret(headers: Headers): string | null {
  const dedicated =
    headerValue(headers, "x-postmark-webhook-secret") ??
    headerValue(headers, "x-voltquote-webhook-secret");
  if (dedicated) return dedicated;

  const authorization = headerValue(headers, "authorization");
  if (!authorization) return null;
  if (/^bearer\s+/i.test(authorization)) {
    return authorization.replace(/^bearer\s+/i, "").trim() || null;
  }
  if (/^basic\s+/i.test(authorization)) {
    try {
      const decoded = Buffer.from(authorization.replace(/^basic\s+/i, ""), "base64").toString("utf8");
      const colon = decoded.indexOf(":");
      return colon >= 0 ? decoded.slice(colon + 1) : decoded;
    } catch {
      return null;
    }
  }
  return null;
}

export function verifyPostmarkWebhook(args: {
  rawBody: Uint8Array;
  headers: Headers;
  secret: string;
}): void {
  const hmacHeader =
    headerValue(args.headers, "x-postmark-signature") ??
    headerValue(args.headers, "x-webhook-signature");
  if (hmacHeader) {
    if (!verifyHmacDigest(args.rawBody, args.secret, hmacHeader)) {
      throw unauthorizedWebhook();
    }
    return;
  }

  const provided = postmarkProvidedSecret(args.headers);
  if (!provided || !timingSafeEqualText(provided, args.secret)) {
    throw unauthorizedWebhook();
  }
}

export function verifyEmailWebhook(rawBody: Uint8Array, headers: Headers): "postmark" | "resend" {
  const svixId = headerAny(headers, ["svix-id", "webhook-id"]);
  if (svixId) {
    const secret = requireSecret(process.env.RESEND_WEBHOOK_SECRET, demoFixtureResendSecret());
    verifySvixSignature({ rawBody, headers, secret });
    return "resend";
  }

  const secret = requireSecret(process.env.POSTMARK_WEBHOOK_SECRET, demoFixtureEmailSecret());
  verifyPostmarkWebhook({ rawBody, headers, secret });
  return "postmark";
}

export function verifyWhatsAppSignature(rawBody: Uint8Array, headers: Headers): void {
  assertOfficialWhatsAppCloudOnly();
  const secret = requireSecret(process.env.WHATSAPP_APP_SECRET, demoFixtureWhatsAppSecret());
  const header = headerValue(headers, "x-hub-signature-256");
  if (!header || !/^sha256=/i.test(header)) {
    throw unauthorizedWebhook();
  }
  const providedHex = header.slice("sha256=".length).trim();
  if (!/^[0-9a-f]+$/i.test(providedHex) || providedHex.length !== 64) {
    throw unauthorizedWebhook();
  }
  const expected = hmacSha256(secret, Buffer.from(rawBody));
  const provided = Buffer.from(providedHex, "hex");
  if (!timingSafeEqualBytes(expected, provided)) {
    throw unauthorizedWebhook();
  }
}

function requireChallengeSecret(value: string | undefined): string {
  const secret = value?.trim() ?? "";
  if (!secret) {
    throw forbiddenWebhook(WEBHOOK_UNCONFIGURED);
  }
  return secret;
}

export function verifyWhatsAppChallenge(url: URL): string {
  assertOfficialWhatsAppCloudOnly();
  const expected = requireChallengeSecret(process.env.WHATSAPP_VERIFY_TOKEN);
  const query = parseWhatsAppChallengeQuery(url);
  if (!timingSafeEqualText(query["hub.verify_token"], expected)) {
    throw forbiddenWebhook("Token de verificación de WhatsApp inválido");
  }
  return query["hub.challenge"];
}
