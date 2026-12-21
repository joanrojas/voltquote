import { ApiError } from "../errors";
import { readRequestBytesWithinCap } from "../upload-limits";

/**
 * Signature-only webhook body reader.
 * Viewer cookies, demo sessions, and x-cursor-identity headers never authorize ingress.
 */
export async function readSignedWebhookBytes(request: Request): Promise<Uint8Array> {
  return readRequestBytesWithinCap(request);
}

export function parseWebhookJson(rawBody: Uint8Array): unknown {
  try {
    return JSON.parse(Buffer.from(rawBody).toString("utf8"));
  } catch {
    throw new ApiError(400, "VALIDATION_ERROR", "JSON inválido");
  }
}
