import ExcelJS from "exceljs";
import { z } from "zod";
import { ApiError } from "../errors";
import { MAX_UPLOAD_BYTES } from "../upload-limits";
import type { RfqSourceFileInput } from "./rfq-sources";
import {
  MAX_SPREADSHEET_ROWS,
  MAX_SPREADSHEET_SHEETS,
  assertDecodedBytesWithinCap,
  decodeBase64Limited,
  extractPdfTextLayer,
  inspectZipArchive,
} from "./limits";

const attachmentSchema = z
  .object({
    Name: z.string().optional(),
    name: z.string().optional(),
    filename: z.string().optional(),
    Content: z.string().optional(),
    content: z.string().optional(),
    ContentType: z.string().optional(),
    content_type: z.string().optional(),
    ContentTypeFull: z.string().optional(),
    ContentLength: z.number().optional(),
  })
  .passthrough();

const headerSchema = z
  .object({
    Name: z.string().optional(),
    name: z.string().optional(),
    Value: z.string().optional(),
    value: z.string().optional(),
  })
  .passthrough();

export const postmarkInboundSchema = z
  .object({
    From: z.string().optional(),
    FromFull: z.object({ Email: z.string().optional() }).passthrough().optional(),
    To: z.string().optional(),
    ToFull: z.array(z.object({ Email: z.string().optional() }).passthrough()).optional(),
    OriginalRecipient: z.string().optional(),
    Subject: z.string().optional(),
    MessageID: z.string().optional(),
    TextBody: z.string().optional(),
    HtmlBody: z.string().optional(),
    Headers: z.array(headerSchema).optional(),
    Attachments: z.array(attachmentSchema).optional(),
  })
  .passthrough();

const resendDataSchema = z
  .object({
    from: z.union([z.string(), z.object({ email: z.string().optional() }).passthrough()]).optional(),
    to: z.union([z.string(), z.array(z.string())]).optional(),
    subject: z.string().optional(),
    message_id: z.string().optional(),
    email_id: z.string().optional(),
    text: z.string().optional(),
    html: z.string().optional(),
    headers: z.union([z.array(headerSchema), z.record(z.string())]).optional(),
    attachments: z.array(attachmentSchema).optional(),
  })
  .passthrough();

export const resendInboundSchema = z
  .object({
    type: z.string().optional(),
    data: resendDataSchema.optional(),
    from: resendDataSchema.shape.from,
    to: resendDataSchema.shape.to,
    subject: z.string().optional(),
    message_id: z.string().optional(),
    text: z.string().optional(),
    html: z.string().optional(),
    headers: resendDataSchema.shape.headers,
    attachments: z.array(attachmentSchema).optional(),
  })
  .passthrough();

export interface ParsedAttachment {
  name: string;
  mime: string;
  buffer: Buffer;
}

export interface ParsedInboundEmail {
  provider: "postmark" | "resend";
  sender: string;
  recipients: string[];
  subject: string;
  text: string;
  html: string;
  messageId: string;
  inReplyTo: string | null;
  references: string[];
  attachments: ParsedAttachment[];
}

function headerLookup(
  headers: Array<{ Name?: string; name?: string; Value?: string; value?: string }> | Record<string, string> | undefined,
  key: string,
): string | null {
  if (!headers) return null;
  const wanted = key.toLowerCase();
  if (Array.isArray(headers)) {
    for (const header of headers) {
      const name = (header.Name ?? header.name ?? "").toLowerCase();
      if (name === wanted) return (header.Value ?? header.value ?? "").trim() || null;
    }
    return null;
  }
  for (const [name, value] of Object.entries(headers)) {
    if (name.toLowerCase() === wanted) return value.trim() || null;
  }
  return null;
}

function extractEmailAddress(value: string): string {
  const angle = value.match(/<([^>]+)>/);
  return (angle?.[1] ?? value).trim().toLowerCase();
}

function splitAddresses(value: string | string[] | undefined): string[] {
  if (!value) return [];
  const parts = Array.isArray(value) ? value : value.split(/[,;]/);
  return parts.map((part) => extractEmailAddress(part)).filter(Boolean);
}

export function stripHtml(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function parseReferences(value: string | null): string[] {
  if (!value) return [];
  return value
    .split(/\s+/)
    .map((part) => part.trim())
    .filter(Boolean);
}

function attachmentName(raw: z.infer<typeof attachmentSchema>): string {
  return (raw.Name ?? raw.name ?? raw.filename ?? "adjunto.bin").trim() || "adjunto.bin";
}

function attachmentMime(raw: z.infer<typeof attachmentSchema>): string {
  return (raw.ContentType ?? raw.content_type ?? raw.ContentTypeFull ?? "application/octet-stream").trim();
}

function parseAttachments(raw: z.infer<typeof attachmentSchema>[] | undefined): ParsedAttachment[] {
  const out: ParsedAttachment[] = [];
  let total = 0;
  for (const item of raw ?? []) {
    const encoded = item.Content ?? item.content ?? "";
    const buffer = encoded ? decodeBase64Limited(encoded, `Adjunto ${attachmentName(item)}`) : Buffer.alloc(0);
    total += buffer.byteLength;
    assertDecodedBytesWithinCap(total, "El total de adjuntos");
    out.push({
      name: attachmentName(item),
      mime: attachmentMime(item),
      buffer,
    });
  }
  return out;
}

function detectProvider(payload: unknown): "postmark" | "resend" {
  if (!payload || typeof payload !== "object") {
    throw new ApiError(400, "VALIDATION_ERROR", "JSON de correo inbound inválido");
  }
  const record = payload as Record<string, unknown>;
  if (record.MessageID || record.FromFull || record.TextBody || record.Attachments) return "postmark";
  if (record.type || record.data || record.message_id || record.text) return "resend";
  if (record.From || record.To) return "postmark";
  return "resend";
}

export function parseInboundEmailPayload(
  payload: unknown,
  providerHint?: "postmark" | "resend",
): ParsedInboundEmail {
  const provider = providerHint ?? detectProvider(payload);
  if (provider === "postmark") {
    const parsed = postmarkInboundSchema.safeParse(payload);
    if (!parsed.success) {
      throw new ApiError(400, "VALIDATION_ERROR", "Payload Postmark inválido");
    }
    const body = parsed.data;
    const headers = body.Headers;
    const sender = extractEmailAddress(body.FromFull?.Email ?? body.From ?? "");
    const originalRecipients = splitAddresses(body.OriginalRecipient);
    const recipients = (
      originalRecipients.length > 0
        ? originalRecipients
        : [
            ...splitAddresses(body.To),
            ...(body.ToFull ?? []).map((entry) => extractEmailAddress(entry.Email ?? "")),
          ]
    ).filter(Boolean);
    const messageId =
      (body.MessageID ?? headerLookup(headers, "message-id") ?? "").trim() ||
      headerLookup(headers, "Message-ID") ||
      "";
    if (!sender || recipients.length === 0 || !messageId) {
      throw new ApiError(400, "VALIDATION_ERROR", "El correo inbound no trae remitente, destinatario o Message-ID");
    }
    return {
      provider,
      sender,
      recipients: [...new Set(recipients)],
      subject: body.Subject ?? "",
      text: body.TextBody ?? "",
      html: body.HtmlBody ?? "",
      messageId,
      inReplyTo: headerLookup(headers, "in-reply-to"),
      references: parseReferences(headerLookup(headers, "references")),
      attachments: parseAttachments(body.Attachments),
    };
  }

  const parsed = resendInboundSchema.safeParse(payload);
  if (!parsed.success) {
    throw new ApiError(400, "VALIDATION_ERROR", "Payload Resend inválido");
  }
  const data = parsed.data.data ?? {
    from: parsed.data.from,
    to: parsed.data.to,
    subject: parsed.data.subject,
    message_id: parsed.data.message_id,
    text: parsed.data.text,
    html: parsed.data.html,
    headers: parsed.data.headers,
    attachments: parsed.data.attachments,
  };
  const senderRaw =
    typeof data.from === "string" ? data.from : (data.from?.email ?? "");
  const sender = extractEmailAddress(senderRaw);
  const recipients = splitAddresses(data.to);
  const messageId = String(data.message_id ?? data.email_id ?? headerLookup(data.headers, "message-id") ?? "").trim();
  if (!sender || recipients.length === 0 || !messageId) {
    throw new ApiError(400, "VALIDATION_ERROR", "El correo inbound no trae remitente, destinatario o Message-ID");
  }
  return {
    provider: "resend",
    sender,
    recipients: [...new Set(recipients)],
    subject: data.subject ?? "",
    text: data.text ?? "",
    html: data.html ?? "",
    messageId,
    inReplyTo: headerLookup(data.headers, "in-reply-to"),
    references: parseReferences(headerLookup(data.headers, "references")),
    attachments: parseAttachments(data.attachments),
  };
}

function supportedAttachment(name: string, mime: string): "csv" | "xlsx" | "txt" | "pdf" | null {
  const lower = name.toLowerCase();
  if (lower.endsWith(".csv") || mime.includes("csv")) return "csv";
  if (lower.endsWith(".xlsx") || mime.includes("spreadsheetml")) return "xlsx";
  if (lower.endsWith(".txt") || mime.startsWith("text/plain")) return "txt";
  if (lower.endsWith(".pdf") || mime.includes("pdf")) return "pdf";
  return null;
}

/** Returns the names of the sheets that have content. */
export async function assertSpreadsheetSafe(buffer: Buffer, name: string): Promise<{ sheets: string[] }> {
  assertDecodedBytesWithinCap(buffer.byteLength, `Archivo ${name}`);
  inspectZipArchive(buffer);
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(buffer as unknown as ArrayBuffer);
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(400, "VALIDATION_ERROR", "No se pudo leer el Excel inbound");
  }
  if (workbook.worksheets.length > MAX_SPREADSHEET_SHEETS) {
    throw new ApiError(413, "PAYLOAD_TOO_LARGE", "El Excel tiene demasiadas hojas");
  }
  let rows = 0;
  for (const sheet of workbook.worksheets) {
    rows += sheet.rowCount;
    if (rows > MAX_SPREADSHEET_ROWS) {
      throw new ApiError(413, "PAYLOAD_TOO_LARGE", "El Excel excede el máximo de filas permitido");
    }
  }
  return { sheets: workbook.worksheets.filter((sheet) => sheet.actualRowCount > 0).map((sheet) => sheet.name) };
}

/** Some clients send a generic name with the right MIME type. The RFQ reader goes by extension. */
export function withExtension(name: string, extension: ".xlsx" | ".csv"): string {
  return name.toLowerCase().endsWith(extension) ? name : `${name}${extension}`;
}

/** Empty when the PDF has no readable text, so the RFQ reader names it in a warning. */
export function pdfTextOrEmpty(buffer: Buffer): string {
  try {
    return extractPdfTextLayer(buffer);
  } catch (error) {
    if (error instanceof ApiError && error.status === 413) throw error;
    return "";
  }
}

export interface ExtractedInboundBom {
  pasted_text: string;
  /** Every attachment, also unsupported ones: the RFQ reader names what it cannot use. */
  files: RfqSourceFileInput[];
}

export async function extractInboundBom(email: ParsedInboundEmail): Promise<ExtractedInboundBom> {
  const pasted_text = email.text.trim() || stripHtml(email.html);
  const files: RfqSourceFileInput[] = [];
  let supported = 0;
  let decodedTotal = Buffer.byteLength(pasted_text, "utf8");
  assertDecodedBytesWithinCap(decodedTotal, "El cuerpo del correo");

  for (const attachment of email.attachments) {
    decodedTotal += attachment.buffer.byteLength;
    assertDecodedBytesWithinCap(decodedTotal, "El total de adjuntos");
    const kind = supportedAttachment(attachment.name, attachment.mime);
    if (kind) supported += 1;
    if (kind === "xlsx" || kind === "csv") {
      files.push({ ...attachment, name: withExtension(attachment.name, `.${kind}`) });
    } else if (kind === "txt") {
      files.push({ ...attachment, text: attachment.buffer.toString("utf8") });
    } else if (kind === "pdf") {
      files.push({ ...attachment, text: pdfTextOrEmpty(attachment.buffer) });
    } else {
      files.push(attachment);
    }
  }

  if (pasted_text.length > 200_000) {
    throw new ApiError(400, "VALIDATION_ERROR", "El texto del correo excede el límite permitido");
  }
  if (!pasted_text && supported === 0) {
    throw new ApiError(400, "VALIDATION_ERROR", "El correo no contiene partidas ni adjuntos soportados");
  }
  if (decodedTotal > MAX_UPLOAD_BYTES) {
    throw new ApiError(413, "PAYLOAD_TOO_LARGE", "La carga excede el límite de 5 MB");
  }
  return { pasted_text, files };
}
