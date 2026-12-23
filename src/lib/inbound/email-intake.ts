import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractCsvBom, extractExcelBom } from "@voltquote/ai-matching";
import { z } from "zod";
import { ApiError } from "../errors";
import { assertSpreadsheetSafe } from "./email-parser";
import { resolveLiveInboundEmailDistributor } from "./channel-routes";
import {
  assertSenderAllowed,
  lookupInboundMessage,
  recordInboundMessage,
} from "./idempotency";
import {
  handleCatalogInboundEmail,
  isCatalogInboundRecipient,
  resolveCatalogInboundDistributor,
} from "../catalog-email";
import {
  getResendReceivingClient,
  type FetchedResendEmail,
  type ResendEmailReceivedEvent,
  type ResendReceivingClient,
} from "./resend-client";

const resendAttachmentSchema = z
  .object({
    id: z.string().optional(),
    filename: z.string().optional(),
    name: z.string().optional(),
    content_type: z.string().optional(),
    contentType: z.string().optional(),
    size: z.number().optional(),
  })
  .passthrough();

export const resendEmailReceivedSchema = z
  .object({
    type: z.literal("email.received"),
    created_at: z.string().optional(),
    data: z
      .object({
        email_id: z.string().min(1),
        from: z.union([z.string(), z.array(z.string()), z.object({ email: z.string().optional() }).passthrough()]).optional(),
        to: z.union([z.string(), z.array(z.string())]).optional(),
        subject: z.string().optional(),
        message_id: z.string().optional(),
        attachments: z.array(resendAttachmentSchema).optional(),
      })
      .passthrough(),
  })
  .passthrough();

export const resendWebhookEnvelopeSchema = z
  .object({
    type: z.string().optional(),
    created_at: z.string().optional(),
    data: z.unknown().optional(),
  })
  .passthrough();

export interface SpreadsheetIntakeRow {
  line_number: number;
  raw_text: string;
  parsed_qty: number | null;
  parsed_uom: string | null;
}

export interface NormalizedInboundEmailRfq {
  channel: "EMAIL";
  external_message_id: string;
  recipient_address: string;
  sender_email: string;
  subject: string;
  raw_text: string;
  stripped_text: string;
  spreadsheet?: {
    name: string;
    mime: string;
    kind: "xlsx" | "csv";
    buffer: Buffer;
    rows: SpreadsheetIntakeRow[];
  };
  warnings: string[];
}

export interface ResendInboundAck {
  ok: true;
  id: string;
  deduplicated: boolean;
}

export type ResendWebhookDecision =
  | { kind: "ignored" }
  | { kind: "legacy" }
  | { kind: "received"; event: ResendEmailReceivedEvent };

function extractEmailAddress(value: string): string {
  const angle = value.match(/<([^>]+)>/);
  return (angle?.[1] ?? value).trim().toLowerCase();
}

function firstAddress(value: string | string[] | { email?: string } | undefined): string {
  if (!value) return "";
  if (typeof value === "object" && !Array.isArray(value)) return extractEmailAddress(value.email ?? "");
  const parts = Array.isArray(value) ? value : value.split(/[,;]/);
  return extractEmailAddress(String(parts[0] ?? ""));
}

function allAddresses(value: string | string[] | { email?: string } | undefined): string[] {
  if (!value) return [];
  if (typeof value === "object" && !Array.isArray(value)) {
    const email = extractEmailAddress(value.email ?? "");
    return email ? [email] : [];
  }
  const parts = Array.isArray(value) ? value : value.split(/[,;]/);
  return [...new Set(parts.map((part) => extractEmailAddress(String(part))).filter(Boolean))];
}

function inboundDedupeId(event: ResendEmailReceivedEvent): string {
  return event.email_id.trim();
}

export function parseResendWebhookDecision(payload: unknown): ResendWebhookDecision {
  const envelope = resendWebhookEnvelopeSchema.safeParse(payload);
  if (!envelope.success) {
    throw new ApiError(400, "VALIDATION_ERROR", "Payload Resend inválido");
  }
  const type = envelope.data.type?.trim() ?? "";
  if (type && type !== "email.received") {
    return { kind: "ignored" };
  }

  const data =
    envelope.data.data && typeof envelope.data.data === "object" && !Array.isArray(envelope.data.data)
      ? (envelope.data.data as Record<string, unknown>)
      : null;
  const emailId = typeof data?.email_id === "string" ? data.email_id.trim() : "";
  if (!emailId) {
    return { kind: "legacy" };
  }

  const parsed = resendEmailReceivedSchema.safeParse({
    ...envelope.data,
    type: "email.received",
    data: { ...data, email_id: emailId },
  });
  if (!parsed.success) {
    throw new ApiError(400, "VALIDATION_ERROR", "Payload Resend email.received inválido");
  }
  return {
    kind: "received",
    event: {
      email_id: parsed.data.data.email_id,
      from: parsed.data.data.from,
      to: parsed.data.data.to,
      subject: parsed.data.data.subject,
      message_id: parsed.data.data.message_id,
      attachments: parsed.data.data.attachments,
    },
  };
}

const QUOTE_BREAK =
  /^(?:on .+ wrote:|el .+ escribió:|el .+ escribio:|-----+\s*original message\s*-----+|-----+\s*mensaje original\s*-----+|de:\s.+|from:\s.+|enviado el:\s.+|sent:\s.+)$/i;

export function stripQuotedEmailReply(text: string): string {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const kept: string[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed === "--" || trimmed === "-- ") break;
    if (/^>/.test(trimmed)) break;
    if (QUOTE_BREAK.test(trimmed) && kept.some((entry) => entry.trim())) break;
    kept.push(line);
  }
  return kept.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

async function parseSpreadsheetRows(
  kind: "xlsx" | "csv",
  buffer: Buffer,
  filename: string,
): Promise<SpreadsheetIntakeRow[]> {
  if (kind === "csv") {
    return extractCsvBom(buffer, { file: filename }).map((line) => ({
      line_number: line.line_number,
      raw_text: line.raw_text,
      parsed_qty: line.parsed_qty,
      parsed_uom: line.parsed_uom,
    }));
  }

  await assertSpreadsheetSafe(buffer, filename);
  const dir = mkdtempSync(join(tmpdir(), "vq-inbound-"));
  try {
    const path = join(dir, "upload.xlsx");
    writeFileSync(path, buffer);
    const lines = await extractExcelBom(path);
    return lines.map((line) => ({
      line_number: line.line_number,
      raw_text: line.raw_text,
      parsed_qty: line.parsed_qty,
      parsed_uom: line.parsed_uom,
    }));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export async function normalizeInboundEmailRfq(email: FetchedResendEmail): Promise<NormalizedInboundEmailRfq> {
  const warnings: string[] = [];
  for (const attachment of email.attachments) {
    if (attachment.warning) warnings.push(attachment.warning);
  }

  const raw_text = email.plain_text.trim();
  const stripped_text = stripQuotedEmailReply(raw_text);
  const fetchedAttachments = email.attachments.filter((attachment) => attachment.status === "fetched" && attachment.buffer);
  const fetched = fetchedAttachments[0];
  if (fetchedAttachments.length > 1) {
    warnings.push(
      `Se recibió más de un Excel/CSV. Se usó ${fetched?.filename ?? "el primero"} y se omitieron los adjuntos adicionales.`,
    );
  }
  let spreadsheet: NormalizedInboundEmailRfq["spreadsheet"];

  if (fetched?.buffer) {
    const kind = fetched.filename.toLowerCase().endsWith(".csv") || fetched.mime.toLowerCase().includes("csv") ? "csv" : "xlsx";
    try {
      const rows = await parseSpreadsheetRows(kind, fetched.buffer, fetched.filename);
      spreadsheet = {
        name: fetched.filename,
        mime: fetched.mime,
        kind,
        buffer: fetched.buffer,
        rows,
      };
    } catch (error) {
      if (error instanceof ApiError && error.code === "ATTACHMENT_TOO_LARGE") throw error;
      if (error instanceof ApiError && error.status === 413) throw error;
      warnings.push(
        `No se pudo leer el adjunto ${fetched.filename}. Revisa que sea un Excel .xlsx o CSV válido, o pega las partidas en el correo.`,
      );
    }
  }

  if (!stripped_text && !spreadsheet) {
    warnings.push("El correo no contiene partidas en el texto ni un adjunto .xlsx/.csv usable.");
  }

  return {
    channel: "EMAIL",
    external_message_id: email.message_id || email.email_id,
    recipient_address: email.to[0] ?? "",
    sender_email: email.from,
    subject: email.subject,
    raw_text,
    stripped_text,
    spreadsheet,
    warnings,
  };
}

export function summarizeNormalizedInboundEmail(intake: NormalizedInboundEmailRfq): NormalizedInboundEmailRfq {
  return intake;
}

function ackFor(id: string, deduplicated: boolean): ResendInboundAck {
  return { ok: true, id, deduplicated };
}

export async function handleResendReceivedEmail(
  event: ResendEmailReceivedEvent,
  client: ResendReceivingClient = getResendReceivingClient(),
): Promise<ResendInboundAck> {
  const webhookSender = firstAddress(event.from);
  const webhookRecipients = allAddresses(event.to);
  if (webhookSender && !isCatalogInboundRecipient(webhookRecipients)) assertSenderAllowed(webhookSender);

  let distributorId: string | null = null;
  if (webhookRecipients.length > 0 && !isCatalogInboundRecipient(webhookRecipients)) {
    distributorId = await resolveLiveInboundEmailDistributor(webhookRecipients);
    const existing = await lookupInboundMessage("EMAIL", distributorId, inboundDedupeId(event));
    if (existing) return ackFor(event.email_id, true);
  }

  const fetched = await client.fetchReceivedEmail(event);
  if (!fetched.from) fetched.from = webhookSender;
  if (fetched.to.length === 0) fetched.to = webhookRecipients;
  if (!fetched.subject && event.subject) fetched.subject = event.subject;

  if (!fetched.from) {
    throw new ApiError(400, "VALIDATION_ERROR", "El correo inbound no trae remitente, destinatario o Message-ID");
  }
  if (isCatalogInboundRecipient(fetched.to) || isCatalogInboundRecipient(webhookRecipients)) {
    const catalogDistributor = await resolveCatalogInboundDistributor(
      fetched.to.length > 0 ? fetched.to : webhookRecipients,
    );
    const attachments = fetched.attachments
      .filter((file) => file.status === "fetched" && file.buffer)
      .map((file) => ({ name: file.filename, mime: file.mime, buffer: file.buffer! }));
    const catalog = await handleCatalogInboundEmail({
      distributorId: catalogDistributor,
      sender: fetched.from,
      attachments,
      messageId: fetched.message_id || event.email_id,
      extraProviderIds: [event.email_id],
    });
    return ackFor(event.email_id, catalog.duplicate);
  }
  assertSenderAllowed(fetched.from);
  if (fetched.to.length === 0) {
    throw new ApiError(400, "VALIDATION_ERROR", "El correo inbound no trae remitente, destinatario o Message-ID");
  }

  distributorId = await resolveLiveInboundEmailDistributor(fetched.to);
  const existing = await lookupInboundMessage("EMAIL", distributorId, inboundDedupeId(event));
  if (existing) return ackFor(event.email_id, true);

  await normalizeInboundEmailRfq(fetched);
  await recordInboundMessage({
    channel: "EMAIL",
    distributor_id: distributorId,
    provider_message_id: inboundDedupeId(event),
    rfq_id: event.email_id,
    in_reply_to: null,
    thread_rfq_id: null,
    created_at: Date.now(),
  });
  return ackFor(event.email_id, false);
}
