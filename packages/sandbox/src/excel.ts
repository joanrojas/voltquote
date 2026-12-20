import ExcelJS from "exceljs";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export interface ExcelBomLine {
  partida: number;
  cantidad: number;
  um: string;
  descripcion: string;
  marca?: string;
  clave?: string;
  mpn?: string;
}

export interface ExcelBomSheet {
  name: string;
  title: string;
  lines: ExcelBomLine[];
  includeIdentityColumns?: boolean;
}

export async function writeMessyBomExcel(
  path: string,
  title: string,
  lines: ExcelBomLine[],
  options: { sheets?: ExcelBomSheet[]; includeIdentityColumns?: boolean } = {},
): Promise<void> {
  mkdirSync(dirname(path), { recursive: true });
  const wb = new ExcelJS.Workbook();
  const sheets = options.sheets ?? [
    { name: "BOM", title, lines, includeIdentityColumns: options.includeIdentityColumns },
  ];
  for (const spec of sheets) {
    writeBomSheet(wb, spec);
  }
  await wb.xlsx.writeFile(path);
}

function writeBomSheet(wb: ExcelJS.Workbook, spec: ExcelBomSheet): void {
  const sheet = wb.addWorksheet(spec.name);
  const lastCol = spec.includeIdentityColumns ? "H" : "E";
  sheet.mergeCells(`A1:${lastCol}1`);
  sheet.getCell("A1").value = "DISTRIBUIDORA ELECTRICA DEL NORTE — SOLICITUD DE COTIZACION";
  sheet.mergeCells(`A2:${lastCol}2`);
  sheet.getCell("A2").value = spec.title;
  sheet.getCell("A3").value = "Obra:";
  sheet.getCell("B3").value = "Nave industrial Apodaca";
  sheet.getCell("A4").value = "Contacto:";
  sheet.getCell("B4").value = "Ing. Residente";
  sheet.addRow([]);
  if (spec.includeIdentityColumns) {
    sheet.addRow(["Partida", "Cant", "U.M.", "Marca", "Clave", "MPN", "Concepto", "Descripción"]);
    for (const line of spec.lines) {
      sheet.addRow([
        line.partida,
        line.cantidad,
        line.um,
        line.marca ?? "",
        line.clave ?? "",
        line.mpn ?? "",
        line.descripcion,
        line.descripcion,
      ]);
    }
  } else {
    sheet.addRow(["Partida", "Cant", "U.M.", "Concepto", "Descripción"]);
    for (const line of spec.lines) {
      sheet.addRow([line.partida, line.cantidad, line.um, line.descripcion, line.descripcion]);
    }
  }
  sheet.addRow([]);
  sheet.addRow(["", "", "", "Favor de cotizar existencia y tiempo de entrega"]);
  sheet.addRow(["", "", "", "SUBTOTAL"]);
}

export function writeMessyBomCsv(
  path: string,
  title: string,
  lines: ExcelBomLine[],
  options: { delimiter?: string; encoding?: "utf8" | "latin1"; includeIdentityColumns?: boolean } = {},
): void {
  mkdirSync(dirname(path), { recursive: true });
  const delimiter = options.delimiter ?? ",";
  const identity = options.includeIdentityColumns ?? true;
  const header = identity
    ? ["Partida", "Cantidad", "U.M.", "Marca", "Clave", "MPN", "Descripción"]
    : ["Partida", "Cantidad", "U.M.", "Descripción"];
  const rows = [
    ["SOLICITUD DE COTIZACION", title],
    ["Obra", "Nave industrial Apodaca"],
    [],
    header,
    ...lines.map((line) =>
      identity
        ? [
            String(line.partida),
            String(line.cantidad),
            line.um,
            line.marca ?? "",
            line.clave ?? "",
            line.mpn ?? "",
            line.descripcion,
          ]
        : [String(line.partida), String(line.cantidad), line.um, line.descripcion],
    ),
    [],
    ["", "", "", "TOTAL"],
  ];
  const body = rows.map((row) => row.map((cell) => csvEscape(cell, delimiter)).join(delimiter)).join("\n");
  const encoding = options.encoding ?? "utf8";
  writeFileSync(path, encoding === "latin1" ? Buffer.from(body, "latin1") : body, encoding === "latin1" ? undefined : "utf8");
}

function csvEscape(value: string, delimiter: string): string {
  if (value.includes('"') || value.includes("\n") || value.includes(delimiter)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

export async function writeCatalogExcel(
  path: string,
  rows: Array<Record<string, string | number | boolean>>,
): Promise<void> {
  mkdirSync(dirname(path), { recursive: true });
  const wb = new ExcelJS.Workbook();
  const sheet = wb.addWorksheet("Catalogo");
  if (rows.length === 0) {
    await wb.xlsx.writeFile(path);
    return;
  }
  const headers = Object.keys(rows[0]!);
  sheet.addRow(headers);
  for (const row of rows) {
    sheet.addRow(headers.map((h) => row[h] ?? ""));
  }
  await wb.xlsx.writeFile(path);
}
