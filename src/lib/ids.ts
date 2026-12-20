import { createHash, randomUUID } from "node:crypto";

export function newId(): string {
  return randomUUID();
}

/** RFC 4122 UUID v5-like deterministic id from a stable sandbox key. */
export function stableId(key: string): string {
  const hash = createHash("sha1").update(`voltquote.mx:${key}`).digest();
  const bytes = Buffer.from(hash.subarray(0, 16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x50;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function goldenRfqId(goldenId: string): string {
  return stableId(`golden-rfq:${goldenId}`);
}

export function goldenQuoteId(goldenId: string): string {
  return stableId(`golden-quote:${goldenId}`);
}

export function goldenLineId(goldenId: string, lineNumber: number, kind: "rfq" | "quote"): string {
  return stableId(`golden-${kind}-line:${goldenId}:${lineNumber}`);
}
