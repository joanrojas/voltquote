import { ApiError } from "./errors";
import { scanForMalware, sniffDocumentMime, type DocumentMime } from "./inbound/document-intake";
import { inspectPdf } from "./inbound/pdf-document";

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

function claimedDocumentMime(file: { name: string; mime: string }): DocumentMime | null {
  if (DECLARED_DOCUMENT_MIMES.has(file.mime as DocumentMime)) return file.mime as DocumentMime;
  return mimeFromName(file.name);
}

function omittedOriginalWarning(name: string, reason: string): string {
  return `«${name}» no se guardó como original: ${reason}`;
}

function pdfUnsafeReason(buffer: Buffer): string | null {
  try {
    const pdf = inspectPdf(buffer);
    if (pdf.encrypted) return "El PDF tiene contraseña. Sube una copia sin protección.";
    if (pdf.activeContent) {
      return "El PDF contiene scripts o archivos incrustados. Imprímelo a PDF de nuevo o sube una foto.";
    }
    if (pdf.pages !== 1) {
      return pdf.pages > 1
        ? `El PDF tiene ${pdf.pages} páginas y por ahora leemos solo 1. Sube la página con la lista de material.`
        : "No pudimos contar las páginas del PDF. Imprímelo a PDF de nuevo o sube una foto.";
    }
    return null;
  } catch (error) {
    if (error instanceof ApiError) return error.message;
    return "El archivo no es un PDF válido. Expórtalo de nuevo e inténtalo otra vez.";
  }
}

/**
 * Keep the inbound photo or PDF bytes so the seller can open the original beside the lines.
 * MIME comes only from magic bytes. Declared type and file extension are ignored.
 */
export function originalDocumentFromFiles(
  files: Array<{ name: string; mime: string; buffer: Buffer }>,
): OriginalDocumentBytes | null {
  for (const file of files) {
    const mime = sniffDocumentMime(file.buffer);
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

/** Fail-closed checks before an original is stored or served inline. */
export async function assertOriginalDocumentSafe(file: OriginalDocumentBytes): Promise<DocumentMime> {
  const mime = sniffDocumentMime(file.buffer);
  if (!mime || mime !== file.mime) {
    throw new ApiError(
      415,
      "UNSUPPORTED_MEDIA_TYPE",
      "El contenido del archivo no coincide con su tipo. Sube una foto JPG, PNG o WEBP, o un PDF de 1 página.",
    );
  }
  await scanForMalware(file.buffer);
  if (mime === "application/pdf") {
    const reason = pdfUnsafeReason(file.buffer);
    if (reason) throw new ApiError(422, "FILE_REJECTED", reason);
  }
  return mime;
}

/**
 * Accept one original photo or PDF for persistence. Unsafe attachments are omitted
 * and named in `warnings`. Antivirus unavailability still fails closed.
 */
export async function acceptOriginalDocumentFromFiles(
  files: Array<{ name: string; mime: string; buffer: Buffer }>,
  warnings: string[],
): Promise<OriginalDocumentBytes | null> {
  for (const file of files) {
    if (!sniffDocumentMime(file.buffer) && claimedDocumentMime(file)) {
      warnings.push(
        omittedOriginalWarning(
          file.name,
          "el contenido no coincide con una foto JPG, PNG o WEBP ni con un PDF.",
        ),
      );
    }
  }

  const candidate = originalDocumentFromFiles(files);
  if (!candidate) return null;

  try {
    await assertOriginalDocumentSafe(candidate);
    return candidate;
  } catch (error) {
    if (error instanceof ApiError && (error.status === 503 || error.code === "SCAN_UNAVAILABLE")) {
      throw error;
    }
    const reason = error instanceof ApiError ? error.message : "no pasó la revisión de seguridad.";
    warnings.push(omittedOriginalWarning(candidate.name, reason));
    return null;
  }
}

/** Refuse to serve a stored original that would fail intake checks. */
export async function assertStoredOriginalServable(file: {
  file_name: string;
  mime: string;
  content: Buffer;
}): Promise<void> {
  try {
    await assertOriginalDocumentSafe({ name: file.file_name, mime: file.mime, buffer: file.content });
  } catch (error) {
    if (error instanceof ApiError && (error.status === 503 || error.code === "SCAN_UNAVAILABLE")) {
      throw error;
    }
    throw new ApiError(
      422,
      "FILE_REJECTED",
      "El archivo original no se puede mostrar porque no pasó la revisión de seguridad.",
    );
  }
}
