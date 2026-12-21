import { ApiError } from "../errors";
import { MAX_UPLOAD_BYTES } from "../upload-limits";
import { stripHtml } from "./email-parser";

export const RESEND_RECEIVING_BASE_URL = "https://api.resend.com/emails/receiving";
export const ATTACHMENT_TOO_LARGE = "ATTACHMENT_TOO_LARGE";
export const RESEND_API_KEY_MISSING = "RESEND_API_KEY_MISSING";
export const RESEND_FETCH_FAILED = "RESEND_FETCH_FAILED";

const FETCH_TIMEOUT_MS = 15_000;
const ALLOWED_DOWNLOAD_HOSTS = new Set(["api.resend.com", "cdn.resend.app"]);

export interface ResendWebhookAttachmentMeta {
  id?: string;
  filename?: string;
  name?: string;
  content_type?: string;
  contentType?: string;
  size?: number;
}

export interface ResendEmailReceivedEvent {
  email_id: string;
  from?: string | string[] | { email?: string };
  to?: string | string[];
  subject?: string;
  message_id?: string;
  attachments?: ResendWebhookAttachmentMeta[];
}

export interface FetchedResendAttachment {
  id: string | null;
  filename: string;
  mime: string;
  status: "fetched" | "unsupported" | "too_large";
  buffer?: Buffer;
  warning?: string;
  recovery?: {
    accepted: string[];
    action: string;
  };
}

export interface FetchedResendEmail {
  email_id: string;
  message_id: string;
  from: string;
  to: string[];
  subject: string;
  text: string;
  html: string;
  plain_text: string;
  attachments: FetchedResendAttachment[];
}

export interface ResendReceivingClient {
  fetchReceivedEmail(event: ResendEmailReceivedEvent): Promise<FetchedResendEmail>;
}

export interface ResendReceivingClientOptions {
  apiKey?: string;
  fetchImpl?: typeof fetch;
  baseUrl?: string;
}

let clientOverride: ResendReceivingClient | null = null;

export function setResendReceivingClient(client: ResendReceivingClient | null): void {
  clientOverride = client;
}

export function resetResendReceivingClient(): void {
  clientOverride = null;
}

export function getResendReceivingClient(): ResendReceivingClient {
  return clientOverride ?? new HttpResendReceivingClient();
}

export function attachmentTooLarge(filename: string): ApiError {
  return new ApiError(
    413,
    ATTACHMENT_TOO_LARGE,
    `El adjunto ${filename} excede el límite de 5 MB. Reduce el archivo o envía un Excel .xlsx / CSV más pequeño.`,
    { max_bytes: MAX_UPLOAD_BYTES, file_name: filename },
  );
}

export function missingResendApiKey(): ApiError {
  return new ApiError(
    503,
    RESEND_API_KEY_MISSING,
    "No está configurada la clave de Resend para leer el correo recibido. Configura RESEND_API_KEY e inténtalo de nuevo.",
  );
}

export function resendFetchFailed(message: string): ApiError {
  return new ApiError(502, RESEND_FETCH_FAILED, message);
}

export function unsupportedAttachmentRecovery(filename: string): {
  warning: string;
  recovery: { accepted: string[]; action: string };
} {
  return {
    warning: `El adjunto ${filename} no está soportado. Envía Excel .xlsx o CSV, o pega las partidas en el cuerpo del correo.`,
    recovery: {
      accepted: [".xlsx", ".csv"],
      action: "Convierte el archivo a .xlsx o .csv y reenvía el correo, o pega las partidas en el texto.",
    },
  };
}

export function classifyInboundAttachment(filename: string, mime: string): "xlsx" | "csv" | "unsupported" {
  const lower = filename.trim().toLowerCase();
  const type = mime.trim().toLowerCase();
  if (lower.endsWith(".xlsx") || type.includes("spreadsheetml")) return "xlsx";
  if (lower.endsWith(".csv") || type.includes("csv") || type === "text/csv") return "csv";
  return "unsupported";
}

function attachmentFilename(meta: ResendWebhookAttachmentMeta): string {
  return (meta.filename ?? meta.name ?? "adjunto.bin").trim() || "adjunto.bin";
}

function attachmentMime(meta: ResendWebhookAttachmentMeta): string {
  return (meta.content_type ?? meta.contentType ?? "application/octet-stream").trim() || "application/octet-stream";
}

function extractEmailAddress(value: string): string {
  const angle = value.match(/<([^>]+)>/);
  return (angle?.[1] ?? value).trim().toLowerCase();
}

function splitAddresses(value: string | string[] | { email?: string } | undefined): string[] {
  if (!value) return [];
  if (typeof value === "object" && !Array.isArray(value)) {
    return splitAddresses(value.email);
  }
  const parts = Array.isArray(value) ? value : value.split(/[,;]/);
  return parts.map((part) => extractEmailAddress(String(part))).filter(Boolean);
}

function requireApiKey(explicit?: string): string {
  const key = (explicit ?? process.env.RESEND_API_KEY ?? "").trim();
  if (!key) throw missingResendApiKey();
  return key;
}

function inboundLog(event: string, fields: Record<string, string | number | boolean | null>): void {
  console.info(JSON.stringify({ event, ...fields }));
}

export function assertAllowedResendDownloadUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw resendFetchFailed("La URL de descarga del adjunto de Resend es inválida");
  }
  if (parsed.protocol !== "https:") {
    throw resendFetchFailed("La descarga del adjunto de Resend debe usar HTTPS");
  }
  const host = parsed.hostname.toLowerCase();
  const allowed =
    ALLOWED_DOWNLOAD_HOSTS.has(host) ||
    host.endsWith(".resend.com") ||
    host.endsWith(".resend.app") ||
    host.endsWith(".cloudfront.net");
  if (!allowed) {
    throw resendFetchFailed("Host de descarga de adjunto de Resend no permitido");
  }
  return parsed;
}

async function fetchWithTimeout(fetchImpl: typeof fetch, url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetchImpl(url, {
      ...init,
      redirect: "error",
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw resendFetchFailed("No se pudo contactar la API de recepción de Resend");
  }
}

async function cancelBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // ignore cancel failures after abort or consumption
  }
}

export async function readResponseBytesWithinCap(response: Response, filename: string): Promise<Buffer> {
  const declared = response.headers.get("content-length");
  if (declared !== null && declared.trim() !== "") {
    const bytes = Number(declared);
    if (Number.isFinite(bytes) && bytes > MAX_UPLOAD_BYTES) {
      await cancelBody(response);
      throw attachmentTooLarge(filename);
    }
  }
  if (!response.body) return Buffer.alloc(0);

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_UPLOAD_BYTES) {
        throw attachmentTooLarge(filename);
      }
      chunks.push(value);
    }
  } finally {
    try {
      await reader.cancel();
    } catch {
      // ignore cancel failures after the body was consumed or aborted
    }
  }
  return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)));
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function stringField(record: Record<string, unknown> | null, key: string): string {
  const value = record?.[key];
  return typeof value === "string" ? value : "";
}

export class HttpResendReceivingClient implements ResendReceivingClient {
  constructor(private readonly options: ResendReceivingClientOptions = {}) {}

  async fetchReceivedEmail(event: ResendEmailReceivedEvent): Promise<FetchedResendEmail> {
    const apiKey = requireApiKey(this.options.apiKey);
    const fetchImpl = this.options.fetchImpl ?? fetch;
    const emailId = event.email_id.trim();
    if (!emailId) {
      throw new ApiError(400, "VALIDATION_ERROR", "El evento email.received no incluye email_id");
    }

    const baseUrl = (this.options.baseUrl ?? RESEND_RECEIVING_BASE_URL).replace(/\/$/, "");
    const emailResponse = await fetchWithTimeout(
      fetchImpl,
      `${baseUrl}/${encodeURIComponent(emailId)}`,
      { headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" } },
    );
    if (!emailResponse.ok) {
      await cancelBody(emailResponse);
      throw resendFetchFailed("No se pudo leer el correo recibido en Resend");
    }

    let payload: unknown;
    try {
      payload = await emailResponse.json();
    } catch {
      throw resendFetchFailed("Resend devolvió un correo recibido inválido");
    }
    const email = asRecord(payload);
    if (!email) {
      throw resendFetchFailed("Resend devolvió un correo recibido inválido");
    }

    const text = stringField(email, "text");
    const html = stringField(email, "html");
    const plain_text = text.trim() || stripHtml(html);
    const from = splitAddresses(
      (typeof email.from === "string" || Array.isArray(email.from) ? email.from : event.from) as
        | string
        | string[]
        | undefined,
    )[0] ?? splitAddresses(event.from)[0] ?? "";
    const to = [
      ...splitAddresses(Array.isArray(email.to) || typeof email.to === "string" ? (email.to as string | string[]) : event.to),
      ...splitAddresses(event.to),
    ];
    const subject = stringField(email, "subject") || event.subject || "";
    const message_id = stringField(email, "message_id") || event.message_id || emailId;

    const apiAttachments = Array.isArray(email.attachments) ? email.attachments : [];
    const eventAttachments = event.attachments ?? [];
    const merged = mergeAttachmentMeta(apiAttachments, eventAttachments);

    const attachments: FetchedResendAttachment[] = [];
    let fetchedTotal = 0;
    for (const meta of merged) {
      const filename = attachmentFilename(meta);
      const mime = attachmentMime(meta);
      const kind = classifyInboundAttachment(filename, mime);
      if (kind === "unsupported") {
        const rejected = unsupportedAttachmentRecovery(filename);
        attachments.push({
          id: meta.id ?? null,
          filename,
          mime,
          status: "unsupported",
          warning: rejected.warning,
          recovery: rejected.recovery,
        });
        continue;
      }

      if (typeof meta.size === "number" && Number.isFinite(meta.size) && meta.size > MAX_UPLOAD_BYTES) {
        throw attachmentTooLarge(filename);
      }

      const buffer = await this.downloadAttachment({
        apiKey,
        fetchImpl,
        baseUrl,
        emailId,
        attachmentId: meta.id,
        filename,
      });
      fetchedTotal += buffer.byteLength;
      if (fetchedTotal > MAX_UPLOAD_BYTES) {
        throw attachmentTooLarge(filename);
      }
      attachments.push({
        id: meta.id ?? null,
        filename,
        mime,
        status: "fetched",
        buffer,
      });
    }

    inboundLog("resend_email_fetched", {
      email_id: emailId,
      attachment_count: attachments.length,
      fetched_count: attachments.filter((item) => item.status === "fetched").length,
      unsupported_count: attachments.filter((item) => item.status === "unsupported").length,
    });

    return {
      email_id: emailId,
      message_id,
      from,
      to: [...new Set(to.filter(Boolean))],
      subject,
      text,
      html,
      plain_text,
      attachments,
    };
  }

  private async downloadAttachment(args: {
    apiKey: string;
    fetchImpl: typeof fetch;
    baseUrl: string;
    emailId: string;
    attachmentId?: string;
    filename: string;
  }): Promise<Buffer> {
    if (!args.attachmentId) {
      throw resendFetchFailed(`El adjunto ${args.filename} no incluye identificador de descarga`);
    }
    const metaResponse = await fetchWithTimeout(
      args.fetchImpl,
      `${args.baseUrl}/${encodeURIComponent(args.emailId)}/attachments/${encodeURIComponent(args.attachmentId)}`,
      { headers: { Authorization: `Bearer ${args.apiKey}`, Accept: "application/json" } },
    );
    if (!metaResponse.ok) {
      await cancelBody(metaResponse);
      throw resendFetchFailed(`No se pudo obtener el adjunto ${args.filename} desde Resend`);
    }
    let metaPayload: unknown;
    try {
      metaPayload = await metaResponse.json();
    } catch {
      throw resendFetchFailed(`Resend devolvió metadatos inválidos para ${args.filename}`);
    }
    const meta = asRecord(metaPayload);
    const downloadUrl = stringField(meta, "download_url");
    if (!downloadUrl) {
      throw resendFetchFailed(`Resend no devolvió URL de descarga para ${args.filename}`);
    }
    const declaredSize = meta?.size;
    if (typeof declaredSize === "number" && Number.isFinite(declaredSize) && declaredSize > MAX_UPLOAD_BYTES) {
      throw attachmentTooLarge(args.filename);
    }

    const allowedUrl = assertAllowedResendDownloadUrl(downloadUrl);
    const downloadHeaders: Record<string, string> = {};
    if (allowedUrl.origin === new URL(args.baseUrl).origin) {
      downloadHeaders.Authorization = `Bearer ${args.apiKey}`;
    }
    const downloadResponse = await fetchWithTimeout(args.fetchImpl, allowedUrl.toString(), {
      headers: downloadHeaders,
    });
    if (!downloadResponse.ok) {
      await cancelBody(downloadResponse);
      throw resendFetchFailed(`No se pudo descargar el adjunto ${args.filename}`);
    }
    return readResponseBytesWithinCap(downloadResponse, args.filename);
  }
}

function mergeAttachmentMeta(
  apiAttachments: unknown[],
  eventAttachments: ResendWebhookAttachmentMeta[],
): ResendWebhookAttachmentMeta[] {
  const byId = new Map<string, ResendWebhookAttachmentMeta>();
  const unnamed: ResendWebhookAttachmentMeta[] = [];

  const ingest = (raw: unknown) => {
    const record = asRecord(raw);
    if (!record) return;
    const meta: ResendWebhookAttachmentMeta = {
      id: typeof record.id === "string" ? record.id : undefined,
      filename:
        typeof record.filename === "string"
          ? record.filename
          : typeof record.name === "string"
            ? record.name
            : undefined,
      content_type:
        typeof record.content_type === "string"
          ? record.content_type
          : typeof record.contentType === "string"
            ? record.contentType
            : undefined,
      size: typeof record.size === "number" ? record.size : undefined,
    };
    if (meta.id) {
      byId.set(meta.id, { ...byId.get(meta.id), ...meta });
      return;
    }
    unnamed.push(meta);
  };

  for (const item of eventAttachments) ingest(item);
  for (const item of apiAttachments) ingest(item);
  return [...byId.values(), ...unnamed];
}
