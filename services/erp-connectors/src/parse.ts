import { readFileSync } from "node:fs";
import ExcelJS from "exceljs";

/**
 * RFC 4180-style CSV parser that treats inch marks in electrical descriptions
 * (`1/2"`, `3/4"`) as literal characters unless the field itself is quoted.
 * Quotes only open a field at the start of that field, so unquoted inch marks
 * cannot swallow the following price, date, or row.
 */
export function parseCsv(text: string, delimiter = ","): Array<Record<string, string>> {
  const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const rows: string[][] = [];
  let current: string[] = [];
  let field = "";
  let inQuotes = false;
  let atFieldStart = true;

  const pushField = () => {
    current.push(field);
    field = "";
    atFieldStart = true;
  };
  const pushRow = () => {
    pushField();
    if (current.some((cell) => cell.length > 0)) rows.push(current);
    current = [];
  };

  for (let i = 0; i < source.length; i++) {
    const ch = source[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (source[i + 1] === '"') {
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
    if (ch === '"' && atFieldStart && field.length === 0) {
      inQuotes = true;
      atFieldStart = false;
      continue;
    }
    if (ch === delimiter) {
      pushField();
      continue;
    }
    if (ch === "\n") {
      pushRow();
      continue;
    }
    if (ch === "\r") continue;
    field += ch;
    atFieldStart = false;
  }
  if (field.length || current.length) pushRow();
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

export function cellToString(value: ExcelJS.CellValue): string {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) return formatExcelDate(value);
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "object" && "text" in value && typeof value.text === "string") return value.text;
  if (typeof value === "object" && "result" in value) return cellToString(value.result as ExcelJS.CellValue);
  return String(value);
}

function formatExcelDate(value: Date): string {
  if (Number.isNaN(value.getTime())) return "";
  return value.toISOString();
}

export function asBool(value: string | boolean | undefined): boolean {
  if (typeof value === "boolean") return value;
  const v = String(value ?? "").trim().toUpperCase();
  return v === "TRUE" || v === "SI" || v === "SÍ" || v === "1" || v === "YES";
}

export function asNumber(value: string | number | undefined): number {
  if (typeof value === "number") return value;
  const raw = String(value ?? "").trim();
  const n = Number(normalizeNumericString(raw));
  if (!Number.isFinite(n)) throw new Error(`Número inválido: ${value}`);
  return n;
}

function normalizeNumericString(raw: string): string {
  if (/^[+-]?\d{1,3}(,\d{3})+$/.test(raw) || /^[+-]?\d{1,3}(,\d{3})+\.\d+$/.test(raw)) {
    return raw.replace(/,/g, "");
  }
  if (/^[+-]?\d+,\d{1,2}$/.test(raw)) {
    return raw.replace(",", ".");
  }
  return raw.replace(/,/g, "");
}
