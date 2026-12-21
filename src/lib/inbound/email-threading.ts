import { ApiError } from "../errors";
import { createInboundRfq } from "../quote-service";
import { appendAudit, getStore, hydrateStore, withDistributorStore } from "../store";
import { newId } from "../ids";
import { parseInboundEmailPayload, type ParsedInboundEmail } from "./email-parser";
import { normalizeInboundEmailRfq } from "./email-intake";
import {
  assertSenderAllowed,
  inboundTenantContext,
  lookupInboundByMessageId,
  lookupInboundMessage,
  lookupThreadRfq,
  recordInboundMessage,
  resolveInboundDistributor,
  type InboundIdempotencyRecord,
} from "./idempotency";
import { handleInboundEmail, type InboundAcceptResult } from "./intake";
import {
  getResendReceivingClient,
  type FetchedResendEmail,
  type ResendEmailReceivedEvent,
  type ResendReceivingClient,
} from "./resend-client";

const MESSAGE_ID_TOKEN = /<[^>]+>|[^\s<>]+@[^\s<>]+/g;
const FORWARDED_SUBJECT = /^(?:(?:re|fw|fwd|rv|reenv[ií]o|reenviado)\s*:\s*)+/i;
const FORWARD_MARKERS =
  /(?:^-+\s*(?:forwarded message|mensaje reenviado|mensaje original|original message)\s*-+$|^(?:from|de|subject|asunto|message-id|in-reply-to|references)\s*:)/im;

export interface EmailThreadHeaders {
  messageId: string;
  inReplyTo: string | null;
  references: string[];
  subject: string;
  sender: string;
  text: string;
}

export function normalizeRfcMessageId(value: string | null | undefined): string | null {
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

export function parseMessageIdList(value: string | null | undefined): string[] {
  if (!value) return [];
  const matches = value.match(MESSAGE_ID_TOKEN) ?? [];
  const out: string[] = [];
  for (const match of matches) {
    const normalized = normalizeRfcMessageId(match);
    if (normalized && !out.includes(normalized)) out.push(normalized);
  }
  return out;
}

export function looksLikeRfcMessageId(value: string): boolean {
  return Boolean(normalizeRfcMessageId(value)?.includes("@"));
}

export function threadSubjectKey(subject: string): string {
  return subject.replace(FORWARDED_SUBJECT, "").replace(/\s+/g, " ").trim().toLowerCase();
}

export function isForwardedOrReplySubject(subject: string): boolean {
  return FORWARDED_SUBJECT.test(subject.trim());
}

export function extractForwardedThreadHeaders(text: string): {
  messageIds: string[];
  inReplyTo: string[];
  references: string[];
} {
  const messageIds: string[] = [];
  const inReplyTo: string[] = [];
  const references: string[] = [];
  for (const line of text.replace(/\r\n/g, "\n").split("\n")) {
    const trimmed = line.trim();
    const messageId = trimmed.match(/^message-id\s*:\s*(.+)$/i);
    if (messageId?.[1]) messageIds.push(...parseMessageIdList(messageId[1]));
    const reply = trimmed.match(/^in-reply-to\s*:\s*(.+)$/i);
    if (reply?.[1]) inReplyTo.push(...parseMessageIdList(reply[1]));
    const refs = trimmed.match(/^references\s*:\s*(.+)$/i);
    if (refs?.[1]) references.push(...parseMessageIdList(refs[1]));
  }
  return { messageIds, inReplyTo, references };
}

function inboundLog(event: string, fields: Record<string, string | number | boolean | null>): void {
  console.info(JSON.stringify({ event, ...fields }));
}

function duplicateResult(existing: InboundIdempotencyRecord): InboundAcceptResult {
  return {
    ok: true,
    channel: "EMAIL",
    rfq_id: existing.rfq_id,
    duplicate: true,
    thread_rfq_id: existing.thread_rfq_id,
    line_count: null,
  };
}

async function findThreadRoot(
  distributorId: string,
  candidateIds: Array<string | null | undefined>,
): Promise<{ rfqId: string; messageId: string } | null> {
  for (const candidate of candidateIds) {
    const normalized = normalizeRfcMessageId(candidate);
    if (!normalized) continue;
    const threadRfqId = await lookupThreadRfq(distributorId, normalized);
    if (threadRfqId) return { rfqId: threadRfqId, messageId: normalized };
    const byMessageId = await lookupInboundByMessageId(distributorId, normalized);
    if (byMessageId) {
      return {
        rfqId: byMessageId.thread_rfq_id ?? byMessageId.rfq_id,
        messageId: normalizeRfcMessageId(byMessageId.message_id) ?? normalized,
      };
    }
  }
  return null;
}

async function findBuyerObraThread(
  distributorId: string,
  headers: EmailThreadHeaders,
): Promise<{ rfqId: string; messageId: string } | null> {
  const obra = threadSubjectKey(headers.subject);
  if (!obra) return null;
  const forwarded =
    isForwardedOrReplySubject(headers.subject) || FORWARD_MARKERS.test(headers.text) || headers.references.length > 0;
  if (!forwarded) return null;

  await hydrateStore(distributorId);
  const store = getStore(distributorId);
  let best: { rfqId: string; messageId: string; created_at: number } | null = null;
  for (const rec of store.idempotency.values()) {
    if (rec.route !== "INBOUND:EMAIL") continue;
    const body = rec.body as InboundIdempotencyRecord;
    if (!body?.rfq_id || body.distributor_id !== distributorId) continue;
    if ((body.channel ?? "EMAIL") !== "EMAIL") continue;
    const sameSender = (body.sender ?? "").trim().toLowerCase() === headers.sender.trim().toLowerCase();
    const sameObra = threadSubjectKey(body.subject ?? "") === obra;
    if (!sameSender || !sameObra) continue;
    const messageId = normalizeRfcMessageId(body.message_id) ?? normalizeRfcMessageId(body.provider_message_id);
    if (!messageId) continue;
    if (!best || body.created_at >= best.created_at) {
      best = {
        rfqId: body.thread_rfq_id ?? body.rfq_id,
        messageId,
        created_at: body.created_at,
      };
    }
  }
  return best ? { rfqId: best.rfqId, messageId: best.messageId } : null;
}

export async function resolveEmailThreadParent(
  distributorId: string,
  headers: EmailThreadHeaders,
): Promise<{ rfqId: string; messageId: string } | null> {
  const forwarded = extractForwardedThreadHeaders(headers.text);
  const candidates = [
    headers.inReplyTo,
    ...[...headers.references].reverse(),
    ...forwarded.inReplyTo,
    ...[...forwarded.references].reverse(),
    ...forwarded.messageIds,
  ];
  const headerMatch = await findThreadRoot(distributorId, candidates);
  if (headerMatch) return headerMatch;
  return findBuyerObraThread(distributorId, headers);
}

function headersFromParsed(email: ParsedInboundEmail): EmailThreadHeaders {
  return {
    messageId: normalizeRfcMessageId(email.messageId) ?? email.messageId.trim(),
    inReplyTo: normalizeRfcMessageId(email.inReplyTo),
    references: email.references.map((entry) => normalizeRfcMessageId(entry)).filter((entry): entry is string => Boolean(entry)),
    subject: email.subject,
    sender: email.sender,
    text: email.text.trim() || email.html,
  };
}

function injectInReplyTo(payload: unknown, parentMessageId: string): unknown {
  if (!payload || typeof payload !== "object") return payload;
  const clone = structuredClone(payload) as Record<string, unknown>;
  const header = { Name: "In-Reply-To", name: "In-Reply-To", Value: parentMessageId, value: parentMessageId };

  if (Array.isArray(clone.Headers)) {
    const headers = clone.Headers as Array<Record<string, unknown>>;
    const existing = headers.find((entry) => String(entry.Name ?? entry.name ?? "").toLowerCase() === "in-reply-to");
    if (existing) {
      existing.Value = parentMessageId;
      existing.value = parentMessageId;
    } else {
      headers.push(header);
    }
    clone.Headers = headers;
    return clone;
  }

  const data =
    clone.data && typeof clone.data === "object" && !Array.isArray(clone.data)
      ? ({ ...(clone.data as Record<string, unknown>) } as Record<string, unknown>)
      : clone;
  const headers = data.headers;
  if (Array.isArray(headers)) {
    const list = headers as Array<Record<string, unknown>>;
    const existing = list.find((entry) => String(entry.Name ?? entry.name ?? "").toLowerCase() === "in-reply-to");
    if (existing) {
      existing.Value = parentMessageId;
      existing.value = parentMessageId;
    } else {
      list.push(header);
    }
    data.headers = list;
  } else {
    const record = headers && typeof headers === "object" ? { ...(headers as Record<string, string>) } : {};
    record["In-Reply-To"] = parentMessageId;
    data.headers = record;
  }
  if (data !== clone) clone.data = data;
  return clone;
}

async function annotateAcceptedEmail(args: {
  distributorId: string;
  providerMessageId: string;
  headers: EmailThreadHeaders;
  result: InboundAcceptResult;
}): Promise<void> {
  const existing = await lookupInboundMessage("EMAIL", args.distributorId, args.providerMessageId);
  if (!existing) return;
  await recordInboundMessage({
    ...existing,
    message_id: args.headers.messageId,
    sender: args.headers.sender,
    subject: args.headers.subject,
    references: args.headers.references,
    in_reply_to: args.headers.inReplyTo ?? existing.in_reply_to,
    thread_rfq_id: args.result.thread_rfq_id,
  });
  if (!args.result.duplicate && args.result.thread_rfq_id) {
    const tenant = await inboundTenantContext(args.distributorId);
    appendAudit({
      id: newId(),
      distributor_id: args.distributorId,
      user_id: tenant.user.id,
      actor_id: tenant.actor_id,
      entity_type: "rfq",
      entity_id: args.result.rfq_id,
      action: "INBOUND_EMAIL_REVISION_LINKED",
      payload: {
        thread_rfq_id: args.result.thread_rfq_id,
        message_id: args.headers.messageId,
        in_reply_to: args.headers.inReplyTo,
      },
      created_at: new Date().toISOString(),
    });
  }
}

export async function handleThreadedInboundEmail(
  payload: unknown,
  provider?: "postmark" | "resend",
): Promise<InboundAcceptResult> {
  const email = parseInboundEmailPayload(payload, provider);
  assertSenderAllowed(email.sender);
  const distributorId = await resolveInboundDistributor({ recipients: email.recipients });
  const headers = headersFromParsed(email);

  const existingByProvider = await lookupInboundMessage("EMAIL", distributorId, email.messageId);
  const existingByMessageId = await lookupInboundByMessageId(distributorId, headers.messageId);
  const existing = existingByProvider ?? existingByMessageId;
  if (existing) {
    inboundLog("inbound_duplicate", {
      channel: "EMAIL",
      distributor_id: distributorId,
      duplicate: true,
    });
    return duplicateResult(existing);
  }

  const parent = await resolveEmailThreadParent(distributorId, headers);
  const nextPayload =
    parent && !headers.inReplyTo ? injectInReplyTo(payload, parent.messageId) : payload;
  const result = await handleInboundEmail(nextPayload, provider);
  await annotateAcceptedEmail({
    distributorId,
    providerMessageId: email.messageId,
    headers,
    result,
  });
  return result;
}

function firstAddress(value: string | string[] | { email?: string } | undefined): string {
  if (!value) return "";
  if (typeof value === "object" && !Array.isArray(value)) {
    const email = (value.email ?? "").trim().toLowerCase();
    const angle = email.match(/<([^>]+)>/);
    return (angle?.[1] ?? email).trim().toLowerCase();
  }
  const parts = Array.isArray(value) ? value : value.split(/[,;]/);
  const raw = String(parts[0] ?? "");
  const angle = raw.match(/<([^>]+)>/);
  return (angle?.[1] ?? raw).trim().toLowerCase();
}

function allAddresses(value: string | string[] | { email?: string } | undefined): string[] {
  if (!value) return [];
  if (typeof value === "object" && !Array.isArray(value)) {
    const email = firstAddress(value);
    return email ? [email] : [];
  }
  const parts = Array.isArray(value) ? value : value.split(/[,;]/);
  return [
    ...new Set(
      parts
        .map((part) => {
          const raw = String(part);
          const angle = raw.match(/<([^>]+)>/);
          return (angle?.[1] ?? raw).trim().toLowerCase();
        })
        .filter(Boolean),
    ),
  ];
}

function ackFor(id: string, deduplicated: boolean) {
  return { ok: true as const, id, deduplicated };
}

async function createRfqFromFetchedEmail(args: {
  distributorId: string;
  event: ResendEmailReceivedEvent;
  fetched: FetchedResendEmail;
  headers: EmailThreadHeaders;
  threadRfqId: string | null;
}): Promise<InboundAcceptResult> {
  const intake = await normalizeInboundEmailRfq(args.fetched);
  const files = intake.spreadsheet
    ? [{ name: intake.spreadsheet.name, mime: intake.spreadsheet.mime, buffer: intake.spreadsheet.buffer }]
    : [];
  const pasted = intake.stripped_text || intake.raw_text;
  if (!pasted && files.length === 0) {
    throw new ApiError(400, "VALIDATION_ERROR", "El correo no contiene partidas ni adjuntos soportados");
  }

  const tenant = await inboundTenantContext(args.distributorId);
  const workspace = await withDistributorStore(args.distributorId, () =>
    createInboundRfq(
      tenant,
      {
        pasted_text: pasted || undefined,
        files,
        title: args.headers.subject || "RFQ email",
      },
      `EMAIL:${args.event.email_id}`,
      "EMAIL",
    ),
  );

  await recordInboundMessage({
    channel: "EMAIL",
    distributor_id: args.distributorId,
    provider_message_id: args.event.email_id,
    message_id: args.headers.messageId,
    rfq_id: workspace.rfq.id,
    in_reply_to: args.headers.inReplyTo,
    thread_rfq_id: args.threadRfqId,
    sender: args.headers.sender,
    subject: args.headers.subject,
    references: args.headers.references,
    created_at: Date.now(),
  });

  if (args.threadRfqId) {
    appendAudit({
      id: newId(),
      distributor_id: args.distributorId,
      user_id: tenant.user.id,
      actor_id: tenant.actor_id,
      entity_type: "rfq",
      entity_id: workspace.rfq.id,
      action: "INBOUND_EMAIL_REVISION_LINKED",
      payload: {
        thread_rfq_id: args.threadRfqId,
        message_id: args.headers.messageId,
        in_reply_to: args.headers.inReplyTo,
      },
      created_at: new Date().toISOString(),
    });
  }

  inboundLog("inbound_accepted", {
    channel: "EMAIL",
    distributor_id: args.distributorId,
    duplicate: false,
    line_count: workspace.rfq_lines.length,
  });

  return {
    ok: true,
    channel: "EMAIL",
    rfq_id: workspace.rfq.id,
    duplicate: false,
    thread_rfq_id: args.threadRfqId,
    line_count: workspace.rfq_lines.length,
  };
}

export async function handleThreadedResendReceivedEmail(
  event: ResendEmailReceivedEvent,
  client: ResendReceivingClient = getResendReceivingClient(),
): Promise<{ ok: true; id: string; deduplicated: boolean }> {
  const webhookSender = firstAddress(event.from);
  const webhookRecipients = allAddresses(event.to);
  if (webhookSender) assertSenderAllowed(webhookSender);

  let distributorId: string | null = null;
  if (webhookRecipients.length > 0) {
    distributorId = await resolveInboundDistributor({ recipients: webhookRecipients });
    const existingProvider = await lookupInboundMessage("EMAIL", distributorId, event.email_id.trim());
    if (existingProvider) return ackFor(event.email_id, true);
    const webhookMessageId = normalizeRfcMessageId(event.message_id);
    if (webhookMessageId) {
      const existingMessage = await lookupInboundByMessageId(distributorId, webhookMessageId);
      if (existingMessage) {
        await recordInboundMessage({
          ...existingMessage,
          provider_message_id: event.email_id.trim(),
          message_id: webhookMessageId,
          created_at: Date.now(),
        });
        return ackFor(event.email_id, true);
      }
    }
  }

  const fetched = await client.fetchReceivedEmail(event);
  if (!fetched.from) fetched.from = webhookSender;
  if (fetched.to.length === 0) fetched.to = webhookRecipients;
  if (!fetched.subject && event.subject) fetched.subject = event.subject;

  if (!fetched.from) {
    throw new ApiError(400, "VALIDATION_ERROR", "El correo inbound no trae remitente, destinatario o Message-ID");
  }
  assertSenderAllowed(fetched.from);
  if (fetched.to.length === 0) {
    throw new ApiError(400, "VALIDATION_ERROR", "El correo inbound no trae remitente, destinatario o Message-ID");
  }

  distributorId = await resolveInboundDistributor({ recipients: fetched.to });
  const existingProvider = await lookupInboundMessage("EMAIL", distributorId, event.email_id.trim());
  if (existingProvider) return ackFor(event.email_id, true);

  const headers: EmailThreadHeaders = {
    messageId: normalizeRfcMessageId(fetched.message_id || event.message_id) ?? (fetched.message_id || event.email_id),
    inReplyTo: null,
    references: [],
    subject: fetched.subject,
    sender: fetched.from,
    text: fetched.plain_text || fetched.text || fetched.html,
  };
  const forwarded = extractForwardedThreadHeaders(headers.text);
  headers.inReplyTo = forwarded.inReplyTo[0] ?? null;
  headers.references = forwarded.references;

  const existingMessage = looksLikeRfcMessageId(headers.messageId)
    ? await lookupInboundByMessageId(distributorId, headers.messageId)
    : null;
  if (existingMessage) {
    await recordInboundMessage({
      ...existingMessage,
      provider_message_id: event.email_id.trim(),
      message_id: headers.messageId,
      sender: headers.sender,
      subject: headers.subject,
      created_at: Date.now(),
    });
    inboundLog("inbound_duplicate", {
      channel: "EMAIL",
      distributor_id: distributorId,
      duplicate: true,
    });
    return ackFor(event.email_id, true);
  }

  const parent = await resolveEmailThreadParent(distributorId, headers);
  await createRfqFromFetchedEmail({
    distributorId,
    event,
    fetched,
    headers,
    threadRfqId: parent?.rfqId ?? null,
  });
  return ackFor(event.email_id, false);
}
