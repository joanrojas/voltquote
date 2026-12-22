import { ApiError } from "./errors";

/** Strict total request / file cap for every RFQ upload. */
export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
/** Files read into one RFQ. Together they also share the 5 MB cap. */
export const MAX_RFQ_FILES = 8;
/** Browser guard below Vercel's 4.5 MB request limit; the server cap stays 5 MB. */
export const CLIENT_UPLOAD_GUARD_BYTES = 4 * 1024 * 1024;
export const UNSUPPORTED_RFQ_UPLOAD_MESSAGE =
  "Aceptamos fotos JPG, PNG o WEBP, PDF de 1 página, Excel .xlsx, CSV o texto pegado";

export function isSupportedRfqUploadName(name: string): boolean {
  return /\.(xlsx|csv)$/i.test(name) || isDocumentUploadName(name);
}

/** Photos and PDFs go through the document reader instead of the spreadsheet parser. */
export function isDocumentUploadName(name: string): boolean {
  return /\.(jpe?g|png|webp|pdf)$/i.test(name);
}

export function unsupportedRfqUpload(name?: string): ApiError {
  return new ApiError(415, "UNSUPPORTED_MEDIA_TYPE", UNSUPPORTED_RFQ_UPLOAD_MESSAGE, {
    file_name: name ?? null,
    accepted: [".jpg", ".jpeg", ".png", ".webp", ".pdf", ".xlsx", ".csv"],
  });
}

export function assertSupportedRfqUploadName(name: string): void {
  if (!isSupportedRfqUploadName(name)) {
    throw unsupportedRfqUpload(name);
  }
}
export const MAX_STORED_SANDBOX_RFQS = 120;
export const MAX_STORED_AUDIT_EVENTS = 5_000;
export const MAX_STORED_IDEMPOTENCY_KEYS = 2_000;

export function payloadTooLarge(message = "La carga excede el límite de 5 MB"): ApiError {
  return new ApiError(413, "PAYLOAD_TOO_LARGE", message, {
    max_bytes: MAX_UPLOAD_BYTES,
  });
}

export function assertContentLengthWithinCap(contentLength: string | null): void {
  if (contentLength === null || contentLength.trim() === "") return;
  const bytes = Number(contentLength);
  if (!Number.isFinite(bytes) || bytes < 0) {
    throw new ApiError(400, "VALIDATION_ERROR", "Content-Length inválido");
  }
  if (bytes > MAX_UPLOAD_BYTES) {
    throw payloadTooLarge();
  }
}

export function assertDeclaredFileSizes(files: Array<{ name: string; size: number }>): void {
  let total = 0;
  for (const file of files) {
    if (file.size > MAX_UPLOAD_BYTES) {
      throw payloadTooLarge(`Archivo ${file.name} excede 5 MB`);
    }
    total += file.size;
  }
  if (total > MAX_UPLOAD_BYTES) {
    throw payloadTooLarge("El total de archivos excede 5 MB");
  }
}

export function assertUploadBuffersWithinCap(
  files: Array<{ name: string; buffer: Buffer }>,
): void {
  let total = 0;
  for (const file of files) {
    const size = file.buffer.byteLength;
    if (size > MAX_UPLOAD_BYTES) {
      throw payloadTooLarge(`Archivo ${file.name} excede 5 MB`);
    }
    total += size;
  }
  if (total > MAX_UPLOAD_BYTES) {
    throw payloadTooLarge("El total de archivos excede 5 MB");
  }
}

/** Read a request body with a hard byte cap, including chunked uploads that omit Content-Length. */
export async function readRequestBytesWithinCap(request: Request): Promise<Uint8Array> {
  assertContentLengthWithinCap(request.headers.get("content-length"));
  if (!request.body) return new Uint8Array();

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_UPLOAD_BYTES) {
      throw payloadTooLarge();
    }
    chunks.push(value);
  }

  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

export function requestFromBytes(request: Request, body: Uint8Array): Request {
  return new Request(request.url, {
    method: request.method,
    headers: request.headers,
    body,
    duplex: "half",
  } as RequestInit);
}
