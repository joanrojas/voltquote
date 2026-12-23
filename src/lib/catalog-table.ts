import ExcelJS from "exceljs";
import { cellToString, delimiterChar, parseCsv, sniffFile } from "@voltquote/erp-connectors";
import { ApiError } from "./errors";
import { inspectZipArchive } from "./inbound/limits";

export const MAX_CATALOG_ROWS = 50_000;
const HEADER_SCAN_ROWS = 20;

export interface CatalogTable {
  format: "XLSX" | "TEXT";
  delimiter: "AUTO" | "TAB" | "COMMA" | "SEMICOLON" | "PIPE";
  /** Zero-based line of the header row. */
  header_index: number;
  headers: string[];
  duplicate_headers: string[];
  /** Zero-based position of each header. */
  column_index: Record<string, number>;
  /** Same rows and order as the connector parser. `line` is the row in the file. */
  rows: Array<{ line: number; cells: Record<string, string> }>;
}

/** Reads the raw cells as text. The connector parser converts the values. */
export async function readCatalogTable(bytes: Buffer, filename: string): Promise<CatalogTable> {
  const sniff = sniffFile(bytes);
  if (sniff.format === "XLS") {
    throw new ApiError(400, "VALIDATION_ERROR", "Convierte el archivo .xls a .xlsx");
  }
  if (sniff.format === "XLSX" || filename.toLowerCase().endsWith(".xlsx")) {
    inspectZipArchive(bytes);
    return readSheet(bytes);
  }
  const text = sniff.text ?? "";
  if (text.includes("\0")) {
    throw new ApiError(400, "VALIDATION_ERROR", "El archivo no parece un catálogo. Usa .xlsx, .csv o .txt");
  }
  const tabs = filename.toLowerCase().endsWith(".txt") && text.includes("\t");
  const delimiter = tabs || sniff.delimiter === "FIXED_WIDTH" ? "TAB" : sniff.delimiter;
  const char = delimiterChar(delimiter);
  const lines = text.split(/\r?\n/);
  const header_index = findHeader(lines.slice(0, HEADER_SCAN_ROWS).map((line) => splitCells(line, char)));
  const parsed = parseCsv(lines.slice(header_index).join("\n"), char);
  assertRowCap(parsed.length);
  return {
    format: "TEXT",
    delimiter,
    header_index,
    ...describeHeaders(splitCells(lines[header_index] ?? "", char)),
    rows: parsed.map((cells, idx) => ({ line: header_index + 2 + idx, cells })),
  };
}

async function readSheet(bytes: Buffer): Promise<CatalogTable> {
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(bytes as unknown as ArrayBuffer);
  } catch {
    throw new ApiError(400, "VALIDATION_ERROR", "No pudimos abrir el Excel. Guárdalo de nuevo como .xlsx y súbelo");
  }
  const sheet = wb.worksheets[0];
  if (!sheet) throw new ApiError(422, "CATALOG_EMPTY", "El Excel no tiene hojas con datos");
  assertRowCap(sheet.actualRowCount);
  const firstRows: string[][] = [];
  for (let number = 1; number <= Math.min(HEADER_SCAN_ROWS, sheet.rowCount); number += 1) {
    const cells: string[] = [];
    sheet.getRow(number).eachCell((cell, col) => {
      cells[col - 1] = headerText(cell.value);
    });
    firstRows.push(Array.from(cells, (cell) => cell ?? ""));
  }
  const header_index = findHeader(firstRows);
  const described = describeHeaders(firstRows[header_index] ?? []);
  const rows: CatalogTable["rows"] = [];
  sheet.eachRow((row, line) => {
    if (line <= header_index + 1) return;
    const cells: Record<string, string> = {};
    for (const header of described.headers) {
      cells[header] = cellToString(row.getCell(described.column_index[header]! + 1).value);
    }
    if (Object.values(cells).some(Boolean)) rows.push({ line, cells });
  });
  return { format: "XLSX", delimiter: "AUTO", header_index, ...described, rows };
}

function headerText(value: ExcelJS.CellValue): string {
  if (value && typeof value === "object" && "richText" in value) {
    return value.richText
      .map((part) => part.text)
      .join("")
      .trim();
  }
  return cellToString(value).trim();
}

function assertRowCap(rows: number): void {
  if (rows > MAX_CATALOG_ROWS) {
    throw new ApiError(
      413,
      "PAYLOAD_TOO_LARGE",
      "El archivo tiene más de 50,000 filas. Divídelo en varios archivos.",
    );
  }
}

/** The header row has the most text cells: titles above it have few, data rows have numbers. */
function findHeader(rows: string[][]): number {
  let best = 0;
  let bestScore = 0;
  rows.forEach((cells, idx) => {
    const score = cells.filter((cell) => /\p{L}/u.test(cell)).length;
    if (score > bestScore) {
      best = idx;
      bestScore = score;
    }
  });
  return best;
}

function describeHeaders(names: string[]): Pick<CatalogTable, "headers" | "duplicate_headers" | "column_index"> {
  const column_index: Record<string, number> = {};
  const headers: string[] = [];
  const duplicate_headers: string[] = [];
  names.forEach((name, idx) => {
    if (!name) return;
    if (headers.includes(name)) duplicate_headers.push(name);
    else headers.push(name);
    column_index[name] = idx;
  });
  return { headers, duplicate_headers, column_index };
}

function splitCells(line: string, delimiter: string): string[] {
  const cells: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!;
    if (quoted) {
      if (ch !== '"') field += ch;
      else if (line[i + 1] === '"') {
        field += '"';
        i += 1;
      } else quoted = false;
    } else if (ch === '"' && field === "") quoted = true;
    else if (ch === delimiter) {
      cells.push(field.trim());
      field = "";
    } else field += ch;
  }
  cells.push(field.trim());
  return cells;
}
