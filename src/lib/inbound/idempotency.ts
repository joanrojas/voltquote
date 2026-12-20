import { SANDBOX_DISTRIBUTOR_ID, SANDBOX_SLUG } from "@voltquote/schema";
import { ApiError } from "../errors";
import { loadSandboxCatalog } from "../sandbox-data";
import { getStore, hydrateStore, persistStore } from "../store";
import { TENANT_B_ID } from "../types";
import type { TenantContext } from "../tenant";
import { publicActor } from "../tenant";
import { SANDBOX_REP_ID } from "../types";

export type InboundChannel = "EMAIL" | "WHATSAPP";

export interface InboundIdempotencyRecord {
  channel: InboundChannel;
  distributor_id: string;
  provider_message_id: string;
  rfq_id: string;
  in_reply_to: string | null;
  thread_rfq_id: string | null;
  created_at: number;
}

function inboundKey(channel: InboundChannel, distributorId: string, providerMessageId: string): string {
  return `${distributorId}::INBOUND:${channel}::${providerMessageId}`;
}

function threadKey(distributorId: string, providerMessageId: string): string {
  return `${distributorId}::INBOUND_THREAD::${providerMessageId}`;
}

export async function lookupInboundMessage(
  channel: InboundChannel,
  distributorId: string,
  providerMessageId: string,
): Promise<InboundIdempotencyRecord | null> {
  await hydrateStore(distributorId);
  const rec = getStore(distributorId).idempotency.get(inboundKey(channel, distributorId, providerMessageId));
  if (!rec) return null;
  return rec.body as InboundIdempotencyRecord;
}

export async function lookupThreadRfq(
  distributorId: string,
  inReplyTo: string | null,
): Promise<string | null> {
  if (!inReplyTo) return null;
  await hydrateStore(distributorId);
  const rec = getStore(distributorId).idempotency.get(threadKey(distributorId, inReplyTo));
  if (!rec) return null;
  const body = rec.body as { rfq_id?: string };
  return body.rfq_id ?? null;
}

export async function recordInboundMessage(record: InboundIdempotencyRecord): Promise<void> {
  await hydrateStore(record.distributor_id);
  const store = getStore(record.distributor_id);
  store.idempotency.set(inboundKey(record.channel, record.distributor_id, record.provider_message_id), {
    key: record.provider_message_id,
    distributor_id: record.distributor_id,
    route: `INBOUND:${record.channel}`,
    status: 200,
    body: record,
    created_at: record.created_at,
  });
  store.idempotency.set(threadKey(record.distributor_id, record.provider_message_id), {
    key: record.provider_message_id,
    distributor_id: record.distributor_id,
    route: "INBOUND_THREAD",
    status: 200,
    body: { rfq_id: record.rfq_id, in_reply_to: record.in_reply_to },
    created_at: record.created_at,
  });
  await persistStore(record.distributor_id);
}

function inboundEmailDomains(): string[] {
  const configured = (process.env.INBOUND_EMAIL_DOMAINS ?? "")
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
  return configured.length > 0 ? configured : ["inbound.voltquote.mx", "voltquote.mx"];
}

function recipientDomain(email: string): string | null {
  const at = email.lastIndexOf("@");
  if (at < 0) return null;
  return email.slice(at + 1).trim().toLowerCase() || null;
}

function domainAllowed(domain: string): boolean {
  return inboundEmailDomains().some((allowed) => domain === allowed || domain.endsWith(`.${allowed}`));
}

function aliasSlugFromRecipient(recipient: string): string | null {
  const email = recipient.trim().toLowerCase();
  const domain = recipientDomain(email);
  if (!domain || !domainAllowed(domain)) return null;
  const plus = email.match(/^cotizaciones\+([a-z0-9-]+)@/i);
  if (plus?.[1]) return plus[1];
  const subdomain = email.match(/^cotizaciones@([a-z0-9-]+)\.voltquote\.mx$/i);
  if (subdomain?.[1]) return subdomain[1];
  return null;
}

function senderAllowlist(): string[] {
  return (process.env.INBOUND_SENDER_ALLOWLIST ?? "")
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
}

export function assertSenderAllowed(sender: string): void {
  const allowlist = senderAllowlist();
  if (allowlist.length === 0) return;
  if (!allowlist.includes(sender.trim().toLowerCase())) {
    throw new ApiError(403, "SENDER_FORBIDDEN", "El remitente no está autorizado para este canal");
  }
}

export async function resolveInboundDistributor(args: {
  recipients?: string[];
  phoneNumberId?: string | null;
}): Promise<string> {
  const catalog = await loadSandboxCatalog();
  const slugToId = new Map<string, string>([
    [catalog.distributor.slug, catalog.distributor.id],
    [SANDBOX_SLUG, SANDBOX_DISTRIBUTOR_ID],
    [catalog.tenantB.slug, catalog.tenantB.id],
    ["otro-tenant-demo", TENANT_B_ID],
  ]);

  const mapped = new Set<string>();
  for (const recipient of args.recipients ?? []) {
    const normalized = recipient.trim().toLowerCase();
    if (catalog.distributor.inbound_email && normalized === catalog.distributor.inbound_email.toLowerCase()) {
      mapped.add(catalog.distributor.id);
      continue;
    }
    const slug = aliasSlugFromRecipient(normalized);
    if (slug && slugToId.has(slug)) mapped.add(slugToId.get(slug)!);
  }
  if (mapped.size > 1) {
    throw new ApiError(403, "TENANT_UNMAPPED", "El correo inbound apunta a más de un tenant");
  }
  if (mapped.size === 1) return [...mapped][0]!;

  const phone = args.phoneNumberId?.trim() ?? "";
  if (phone) {
    const sandboxPhone = process.env.WHATSAPP_PHONE_NUMBER_ID?.trim();
    const tenantBPhone = process.env.WHATSAPP_PHONE_NUMBER_ID_TENANT_B?.trim();
    if (sandboxPhone && phone === sandboxPhone) return SANDBOX_DISTRIBUTOR_ID;
    if (tenantBPhone && phone === tenantBPhone) return TENANT_B_ID;
    if (catalog.distributor.whatsapp_phone_id && phone === catalog.distributor.whatsapp_phone_id) {
      return catalog.distributor.id;
    }
  }

  const fallback = process.env.INBOUND_DEFAULT_DISTRIBUTOR_ID?.trim();
  if (fallback === SANDBOX_DISTRIBUTOR_ID || fallback === TENANT_B_ID) return fallback;
  if (fallback) {
    throw new ApiError(404, "TENANT_UNMAPPED", "El destinatario inbound no está mapeado a un tenant");
  }
  throw new ApiError(404, "TENANT_UNMAPPED", "El destinatario inbound no está mapeado a un tenant");
}

export async function inboundTenantContext(distributorId: string): Promise<TenantContext> {
  const catalog = await loadSandboxCatalog();
  const sandboxRep = catalog.users.find((entry) => entry.id === SANDBOX_REP_ID) ?? catalog.users[0]!;
  return {
    distributor_id: distributorId,
    user: publicActor({
      ...sandboxRep,
      distributor_id: distributorId,
    }),
    actor_id: `inbound:${distributorId}`,
    viewer_mode: "local_dev",
  };
}
