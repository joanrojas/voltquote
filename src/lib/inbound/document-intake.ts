import {
  extractWhatsAppLines,
  parseMexicanElectricalQuery,
  stripPriceAnnotations,
  type ExtractedLine,
} from "@voltquote/ai-matching";
import { normalizeUom } from "@voltquote/pricing";
import { ApiError } from "../errors";
import type { SourcePreviewLine } from "../types";
import { assertUploadBuffersWithinCap, unsupportedRfqUpload } from "../upload-limits";
import { inspectPdf } from "./pdf-document";
import { MAX_DOCUMENT_LINES, resolveDocumentVisionExtractor, secureEndpoint } from "./vision-extractor";

export type DocumentMime = "image/jpeg" | "image/png" | "image/webp" | "application/pdf";

/** Below this legibility a person must confirm the line against the original. */
export const READING_CONFIDENCE_FLOOR = 0.85;
const SCAN_TIMEOUT_MS = 8_000;
const KNOWN_UOMS = new Set(["PZA", "M", "RLL100", "CAR1000", "CJA10", "TRM3M", "KG", "JGO"]);

type Region = [number, number, number, number];

export interface DocumentBomLine extends ExtractedLine {
  extraction_confidence: number;
  /** Spanish reason a person must check this line. Null when the reading is clear. */
  reading_note: string | null;
}

export interface DocumentIntake {
  name: string;
  mime: DocumentMime;
  buffer: Buffer;
  lines: DocumentBomLine[];
  preview_lines: SourcePreviewLine[];
}

interface TranscribedLine {
  rawLine: string;
  confidence: number;
  region: Region | null;
  /** Second reading by the vision model. Absent for typed PDF text. */
  model?: { quantity: number | null; unit: string | null };
}

/** File name whose extension matches the magic bytes, so WhatsApp and web share one reader. */
export function documentUploadNameForBuffer(buffer: Buffer, stem = "documento"): string | null {
  const mime = sniffDocumentMime(buffer);
  if (mime === "image/jpeg") return `${stem}.jpg`;
  if (mime === "image/png") return `${stem}.png`;
  if (mime === "image/webp") return `${stem}.webp`;
  if (mime === "application/pdf") return `${stem}.pdf`;
  return null;
}

export function sniffDocumentMime(buffer: Buffer): DocumentMime | null {
  const head = buffer.toString("latin1", 0, 12);
  if (head.startsWith("\xff\xd8\xff")) return "image/jpeg";
  if (head.startsWith("\x89PNG\r\n\x1a\n")) return "image/png";
  if (head.startsWith("RIFF") && head.endsWith("WEBP")) return "image/webp";
  if (head.startsWith("%PDF-")) return "application/pdf";
  return null;
}

function expectedMime(name: string): DocumentMime | null {
  const extension = name.toLowerCase().split(".").pop();
  if (extension === "jpg" || extension === "jpeg") return "image/jpeg";
  if (extension === "png") return "image/png";
  if (extension === "webp") return "image/webp";
  return extension === "pdf" ? "application/pdf" : null;
}

function rejectedFile(message: string): ApiError {
  return new ApiError(422, "FILE_REJECTED", message);
}

/** Optional antivirus gateway. Once configured, no verdict means no intake. */
export async function scanForMalware(buffer: Buffer): Promise<void> {
  const url = process.env.MALWARE_SCAN_URL?.trim();
  if (!url) return;
  const key = process.env.MALWARE_SCAN_KEY?.trim();
  let clean: unknown;
  try {
    const endpoint = secureEndpoint(url);
    if (!endpoint) throw new Error("insecure scan endpoint");
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/octet-stream",
        ...(key ? { Authorization: `Bearer ${key}` } : {}),
      },
      body: new Uint8Array(buffer),
      redirect: "error",
      signal: AbortSignal.timeout(SCAN_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error("scan failed");
    clean = ((await response.json()) as { clean?: unknown } | null)?.clean;
  } catch {
    throw new ApiError(
      503,
      "SCAN_UNAVAILABLE",
      "No pudimos revisar el archivo con el antivirus. Reintenta en un momento.",
    );
  }
  if (clean !== true) throw rejectedFile("El antivirus rechazó el archivo. No se creó la cotización.");
}

export function isKnownMaterial(
  item: { raw_text: string; parsed_brand?: string | null; parsed_mpn?: string | null },
): boolean {
  return Boolean(parseMexicanElectricalQuery(item.raw_text).category || item.parsed_brand || item.parsed_mpn);
}

const LEADING_NUMBER = /^(\d+)[).]?\s/;
const TWO_LEADING_NUMBERS = /^\d+[).]?\s+(?=\d+(?:[.,]\d+)?\s)/;

/**
 * A leading 1, 2, 3 column is usually the item number, not the quantity. Drop
 * it only when a second number follows on every row; otherwise flag the rows.
 */
function numberedRows(texts: string[]): Array<{ text: string; ambiguousIndex: boolean }> {
  const numbered = texts.filter((text) => LEADING_NUMBER.test(text));
  const sequence =
    numbered.length >= 2 && numbered.every((text, idx) => Number(LEADING_NUMBER.exec(text)?.[1]) === idx + 1);
  const strip = sequence && numbered.every((text) => TWO_LEADING_NUMBERS.test(text));
  return texts.map((text) => ({
    text: strip ? text.replace(TWO_LEADING_NUMBERS, "") : text,
    ambiguousIndex: !strip && (TWO_LEADING_NUMBERS.test(text) || (sequence && LEADING_NUMBER.test(text))),
  }));
}

/** Compares the deterministic parse with the model. Any difference goes to a person. */
function reconcile(item: ExtractedLine, source: TranscribedLine, compare: boolean) {
  const notes: string[] = [];
  let qty = item.parsed_qty;
  let uom = item.parsed_uom;
  if (source.model && compare) {
    const { quantity } = source.model;
    if (quantity !== null && qty !== null && quantity !== qty) {
      notes.push(`la cantidad puede ser ${qty} o ${quantity}`);
    } else if ((quantity === null) !== (qty === null)) {
      qty = qty ?? quantity;
      notes.push("la cantidad no es clara");
    }
    const unit = normalizeUom(source.model.unit);
    if (unit && KNOWN_UOMS.has(unit)) {
      if (uom && normalizeUom(uom) !== unit) notes.push("la unidad no es clara");
      uom = uom ?? unit;
    }
  }
  if (qty === null) notes.push("no se leyó la cantidad y se puso 1");
  if (source.confidence < READING_CONFIDENCE_FLOOR) notes.push("el renglón se lee con dificultad");
  return { qty, uom, notes };
}

function buildLines(transcript: TranscribedLine[]): Pick<DocumentIntake, "lines" | "preview_lines"> {
  const rows = numberedRows(transcript.map((line) => line.rawLine.replace(/\s+/g, " ").trim()));
  const lines: DocumentBomLine[] = [];
  // Every transcribed row stays in the preview, also the ones that are not items.
  const preview_lines = transcript.map((source, idx): SourcePreviewLine => {
    const row = rows[idx]!;
    const items = extractWhatsAppLines(stripPriceAnnotations(row.text)).filter(
      (item) => source.model || item.parsed_qty !== null || isKnownMaterial(item),
    );
    const preview: SourcePreviewLine = {
      text: source.rawLine,
      line_numbers: [],
      region: source.region,
      doubtful: false,
    };
    for (const item of items) {
      const { qty, uom, notes } = reconcile(item, source, items.length === 1);
      if (row.ambiguousIndex) notes.push("el primer número puede ser de partida y no la cantidad");
      if (items.length > 1) notes.push("el renglón tiene varias partidas");
      const line_number = lines.length + 1;
      lines.push({
        ...item,
        line_number,
        source_ref: { message_line: idx + 1, ...(source.region ? { bbox: source.region } : {}) },
        parsed_qty: qty,
        parsed_uom: uom,
        extraction_confidence: source.confidence,
        reading_note: notes.length ? `Verifica con el original: ${notes.join("; ")}.` : null,
      });
      preview.line_numbers.push(line_number);
      preview.doubtful ||= notes.length > 0;
    }
    return preview;
  });
  return { lines, preview_lines };
}

/** Typed rows of a 1-page PDF, or null when it needs a visual reading. */
function transcribeTypedPdf(buffer: Buffer): TranscribedLine[] | null {
  const pdf = inspectPdf(buffer);
  if (pdf.encrypted) throw rejectedFile("El PDF tiene contraseña. Sube una copia sin protección.");
  if (pdf.activeContent) {
    throw rejectedFile("El PDF contiene scripts o archivos incrustados. Imprímelo a PDF de nuevo o sube una foto.");
  }
  if (pdf.pages !== 1) {
    throw new ApiError(
      422,
      "PDF_PAGE_LIMIT",
      pdf.pages > 1
        ? `El PDF tiene ${pdf.pages} páginas y por ahora leemos solo 1. Sube la página con la lista de material.`
        : "No pudimos contar las páginas del PDF. Imprímelo a PDF de nuevo o sube una foto.",
    );
  }
  if (!pdf.textRows || pdf.textRows.length > MAX_DOCUMENT_LINES) return null;
  return pdf.textRows.map((rawLine) => ({ rawLine, confidence: 1, region: null }));
}

async function transcribeWithVision(buffer: Buffer, mime: DocumentMime): Promise<TranscribedLine[]> {
  const extracted = await resolveDocumentVisionExtractor().extract({ buffer, mime });
  return extracted.map((line) => ({
    rawLine: line.rawLine,
    confidence: line.confidence,
    region: line.region ? (line.region.map((n) => n / 1_000) as Region) : null,
    model: { quantity: line.quantity, unit: line.unit },
  }));
}

/** Validates, scans and transcribes one photo or 1-page PDF. Never touches prices. */
export async function readDocumentIntake(file: { name: string; buffer: Buffer }): Promise<DocumentIntake> {
  assertUploadBuffersWithinCap([file]);
  const expected = expectedMime(file.name);
  if (!expected) throw unsupportedRfqUpload(file.name);
  if (sniffDocumentMime(file.buffer) !== expected) {
    throw new ApiError(
      415,
      "UNSUPPORTED_MEDIA_TYPE",
      "El contenido del archivo no coincide con su extensión. Sube una foto JPG, PNG o WEBP, o un PDF de 1 página.",
    );
  }
  await scanForMalware(file.buffer);

  const original = { name: file.name, mime: expected, buffer: file.buffer };
  if (expected === "application/pdf") {
    const typed = transcribeTypedPdf(file.buffer);
    const built = typed && buildLines(typed);
    if (built?.lines.some((line) => line.parsed_qty !== null && isKnownMaterial(line))) {
      return { ...original, ...built };
    }
  }

  const built = buildLines(await transcribeWithVision(file.buffer, expected));
  if (built.lines.length === 0) {
    throw new ApiError(
      422,
      "NO_LINES_FOUND",
      "No encontramos partidas en el archivo. Toma la foto más cerca y con buena luz, o pega el texto de la lista.",
    );
  }
  return { ...original, ...built };
}
