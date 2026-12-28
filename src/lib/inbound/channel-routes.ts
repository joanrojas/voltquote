import { SANDBOX_DISTRIBUTOR_ID } from "@voltquote/schema";
import {
  DEMO_RESEND_CATCH_ALL_ALIAS,
  DEMO_RESEND_RECEIVING_DOMAIN,
  demoChannelRoutes,
  type DemoChannelRoute,
} from "@voltquote/sandbox";
import {
  DEMO_FIXTURE_WHATSAPP_PHONE,
  demoInboundFixtureHarnessEnabled,
} from "../demo-inbound-fixtures";
import { ApiError } from "../errors";
import { TENANT_B_ID } from "../types";

/** Unchanged webhook contract for Resend (and later custom-domain) inbound mail. */
export const INBOUND_EMAIL_WEBHOOK_PATH = "/api/webhooks/email/inbound";

export { DEMO_RESEND_CATCH_ALL_ALIAS, DEMO_RESEND_RECEIVING_DOMAIN };

export type ChannelRouteChannel = "email" | "whatsapp";

export interface ChannelRouteRecord {
  id: string;
  distributor_id: string;
  channel: ChannelRouteChannel;
  address_or_phone_id: string;
  active: boolean;
}

export type RecipientHeaderValue =
  | string
  | string[]
  | { email?: string }
  | Array<string | { email?: string }>
  | null
  | undefined;

export interface InboundRecipientHeaders {
  to?: RecipientHeaderValue;
  cc?: RecipientHeaderValue;
  bcc?: RecipientHeaderValue;
  deliveredTo?: RecipientHeaderValue;
  delivered_to?: RecipientHeaderValue;
  originalRecipient?: RecipientHeaderValue;
  original_recipient?: RecipientHeaderValue;
  receivedFor?: RecipientHeaderValue;
  received_for?: RecipientHeaderValue;
  headers?:
    | Record<string, string>
    | Array<{ Name?: string; name?: string; Value?: string; value?: string }>;
}

export interface ChannelRouteMatch {
  distributor_id: string;
  route_id: string;
  match: "exact" | "catch_all";
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const EMAIL_ALIAS_RE =
  /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const CATCH_ALL_RE =
  /^\*@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const RECIPIENT_HEADER_NAMES = new Set([
  "to",
  "cc",
  "bcc",
  "delivered-to",
  "x-original-to",
  "original-recipient",
  "envelope-to",
  "x-forwarded-to",
]);

const KNOWN_DEMO_TENANTS = new Set([SANDBOX_DISTRIBUTOR_ID, TENANT_B_ID]);

let routeTableOverride: ChannelRouteRecord[] | null = null;
let knownTenantsOverride: Set<string> | null = null;

function inboundLog(event: string, fields: Record<string, string | number | boolean | null>): void {
  console.info(JSON.stringify({ event, ...fields }));
}

function unmapped(message = "El destinatario inbound no está mapeado a un tenant"): never {
  throw new ApiError(404, "TENANT_UNMAPPED", message);
}

function invalidRecipient(): never {
  throw new ApiError(400, "VALIDATION_ERROR", "El destinatario inbound es inválido");
}

function invalidRoute(): never {
  throw new ApiError(400, "VALIDATION_ERROR", "La ruta inbound o el tenant son inválidos");
}

function disabledRoute(): never {
  throw new ApiError(404, "TENANT_UNMAPPED", "La ruta inbound está deshabilitada");
}

function ambiguousTenant(): never {
  throw new ApiError(403, "TENANT_UNMAPPED", "El correo inbound apunta a más de un tenant");
}

export function setChannelRouteTable(routes: ChannelRouteRecord[] | null): void {
  routeTableOverride = routes;
}

export function setKnownChannelRouteTenants(tenantIds: string[] | null): void {
  knownTenantsOverride = tenantIds ? new Set(tenantIds.map((id) => id.trim().toLowerCase())) : null;
}

export function resetChannelRouteTable(): void {
  routeTableOverride = null;
  knownTenantsOverride = null;
}

export function loadDemoChannelRoutes(): ChannelRouteRecord[] {
  return demoChannelRoutes().map((route: DemoChannelRoute) => ({
    id: route.id,
    distributor_id: route.distributor_id,
    channel: route.channel,
    address_or_phone_id: route.address_or_phone_id,
    active: route.active,
  }));
}

const DEMO_WHATSAPP_SANDBOX_ROUTE_ID = "00000000-0000-4000-8000-00000000a001";
const DEMO_WHATSAPP_TENANT_B_ROUTE_ID = "00000000-0000-4000-8000-00000000a002";

/**
 * Receiving Meta phone_number_id values are stored lowercase in channel_routes.
 * Sender wa_id values never select the tenant.
 */
export function normalizeWhatsAppPhoneNumberId(raw: string): string | null {
  const normalized = raw.trim().toLowerCase();
  if (!normalized || /\s/.test(normalized)) return null;
  return normalized;
}

function envWhatsAppChannelRoutes(): ChannelRouteRecord[] {
  const routes: ChannelRouteRecord[] = [];
  const sandboxPhone =
    normalizeWhatsAppPhoneNumberId(process.env.WHATSAPP_PHONE_NUMBER_ID ?? "") ??
    (demoInboundFixtureHarnessEnabled()
      ? normalizeWhatsAppPhoneNumberId(DEMO_FIXTURE_WHATSAPP_PHONE)
      : null);
  const tenantBPhone = normalizeWhatsAppPhoneNumberId(process.env.WHATSAPP_PHONE_NUMBER_ID_TENANT_B ?? "");
  if (sandboxPhone) {
    routes.push({
      id: DEMO_WHATSAPP_SANDBOX_ROUTE_ID,
      distributor_id: SANDBOX_DISTRIBUTOR_ID,
      channel: "whatsapp",
      address_or_phone_id: sandboxPhone,
      active: true,
    });
  }
  if (tenantBPhone && tenantBPhone !== sandboxPhone) {
    routes.push({
      id: DEMO_WHATSAPP_TENANT_B_ROUTE_ID,
      distributor_id: TENANT_B_ID,
      channel: "whatsapp",
      address_or_phone_id: tenantBPhone,
      active: true,
    });
  }
  return routes;
}

function currentRouteTable(): ChannelRouteRecord[] {
  return routeTableOverride ?? [...loadDemoChannelRoutes(), ...envWhatsAppChannelRoutes()];
}

function knownTenants(): Set<string> {
  return knownTenantsOverride ?? KNOWN_DEMO_TENANTS;
}

function isRecipientHeaders(value: unknown): value is InboundRecipientHeaders {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return (
    "to" in record ||
    "cc" in record ||
    "bcc" in record ||
    "deliveredTo" in record ||
    "delivered_to" in record ||
    "originalRecipient" in record ||
    "original_recipient" in record ||
    "receivedFor" in record ||
    "received_for" in record ||
    "headers" in record
  );
}

function splitAddressList(value: string): string[] {
  const parts: string[] = [];
  let current = "";
  let angle = 0;
  let quote = false;
  for (let i = 0; i < value.length; i += 1) {
    const char = value[i]!;
    if (char === '"' && value[i - 1] !== "\\") {
      quote = !quote;
      current += char;
      continue;
    }
    if (!quote && char === "<") angle += 1;
    if (!quote && char === ">" && angle > 0) angle -= 1;
    if (!quote && angle === 0 && (char === "," || char === ";")) {
      if (current.trim()) parts.push(current.trim());
      current = "";
      continue;
    }
    current += char;
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

function extractAddressToken(raw: string): string {
  const trimmed = raw.trim();
  const angle = trimmed.match(/<([^>]+)>/);
  return (angle?.[1] ?? trimmed).trim();
}

function collectRawAddresses(value: RecipientHeaderValue): string[] {
  if (value == null) return [];
  if (typeof value === "string") return splitAddressList(value).map(extractAddressToken);
  if (Array.isArray(value)) {
    return value.flatMap((entry) => {
      if (typeof entry === "string") return splitAddressList(entry).map(extractAddressToken);
      if (entry && typeof entry === "object") return collectRawAddresses(entry.email ?? "");
      return [];
    });
  }
  if (typeof value === "object") return collectRawAddresses(value.email ?? "");
  return [];
}

function headerEntries(
  headers: InboundRecipientHeaders["headers"],
): Array<{ name: string; value: string }> {
  if (!headers) return [];
  if (Array.isArray(headers)) {
    return headers
      .map((header) => ({
        name: (header.Name ?? header.name ?? "").trim().toLowerCase(),
        value: (header.Value ?? header.value ?? "").trim(),
      }))
      .filter((header) => header.name && header.value);
  }
  return Object.entries(headers)
    .map(([name, value]) => ({ name: name.trim().toLowerCase(), value: String(value ?? "").trim() }))
    .filter((header) => header.name && header.value);
}

/**
 * Normalize a mailbox to the channel_routes canonical form: trim + lowercase.
 * Returns null when the value is not a usable email alias.
 */
export function normalizeInboundEmailAlias(raw: string): string | null {
  const extracted = extractAddressToken(raw).toLowerCase();
  if (!extracted || extracted.includes(" ") || extracted.includes("\n")) return null;
  if (!EMAIL_ALIAS_RE.test(extracted)) return null;
  return extracted;
}

function recipientDomain(alias: string): string | null {
  const at = alias.lastIndexOf("@");
  if (at < 0) return null;
  return alias.slice(at + 1) || null;
}

export function parseInboundRecipientAddresses(
  input: RecipientHeaderValue | InboundRecipientHeaders,
): string[] {
  const raw: string[] = [];
  if (isRecipientHeaders(input)) {
    raw.push(
      ...collectRawAddresses(input.to),
      ...collectRawAddresses(input.cc),
      ...collectRawAddresses(input.bcc),
      ...collectRawAddresses(input.deliveredTo ?? input.delivered_to),
      ...collectRawAddresses(input.originalRecipient ?? input.original_recipient),
      ...collectRawAddresses(input.receivedFor ?? input.received_for),
    );
    for (const header of headerEntries(input.headers)) {
      if (RECIPIENT_HEADER_NAMES.has(header.name)) {
        raw.push(...collectRawAddresses(header.value));
      }
    }
  } else {
    raw.push(...collectRawAddresses(input));
  }

  const normalized: string[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    const alias = normalizeInboundEmailAlias(entry);
    if (!alias) {
      if (entry.trim()) invalidRecipient();
      continue;
    }
    if (!seen.has(alias)) {
      seen.add(alias);
      normalized.push(alias);
    }
  }
  return normalized;
}

function canonicalRouteAddress(route: ChannelRouteRecord): string | null {
  const address = route.address_or_phone_id.trim().toLowerCase();
  if (route.channel !== "email") return address || null;
  if (CATCH_ALL_RE.test(address) || EMAIL_ALIAS_RE.test(address)) return address;
  return null;
}

function routeMatchesAlias(routeAddress: string, alias: string): "exact" | "catch_all" | null {
  if (routeAddress === alias) return "exact";
  if (!CATCH_ALL_RE.test(routeAddress)) return null;
  const domain = recipientDomain(alias);
  if (domain && routeAddress === `*@${domain}`) return "catch_all";
  return null;
}

function assertRouteTenant(route: ChannelRouteRecord): string {
  const distributorId = route.distributor_id.trim().toLowerCase();
  if (!UUID_RE.test(distributorId)) invalidRoute();
  if (!knownTenants().has(distributorId)) unmapped();
  return distributorId;
}

type ChannelRouteOutcome =
  | { status: "matched"; match: ChannelRouteMatch }
  | { status: "unknown" }
  | { status: "disabled" };

function resolveInboundEmailDistributorOutcome(
  input: RecipientHeaderValue | InboundRecipientHeaders,
  routes: ChannelRouteRecord[] = currentRouteTable(),
): ChannelRouteOutcome {
  const aliases = parseInboundRecipientAddresses(input);
  if (aliases.length === 0) return { status: "unknown" };

  const emailRoutes = routes.filter((route) => route.channel === "email");
  const matches: ChannelRouteMatch[] = [];
  let sawDisabled = false;

  for (const alias of aliases) {
    const exactHits: ChannelRouteRecord[] = [];
    const catchAllHits: ChannelRouteRecord[] = [];
    let sawExactDisabled = false;

    for (const route of emailRoutes) {
      const canonical = canonicalRouteAddress(route);
      // Skip malformed rows so an unrelated bad record cannot mask a 404.
      if (!canonical) continue;
      const kind = routeMatchesAlias(canonical, alias);
      if (!kind) continue;
      if (kind === "exact") {
        if (!route.active) {
          sawExactDisabled = true;
          sawDisabled = true;
          continue;
        }
        exactHits.push(route);
        continue;
      }
      if (!route.active) {
        sawDisabled = true;
        continue;
      }
      catchAllHits.push(route);
    }

    // A disabled exact alias must fail closed and never fall through to *@domain.
    if (exactHits.length === 0 && sawExactDisabled) {
      inboundLog("inbound_channel_route_rejected", {
        channel: "email",
        reason: "disabled",
      });
      return { status: "disabled" };
    }

    const chosen = exactHits.length > 0 ? exactHits : catchAllHits;
    const kind: ChannelRouteMatch["match"] = exactHits.length > 0 ? "exact" : "catch_all";
    const tenants = new Set<string>();
    for (const route of chosen) {
      tenants.add(assertRouteTenant(route));
    }
    if (tenants.size > 1) {
      inboundLog("inbound_channel_route_rejected", {
        channel: "email",
        reason: "ambiguous",
      });
      ambiguousTenant();
    }
    if (tenants.size === 1) {
      const route = chosen[0]!;
      matches.push({
        distributor_id: [...tenants][0]!,
        route_id: route.id,
        match: kind,
      });
    }
  }

  const distributors = new Set(matches.map((match) => match.distributor_id));
  if (distributors.size > 1) {
    inboundLog("inbound_channel_route_rejected", {
      channel: "email",
      reason: "ambiguous",
    });
    ambiguousTenant();
  }
  if (matches.length === 0) {
    inboundLog("inbound_channel_route_rejected", {
      channel: "email",
      reason: sawDisabled ? "disabled" : "unknown",
    });
    return { status: sawDisabled ? "disabled" : "unknown" };
  }

  const resolved = matches[0]!;
  inboundLog("inbound_channel_route_resolved", {
    channel: "email",
    distributor_id: resolved.distributor_id,
    match: resolved.match,
  });
  return { status: "matched", match: resolved };
}

/**
 * Resolve inbound recipient aliases through channel_routes to a distributor_id.
 * Domain-agnostic: Resend catch-all and a later custom domain use the same table.
 */
export function resolveInboundEmailDistributor(
  input: RecipientHeaderValue | InboundRecipientHeaders,
  routes: ChannelRouteRecord[] = currentRouteTable(),
): ChannelRouteMatch {
  const outcome = resolveInboundEmailDistributorOutcome(input, routes);
  if (outcome.status === "matched") return outcome.match;
  if (outcome.status === "disabled") disabledRoute();
  unmapped();
}

/**
 * Resolve the receiving WhatsApp phone_number_id through channel_routes.
 * Unknown or disabled receiving numbers fail closed and never fall back to
 * INBOUND_DEFAULT_DISTRIBUTOR_ID or another tenant.
 */
export function resolveInboundWhatsAppDistributor(
  phoneNumberId: string,
  routes: ChannelRouteRecord[] = currentRouteTable(),
): ChannelRouteMatch {
  const phone = normalizeWhatsAppPhoneNumberId(phoneNumberId);
  if (!phone) {
    throw new ApiError(400, "VALIDATION_ERROR", "El phone_number_id de WhatsApp es inválido");
  }

  const hits: ChannelRouteRecord[] = [];
  let sawDisabled = false;
  for (const route of routes) {
    if (route.channel !== "whatsapp") continue;
    const canonical = normalizeWhatsAppPhoneNumberId(route.address_or_phone_id);
    if (!canonical || canonical !== phone) continue;
    if (!route.active) {
      sawDisabled = true;
      continue;
    }
    hits.push(route);
  }

  if (hits.length === 0) {
    inboundLog("inbound_channel_route_rejected", {
      channel: "whatsapp",
      reason: sawDisabled ? "disabled" : "unknown",
    });
    if (sawDisabled) disabledRoute();
    unmapped("El número receptor de WhatsApp no está mapeado a un tenant");
  }

  const tenants = new Set<string>();
  for (const route of hits) {
    tenants.add(assertRouteTenant(route));
  }
  if (tenants.size > 1) {
    inboundLog("inbound_channel_route_rejected", {
      channel: "whatsapp",
      reason: "ambiguous",
    });
    throw new ApiError(403, "TENANT_UNMAPPED", "El número receptor de WhatsApp apunta a más de un tenant");
  }

  const resolved: ChannelRouteMatch = {
    distributor_id: [...tenants][0]!,
    route_id: hits[0]!.id,
    match: "exact",
  };
  inboundLog("inbound_channel_route_resolved", {
    channel: "whatsapp",
    distributor_id: resolved.distributor_id,
    match: resolved.match,
  });
  return resolved;
}

/**
 * Live webhook tenant resolution: channel_routes first, then the existing
 * inbound.voltquote.mx / voltquote.mx alias mapper so current intake keeps working.
 * Disabled exact routes stay fail-closed and never fall through.
 */
export async function resolveLiveInboundEmailDistributor(
  recipients: RecipientHeaderValue | InboundRecipientHeaders,
): Promise<string> {
  const outcome = resolveInboundEmailDistributorOutcome(recipients);
  if (outcome.status === "matched") return outcome.match.distributor_id;
  if (outcome.status === "disabled") disabledRoute();
  const { resolveInboundDistributor } = await import("./idempotency");
  const aliases = parseInboundRecipientAddresses(recipients);
  return resolveInboundDistributor({ recipients: aliases });
}
