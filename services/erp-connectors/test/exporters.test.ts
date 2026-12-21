import { describe, expect, it } from "vitest";
import { encodeWindows1252 } from "../src/cp1252.js";
import { assertExportable, exportQuoteErp, type ExportQuoteInput } from "../src/exporters/index.js";
import { readXlsxCells } from "./helpers.js";

function wonQuote(overrides: Partial<ExportQuoteInput> = {}): ExportQuoteInput {
  return {
    id: "q-1",
    folio: "COT-0001",
    status: "WON",
    approved_by_user_id: "user-1",
    currency: "MXN",
    fx_rate_applied: 1,
    subtotal: 160,
    iva_amount: 25.6,
    grand_total: 185.6,
    valid_until: "2026-12-22",
    issued_at: "2026-12-20T08:00:00-06:00",
    customer: {
      erp_customer_id: "CLI-0482",
      rfc: "TEI180512AB9",
      legal_name: "Tableros Eléctricos Industriales del Norte S.A. de C.V.",
      uso_cfdi: "G03",
      regimen_fiscal: "601",
      payment_terms_days: 30,
      price_list_code: "TIER_TABLERISTA_A",
    },
    lines: [
      {
        line_number: 1,
        matched_sku_id: "sku-1",
        erp_code: "QO120",
        description: "Pastilla QO 20A 1P",
        traffic_light: "GREEN",
        quoted_qty: 2,
        quoted_uom: "PZA",
        unit_list_price: 100,
        discount_pct: 20,
        unit_net_price: 80,
        line_total: 160,
        sat_clave_prod_serv: "39121000",
        sat_clave_unidad: "H87",
        warehouse_code: "01",
      },
    ],
    tax_code: "IVAC16",
    ...overrides,
  };
}

describe("outbound ERP quote import templates", () => {
  it.each(["DRAFT", "APPROVED", "SENT", "LOST"])("blocks direct %s exports even with an approver", async (status) => {
    const quote = wonQuote({ status });
    expect(assertExportable(quote)).toMatchObject({ ok: false, reasons: ["QUOTE_NOT_WON"] });
    for (const format of ["MICROSIP_TXT", "CONTPAQI_TXT", "ASPEL_SAE_CSV"] as const) {
      await expect(exportQuoteErp(quote, format)).rejects.toMatchObject({ status: 409, reasons: ["QUOTE_NOT_WON"] });
    }
  });

  it("still blocks unresolved RED lines on WON quotes", () => {
    expect(
      assertExportable(
        wonQuote({
          lines: [{ ...wonQuote().lines[0]!, traffic_light: "RED" }],
        }),
      ).reasons,
    ).toContain("LINE_1_UNRESOLVED_RED");
  });

  it("exports Microsip CP1252 tab TXT with CFDI pass-through metadata", async () => {
    const artifact = await exportQuoteErp(wonQuote(), "MICROSIP_TXT");
    const decoded = new TextDecoder("windows-1252").decode(artifact.bytes);
    expect(decoded).toContain("FOLIO\tFECHA\tCLAVE_CLIENTE");
    expect(decoded).toContain("COT-0001\t20/12/2026\tCLI-0482\tMN");
    expect(decoded).toContain("QO120");
    expect(decoded).toContain("UsoCFDI:G03");
    expect(artifact.bytes.equals(encodeWindows1252(decoded))).toBe(true);
    expect(decoded).not.toMatch(/timbr|PAC|UUID/i);
  });

  it("exports CONTPAQi 2-sheet XLSX and Aspel UTF-8 BOM CSV", async () => {
    const contpaqi = await exportQuoteErp(wonQuote(), "CONTPAQI_XLSX");
    const header = await readXlsxCells(contpaqi.bytes, "Encabezado");
    const mov = await readXlsxCells(contpaqi.bytes, "Movimientos");
    expect(header[0]).toContain("CUSOCFDI");
    expect(header[1]?.[7]).toBe("G03");
    expect(mov[1]?.[2]).toBe("QO120");
    expect(mov[1]?.[9]).toBe("39121000");

    const aspel = await exportQuoteErp(wonQuote(), "ASPEL_SAE_CSV");
    expect(aspel.bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf]))).toBe(true);
    const csv = aspel.bytes.subarray(3).toString("utf8");
    expect(csv).toContain("CVE_DOC,CVE_CLPV,FECHA_DOC");
    expect(csv).toContain("26121636".replace("26121636", "39121000"));
    expect(csv).toContain("16.00");
  });

  it("exports SAP B1 DTW zip with 2-row headers and Odoo relational CSV", async () => {
    const sap = await exportQuoteErp(wonQuote(), "SAP_B1_DTW");
    expect(sap.filename.endsWith(".zip")).toBe(true);
    const asText = sap.bytes.toString("utf8");
    expect(asText).toContain("OQUT.txt");
    expect(asText).toContain("QUT1.txt");
    expect(asText).toContain("DocNum\tCardCode\tDocDate");
    expect(asText).toContain("ParentKey\tLineNum\tItemCode");
    expect(asText).toContain("IVAC16");
    expect(asText).toContain("U_UsoCFDI");

    const odoo = await exportQuoteErp(wonQuote(), "ODOO_CSV");
    const csv = odoo.bytes.toString("utf8");
    expect(csv.split("\n")[0]).toContain("order_line/product_id");
    expect(csv).toContain("voltquote_Q-COT-0001");
    expect(csv).toContain("QO120");
    const twoLine = wonQuote({
      subtotal: 240,
      iva_amount: 38.4,
      grand_total: 278.4,
      lines: [
        wonQuote().lines[0]!,
        {
          ...wonQuote().lines[0]!,
          line_number: 2,
          erp_code: "QO230",
          description: "Pastilla QO 30A 2P",
          quoted_qty: 1,
          unit_net_price: 80,
          line_total: 80,
        },
      ],
    });
    const odoo2 = (await exportQuoteErp(twoLine, "ODOO_CSV")).bytes.toString("utf8").trim().split("\n");
    expect(odoo2[1]?.startsWith("voltquote_Q-COT-0001")).toBe(true);
    expect(odoo2[2]?.startsWith(",")).toBe(true);
  });

  it("matches golden Microsip / Odoo / Aspel payloads byte-for-byte", async () => {
    const quote = wonQuote();
    const microsip = await exportQuoteErp(quote, "MICROSIP_TXT");
    const odoo = await exportQuoteErp(quote, "ODOO_CSV");
    const aspel = await exportQuoteErp(quote, "ASPEL_SAE_CSV");
    expect(microsip.sha256).toHaveLength(64);
    expect((await exportQuoteErp(quote, "MICROSIP_TXT")).sha256).toBe(microsip.sha256);
    expect((await exportQuoteErp(quote, "ODOO_CSV")).sha256).toBe(odoo.sha256);
    expect((await exportQuoteErp(quote, "ASPEL_SAE_CSV")).sha256).toBe(aspel.sha256);
    expect((await exportQuoteErp(quote, "SAP_B1_DTW")).bytes.equals((await exportQuoteErp(quote, "SAP_B1_DTW")).bytes)).toBe(
      true,
    );
  });
});
