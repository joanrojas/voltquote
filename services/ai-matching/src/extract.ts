import ExcelJS from "exceljs";
import { readFileSync } from "node:fs";
import { normalizeUom } from "@voltquote/pricing";
import type { RfqSourceRef } from "@voltquote/schema";
import { parseMexicanElectricalQuery } from "./slang.js";
import { isChatFiller, isQuoteNote } from "./chat.js";
import { normalizeMpn, stripAccents } from "./normalize.js";
import { productNoun } from "./products.js";
import { normalizeFractionQuantities, normalizeGroupedNumbers } from "./quantity.js";
import {
  looksLikeHeaderOrFooter,
  splitHandwrittenTranscript,
  splitVoiceTranscript,
  stripPriceAnnotations,
} from "./preprocess.js";

export { isChatFiller, isQuoteNote } from "./chat.js";

export interface WhatsAppIntake {
  lines: ExtractedLine[];
  /** Urgency, delivery chat, and "si no hay..." sentences kept off the BOM. */
  notes: string[];
}

export interface ExtractedLine {
  line_number: number;
  raw_text: string;
  source_ref: RfqSourceRef;
  /** Null when the text states no quantity. Never a silent 1. */
  parsed_qty: number | null;
  parsed_uom: string | null;
  parsed_brand: string | null;
  parsed_mpn: string | null;
  parsed_sku: string | null;
}

const HEADER_HINTS = [
  "CANT",
  "CANTIDAD",
  "QTY",
  "DESCRIP",
  "CONCEPTO",
  "U.M",
  "UM",
  "PARTIDA",
  "MARCA",
  "CLAVE",
  "CODIGO",
  "SKU",
  "MPN",
  "PARTE",
  "CATALOGO",
];

const FOOTER_ROW =
  /^(sub)?total\b|^suma\b|^iva\b|^gran total\b|favor de cotizar|existencia y tiempo|condiciones de pago|tiempo de entrega/i;

interface ColumnMap {
  headerRow: number;
  descCol: number;
  qtyCol: number;
  uomCol: number;
  brandCol: number;
  skuCol: number;
  mpnCol: number;
}

export function extractWhatsAppLines(message: string): ExtractedLine[] {
  return extractWhatsAppIntake(message).lines;
}

export function extractWhatsAppIntake(message: string): WhatsAppIntake {
  const notes: string[] = [];
  const lines = applyConversationEdits(
    extractPreparedLines(message, (raw) => splitRfqProse(raw, notes), notes),
    notes,
  );
  return { lines, notes: [...new Set(notes.map((note) => note.trim()).filter(Boolean))] };
}

const QTY_CORRECTION =
  /^(?:(?:no|perdon)[,!]?\s*)*(?:mejor\s+)?(?:que\s+sean|sean|mejor|deja(?:lo|la|los|las)?\s+en)\s+(\d+(?:\.\d+)?)\s*$/i;
const CANCEL_LINE = /\b(?:ya\s+no|cancela(?:los|las|r|lo|la)?)\b/i;

/** Later WhatsApp lines can correct a quantity or cancel an earlier item. */
export function applyConversationEdits(lines: ExtractedLine[], notes: string[]): ExtractedLine[] {
  const kept: ExtractedLine[] = [];
  for (const line of lines) {
    const folded = stripAccents(line.raw_text).toLowerCase().replace(/[.;:]+$/g, "").trim();
    const correction = QTY_CORRECTION.exec(folded);
    if (correction && kept.length > 0) {
      const qty = Number(correction[1]);
      if (qty > 0) kept[kept.length - 1] = { ...kept[kept.length - 1]!, parsed_qty: qty };
      notes.push(line.raw_text);
      continue;
    }
    if (CANCEL_LINE.test(folded) && !productNoun(line.raw_text)) {
      const size = parseMexicanElectricalQuery(line.raw_text).specs.conduit_inches
        ?? folded.match(/\b(1-1\/2|1\/2|3\/4|1)\b/)?.[1];
      if (size) {
        for (let i = kept.length - 1; i >= 0; i--) {
          const prev = kept[i]!;
          const prevSize = parseMexicanElectricalQuery(prev.raw_text).specs.conduit_inches;
          if (prevSize === size) {
            notes.push(prev.raw_text);
            kept.splice(i, 1);
          }
        }
      }
      notes.push(line.raw_text);
      continue;
    }
    kept.push(line);
  }
  return kept.map((line, idx) => ({ ...line, line_number: idx + 1 }));
}

export function extractVoiceTranscriptLines(message: string): ExtractedLine[] {
  const chunks = splitVoiceTranscript(message);
  return linesFromChunks(chunks.length > 0 ? chunks : splitVoiceTranscript(message.replace(/,/g, "\n")));
}

export function extractHandwrittenPhotoLines(message: string): ExtractedLine[] {
  return linesFromChunks(splitHandwrittenTranscript(message));
}

function extractPreparedLines(
  message: string,
  splitLine: (raw: string) => string[],
  notes: string[] = [],
): ExtractedLine[] {
  const lines: ExtractedLine[] = [];
  const rawLines = message.split(/\r?\n/);
  let n = 0;
  rawLines.forEach((raw, idx) => {
    const chunks = splitLine(raw);
    for (const chunk of chunks) {
      const text = stripPriceAnnotations(chunk).trim().replace(/[.;:]+$/g, "").trim();
      if (!text || looksLikeHeaderOrFooter(text)) continue;
      if (isChatFiller(text) || isQuoteNote(text)) {
        notes.push(text);
        continue;
      }
      for (const item of expandCouplingCompanion(text)) {
        n += 1;
        const parsed = parseMexicanElectricalQuery(item);
        lines.push({
          line_number: n,
          raw_text: item,
          source_ref: { message_line: idx + 1 },
          parsed_qty: parsed.qty,
          parsed_uom: parsed.uom,
          parsed_brand: parsed.brand,
          parsed_mpn: explicitMpn(item, parsed.mpn_guess),
          parsed_sku: null,
        });
      }
    }
  });
  return lines;
}

/** "tubos ... con coples" keeps the pipe and adds a coupling line with no assumed quantity. */
export function expandCouplingCompanion(text: string): string[] {
  const folded = text.normalize("NFD").replace(/\p{M}/gu, "");
  if (!/\bcon\s+coples?\b/i.test(folded)) return [text];
  if (!/\b(?:tubos?|conduit)\b/i.test(folded)) return [text];
  const pipe = text.replace(/\s*\bcon\s+coples?\b/gi, "").replace(/\s+/g, " ").trim();
  const size = parseMexicanElectricalQuery(pipe).specs.conduit_inches;
  const wall = /\b(?:pared\s+delgada|p\s*\/\s*delgada|pdg)\b/i.test(folded)
    ? " pared delgada"
    : /\b(?:pared\s+gruesa|p\s*\/\s*gruesa|pgg)\b/i.test(folded)
      ? " pared gruesa"
      : "";
  const coupling = size ? `coples${wall} ${size}` : `coples${wall}`.trim();
  return [pipe, coupling];
}

function linesFromChunks(chunks: string[]): ExtractedLine[] {
  const lines: ExtractedLine[] = [];
  chunks.forEach((chunk, idx) => {
    const text = stripPriceAnnotations(chunk).trim().replace(/[.;:]+$/g, "").trim();
    if (!text || isChatFiller(text) || looksLikeHeaderOrFooter(text)) return;
    if (
      !/\d/.test(text) &&
      !/\b(cable|pastilla|rollo|poliducto|conduit|contacto|fusible|gabinete|luminaria|qo|thw|codo|cople|tubo)\b/i.test(text) &&
      !productNoun(text)
    ) {
      return;
    }
    if (looksLikeCommentaryNote(text)) {
      return;
    }
    const parsed = parseMexicanElectricalQuery(text);
    lines.push({
      line_number: lines.length + 1,
      raw_text: text,
      source_ref: { message_line: idx + 1 },
      parsed_qty: parsed.qty,
      parsed_uom: parsed.uom,
      parsed_brand: parsed.brand,
      parsed_mpn: explicitMpn(text, parsed.mpn_guess),
      parsed_sku: null,
    });
  });
  return lines;
}

export function looksLikeCommentaryNote(text: string): boolean {
  const folded = stripAccents(text).toLowerCase().trim();
  return /^(?:ojo|nota|aviso|cuidado|no usar)\b/.test(folded);
}

/** Marks a comma that belongs to a number ("1,500 m", "2,5 rollos"). */
const NUMBER_COMMA = "\uE000";
const ITEM_SEPARATOR =
  /(\s*[,;]\s*(?:y\s+)?|\s+y\s+(?=\d)|(?<=[a-z0-9]{2})(?<!\b(?:aprox|cal|no|num|ref|pza|pzas|mts|col|av))\.\s+(?=\d))/i;
const SPEC_OR_COLOR =
  /^(?:a|amps?|amper\w*|v|vca|volts?|w|watts?|kva|kw|ka|kaic|hp|p|polos?|awg|mm|cm|in|pulg\w*|vias?|espacios|circuitos|hilos|fases?|x|y|thw\S*|xhhw\S*|negr[oa]|roj[oa]|blanc[oa]|verdes?|azul(?:es)?|gris(?:es)?|marfil)$/;
const COUNT_WORDS =
  /\d+(?:[.,/]\d+)?|\b(?:pzas?|pzs?|pz|piezas?|rollos?|rllo?s?|carretes?|metros?|mts?|m|tramos?|cajas?|paquetes?|de|del|son|y)\b/gi;

export function splitRfqProse(raw: string, notes: string[] = []): string[] {
  let text = raw.trim();
  if (!text) return [];
  if (isChatFiller(text) || isQuoteNote(text)) {
    notes.push(stripPriceAnnotations(text).trim());
    return [];
  }
  text = stripGreetingAndClosing(text);
  if (!text) return [];
  if (isChatFiller(text) || isQuoteNote(text)) {
    notes.push(text);
    return [];
  }
  return splitItems(text)
    .map((part) => stripGreetingAndClosing(part).trim())
    .filter((part) => {
      if (!part) return false;
      if (isChatFiller(part) || isQuoteNote(part)) {
        notes.push(part);
        return false;
      }
      return true;
    });
}

/** Splits only where a new item starts, so "6 pastillas qo, 2 polos, 30 amp" stays one line. */
function splitItems(text: string): string[] {
  const masked = maskNumberCommas(text);
  const pieces = masked.split(ITEM_SEPARATOR);
  const items: string[] = [];
  let current = pieces[0] ?? "";
  for (let i = 1; i < pieces.length; i += 2) {
    const separator = pieces[i]!;
    const next = pieces[i + 1] ?? "";
    if (isBareCount(current) || !startsItem(next, current)) {
      current += separator + next;
      continue;
    }
    items.push(current);
    current = next;
  }
  items.push(current);
  return items.map((item) => item.replaceAll(NUMBER_COMMA, ","));
}

function maskNumberCommas(text: string): string {
  let out = "";
  let last = 0;
  for (const comma of text.matchAll(/(?<=\d),(?=\d)/g)) {
    const before = text.slice(0, comma.index);
    const number = /(?:^|[^\d.,/])((?:\d+,)*\d+)$/.exec(before)?.[1];
    if (!number) continue;
    const tail = /^,\d+(?:,\d+)*(?:\s*[a-záéíóúñ]+)?/i.exec(text.slice(comma.index))![0];
    const start = comma.index - number.length;
    // The same rule that reads the number decides whether its comma separates items.
    const context = text.slice(0, start).replace(/,/g, " ");
    const read = normalizeGroupedNumbers(context + number + tail).slice(start);
    if (!/^\d+(?:\.\d+)?(?![\d,]|\s+\d)/.test(read)) continue;
    out += text.slice(last, comma.index) + NUMBER_COMMA;
    last = comma.index + 1;
  }
  return out + text.slice(last);
}

function isBareCount(piece: string): boolean {
  return !/[a-z]{2,}/i.test(stripAccents(piece).replace(COUNT_WORDS, " "));
}

function startsItem(piece: string, current: string): boolean {
  const plain = stripAccents(normalizeFractionQuantities(piece)).toLowerCase().trim();
  if (isBareCount(plain) && !/^\d+\s+de\s+\d/.test(plain)) return false;
  const counted = /^\d+(?:[.,\uE000]\d+)?\s*([a-z][\w-]*)/.exec(plain);
  if (counted) return !SPEC_OR_COLOR.test(counted[1]!);
  const lead = productNoun(plain.split(/\s+/).slice(0, 2).join(" "));
  return lead !== null && lead.family !== productNoun(current)?.family;
}

function stripGreetingAndClosing(text: string): string {
  let out = text.trim();
  out = out.replace(
    /^(?:hola(?:\s+inge)?|buen(?:os)?\s+d[ií]as|buenas(?:\s+tardes|\s+noches)?|hey)\s*[,!]?\s*/i,
    "",
  );
  out = out.replace(/^(?:inge|ingeniero)\s*[,!]?\s*/i, "");
  out = out.replace(/^(?:me cotizas?n?(?:\s+urgente)?(?:\s+para\s+obra)?|cot[ií]zame|[eé]chame)\s*:?\s*/i, "");
  out = out.replace(/\s*(?:gracias|saludos)[.!]*\s*$/i, "");
  return out.trim();
}

export async function extractExcelBom(path: string): Promise<ExtractedLine[]> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(path);
  const out: ExtractedLine[] = [];
  let sawHeader = false;

  for (const sheet of wb.worksheets) {
    if (!sheet || sheet.rowCount === 0) continue;
    const table = worksheetTable(sheet);
    if (table.length === 0) continue;
    const columns = detectHeader(table);
    if (!columns) continue;
    sawHeader = true;
    for (let r = columns.headerRow + 1; r < table.length; r++) {
      const row = table[r] ?? [];
      const extracted = lineFromColumns(row, columns, {
        file: path,
        sheet: sheet.name,
        row: r + 1,
      });
      if (!extracted) continue;
      out.push({ ...extracted, line_number: out.length + 1 });
    }
  }

  if (!sawHeader) {
    throw new Error(`No se detectó encabezado de BOM en ${path}`);
  }
  return out;
}

export function decodeCsvText(input: string | Buffer): string {
  return decodeCsvBuffer(typeof input === "string" ? Buffer.from(input, "utf8") : input);
}

export function parseBomQty(raw: string): number | null {
  const value = String(raw ?? "").trim().replace(/\s+/g, "");
  if (!value) return null;
  if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(value)) {
    const n = Number(value.replace(/,/g, ""));
    return Number.isFinite(n) ? n : null;
  }
  if (/^\d+,\d{1,2}$/.test(value)) {
    const n = Number(value.replace(",", "."));
    return Number.isFinite(n) ? n : null;
  }
  if (/^\d+(\.\d+)?$/.test(value)) {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

const HEADERLESS_UNITS = new Set(["PZA", "M", "RLL100", "CAR1000", "CJA10", "TRM3M", "KG", "JGO"]);

function headerlessCsvColumns(table: string[][]): ColumnMap | null {
  // CSV rows are 1-based like Excel. Require the entire file to fit the legacy layout.
  if (!table.length || !table.every((row) =>
    row.length === 4 &&
    (parseBomQty(row[1]!) ?? 0) > 0 &&
    HEADERLESS_UNITS.has(normalizeUom(row[2]) ?? "") &&
    row[3]
  )) return null;
  return { headerRow: -1, qtyCol: 1, uomCol: 2, descCol: 3, brandCol: 0, skuCol: 0, mpnCol: 0 };
}

export function extractCsvBom(
  input: string | Buffer,
  options: { file?: string } = {},
): ExtractedLine[] {
  const text = decodeCsvText(input);
  const delimiter = detectDelimiter(text);
  const table = parseCsvTable(text, delimiter);
  const columns = detectHeader(table) ?? headerlessCsvColumns(table);
  if (!columns) {
    throw new Error("No se detectó encabezado de BOM en el CSV");
  }
  const out: ExtractedLine[] = [];
  for (let r = columns.headerRow + 1; r < table.length; r++) {
    const extracted = lineFromColumns(table[r] ?? [], columns, {
      file: options.file,
      row: r + 1,
    });
    if (!extracted) continue;
    out.push({ ...extracted, line_number: out.length + 1 });
  }
  return out;
}

export function extractCsvBomFile(path: string): ExtractedLine[] {
  return extractCsvBom(readFileSync(path), { file: path });
}

function worksheetTable(sheet: ExcelJS.Worksheet): string[][] {
  const table: string[][] = [];
  const maxRow = Math.max(sheet.rowCount, sheet.actualRowCount ?? 0);
  for (let r = 1; r <= maxRow; r++) {
    const row = sheet.getRow(r);
    const values: string[] = [];
    const maxCol = Math.max(row.cellCount, sheet.columnCount, 12);
    for (let c = 1; c <= maxCol; c++) {
      values[c] = cellText(row.getCell(c).value);
    }
    table[r - 1] = values;
  }
  return table;
}

function detectHeader(table: string[][]): ColumnMap | null {
  const scanLimit = Math.min(table.length, 25);
  for (let r = 0; r < scanLimit; r++) {
    const values = table[r] ?? [];
    const joined = values.map((v) => foldHeader(v)).join(" | ");
    const hits = HEADER_HINTS.filter((h) => joined.includes(h)).length;
    if (hits < 2) continue;
    const columns: ColumnMap = {
      headerRow: r,
      descCol: 0,
      qtyCol: 0,
      uomCol: 0,
      brandCol: 0,
      skuCol: 0,
      mpnCol: 0,
    };
    values.forEach((v, idx) => {
      if (!idx) return;
      const cell = foldHeader(v);
      if (!cell) return;
      if (!columns.descCol && (cell.includes("DESCRIP") || cell.includes("CONCEPTO") || cell === "PARTIDA DESC")) {
        columns.descCol = idx;
      }
      if (!columns.qtyCol && (cell.includes("CANT") || cell === "QTY" || cell === "CANT.")) {
        columns.qtyCol = idx;
      }
      if (
        !columns.uomCol &&
        (cell.includes("U.M") || cell === "UM" || cell === "U M" || cell.includes("UNIDAD") || cell === "UDM")
      ) {
        columns.uomCol = idx;
      }
      if (!columns.brandCol && (cell === "MARCA" || cell.includes("MARCA") || cell === "BRAND")) {
        columns.brandCol = idx;
      }
      if (
        !columns.skuCol &&
        (cell === "CLAVE" || cell === "CODIGO" || cell === "SKU" || cell === "CVE" || cell.includes("CLAVE"))
      ) {
        columns.skuCol = idx;
      }
      if (
        !columns.mpnCol &&
        (cell === "MPN" ||
          cell.includes("NO PARTE") ||
          cell.includes("NO. PARTE") ||
          cell.includes("NUM PARTE") ||
          cell.includes("CATALOGO") ||
          cell.includes("N PARTE") ||
          cell === "PARTE")
      ) {
        columns.mpnCol = idx;
      }
    });
    if (columns.descCol) return columns;
  }
  return null;
}

function lineFromColumns(
  row: string[],
  columns: ColumnMap,
  source_ref: RfqSourceRef,
): Omit<ExtractedLine, "line_number"> | null {
  const desc = (row[columns.descCol] ?? "").trim();
  const sku = columns.skuCol ? (row[columns.skuCol] ?? "").trim() : "";
  const mpn = columns.mpnCol ? (row[columns.mpnCol] ?? "").trim() : "";
  const brand = columns.brandCol ? (row[columns.brandCol] ?? "").trim() : "";
  if (!desc && !sku && !mpn) return null;
  if (FOOTER_ROW.test(desc) || FOOTER_ROW.test(row.filter(Boolean).join(" "))) return null;
  if (/^partida$/i.test(desc)) return null;

  const qtyRaw = columns.qtyCol ? (row[columns.qtyCol] ?? "").trim() : "";
  const uomRaw = columns.uomCol ? (row[columns.uomCol] ?? "").trim() : "";
  const raw_text = desc || [brand, mpn || sku].filter(Boolean).join(" ");
  const parsed = parseMexicanElectricalQuery(`${qtyRaw} ${uomRaw} ${brand} ${mpn} ${sku} ${raw_text}`);
  const qtyNum = qtyRaw === "" ? parsed.qty : parseBomQty(qtyRaw);
  return {
    raw_text,
    source_ref,
    parsed_qty: qtyNum !== null && Number.isFinite(qtyNum) ? qtyNum : parsed.qty,
    parsed_uom: uomRaw || parsed.uom,
    parsed_brand: brand || parsed.brand,
    parsed_mpn: mpn || explicitMpn(raw_text, parsed.mpn_guess),
    parsed_sku: sku || null,
  };
}

export function explicitMpn(text: string, guess: string | null): string | null {
  if (!guess) return null;
  return normalizeMpn(text).includes(normalizeMpn(guess)) ? guess : null;
}

function foldHeader(value: string): string {
  return stripAccents(String(value ?? ""))
    .toUpperCase()
    .replace(/[^A-Z0-9.]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function cellText(value: ExcelJS.CellValue): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return String(value).trim();
  }
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "object") {
    const rich = value as { text?: string; result?: unknown; richText?: Array<{ text?: string }>; hyperlink?: string };
    if (Array.isArray(rich.richText)) return rich.richText.map((part) => part.text ?? "").join("").trim();
    if (rich.text) return String(rich.text).trim();
    if (rich.result !== undefined && rich.result !== null) return String(rich.result).trim();
  }
  return String(value).trim();
}

function decodeCsvBuffer(buffer: Buffer): string {
  if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    return buffer.subarray(3).toString("utf8");
  }
  const utf8 = buffer.toString("utf8");
  if (!utf8.includes("\uFFFD") && isValidUtf8(buffer)) return utf8;
  return buffer.toString("latin1");
}

function isValidUtf8(buffer: Buffer): boolean {
  try {
    const decoded = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
    return decoded.length >= 0;
  } catch {
    return false;
  }
}

function detectDelimiter(text: string): string {
  const sample = text.split(/\r?\n/).slice(0, 12).join("\n");
  const counts = [
    { d: ";", n: (sample.match(/;/g) ?? []).length },
    { d: "\t", n: (sample.match(/\t/g) ?? []).length },
    { d: ",", n: (sample.match(/,/g) ?? []).length },
  ].sort((a, b) => b.n - a.n);
  return counts[0]!.n > 0 ? counts[0]!.d : ",";
}

function parseCsvTable(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [""];
  let cell = "";
  let inQuotes = false;
  const pushCell = () => {
    row.push(cell.trim());
    cell = "";
  };
  const pushRow = () => {
    pushCell();
    if (row.some((c, idx) => idx > 0 && c)) rows.push(row);
    row = [""];
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }
    if (ch === '"' && !cell.trim()) {
      inQuotes = true;
      continue;
    }
    if (ch === delimiter) {
      pushCell();
      continue;
    }
    if (ch === "\n") {
      pushRow();
      continue;
    }
    if (ch === "\r") continue;
    cell += ch;
  }
  if (inQuotes) throw new Error("Campo CSV con comillas sin cerrar");
  if (cell || row.length > 1) pushRow();
  return rows;
}
