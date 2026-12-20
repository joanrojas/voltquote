import ExcelJS from "exceljs";
import type { RfqSourceRef } from "@voltquote/schema";
import { parseMexicanElectricalQuery } from "./slang.js";

export interface ExtractedLine {
  line_number: number;
  raw_text: string;
  source_ref: RfqSourceRef;
  parsed_qty: number | null;
  parsed_uom: string | null;
}

const HEADER_HINTS = ["CANT", "CANTIDAD", "QTY", "DESCRIP", "CONCEPTO", "U.M", "UM", "PARTIDA"];

export function extractWhatsAppLines(message: string): ExtractedLine[] {
  const lines: ExtractedLine[] = [];
  const rawLines = message.split(/\r?\n/);
  let n = 0;
  rawLines.forEach((raw, idx) => {
    const text = raw.trim();
    if (!text) return;
    if (/^(buen d[ií]a|hola|gracias|porfa|me cotizan|cot[ií]zame)/i.test(text) && text.split(" ").length <= 6) {
      return;
    }
    if (/^(gracias|saludos)\b/i.test(text)) return;
    n += 1;
    const parsed = parseMexicanElectricalQuery(text);
    lines.push({
      line_number: n,
      raw_text: text,
      source_ref: { message_line: idx + 1 },
      parsed_qty: parsed.qty,
      parsed_uom: parsed.uom,
    });
  });
  return lines;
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
