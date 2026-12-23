import type { DocumentMime } from "./inbound/document-intake";
import { sniffDocumentMime } from "./inbound/document-intake";

const DECLARED_DOCUMENT_MIMES = new Set<DocumentMime>([
  "image/jpeg",
  "image/png",
  "image/webp",
  "application/pdf",
]);

export interface OriginalDocumentBytes {
  name: string;
  mime: string;
  buffer: Buffer;
}

function extensionForMime(mime: string): string {
  if (mime === "image/png") return ".png";
  if (mime === "image/webp") return ".webp";
  if (mime === "application/pdf") return ".pdf";
  return ".jpg";
}

function mimeFromName(name: string): DocumentMime | null {
  const lower = name.toLowerCase();
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".pdf")) return "application/pdf";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  return null;
}

/** Keep the inbound photo or PDF bytes so the seller can open the original beside the lines. */
export function originalDocumentFromFiles(
  files: Array<{ name: string; mime: string; buffer: Buffer }>,
): OriginalDocumentBytes | null {
  for (const file of files) {
    const sniffed = sniffDocumentMime(file.buffer);
    const declared = DECLARED_DOCUMENT_MIMES.has(file.mime as DocumentMime)
      ? (file.mime as DocumentMime)
      : mimeFromName(file.name);
    const mime = sniffed ?? declared;
    if (!mime) continue;
    const hasExtension = /\.(jpe?g|png|webp|pdf)$/i.test(file.name);
    return {
      name: hasExtension ? file.name : `${file.name.replace(/\.[^.]+$/, "")}${extensionForMime(mime)}`,
      mime,
      buffer: file.buffer,
    };
  }
  return null;
}
