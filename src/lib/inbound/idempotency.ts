import { SANDBOX_DISTRIBUTOR_ID, SANDBOX_SLUG, type AuditEvent } from "@voltquote/schema";
import { ApiError } from "../errors";
import { loadSandboxCatalog } from "../sandbox-data";
import {
  cloneStore,
  getStore,
  hydrateStore,
  persistStore,
  postgresStoreEnabled,
  replaceStore,
  withAppClient,
  writeWorkspaceSnapshot,
} from "../store";
import { MAX_STORED_AUDIT_EVENTS } from "../upload-limits";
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
  message_id?: string | null;
  sender?: string | null;
  subject?: string | null;
  references?: string[];
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function inboundKey(channel: InboundChannel, distributorId: string, providerMessageId: string): string {
  return `${distributorId}::INBOUND:${channel}::${providerMessageId}`;
}

function threadKey(distributorId: string, messageId: string): string {
  return `${distributorId}::INBOUND_THREAD::${messageId}`;
}

function messageIdKey(distributorId: string, messageId: string): string {
  return `${distributorId}::INBOUND_MSGID::${messageId}`;
}

function normalizeRfcMessageId(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const angled = trimmed.match(/<([^>]+)>/);
  const core = (angled?.[1] ?? trimmed).trim().replace(/^<|>$/g, "");
  if (!core) return null;
  const at = core.lastIndexOf("@");
  const canonical = (at > 0 ? `${core.slice(0, at)}@${core.slice(at + 1)}` : core).toLowerCase();
  return `<${canonical}>`;
}

function looksLikeRfcMessageId(value: string): boolean {
  return Boolean(normalizeRfcMessageId(value)?.includes("@"));
}

function messageIdVariants(value: string | null | undefined): string[] {
  if (!value) return [];
  const trimmed = value.trim();
  if (!trimmed) return [];
  const normalized = normalizeRfcMessageId(trimmed);
  const bare = normalized?.replace(/^<|>$/g, "") ?? trimmed.replace(/^<|>$/g, "");
  return [...new Set([trimmed, normalized, bare, normalized ? normalized : null].filter((entry): entry is string => Boolean(entry)))];
}

function emailMessageId(record: Pick<InboundIdempotencyRecord, "channel" | "provider_message_id" | "message_id">): string | null {
  if (record.channel !== "EMAIL") return null;
  return normalizeRfcMessageId(record.message_id) ?? (looksLikeRfcMessageId(record.provider_message_id) ? normalizeRfcMessageId(record.provider_message_id) : null);
}

function asRecord(body: unknown): InboundIdempotencyRecord | null {
  if (!body || typeof body !== "object") return null;
  const rec = body as InboundIdempotencyRecord;
  if (!rec.rfq_id || !rec.provider_message_id) return null;
  return rec;
}

function readMemoryRecord(distributorId: string, key: string): InboundIdempotencyRecord | null {
  const rec = getStore(distributorId).idempotency.get(key);
  if (!rec) return null;
  return asRecord(rec.body);
}

function pgChannel(channel: InboundChannel): "email" | "whatsapp" {
  return channel === "WHATSAPP" ? "whatsapp" : "email";
}

function rowToRecord(row: {
  provider_message_id: string;
  rfq_id: string | null;
  payload_jsonb: Record<string, unknown> | null;
  sender_handle: string | null;
  subject: string | null;
  received_at: Date | string;
  channel: string;
  distributor_id: string;
}): InboundIdempotencyRecord | null {
  const payload = row.payload_jsonb ?? {};
  const rfqId = row.rfq_id ?? (typeof payload.rfq_id === "string" ? payload.rfq_id : null);
  if (!rfqId) return null;
  return {
    channel: row.channel === "whatsapp" ? "WHATSAPP" : "EMAIL",
    distributor_id: row.distributor_id,
    provider_message_id: row.provider_message_id,
    rfq_id: rfqId,
    in_reply_to: typeof payload.in_reply_to === "string" ? payload.in_reply_to : null,
    thread_rfq_id: typeof payload.thread_rfq_id === "string" ? payload.thread_rfq_id : null,
    created_at: new Date(row.received_at).getTime(),
    message_id: typeof payload.message_id === "string" ? payload.message_id : null,
    sender: row.sender_handle,
    subject: row.subject,
    references: Array.isArray(payload.references) ? payload.references.map(String) : [],
  };
}

async function lookupInboundEventFromPostgres(
  channel: InboundChannel,
  distributorId: string,
  providerMessageId: string,
  messageId?: string | null,
): Promise<InboundIdempotencyRecord | null> {
  if (!postgresStoreEnabled()) return null;
  const variants = messageIdVariants(messageId ?? (channel === "EMAIL" ? providerMessageId : null));
  return withAppClient(distributorId, async (client) => {
    const result = await client.query<{
      provider_message_id: string;
      rfq_id: string | null;
      payload_jsonb: Record<string, unknown> | null;
      sender_handle: string | null;
      subject: string | null;
      received_at: Date | string;
      channel: string;
      distributor_id: string;
    }>(
      `SELECT provider_message_id, rfq_id, payload_jsonb, sender_handle, subject, received_at, channel, distributor_id
         FROM inbound_events
        WHERE distributor_id = $1
          AND channel = $2
          AND (
            provider_message_id = $3
            OR payload_jsonb->>'message_id' = ANY($4::text[])
            OR payload_jsonb->>'provider_message_id' = $3
          )
        ORDER BY received_at ASC
        LIMIT 1`,
      [distributorId, pgChannel(channel), providerMessageId, variants],
    );
    const row = result.rows[0];
    return row ? rowToRecord(row) : null;
  });
}

export async function lookupEmailThreadByBuyerObra(
  distributorId: string,
  sender: string,
  subjectKey: string,
): Promise<InboundIdempotencyRecord | null> {
  if (!postgresStoreEnabled() || !sender.trim() || !subjectKey.trim()) return null;
  return withAppClient(distributorId, async (client) => {
    const result = await client.query<{
      provider_message_id: string;
      rfq_id: string | null;
      payload_jsonb: Record<string, unknown> | null;
      sender_handle: string | null;
      subject: string | null;
      received_at: Date | string;
      channel: string;
      distributor_id: string;
    }>(
      `SELECT provider_message_id, rfq_id, payload_jsonb, sender_handle, subject, received_at, channel, distributor_id
         FROM inbound_events
        WHERE distributor_id = $1
          AND channel = 'email'
          AND lower(btrim(coalesce(sender_handle, ''))) = $2
        ORDER BY received_at DESC`,
      [distributorId, sender.trim().toLowerCase()],
    );
    for (const row of result.rows) {
      const record = rowToRecord(row);
      if (!record) continue;
      const obra = (record.subject ?? "")
        .replace(/^(?:(?:re|fw|fwd|rv|reenv[ií]o|reenviado)\s*:\s*)+/i, "")
        .replace(/\s+/g, " ")
        .trim()
        .toLowerCase();
      if (obra === subjectKey) return record;
    }
    return null;
  });
}

async function insertInboundEvent(
  client: import("pg").PoolClient,
  record: InboundIdempotencyRecord,
): Promise<void> {
  const messageId = emailMessageId(record);
  const rfqId = UUID_RE.test(record.rfq_id) ? record.rfq_id : null;
  await client.query(
    `INSERT INTO inbound_events (
       distributor_id, channel, provider_message_id, sender_handle, subject, payload_jsonb, status, rfq_id, processed_at
     ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, 'PROCESSED', $7, NOW())
     ON CONFLICT (distributor_id, channel, provider_message_id)
     DO UPDATE SET
       payload_jsonb = inbound_events.payload_jsonb || EXCLUDED.payload_jsonb,
       rfq_id = COALESCE(inbound_events.rfq_id, EXCLUDED.rfq_id),
       status = 'PROCESSED',
       processed_at = COALESCE(inbound_events.processed_at, NOW())`,
    [
      record.distributor_id,
      pgChannel(record.channel),
      record.provider_message_id,
      record.sender ?? null,
      record.subject ?? null,
      JSON.stringify({
        message_id: messageId,
        in_reply_to: record.in_reply_to,
        thread_rfq_id: record.thread_rfq_id,
        rfq_id: record.rfq_id,
        references: record.references ?? [],
        provider_message_id: record.provider_message_id,
      }),
      rfqId,
    ],
  );
}

function writeMemoryRecord(store: ReturnType<typeof getStore>, record: InboundIdempotencyRecord): void {
  const body = { ...record };
  store.idempotency.set(inboundKey(record.channel, record.distributor_id, record.provider_message_id), {
    key: record.provider_message_id,
    distributor_id: record.distributor_id,
    route: `INBOUND:${record.channel}`,
    status: 200,
    body,
    created_at: record.created_at,
  });

  const threadIds = new Set<string>([record.provider_message_id, ...messageIdVariants(emailMessageId(record) ?? record.message_id)]);
  for (const threadId of threadIds) {
    store.idempotency.set(threadKey(record.distributor_id, threadId), {
      key: threadId,
      distributor_id: record.distributor_id,
      route: "INBOUND_THREAD",
      status: 200,
      body: {
        ...body,
        rfq_id: record.rfq_id,
        thread_rfq_id: record.thread_rfq_id,
        in_reply_to: record.in_reply_to,
      },
      created_at: record.created_at,
    });
  }

  const messageId = emailMessageId(record);
  if (messageId) {
    for (const variant of messageIdVariants(messageId)) {
      store.idempotency.set(messageIdKey(record.distributor_id, variant), {
        key: variant,
        distributor_id: record.distributor_id,
        route: "INBOUND_MSGID",
        status: 200,
        body,
        created_at: record.created_at,
      });
    }
  }
}

export async function lookupInboundMessage(
  channel: InboundChannel,
  distributorId: string,
  providerMessageId: string,
): Promise<InboundIdempotencyRecord | null> {
  await hydrateStore(distributorId);
  const memory = readMemoryRecord(distributorId, inboundKey(channel, distributorId, providerMessageId));
  if (memory) return memory;
  if (channel === "EMAIL") {
    const byMessageId = await lookupInboundByMessageId(distributorId, providerMessageId);
    if (byMessageId) return byMessageId;
  }
  return lookupInboundEventFromPostgres(channel, distributorId, providerMessageId);
}

export async function lookupInboundByMessageId(
  distributorId: string,
  messageId: string | null | undefined,
): Promise<InboundIdempotencyRecord | null> {
  const variants = messageIdVariants(messageId);
  if (variants.length === 0) return null;
  await hydrateStore(distributorId);
  for (const variant of variants) {
    const memory =
      readMemoryRecord(distributorId, messageIdKey(distributorId, variant)) ??
      readMemoryRecord(distributorId, inboundKey("EMAIL", distributorId, variant));
    if (memory) return memory;
  }
  return lookupInboundEventFromPostgres("EMAIL", distributorId, variants[0]!, variants[0]);
}

export async function lookupThreadRfq(
  distributorId: string,
  inReplyTo: string | null,
): Promise<string | null> {
  if (!inReplyTo) return null;
  await hydrateStore(distributorId);
  for (const variant of messageIdVariants(inReplyTo)) {
    const rec = getStore(distributorId).idempotency.get(threadKey(distributorId, variant));
    if (rec) {
      const body = rec.body as { rfq_id?: string; thread_rfq_id?: string | null };
      return body.thread_rfq_id ?? body.rfq_id ?? null;
    }
  }
  const byMessageId = await lookupInboundByMessageId(distributorId, inReplyTo);
  if (!byMessageId) {
    const fromPg = await lookupInboundEventFromPostgres("EMAIL", distributorId, inReplyTo.trim(), inReplyTo);
    if (!fromPg) return null;
    return fromPg.thread_rfq_id ?? fromPg.rfq_id;
  }
  return byMessageId.thread_rfq_id ?? byMessageId.rfq_id;
}

function appendAuditToStore(store: ReturnType<typeof getStore>, event: AuditEvent): void {
  store.audit.push(Object.freeze({ ...event, payload: { ...event.payload } }));
  if (store.audit.length > MAX_STORED_AUDIT_EVENTS) {
    store.audit.splice(0, store.audit.length - MAX_STORED_AUDIT_EVENTS);
  }
}

export async function recordInboundMessage(
  record: InboundIdempotencyRecord,
  audits: AuditEvent[] = [],
): Promise<void> {
  let current = getStore(record.distributor_id);
  if (current.revision === 0 && current.rfqs.size === 0 && current.idempotency.size === 0) {
    await hydrateStore(record.distributor_id);
    current = getStore(record.distributor_id);
  }
  const next = cloneStore(current);
  writeMemoryRecord(next, record);
  for (const event of audits) appendAuditToStore(next, event);

  if (!postgresStoreEnabled()) {
    replaceStore(record.distributor_id, next);
    try {
      await persistStore(record.distributor_id);
    } catch (error) {
      replaceStore(record.distributor_id, current);
      throw error;
    }
    return;
  }

  next.revision = current.revision + 1;
  try {
    await withAppClient(record.distributor_id, async (client) => {
      await insertInboundEvent(client, record);
      await writeWorkspaceSnapshot(client, record.distributor_id, next);
    });
    replaceStore(record.distributor_id, next);
  } catch (error) {
    throw error;
  }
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
