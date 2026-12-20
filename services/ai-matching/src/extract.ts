import ExcelJS from "exceljs";
import type { RfqSourceRef } from "@voltquote/schema";
import { parseMexicanElectricalQuery } from "./slang.js";
import { stripAccents } from "./normalize.js";

export interface ExtractedLine {
  line_number: number;
  raw_text: string;
  source_ref: RfqSourceRef;
  parsed_qty: number | null;
  parsed_uom: string | null;
}

const HEADER_HINTS = ["CANT", "CANTIDAD", "QTY", "DESCRIP", "CONCEPTO", "U.M", "UM", "PARTIDA"];

const PRODUCT_HINT =
  /\b(cable|cables|cab|thw|xhhw|pastilla|pastillas|pastillitas|interruptor|breaker|qo|qp|qod|qob|tubo|tubos|conduit|poliducto|contacto|contactos|duplex|rollo|rollos|centro|tablero|canaleta|poliducto|calibre|cal)\b/i;

const CHATTER_ONLY =
  /^(hola|hey|buenas?|buen(?:os)?(?:\s+d[ií]as|\s+tardes|\s+noches)?|inge|ingeniero|gracias|saludos|porfa|por favor|urgente|me cotizas?n?|cot[ií]zame|[eé]chame|echame|ok|vale|listo)[:\s!¡¿?.,]*$/i;

export function extractWhatsAppLines(message: string): ExtractedLine[] {
  const lines: ExtractedLine[] = [];
  const rawLines = message.split(/\r?\n/);
  let n = 0;
  rawLines.forEach((raw, idx) => {
    const chunks = splitRfqProse(raw);
    for (const chunk of chunks) {
      const text = chunk.trim().replace(/[.;:]+$/g, "").trim();
      if (!text || isChatFiller(text)) continue;
      n += 1;
      const parsed = parseMexicanElectricalQuery(text);
      lines.push({
        line_number: n,
        raw_text: text,
        source_ref: { message_line: idx + 1 },
        parsed_qty: parsed.qty,
        parsed_uom: parsed.uom,
      });
    }
  });
  return lines;
}

export function isChatFiller(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return true;
  const folded = stripAccents(trimmed).toLowerCase().replace(/[:¡!¿?.,]+$/g, "").trim();
  if (CHATTER_ONLY.test(trimmed) || CHATTER_ONLY.test(folded)) return true;
  if (/^(gracias|saludos|quedo atento|quedamos atentos)\b/i.test(folded) && !/\d/.test(folded)) return true;
  const words = folded.split(/\s+/).filter(Boolean);
  if (
    words.length <= 8 &&
    /^(hola|buen|gracias|saludos|echame|inge|porfa|urgente)\b/.test(folded) &&
    !/\d/.test(folded) &&
    !PRODUCT_HINT.test(folded)
  ) {
    return true;
  }
  return false;
}

export function splitRfqProse(raw: string): string[] {
  let text = raw.trim();
  if (!text) return [];

  text = stripGreetingAndClosing(text);
  if (!text || isChatFiller(text)) return [];

  const qtyHits = [...text.matchAll(/(?:^|[,\s]| y )(\d+(?:\.\d+)?)\s+(?=[a-záéíóúñ])/gi)];
  const hasComma = /,/.test(text);
  const hasY = /\sy\s+\d+/i.test(text);
  if (qtyHits.length >= 2 && (hasComma || hasY)) {
    const parts = text
      .split(/\s*,\s*|\s+y\s+(?=\d)/i)
      .map((part) => stripGreetingAndClosing(part).trim())
      .filter((part) => part && !isChatFiller(part));
    if (parts.length >= 2) return parts;
  }

  return [text];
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
  const sheet = wb.worksheets[0];
  if (!sheet) return [];

  let headerRow = 0;
  let descCol = 0;
  let qtyCol = 0;
  let uomCol = 0;

  sheet.eachRow((row, rowNumber) => {
    if (headerRow) return;
    const values = row.values as Array<string | number | undefined>;
    const joined = values.map((v) => String(v ?? "").toUpperCase()).join(" | ");
    const hits = HEADER_HINTS.filter((h) => joined.includes(h)).length;
    if (hits >= 2) {
      headerRow = rowNumber;
      values.forEach((v, idx) => {
        const cell = String(v ?? "").toUpperCase();
        if (!descCol && (cell.includes("DESCRIP") || cell.includes("CONCEPTO"))) descCol = idx;
        if (!qtyCol && (cell.includes("CANT") || cell === "QTY")) qtyCol = idx;
        if (!uomCol && (cell.includes("U.M") || cell === "UM" || cell.includes("UNIDAD"))) uomCol = idx;
      });
    }
  });

  if (!headerRow || !descCol) {
    throw new Error(`No se detectó encabezado de BOM en ${path}`);
  }

  const out: ExtractedLine[] = [];
  sheet.eachRow((row, rowNumber) => {
    if (rowNumber <= headerRow) return;
    const desc = String(row.getCell(descCol).value ?? "").trim();
    if (!desc) return;
    if (/favor de cotizar|existencia y tiempo/i.test(desc)) return;
    const qtyRaw = qtyCol ? row.getCell(qtyCol).value : null;
    const uomRaw = uomCol ? String(row.getCell(uomCol).value ?? "").trim() : "";
    const parsed = parseMexicanElectricalQuery(`${qtyRaw ?? ""} ${uomRaw} ${desc}`);
    out.push({
      line_number: out.length + 1,
      raw_text: desc,
      source_ref: { file: path, sheet: sheet.name, row: rowNumber },
      parsed_qty: qtyRaw !== null && qtyRaw !== undefined && qtyRaw !== "" ? Number(qtyRaw) : parsed.qty,
      parsed_uom: uomRaw || parsed.uom,
    });
  });
  return out;
}
