import { describe, expect, it } from "vitest";
import { encodeWindows1252 } from "../src/cp1252.js";
import { IngestService } from "../src/ingest/service.js";
import { parseTier1File } from "../src/tier1/parser.js";
import { previewTier1 } from "../src/tier1/preview.js";
import { loadBuiltinPreset, listBuiltinPresets } from "../src/tier1/presets.js";
import { sniffFile } from "../src/tier1/sniffer.js";
import { TENANT_A, xlsxBytes } from "./helpers.js";

describe("Tier 1 Wave 2 mapper", () => {
  it("ships the four built-in presets", () => {
    const names = listBuiltinPresets().map((p) => p.name).sort();
    expect(names).toEqual([
      "aspel_sae_inve_xlsx",
      "contpaqi_productos_xlsx",
      "generic_distributor_excel",
      "microsip_articulos_txt",
    ]);
  });

  it("detects UTF-8 then CP1252 and parses Microsip preamble + Ñ/°/quotes", async () => {
    const text = [
      "MICROSIP — DISTRIBUIDORA ELÉCTRICA",
      "Reporte de artículos 20/12/2026",
      "[ARTICULOS]",
      "ARTICULO_ID\tCLAVE_ARTICULO\tNOMBRE\tUNIDAD_VENTA\tPRECIO_LISTA\tMONEDA\tEXISTENCIA\tCLAVE_SAT\tFECHA_PRECIO",
      '101\tVKN-THW12\tCAB CU THW-LS CAL 12 NG 1/2" 90° R/100M ÑOÑO\tRLL\t1,234.50\tMN\t18\t26121636\t14/12/2026',
    ].join("\r\n");
    const bytes = encodeWindows1252(text);
    const sniff = sniffFile(bytes);
    expect(sniff.encoding).toBe("CP1252");
    expect(sniff.delimiter).toBe("TAB");

    const parsed = await parseTier1File({
      bytes,
      filename: "articulos.txt",
      profile: loadBuiltinPreset("microsip_articulos_txt"),
      fileDateIso: "2026-12-20T08:00:00-06:00",
    });
    expect(parsed.errors).toEqual([]);
    expect(parsed.skus).toHaveLength(1);
    expect(parsed.skus[0]?.raw_description).toContain("ÑOÑO");
    expect(parsed.skus[0]?.raw_description).toContain("90°");
    expect(parsed.skus[0]?.selling_uom).toBe("RLL100");
    expect(parsed.skus[0]?.pack_conversion_factor).toBe(100);
    expect(parsed.prices[0]?.currency).toBe("MXN");
    expect(parsed.prices[0]?.list_price).toBe(1234.5);
    expect(parsed.prices[0]?.price_updated_at.startsWith("2026-12-14")).toBe(true);
    expect(parsed.skus[0]?.is_copper_indexed).toBe(true);
  });

  it("maps CONTPAQi, Aspel SAE, and generic distributor Excel presets", async () => {
    const contpaqi = await parseTier1File({
      bytes: await xlsxBytes(
        ["CCODIGOPRODUCTO", "CNOMBREPRODUCTO", "CPRECIO1", "CCOSTOESTANDAR", "CCLAVESAT", "CUNIDAD", "CMONEDA"],
        [["QO120", "PASTILLA QO 20A 1P", 185.5, 120, "39121000", "PZA", "1"]],
      ),
      filename: "productos.xlsx",
      profile: loadBuiltinPreset("contpaqi_productos_xlsx"),
    });
    expect(contpaqi.skus[0]?.erp_sku_id).toBe("QO120");
    expect(contpaqi.prices[0]?.list_price).toBe(185.5);
    expect(contpaqi.prices[0]?.currency).toBe("MXN");

    const aspel = await parseTier1File({
      bytes: await xlsxBytes(
        ["CVE_ART", "DESCR", "UNI_MED", "EXIST", "ULT_COSTO", "PRECIO1", "CVE_PRODSERV"],
        [["SLX597", "CAB VIAKON THW 12", "RLL", 10, 50, 80, "26121636"]],
      ),
      filename: "inve.xlsx",
      profile: loadBuiltinPreset("aspel_sae_inve_xlsx"),
    });
    expect(aspel.skus[0]?.selling_uom).toBe("RLL100");
    expect(aspel.stock[0]?.qty_on_hand).toBe(10);

    const generic = await parseTier1File({
      bytes: await xlsxBytes(
        ["Clave", "CodigoFabricante", "Descripcion", "Marca", "Unidad", "PrecioLista", "Moneda", "Costo", "Existencia", "Sucursal", "FechaPrecio"],
        [
          ["SLX597", "SLX597", "CAB THW 12 R/100M", "VIAKON", "RLL100", 8025, "MXN", 6420, 15, "CEDIS_MTY", "19/12/2026"],
          ["SLX597", "SLX597", "CAB THW 12 R/100M", "VIAKON", "RLL100", 8025, "MXN", 6420, 7, "SUC_GDL", "19/12/2026"],
        ],
      ),
      filename: "catalogo.xlsx",
      profile: loadBuiltinPreset("generic_distributor_excel"),
    });
    expect(generic.skus).toHaveLength(1);
    expect(generic.stock).toHaveLength(2);
    expect(generic.prices[0]?.price_updated_at.startsWith("2026-12-19")).toBe(true);
  });

  it("emits row-level errors, UoM anomalies, and stale copper in preview", async () => {
    const csv = [
      "Clave,CodigoFabricante,Descripcion,Marca,Unidad,PrecioLista,Moneda,Costo,Existencia,Sucursal,FechaPrecio",
      "BAD,BAD,CAB ROLLO 100 THW,VIAKON,M,100,MXN,80,4,CEDIS_MTY,14/12/2026",
      "BADUOM,X,FOO,X,XYZ,10,MXN,8,1,CEDIS_MTY,20/12/2026",
    ].join("\n");
    const service = new IngestService();
    service.registerToken({ token: "tok-a", distributor_id: TENANT_A, scopes: ["ingest"] });
    const preview = await previewTier1({
      bytes: Buffer.from(csv, "utf8"),
      filename: "generic.csv",
      profile: {
        ...loadBuiltinPreset("generic_distributor_excel"),
        file_options: { ...loadBuiltinPreset("generic_distributor_excel").file_options, delimiter: "COMMA" },
      },
      live: service.liveCatalog(service.authenticate("Bearer tok-a")),
      copper_ttl_hours: 48,
      now: new Date("2026-12-20T12:00:00-06:00"),
    });
    expect(preview.detected_encoding).toBe("UTF-8");
    expect(preview.diff_summary.uom_anomalies).toBeGreaterThanOrEqual(1);
    expect(preview.diff_summary.stale_copper_skus).toBeGreaterThanOrEqual(1);
    expect(preview.errors.some((e) => e.error_code === "UNMAPPED_UOM")).toBe(true);
    expect(preview.error_report_csv).toContain("UNMAPPED_UOM");
    expect(preview.requires_confirmation).toBe(true);
  });
});
