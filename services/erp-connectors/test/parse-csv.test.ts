import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { asNumber, parseCsv } from "../src/parse.js";
import { parseTier1File } from "../src/tier1/parser.js";
import { loadBuiltinPreset } from "../src/tier1/presets.js";
import { assertSafeSpreadsheetArchive } from "../src/zip-guard.js";
import { xlsxBytes } from "./helpers.js";

describe("Tier 1 CSV parser", () => {
  it("keeps inch marks in unquoted electrical descriptions without swallowing later columns", () => {
    const csv = [
      "Clave,Descripcion,PrecioLista,FechaPrecio",
      'PVC12,TUBO PVC 1/2",12.50,18/12/2026',
      'PVC34,TUBO PVC 3/4",18.75,19/12/2026',
    ].join("\n");
    const rows = parseCsv(csv);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual({
      Clave: "PVC12",
      Descripcion: 'TUBO PVC 1/2"',
      PrecioLista: "12.50",
      FechaPrecio: "18/12/2026",
    });
    expect(rows[1]?.Descripcion).toBe('TUBO PVC 3/4"');
    expect(rows[1]?.PrecioLista).toBe("18.75");
    expect(rows[1]?.FechaPrecio).toBe("19/12/2026");
  });

  it("parses quoted decimals, escaped quotes, and DMY dates as intact fields", () => {
    const csv = [
      "Clave,Descripcion,PrecioLista,FechaPrecio",
      'THW12,"CAB THW 12 1/2"", rollo","1,850.00",14/12/2026',
    ].join("\n");
    const rows = parseCsv(csv);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.Descripcion).toBe('CAB THW 12 1/2", rollo');
    expect(rows[0]?.PrecioLista).toBe("1,850.00");
    expect(rows[0]?.FechaPrecio).toBe("14/12/2026");
    expect(asNumber(rows[0]?.PrecioLista)).toBe(1850);
  });

  it("keeps thousands-separated integers and unambiguous decimal commas distinct", () => {
    expect(asNumber("1,200")).toBe(1200);
    expect(asNumber("1,250")).toBe(1250);
    expect(asNumber("1,000")).toBe(1000);
    expect(asNumber("1,250,000")).toBe(1250000);
    expect(asNumber("1,000,000")).toBe(1000000);
    expect(asNumber("1,850.00")).toBe(1850);
    expect(asNumber("12,50")).toBe(12.5);
  });

  it("maps inch-mark CSV rows through the generic Tier 1 preset", async () => {
    const csv = [
      "Clave,CodigoFabricante,Descripcion,Marca,Unidad,PrecioLista,Moneda,Costo,Existencia,Sucursal,FechaPrecio",
      'PVC12,PVC12,"TUBO PVC 1/2""",GENERICO,PZA,12.50,MXN,8.00,4,CEDIS_MTY,18/12/2026',
      'PVC34,PVC34,TUBO PVC 3/4",GENERICO,PZA,18.75,MXN,11.20,6,CEDIS_MTY,19/12/2026',
    ].join("\n");
    const parsed = await parseTier1File({
      bytes: Buffer.from(csv, "utf8"),
      filename: "catalogo.csv",
      profile: {
        ...loadBuiltinPreset("generic_distributor_excel"),
        file_options: {
          ...loadBuiltinPreset("generic_distributor_excel").file_options,
          delimiter: "COMMA",
        },
      },
    });
    expect(parsed.errors).toEqual([]);
    expect(parsed.skus).toHaveLength(2);
    expect(parsed.skus[0]?.raw_description).toContain('1/2"');
    expect(parsed.skus[1]?.raw_description).toContain('3/4"');
    expect(parsed.prices[0]?.list_price).toBe(12.5);
    expect(parsed.prices[1]?.list_price).toBe(18.75);
    expect(parsed.prices[0]?.price_updated_at.startsWith("2026-12-18")).toBe(true);
    expect(parsed.prices[1]?.price_updated_at.startsWith("2026-12-19")).toBe(true);
  });

  it("rejects a zip-bomb XLSX before Excel expansion", async () => {
    const bomb = zipBombBuffer();
    expect(() => assertSafeSpreadsheetArchive(bomb)).toThrow(/expande|bomba|límite/i);
    await expect(
      parseTier1File({
        bytes: bomb,
        filename: "bomba.xlsx",
        profile: loadBuiltinPreset("generic_distributor_excel"),
      }),
    ).rejects.toThrow(/expande|bomba|límite/i);
  });

  it("still reads a normal XLSX catalog after the archive guard", async () => {
    const parsed = await parseTier1File({
      bytes: await xlsxBytes(
        ["Clave", "CodigoFabricante", "Descripcion", "Marca", "Unidad", "PrecioLista", "Moneda", "Costo", "Existencia", "Sucursal", "FechaPrecio"],
        [["QO120", "QO120", 'PASTILLA QO 20A 1P 1/2"', "SQUARE D", "PZA", 186.5, "MXN", 121, 40, "CEDIS_MTY", "18/12/2026"]],
      ),
      filename: "catalogo.xlsx",
      profile: loadBuiltinPreset("generic_distributor_excel"),
    });
    expect(parsed.skus[0]?.raw_description).toContain('1/2"');
    expect(parsed.prices[0]?.list_price).toBe(186.5);
    expect(parsed.prices[0]?.price_updated_at.startsWith("2026-12-18")).toBe(true);
  });
});

function zipBombBuffer(): Buffer {
  const name = Buffer.from("xl/workbook.xml");
  const compressed = deflateRawSync(Buffer.from("tiny"));
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(0, 6);
  local.writeUInt16LE(8, 8);
  local.writeUInt32LE(compressed.length, 18);
  local.writeUInt32LE(50 * 1024 * 1024, 22);
  local.writeUInt16LE(name.length, 26);
  const localFull = Buffer.concat([local, name, compressed]);

  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(8, 10);
  central.writeUInt32LE(compressed.length, 20);
  central.writeUInt32LE(50 * 1024 * 1024, 24);
  central.writeUInt16LE(name.length, 28);
  const centralFull = Buffer.concat([central, name]);

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(centralFull.length, 12);
  eocd.writeUInt32LE(localFull.length, 16);
  return Buffer.concat([localFull, centralFull, eocd]);
}
