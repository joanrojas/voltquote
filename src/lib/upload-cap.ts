import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ApiError } from "./errors";
import {
  MAX_UPLOAD_BYTES,
  payloadTooLarge,
  readRequestBytesWithinCap,
  requestFromBytes,
} from "./upload-limits";

export const MAX_CATALOG_UPLOAD_BYTES = MAX_UPLOAD_BYTES;

export async function readBodyCapped(request: Request): Promise<Buffer> {
  return Buffer.from(await readRequestBytesWithinCap(request));
}

export async function parseMultipartCapped(request: Request): Promise<FormData> {
  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().includes("multipart/form-data")) {
    throw new ApiError(400, "VALIDATION_ERROR", "Envía el catálogo como multipart/form-data");
  }
  const bytes = await readRequestBytesWithinCap(request);
  return requestFromBytes(request, bytes).formData();
}

export async function withTempDir<T>(fn: (dir: string) => Promise<T> | T): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), "vq-catalog-"));
  try {
    return await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function assertUploadSize(byteLength: number, maxBytes = MAX_CATALOG_UPLOAD_BYTES): void {
  if (byteLength > maxBytes) throw payloadTooLarge("El archivo excede el límite de 5 MB");
}
