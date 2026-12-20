import { ApiError } from "./errors";

/** Strict total request / file cap for Excel and CSV RFQ uploads. */
export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
export const MAX_STORED_SANDBOX_RFQS = 120;
export const MAX_STORED_AUDIT_EVENTS = 5_000;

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
