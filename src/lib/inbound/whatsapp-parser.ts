import { z } from "zod";
import {
  DEMO_VOICE_TRANSCRIPT,
  assertDemoFixtureScope,
  isDemoFixtureMediaId,
  isDemoVoiceFixtureBuffer,
  lookupDemoFixtureMedia,
} from "../demo-inbound-fixtures";
import { ApiError } from "../errors";
import { MAX_UPLOAD_BYTES, payloadTooLarge } from "../upload-limits";
import { withExtension } from "./email-parser";
import { documentUploadNameForBuffer, sniffDocumentMime } from "./document-intake";
import { assertDecodedBytesWithinCap } from "./limits";
import type { RfqSourceFileInput } from "./rfq-sources";
import {
  ConfiguredDocumentVisionExtractor,
  extractedDocumentText,
} from "./vision-extractor";

const mediaSchema = z
  .object({
    id: z.string().min(1),
    mime_type: z.string().optional(),
    sha256: z.string().optional(),
    caption: z.string().optional(),
    filename: z.string().optional(),
    voice: z.boolean().optional(),
  })
  .passthrough();

const messageSchema = z
  .object({
    from: z.string().optional(),
    id: z.string().min(1),
    timestamp: z.string().optional(),
    type: z.string().min(1),
    text: z.object({ body: z.string().optional() }).passthrough().optional(),
    audio: mediaSchema.optional(),
    image: mediaSchema.optional(),
    document: mediaSchema.optional(),
  })
  .passthrough();

export const whatsappWebhookSchema = z
  .object({
    object: z.string().optional(),
    entry: z
      .array(
        z
          .object({
            id: z.string().optional(),
            changes: z
              .array(
                z
                  .object({
                    field: z.string().optional(),
                    value: z
                      .object({
                        messaging_product: z.string().optional(),
                        metadata: z
                          .object({
                            display_phone_number: z.string().optional(),
                            phone_number_id: z.string().optional(),
                          })
                          .passthrough()
                          .optional(),
                        messages: z.array(messageSchema).optional(),
                        statuses: z.array(z.unknown()).optional(),
                      })
                      .passthrough(),
                  })
                  .passthrough(),
              )
              .optional(),
          })
          .passthrough(),
      )
      .optional(),
  })
  .passthrough();

export interface FetchedMedia {
  buffer: Buffer;
  mime: string;
  filename?: string;
}

export interface MediaFetcher {
  fetchMedia(mediaId: string): Promise<FetchedMedia>;
}

export interface AudioTranscriber {
  transcribe(input: { buffer: Buffer; mime: string }): Promise<string>;
}

export interface ImageExtractor {
  extractText(input: { buffer: Buffer; mime: string }): Promise<string>;
}

export interface WhatsAppExtractors {
  mediaFetcher: MediaFetcher;
  audioTranscriber: AudioTranscriber;
  imageExtractor: ImageExtractor;
}

export interface ParsedWhatsAppMessage {
  messageId: string;
  phoneNumberId: string;
  /** Sender wa_id: international digits without "+". Personal data, never log it. */
  from: string | null;
  type: "text" | "audio" | "image" | "document" | "unsupported";
  text: string;
  mediaId: string | null;
  mime: string | null;
  filename: string | null;
  caption: string | null;
}

const extractorOverrides: Partial<WhatsAppExtractors> = {};

export function setWhatsAppExtractors(overrides: Partial<WhatsAppExtractors> | null): void {
  extractorOverrides.mediaFetcher = overrides?.mediaFetcher;
  extractorOverrides.audioTranscriber = overrides?.audioTranscriber;
  extractorOverrides.imageExtractor = overrides?.imageExtractor;
}

export function resetWhatsAppExtractors(): void {
  setWhatsAppExtractors(null);
}

const FETCH_TIMEOUT_MS = 15_000;
const META_MEDIA_HOSTS = new Set(["graph.facebook.com", "lookaside.fbsbx.com"]);

function mediaLog(event: string, fields: Record<string, string | number | boolean | null>): void {
  console.info(JSON.stringify({ event, ...fields }));
}

function mediaMimeLabel(mime: string | null | undefined): string {
  const value = mime?.split(";")[0]?.trim().toLowerCase() ?? "";
  return value || "application/octet-stream";
}

export function assertAllowedMetaMediaUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new ApiError(422, "MEDIA_FETCH_FAILED", "URL de medio de WhatsApp inválida");
  }
  if (parsed.protocol !== "https:") {
    throw new ApiError(422, "MEDIA_FETCH_FAILED", "El medio de WhatsApp debe usar HTTPS");
  }
  const host = parsed.hostname.toLowerCase();
  const allowed =
    META_MEDIA_HOSTS.has(host) ||
    host.endsWith(".fbcdn.net") ||
    host.endsWith(".fbsbx.com") ||
    host.endsWith(".facebook.com");
  if (!allowed) {
    throw new ApiError(422, "MEDIA_FETCH_FAILED", "Host de medio de WhatsApp no permitido");
  }
  return parsed;
}

async function fetchWithTimeout(url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, {
      ...init,
      redirect: "error",
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(422, "MEDIA_FETCH_FAILED", "No se pudo contactar el origen oficial del medio");
  }
}

async function readResponseBytesLimited(
  response: Response,
  label: string,
  mime: string,
): Promise<Buffer> {
  const declared = response.headers.get("content-length");
  if (declared) {
    const bytes = Number(declared);
    if (Number.isFinite(bytes) && bytes > MAX_UPLOAD_BYTES) {
      mediaLog("whatsapp_media_rejected", {
        reason: "size_cap",
        mime,
        declared_bytes: bytes,
        content_length_present: true,
        size_cap_bytes: MAX_UPLOAD_BYTES,
      });
      throw payloadTooLarge(`${label} excede el límite de 5 MB`);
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
        mediaLog("whatsapp_media_rejected", {
          reason: "size_cap",
          mime,
          bytes: total,
          content_length_present: Boolean(declared),
          size_cap_bytes: MAX_UPLOAD_BYTES,
        });
        throw payloadTooLarge(`${label} excede el límite de 5 MB`);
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

export class GraphMediaFetcher implements MediaFetcher {
  constructor(
    private readonly accessToken: string,
    private readonly apiVersion = process.env.WHATSAPP_GRAPH_VERSION?.trim() || "v21.0",
  ) {}

  async fetchMedia(mediaId: string): Promise<FetchedMedia> {
    const metaResponse = await fetchWithTimeout(
      `https://graph.facebook.com/${this.apiVersion}/${encodeURIComponent(mediaId)}`,
      { headers: { Authorization: `Bearer ${this.accessToken}` } },
    );
    if (!metaResponse.ok) {
      throw new ApiError(422, "MEDIA_FETCH_FAILED", "No se pudo obtener el medio de WhatsApp");
    }
    const meta = (await metaResponse.json()) as { url?: string; mime_type?: string; file_size?: string | number };
    if (!meta.url) {
      throw new ApiError(422, "MEDIA_FETCH_FAILED", "WhatsApp no devolvió URL de medio");
    }
    const mediaUrl = assertAllowedMetaMediaUrl(meta.url);
    const mime = mediaMimeLabel(meta.mime_type);
    if (meta.file_size !== undefined) {
      const size = Number(meta.file_size);
      if (Number.isFinite(size) && size > MAX_UPLOAD_BYTES) {
        mediaLog("whatsapp_media_rejected", {
          reason: "size_cap",
          mime,
          declared_bytes: size,
          content_length_present: false,
          size_cap_bytes: MAX_UPLOAD_BYTES,
        });
        throw payloadTooLarge("El medio de WhatsApp excede el límite de 5 MB");
      }
    }
    const mediaResponse = await fetchWithTimeout(mediaUrl.toString(), {
      headers: { Authorization: `Bearer ${this.accessToken}` },
    });
    if (!mediaResponse.ok) {
      throw new ApiError(422, "MEDIA_FETCH_FAILED", "No se pudo descargar el medio de WhatsApp");
    }
    const buffer = await readResponseBytesLimited(mediaResponse, "El medio de WhatsApp", mime);
    mediaLog("whatsapp_media_downloaded", {
      mime: mediaMimeLabel(meta.mime_type ?? mediaResponse.headers.get("content-type")),
      bytes: buffer.byteLength,
      content_length_present: Boolean(mediaResponse.headers.get("content-length")),
      size_cap_bytes: MAX_UPLOAD_BYTES,
      within_cap: buffer.byteLength <= MAX_UPLOAD_BYTES,
    });
    return {
      buffer,
      mime: meta.mime_type ?? mediaResponse.headers.get("content-type") ?? "application/octet-stream",
    };
  }
}

export class ConfiguredAudioTranscriber implements AudioTranscriber {
  async transcribe(input: { buffer: Buffer; mime: string }): Promise<string> {
    const endpoint = process.env.TRANSCRIPTION_API_URL?.trim() || process.env.OPENAI_TRANSCRIPTION_URL?.trim();
    const apiKey = process.env.TRANSCRIPTION_API_KEY?.trim() || process.env.OPENAI_API_KEY?.trim();
    if (!endpoint || !apiKey) {
      throw new ApiError(422, "EXTRACTOR_UNAVAILABLE", "No hay transcriptor de audio configurado");
    }
    assertDecodedBytesWithinCap(input.buffer.byteLength, "El audio");
    const form = new FormData();
    form.set("file", new Blob([new Uint8Array(input.buffer)], { type: input.mime }), "voice.ogg");
    form.set("model", process.env.TRANSCRIPTION_MODEL?.trim() || "whisper-1");
    form.set("language", "es");
    const response = await fetchWithTimeout(endpoint, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}` },
      body: form,
    });
    if (!response.ok) {
      throw new ApiError(422, "TRANSCRIPTION_FAILED", "No se pudo transcribir la nota de voz");
    }
    const body = (await response.json()) as { text?: string };
    return (body.text ?? "").trim();
  }
}

export class ConfiguredImageExtractor implements ImageExtractor {
  async extractText(input: { buffer: Buffer; mime: string }): Promise<string> {
    assertDecodedBytesWithinCap(input.buffer.byteLength, "La imagen");
    const lines = await new ConfiguredDocumentVisionExtractor().extract(input);
    return extractedDocumentText(lines);
  }
}

class DemoFixtureMediaFetcher implements MediaFetcher {
  constructor(private readonly inner: MediaFetcher) {}

  async fetchMedia(mediaId: string): Promise<FetchedMedia> {
    if (!isDemoFixtureMediaId(mediaId)) return this.inner.fetchMedia(mediaId);
    assertDemoFixtureScope();
    const fixture = lookupDemoFixtureMedia(mediaId);
    if (!fixture) {
      throw new ApiError(422, "MEDIA_FETCH_FAILED", "No se encontró el medio de prueba de WhatsApp");
    }
    mediaLog("whatsapp_media_downloaded", {
      mime: mediaMimeLabel(fixture.mime),
      bytes: fixture.buffer.byteLength,
      content_length_present: false,
      size_cap_bytes: MAX_UPLOAD_BYTES,
      within_cap: fixture.buffer.byteLength <= MAX_UPLOAD_BYTES,
    });
    return fixture;
  }
}

class DemoFixtureAudioTranscriber implements AudioTranscriber {
  constructor(private readonly inner: AudioTranscriber) {}

  async transcribe(input: { buffer: Buffer; mime: string }): Promise<string> {
    if (isDemoVoiceFixtureBuffer(input.buffer)) {
      assertDemoFixtureScope();
      return DEMO_VOICE_TRANSCRIPT;
    }
    return this.inner.transcribe(input);
  }
}

export function resolveWhatsAppExtractors(): WhatsAppExtractors {
  const token = process.env.WHATSAPP_ACCESS_TOKEN?.trim() ?? "";
  const liveFetcher: MediaFetcher = token
    ? new GraphMediaFetcher(token)
    : {
        async fetchMedia() {
          throw new ApiError(422, "EXTRACTOR_UNAVAILABLE", "No hay token de WhatsApp Cloud API configurado");
        },
      };
  return {
    mediaFetcher: extractorOverrides.mediaFetcher ?? new DemoFixtureMediaFetcher(liveFetcher),
    audioTranscriber:
      extractorOverrides.audioTranscriber ?? new DemoFixtureAudioTranscriber(new ConfiguredAudioTranscriber()),
    imageExtractor: extractorOverrides.imageExtractor ?? new ConfiguredImageExtractor(),
  };
}

export function parseWhatsAppWebhook(payload: unknown): {
  messages: ParsedWhatsAppMessage[];
  ignoredStatuses: number;
  ignoredUnsupported: number;
} {
  const parsed = whatsappWebhookSchema.safeParse(payload);
  if (!parsed.success) {
    throw new ApiError(400, "VALIDATION_ERROR", "Payload de WhatsApp Cloud API inválido");
  }
  if (parsed.data.object !== "whatsapp_business_account") {
    throw new ApiError(400, "VALIDATION_ERROR", "Solo se acepta el webhook oficial de WhatsApp Business Cloud API");
  }

  const messages: ParsedWhatsAppMessage[] = [];
  let ignoredStatuses = 0;
  let ignoredUnsupported = 0;
  for (const entry of parsed.data.entry ?? []) {
    for (const change of entry.changes ?? []) {
      const value = change.value;
      if (value.messaging_product && value.messaging_product !== "whatsapp") {
        throw new ApiError(400, "VALIDATION_ERROR", "Producto de mensajería no soportado");
      }
      ignoredStatuses += value.statuses?.length ?? 0;
      const phoneNumberId = value.metadata?.phone_number_id?.trim() ?? "";
      for (const message of value.messages ?? []) {
        const type = message.type;
        if (type === "text") {
          messages.push({
            messageId: message.id,
            phoneNumberId,
            from: message.from ?? null,
            type: "text",
            text: message.text?.body ?? "",
            mediaId: null,
            mime: null,
            filename: null,
            caption: null,
          });
          continue;
        }
        if (type === "audio" && message.audio?.id) {
          messages.push({
            messageId: message.id,
            phoneNumberId,
            from: message.from ?? null,
            type: "audio",
            text: "",
            mediaId: message.audio.id,
            mime: message.audio.mime_type ?? "audio/ogg",
            filename: null,
            caption: null,
          });
          continue;
        }
        if (type === "image" && message.image?.id) {
          messages.push({
            messageId: message.id,
            phoneNumberId,
            from: message.from ?? null,
            type: "image",
            text: "",
            mediaId: message.image.id,
            mime: message.image.mime_type ?? "image/jpeg",
            filename: null,
            caption: message.image.caption ?? null,
          });
          continue;
        }
        if (type === "document" && message.document?.id) {
          messages.push({
            messageId: message.id,
            phoneNumberId,
            from: message.from ?? null,
            type: "document",
            text: "",
            mediaId: message.document.id,
            mime: message.document.mime_type ?? "application/octet-stream",
            filename: message.document.filename ?? "documento.bin",
            caption: message.document.caption ?? null,
          });
          continue;
        }
        ignoredUnsupported += 1;
      }
    }
  }
  return { messages, ignoredStatuses, ignoredUnsupported };
}

export async function extractWhatsAppBom(
  message: ParsedWhatsAppMessage,
  extractors: WhatsAppExtractors = resolveWhatsAppExtractors(),
): Promise<{ pasted_text: string; files: RfqSourceFileInput[] }> {
  if (message.type === "unsupported") {
    throw new ApiError(400, "VALIDATION_ERROR", "Tipo de mensaje de WhatsApp no soportado");
  }
  if (message.type === "text") {
    const text = message.text.trim();
    if (!text) throw new ApiError(400, "VALIDATION_ERROR", "El mensaje de WhatsApp está vacío");
    return { pasted_text: text, files: [] };
  }
  if (!message.mediaId) {
    throw new ApiError(400, "VALIDATION_ERROR", "El mensaje de WhatsApp no incluye medio");
  }
  if (isDemoFixtureMediaId(message.mediaId)) {
    const { resolveInboundWhatsAppDistributor } = await import("./channel-routes");
    const distributorId = resolveInboundWhatsAppDistributor(message.phoneNumberId).distributor_id;
    const { SANDBOX_DISTRIBUTOR_ID } = await import("@voltquote/schema");
    if (distributorId !== SANDBOX_DISTRIBUTOR_ID) {
      throw new ApiError(
        403,
        "DEMO_FIXTURE_FORBIDDEN",
        "Los medios de prueba solo se aceptan en la demo de Distribuidora Eléctrica del Norte.",
      );
    }
  }
  const media = await extractors.mediaFetcher.fetchMedia(message.mediaId);
  assertDecodedBytesWithinCap(media.buffer.byteLength, "El medio de WhatsApp");

  const caption = message.caption?.trim() ?? "";
  if (message.type === "audio") {
    const mime = message.mime ?? media.mime;
    if (!/ogg|opus|mpeg|mp4|aac|amr/i.test(mime)) {
      throw new ApiError(400, "VALIDATION_ERROR", "Formato de audio no soportado");
    }
    const transcript = (await extractors.audioTranscriber.transcribe({ buffer: media.buffer, mime })).trim();
    if (!transcript) {
      throw new ApiError(400, "VALIDATION_ERROR", "La nota de voz no produjo texto");
    }
    return { pasted_text: transcript, files: [] };
  }

  if (message.type === "image") {
    const sniffed = sniffDocumentMime(media.buffer);
    if (sniffed !== "image/jpeg" && sniffed !== "image/png" && sniffed !== "image/webp") {
      throw new ApiError(
        415,
        "UNSUPPORTED_MEDIA_TYPE",
        "El contenido del archivo no coincide con una foto JPG, PNG o WEBP. Toma la foto de nuevo o pega el texto.",
      );
    }
    const name = documentUploadNameForBuffer(media.buffer, "foto-whatsapp");
    if (!name) {
      throw new ApiError(
        415,
        "UNSUPPORTED_MEDIA_TYPE",
        "El contenido del archivo no coincide con una foto JPG, PNG o WEBP. Toma la foto de nuevo o pega el texto.",
      );
    }
    // Same reader as the web upload: original bytes. Caption stays on pasted_text.
    return { pasted_text: caption, files: [{ name, mime: sniffed, buffer: media.buffer, read_as_document: true }] };
  }

  const filename = message.filename ?? media.filename ?? "documento.bin";
  const mime = message.mime ?? media.mime;
  const lower = filename.toLowerCase();
  if (lower.endsWith(".xlsx") || mime.includes("spreadsheetml")) {
    return { pasted_text: caption, files: [{ name: withExtension(filename, ".xlsx"), mime, buffer: media.buffer }] };
  }
  if (lower.endsWith(".csv") || mime.includes("csv")) {
    return { pasted_text: caption, files: [{ name: withExtension(filename, ".csv"), mime, buffer: media.buffer }] };
  }
  if (lower.endsWith(".txt") || mime.startsWith("text/plain")) {
    const text = media.buffer.toString("utf8");
    return { pasted_text: caption, files: [{ name: filename, mime, buffer: media.buffer, text }] };
  }
  if (lower.endsWith(".pdf") || mime.includes("pdf")) {
    if (sniffDocumentMime(media.buffer) !== "application/pdf") {
      throw new ApiError(
        415,
        "UNSUPPORTED_MEDIA_TYPE",
        "El contenido del archivo no coincide con un PDF. Envía el PDF de nuevo o pega el texto.",
      );
    }
    const name = documentUploadNameForBuffer(media.buffer, filename.replace(/\.pdf$/i, "") || "lista-whatsapp");
    if (!name) {
      throw new ApiError(400, "VALIDATION_ERROR", "El PDF no es un documento válido");
    }
    return {
      pasted_text: caption,
      files: [{ name, mime: "application/pdf", buffer: media.buffer, read_as_document: true }],
    };
  }
  // With a caption the RFQ is still created and names the file it could not read.
  if (caption) return { pasted_text: caption, files: [{ name: filename, mime, buffer: media.buffer }] };
  throw new ApiError(400, "VALIDATION_ERROR", "Documento de WhatsApp no soportado");
}
