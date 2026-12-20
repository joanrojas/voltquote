import ExcelJS from "exceljs";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

export interface ExcelBomLine {
  partida: number;
  cantidad: number;
  um: string;
  descripcion: string;
}

export async function writeMessyBomExcel(
  path: string,
  title: string,
  lines: ExcelBomLine[],
): Promise<void> {
  mkdirSync(dirname(path), { recursive: true });
  const wb = new ExcelJS.Workbook();
  const sheet = wb.addWorksheet("BOM");
  sheet.mergeCells("A1:E1");
  sheet.getCell("A1").value = "DISTRIBUIDORA ELECTRICA DEL NORTE — SOLICITUD DE COTIZACION";
  sheet.mergeCells("A2:E2");
  sheet.getCell("A2").value = title;
  sheet.getCell("A3").value = "Obra:";
  sheet.getCell("B3").value = "Nave industrial Apodaca";
  sheet.getCell("A4").value = "Contacto:";
  sheet.getCell("B4").value = "Ing. Residente";
  sheet.addRow([]);
  sheet.addRow(["Partida", "Cant", "U.M.", "Concepto", "Descripción"]);
  for (const line of lines) {
    sheet.addRow([line.partida, line.cantidad, line.um, line.descripcion, line.descripcion]);
  }
  sheet.addRow([]);
  sheet.addRow(["", "", "", "Favor de cotizar existencia y tiempo de entrega"]);
  await wb.xlsx.writeFile(path);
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
