import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ApiError } from "./errors";

export const MAX_CATALOG_UPLOAD_BYTES = 5 * 1024 * 1024;

export async function readBodyCapped(
  request: Request,
  maxBytes = MAX_CATALOG_UPLOAD_BYTES,
): Promise<Buffer> {
  const declared = request.headers.get("content-length");
  if (declared) {
    const length = Number(declared);
    if (Number.isFinite(length) && length > maxBytes) {
      throw payloadTooLarge();
    }
  }

  if (!request.body) return Buffer.alloc(0);

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw payloadTooLarge();
      }
      chunks.push(value);
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // Reader may already be cancelled after a 413.
    }
  }
  return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)));
}

export async function parseMultipartCapped(
  request: Request,
  maxBytes = MAX_CATALOG_UPLOAD_BYTES,
): Promise<FormData> {
  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().includes("multipart/form-data")) {
    throw new ApiError(400, "VALIDATION_ERROR", "Envía el catálogo como multipart/form-data");
  }
  const bytes = await readBodyCapped(request, maxBytes);
  const reconstructed = new Request(request.url, {
    method: "POST",
    headers: { "content-type": contentType },
    body: new Uint8Array(bytes),
  });
  return reconstructed.formData();
}

export async function withTempDir<T>(fn: (dir: string) => Promise<T> | T): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), "vq-catalog-"));
  try {
    return await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function payloadTooLarge(): ApiError {
  return new ApiError(413, "PAYLOAD_TOO_LARGE", "El archivo excede el límite de 5 MB");
}

export function assertUploadSize(byteLength: number, maxBytes = MAX_CATALOG_UPLOAD_BYTES): void {
  if (byteLength > maxBytes) throw payloadTooLarge();
}
