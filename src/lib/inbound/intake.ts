import { ApiError } from "../errors";
import { createInboundRfq } from "../quote-service";
import { withDistributorStore } from "../store";
import { extractInboundBom, parseInboundEmailPayload } from "./email-parser";
import {
  assertSenderAllowed,
  inboundTenantContext,
  lookupInboundMessage,
  lookupThreadRfq,
  recordInboundMessage,
  type InboundChannel,
} from "./idempotency";
import { resolveInboundWhatsAppDistributor, resolveLiveInboundEmailDistributor } from "./channel-routes";
import { isDemoFixtureMediaId, withDemoFixtureInbound } from "../demo-inbound-fixtures";
import {
  handleCatalogInboundEmail,
  isCatalogInboundRecipient,
  resolveCatalogInboundDistributor,
} from "../catalog-email";
import type { RfqSourceFileInput } from "./rfq-sources";
import {
  extractWhatsAppBom,
  parseWhatsAppWebhook,
  type WhatsAppExtractors,
} from "./whatsapp-parser";

export interface InboundAcceptResult {
  ok: true;
  channel: InboundChannel;
  rfq_id: string;
  duplicate: boolean;
  thread_rfq_id: string | null;
  line_count: number | null;
}

function inboundLog(event: string, fields: Record<string, string | number | boolean | null>): void {
  console.info(JSON.stringify({ event, ...fields }));
}

async function acceptInbound(args: {
  channel: InboundChannel;
  distributorId: string;
  providerMessageId: string;
  inReplyTo: string | null;
  pasted_text: string;
  files: RfqSourceFileInput[];
  title: string;
  contact: { phone?: string | null; email?: string | null };
}): Promise<InboundAcceptResult> {
  const existing = await lookupInboundMessage(args.channel, args.distributorId, args.providerMessageId);
  if (existing) {
    inboundLog("inbound_duplicate", {
      channel: args.channel,
      distributor_id: args.distributorId,
      duplicate: true,
    });
    return {
      ok: true,
      channel: args.channel,
      rfq_id: existing.rfq_id,
      duplicate: true,
      thread_rfq_id: existing.thread_rfq_id,
      line_count: null,
    };
  }

  const threadRfqId = await lookupThreadRfq(args.distributorId, args.inReplyTo);
  const tenant = await inboundTenantContext(args.distributorId);
  const workspace = await withDistributorStore(args.distributorId, () =>
    createInboundRfq(
      tenant,
      {
        pasted_text: args.pasted_text || undefined,
        files: args.files,
        title: args.title,
        contact: args.contact,
      },
      `${args.channel}:${args.providerMessageId}`,
      args.channel,
    ),
  );

  await recordInboundMessage({
    channel: args.channel,
    distributor_id: args.distributorId,
    provider_message_id: args.providerMessageId,
    rfq_id: workspace.rfq.id,
    in_reply_to: args.inReplyTo,
    thread_rfq_id: threadRfqId,
    created_at: Date.now(),
  });

  inboundLog("inbound_accepted", {
    channel: args.channel,
    distributor_id: args.distributorId,
    duplicate: false,
    line_count: workspace.rfq_lines.length,
  });

  return {
    ok: true,
    channel: args.channel,
    rfq_id: workspace.rfq.id,
    duplicate: false,
    thread_rfq_id: threadRfqId,
    line_count: workspace.rfq_lines.length,
  };
}

export async function handleInboundEmail(
  payload: unknown,
  provider?: "postmark" | "resend",
): Promise<InboundAcceptResult> {
  const email = parseInboundEmailPayload(payload, provider);
  if (isCatalogInboundRecipient(email.recipients)) {
    const distributorId = await resolveCatalogInboundDistributor(email.recipients);
    const catalog = await handleCatalogInboundEmail({
      distributorId,
      sender: email.sender,
      attachments: email.attachments,
      messageId: email.messageId,
    });
    return {
      ok: true,
      channel: "EMAIL",
      rfq_id: email.messageId,
      duplicate: catalog.duplicate,
      thread_rfq_id: null,
      line_count: catalog.applied ? 1 : 0,
    };
  }
  assertSenderAllowed(email.sender);
  const distributorId = await resolveLiveInboundEmailDistributor(email.recipients);
  const existing = await lookupInboundMessage("EMAIL", distributorId, email.messageId);
  if (existing) {
    inboundLog("inbound_duplicate", {
      channel: "EMAIL",
      distributor_id: distributorId,
      duplicate: true,
    });
    return {
      ok: true,
      channel: "EMAIL",
      rfq_id: existing.rfq_id,
      duplicate: true,
      thread_rfq_id: existing.thread_rfq_id,
      line_count: null,
    };
  }
  const bom = await extractInboundBom(email);
  return acceptInbound({
    channel: "EMAIL",
    distributorId,
    providerMessageId: email.messageId,
    inReplyTo: email.inReplyTo,
    pasted_text: bom.pasted_text,
    files: bom.files,
    title: "Solicitud por correo",
    contact: { email: email.sender },
  });
}

export async function handleInboundWhatsApp(
  payload: unknown,
  extractors?: WhatsAppExtractors,
): Promise<{ ok: true; results: InboundAcceptResult[]; ignored: number }> {
  const parsed = parseWhatsAppWebhook(payload);
  if (parsed.messages.length === 0) {
    return { ok: true, results: [], ignored: parsed.ignoredStatuses + parsed.ignoredUnsupported };
  }

  const results: InboundAcceptResult[] = [];
  let ignored = parsed.ignoredStatuses + parsed.ignoredUnsupported;
  for (const message of parsed.messages) {
    if (message.type === "unsupported") {
      ignored += 1;
      continue;
    }
    if (!message.phoneNumberId) {
      throw new ApiError(400, "VALIDATION_ERROR", "El webhook de WhatsApp no incluye phone_number_id");
    }
    const distributorId = resolveInboundWhatsAppDistributor(message.phoneNumberId).distributor_id;
    const existing = await lookupInboundMessage("WHATSAPP", distributorId, message.messageId);
    if (existing) {
      results.push({
        ok: true,
        channel: "WHATSAPP",
        rfq_id: existing.rfq_id,
        duplicate: true,
        thread_rfq_id: existing.thread_rfq_id,
        line_count: null,
      });
      continue;
    }
    const accept = async () => {
      const bom = await extractWhatsAppBom(message, extractors);
      return acceptInbound({
        channel: "WHATSAPP",
        distributorId,
        providerMessageId: message.messageId,
        inReplyTo: null,
        pasted_text: bom.pasted_text,
        files: bom.files,
        title: "Solicitud por WhatsApp",
        contact: { phone: message.from ? `+${message.from.replace(/^\+/, "")}` : null },
      });
    };
    results.push(isDemoFixtureMediaId(message.mediaId) ? await withDemoFixtureInbound(distributorId, accept) : await accept());
  }
  return { ok: true, results, ignored };
}
