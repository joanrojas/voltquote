import { readFileSync } from "node:fs";
import ExcelJS from "exceljs";

export function parseCsv(text: string, delimiter = ","): Array<Record<string, string>> {
  // Microsip tab exports leave inch marks (1/2") unquoted; only honor CSV quotes for comma files.
  const honorQuotes = delimiter === ",";
  const rows: string[][] = [];
  let current: string[] = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (honorQuotes && inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (honorQuotes && ch === '"') {
      inQuotes = true;
      continue;
    }
    if (ch === delimiter) {
      current.push(field);
      field = "";
      continue;
    }
    if (ch === "\n") {
      current.push(field);
      if (current.some((c) => c.length > 0)) rows.push(current);
      current = [];
      field = "";
      continue;
    }
    if (ch === "\r") continue;
    field += ch;
  }
  if (field.length || current.length) {
    current.push(field);
    if (current.some((c) => c.length > 0)) rows.push(current);
  }
  if (rows.length === 0) return [];
  const headers = rows[0]!.map((h) => h.trim());
  return rows.slice(1).map((cols) => {
    const rec: Record<string, string> = {};
    headers.forEach((h, i) => {
      rec[h] = (cols[i] ?? "").trim();
    });
    return rec;
  });
}

export function readCsvFile(path: string, delimiter = ","): Array<Record<string, string>> {
  return parseCsv(readFileSync(path, "utf8"), delimiter);
}

export async function readXlsxFile(path: string, headerRow = 1): Promise<Array<Record<string, string>>> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(path);
  const sheet = wb.worksheets[0];
  if (!sheet) return [];
  const header = sheet.getRow(headerRow);
  const headers: string[] = [];
  header.eachCell((cell, col) => {
    headers[col] = String(cell.value ?? "").trim();
  });
  const out: Array<Record<string, string>> = [];
  sheet.eachRow((row, rowNumber) => {
    if (rowNumber <= headerRow) return;
    const rec: Record<string, string> = {};
    let empty = true;
    headers.forEach((h, col) => {
      if (!h) return;
      const value = row.getCell(col).value;
      const text = cellToString(value);
      rec[h] = text;
      if (text) empty = false;
    });
    if (!empty) out.push(rec);
  });
  return out;
}

function cellToString(value: ExcelJS.CellValue): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "object" && "text" in value && typeof value.text === "string") return value.text;
  if (typeof value === "object" && "result" in value) return String(value.result ?? "");
  return String(value);
}

export function asBool(value: string | boolean | undefined): boolean {
  if (typeof value === "boolean") return value;
  const v = String(value ?? "").trim().toUpperCase();
  return v === "TRUE" || v === "SI" || v === "SÍ" || v === "1" || v === "YES";
}

export function asNumber(value: string | number | undefined): number {
  if (typeof value === "number") return value;
  const n = Number(String(value ?? "").replace(/,/g, ""));
  if (!Number.isFinite(n)) throw new Error(`Número inválido: ${value}`);
  return n;
}
