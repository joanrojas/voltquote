import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Rfq, RfqLine } from "@voltquote/schema";
import { decodeCsvText, extractCsvBom, extractExcelBom, extractWhatsAppIntake } from "@voltquote/ai-matching";
import { ApiError } from "../errors";
import type { SourcePreview } from "../types";
import {
  assertUploadBuffersWithinCap,
  isDocumentUploadName,
  MAX_RFQ_FILES,
  payloadTooLarge,
  UNSUPPORTED_RFQ_UPLOAD_MESSAGE,
  unsupportedRfqUpload,
} from "../upload-limits";
import { isKnownMaterial, readDocumentIntake, scanForMalware, type DocumentIntake } from "./document-intake";
import { assertSpreadsheetSafe } from "./email-parser";
import { MAX_SPREADSHEET_ROWS } from "./limits";
import {
  acceptOriginalDocumentFromFiles,
  type OriginalDocumentBytes,
} from "../original-document";

export const MAX_PASTE_CHARS = 200_000;
const MAX_LISTED_TEXT_ROWS = 10;
const SPREADSHEET_HEADERS = ["Cant", "U.M.", "Descripción"];

export interface RfqSourceFileInput {
  name: string;
  mime: string;
  buffer: Buffer;
  /** Text an inbound channel already extracted (TXT, PDF text layer, photo). Empty means unreadable. */
  text?: string;
  /** WhatsApp photos and PDFs use the same document reader as the web upload. */
  read_as_document?: boolean;
}

export interface RfqSourcesInput {
  pasted_text?: string;
  files?: RfqSourceFileInput[];
  /** Attachments the channel could not hand over, already described in Spanish. */
  warnings?: string[];
}

export interface RfqSourceLine {
  line_number: number;
  raw_text: string;
  source_ref: RfqLine["source_ref"];
  parsed_qty: number | null;
  parsed_uom: string | null;
  parsed_brand?: string | null;
  parsed_mpn?: string | null;
  parsed_sku?: string | null;
  extraction_confidence?: number;
  reading_note?: string | null;
}

export interface RfqSources {
  lines: RfqSourceLine[];
  preview: SourcePreview;
  source_files: Rfq["source_files"];
  document: DocumentIntake | null;
  /** Photo or PDF bytes kept for the review pane. Never stored in workspace_snapshot. */
  original_document: OriginalDocumentBytes | null;
}

interface SourcePart {
  lines: RfqSourceLine[];
  preview: SourcePreview;
}

export function safeUploadName(name: string): string {
  const base = name.replace(/\\/g, "/").split("/").pop() ?? "";
  const cleaned = base.replace(/[^\w.\- ()[\]]+/g, "_").slice(0, 120);
  if (!cleaned || cleaned === "." || cleaned === "..") return "upload.bin";
  return cleaned;
}

/** Two files with one name would make the source of a line ambiguous. */
function withDistinctNames(files: RfqSourceFileInput[]): RfqSourceFileInput[] {
  const used = new Set<string>();
  return files.map((file) => {
    const base = safeUploadName(file.name);
    const dot = base.lastIndexOf(".");
    const stem = dot > 0 ? base.slice(0, dot) : base;
    const extension = dot > 0 ? base.slice(dot) : "";
    let name = base;
    for (let n = 2; used.has(name.toLowerCase()); n += 1) name = `${stem} (${n})${extension}`;
    used.add(name.toLowerCase());
    return { ...file, name };
  });
}

function isReadable(file: RfqSourceFileInput): boolean {
  return file.text !== undefined || /\.(xlsx|csv)$/i.test(file.name);
}

/** Size, bomb and antivirus failures stop the whole intake instead of skipping one file. */
function stopsIntake(error: ApiError): boolean {
  return error.status === 413 || error.status === 503 || error.code === "FILE_REJECTED";
}

function asReadError(error: unknown): ApiError {
  if (error instanceof ApiError) return error;
  return new ApiError(
    400,
    "VALIDATION_ERROR",
    "No se pudo leer la lista de material. Incluye encabezados Cantidad, U.M. y Descripción, o un CSV simple cantidad,unidad,descripción.",
  );
}

function spreadsheetRows(lines: RfqSourceLine[]): NonNullable<SourcePreview["rows"]> {
  return lines.map((line) => ({
    row: line.source_ref.row ?? line.line_number,
    cells: [String(line.parsed_qty ?? ""), line.parsed_uom ?? "", line.raw_text],
  }));
}

async function readExcel(file: RfqSourceFileInput, warnings: string[]): Promise<SourcePart> {
  const { sheets } = await assertSpreadsheetSafe(file.buffer, file.name);
  const dir = mkdtempSync(join(tmpdir(), "vq-"));
  let lines: RfqSourceLine[];
  try {
    const path = join(dir, "upload.xlsx");
    writeFileSync(path, file.buffer);
    lines = (await extractExcelBom(path)).map((line) => ({
      ...line,
      source_ref: { ...line.source_ref, file: file.name },
    }));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  const read = new Set(lines.map((line) => line.source_ref.sheet));
  const skipped = lines.length > 0 ? sheets.filter((sheet) => !read.has(sheet)) : [];
  if (skipped.length > 0) {
    warnings.push(
      `«${file.name}»: no se tomaron partidas de ${skipped.map((sheet) => `la hoja «${sheet}»`).join(", ")}. Revisa si contiene material.`,
    );
  }
  return {
    lines,
    preview: {
      kind: "EXCEL",
      sheet: lines[0]?.source_ref.sheet,
      headers: SPREADSHEET_HEADERS,
      rows: spreadsheetRows(lines),
      file_name: file.name,
    },
  };
}

function readCsv(file: RfqSourceFileInput): SourcePart {
  if (file.buffer.includes(0)) {
    throw new ApiError(400, "VALIDATION_ERROR", "El contenido no es un CSV de texto. Guárdalo como CSV UTF-8 o Excel .xlsx.");
  }
  const lines: RfqSourceLine[] = extractCsvBom(file.buffer, { file: file.name });
  if (lines.length > MAX_SPREADSHEET_ROWS) {
    throw payloadTooLarge("El CSV excede el máximo de filas permitido");
  }
  return {
    lines,
    preview: {
      kind: "CSV",
      headers: SPREADSHEET_HEADERS,
      rows: spreadsheetRows(lines),
      text: decodeCsvText(file.buffer),
      file_name: file.name,
    },
  };
}

function readText(text: string, fileName?: string, warnings?: string[]): SourcePart {
  if (text.length > MAX_PASTE_CHARS) {
    throw new ApiError(
      400,
      "VALIDATION_ERROR",
      fileName ? "El texto excede el límite permitido" : "El texto pegado excede el límite permitido",
    );
  }
  if (fileName && !text.trim()) {
    throw new ApiError(400, "VALIDATION_ERROR", "No contiene texto legible. Envía Excel .xlsx, CSV o pega las partidas.");
  }
  const intake = extractWhatsAppIntake(text);
  if (warnings) {
    for (const note of intake.notes) {
      warnings.push(`Nota del mensaje: «${note.slice(0, 80)}»`);
    }
  }
  const lines: RfqSourceLine[] = intake.lines.map((line) => ({
    ...line,
    source_ref: fileName ? { ...line.source_ref, file: fileName } : line.source_ref,
  }));
  return { lines, preview: { kind: "TEXT", text, ...(fileName ? { file_name: fileName } : {}) } };
}

async function readFile(file: RfqSourceFileInput, warnings: string[]): Promise<SourcePart> {
  if (file.text !== undefined) return readText(file.text, file.name, warnings);
  return /\.xlsx$/i.test(file.name) ? readExcel(file, warnings) : readCsv(file);
}

function isMaterialLine(line: RfqSourceLine): boolean {
  return line.parsed_qty !== null || isKnownMaterial(line);
}

/**
 * Next to other sources a text is often a cover note ("adjunto la lista").
 * Rows without quantity or known material are named instead of becoming red lines.
 */
function withoutCoverNotes(part: SourcePart, warnings: string[]): SourcePart {
  const skipped = part.lines.filter((line) => !isMaterialLine(line));
  if (skipped.length === 0) return part;
  const listed = skipped.slice(0, MAX_LISTED_TEXT_ROWS).map((line) => `«${line.raw_text.slice(0, 80)}»`);
  const more = skipped.length - listed.length;
  warnings.push(
    `${part.preview.file_name ? `«${part.preview.file_name}»` : "Texto del mensaje"}: no se tomaron como partidas ${listed.join(", ")}${more > 0 ? ` y ${more} renglones más` : ""}.`,
  );
  return { ...part, lines: part.lines.filter(isMaterialLine) };
}

async function readSingleDocument(
  input: RfqSourcesInput,
  options: { allowCaption?: boolean } = {},
): Promise<RfqSources | null> {
  const files = input.files ?? [];
  const file = files.find((candidate) => candidate.text === undefined && isDocumentUploadName(candidate.name));
  if (!file) return null;
  assertUploadBuffersWithinCap(files);
  const caption = input.pasted_text?.trim() ?? "";
  if (files.length > 1 || (caption && !options.allowCaption)) {
    throw new ApiError(
      400,
      "VALIDATION_ERROR",
      "Sube una sola foto o PDF por cotización, sin otros archivos ni texto pegado.",
    );
  }
  const document = await readDocumentIntake({ name: safeUploadName(file.name), buffer: file.buffer });
  const warnings = [...(input.warnings ?? [])];
  const lines = [...document.lines];
  if (caption && options.allowCaption) {
    warnings.push(`Nota del mensaje: «${caption.slice(0, 80)}»`);
    const captionIntake = extractWhatsAppIntake(caption);
    for (const note of captionIntake.notes) {
      warnings.push(`Nota del mensaje: «${note.slice(0, 80)}»`);
    }
    for (const item of captionIntake.lines.filter(isMaterialLine)) {
      lines.push({
        ...item,
        line_number: lines.length + 1,
        source_ref: { ...item.source_ref, file: "caption" },
        extraction_confidence: 0.9,
        reading_note: "Verifica con el original: partida tomada de la nota del mensaje.",
      });
    }
  }
  const preview = {
    kind: "DOCUMENT" as const,
    text: document.preview_lines.map((line) => line.text).join("\n"),
    file_name: document.name,
    mime: document.mime,
    lines: document.preview_lines,
    ...(warnings.length > 0 ? { warnings } : {}),
  };
  return {
    lines,
    preview,
    source_files: [{ name: document.name, mime: file.mime }],
    document,
    original_document: { name: document.name, mime: document.mime, buffer: document.buffer },
  };
}

/**
 * Reads every source of one RFQ into a single BOM: files in the order received,
 * then the pasted text. A file that cannot be used becomes a Spanish warning.
 */
export async function readRfqSources(
  input: RfqSourcesInput,
  options: { allowDocument: boolean },
): Promise<RfqSources> {
  const filesForDocument = input.files ?? [];
  const loneInboundDocument =
    !options.allowDocument &&
    filesForDocument.length === 1 &&
    filesForDocument[0]?.text === undefined &&
    filesForDocument[0]?.read_as_document === true &&
    isDocumentUploadName(filesForDocument[0]?.name ?? "");
  if (options.allowDocument || loneInboundDocument) {
    const document = await readSingleDocument(input, { allowCaption: loneInboundDocument });
    if (document) return document;
  }

  const files = withDistinctNames(input.files ?? []);
  assertUploadBuffersWithinCap(files);
  const pasted = input.pasted_text?.trim() ? input.pasted_text : "";
  if (pasted.length > MAX_PASTE_CHARS) readText(pasted);

  const warnings = [...(input.warnings ?? [])];
  const failures: ApiError[] = [];
  const parts: SourcePart[] = [];
  const readable = files.filter(isReadable);
  await Promise.all(readable.slice(0, MAX_RFQ_FILES).map((file) => scanForMalware(file.buffer)));

  for (const file of files) {
    if (!isReadable(file)) {
      failures.push(unsupportedRfqUpload(file.name));
      warnings.push(
        isDocumentUploadName(file.name)
          ? `«${file.name}» no se leyó: por correo o WhatsApp aún no leemos este archivo. Súbelo desde la bandeja en otra cotización.`
          : `«${file.name}» no se leyó: formato no soportado. ${UNSUPPORTED_RFQ_UPLOAD_MESSAGE}.`,
      );
      continue;
    }
    if (readable.indexOf(file) >= MAX_RFQ_FILES) {
      warnings.push(`«${file.name}» no se leyó: máximo ${MAX_RFQ_FILES} archivos por cotización.`);
      continue;
    }
    try {
      const part = await readFile(file, warnings);
      if (part.lines.length === 0) warnings.push(`«${file.name}» no tiene partidas.`);
      else parts.push(part);
    } catch (cause) {
      const error = asReadError(cause);
      if (stopsIntake(error)) {
        throw new ApiError(error.status, error.code, `«${file.name}»: ${error.message}`, error.details);
      }
      failures.push(error);
      warnings.push(`«${file.name}» no se leyó: ${error.message}`);
    }
  }
  if (pasted) {
    const part = readText(pasted, undefined, warnings);
    if (part.lines.length === 0 && parts.length > 0) warnings.push("Texto del mensaje: no se tomaron partidas de él.");
    if (part.lines.length > 0 || parts.length > 0) parts.push(part);
  }

  let used = parts;
  if (parts.length > 1 && parts.some((part) => part.lines.some(isMaterialLine))) {
    used = parts
      .map((part) => (part.preview.kind === "TEXT" ? withoutCoverNotes(part, warnings) : part))
      // The original text stays in the preview even when no row of it is an item.
      .filter((part) => part.lines.length > 0 || part.preview.kind === "TEXT");
  }

  let count = 0;
  for (const part of used) {
    part.lines = part.lines.map((line) => ({ ...line, line_number: (count += 1) }));
    part.preview.rows = part.preview.rows?.map((row, idx) => ({ ...row, line_number: part.lines[idx]!.line_number }));
  }
  if (count > MAX_SPREADSHEET_ROWS) {
    throw payloadTooLarge(`La cotización excede el máximo de ${MAX_SPREADSHEET_ROWS} partidas. Divídela en varias.`);
  }
  if (count === 0) {
    const failure = failures[0];
    if (failure) {
      throw files.length === 1
        ? failure
        : new ApiError(failure.status, failure.code, warnings.join(" "), failure.details);
    }
    if (files.length === 0 && !pasted) {
      throw new ApiError(400, "VALIDATION_ERROR", "Envía una foto, PDF, texto pegado, CSV o Excel");
    }
    throw new ApiError(400, "VALIDATION_ERROR", "No encontramos partidas en la solicitud");
  }

  const original_document = await acceptOriginalDocumentFromFiles(files, warnings);
  const preview: SourcePreview =
    used.length === 1
      ? used[0]!.preview
      : {
          kind: "MULTI",
          parts: used.map(({ preview: part }) => (part.kind === "CSV" ? { ...part, text: undefined } : part)),
        };
  return {
    lines: used.flatMap((part) => part.lines),
    preview: warnings.length > 0 ? { ...preview, warnings } : preview,
    source_files: files.map((file) => ({ name: file.name, mime: file.mime })),
    document: null,
    original_document,
  };
}
