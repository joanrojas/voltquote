import { createHash } from "node:crypto";
import ExcelJS from "exceljs";
import { D, money2 } from "@voltquote/pricing";
import { IVA_RATE } from "@voltquote/schema";
import { encodeWindows1252 } from "../cp1252.js";
import { zipStore } from "./zip.js";
import {
  assertExportable,
  formatDateMx,
  formatDateSap,
  formatMoney2,
  type ExportQuoteInput,
  type ExportQuoteLine,
} from "./validator.js";

export type ExportFormat =
  | "MICROSIP_TXT"
  | "MICROSIP_XLSX"
  | "CONTPAQI_XLSX"
  | "CONTPAQI_TXT"
  | "ASPEL_SAE_XLSX"
  | "ASPEL_SAE_CSV"
  | "SAP_B1_DTW"
  | "ODOO_CSV"
  | "ODOO_XLSX";

export interface ExportArtifact {
  format: ExportFormat;
  filename: string;
  content_type: string;
  bytes: Buffer;
  sha256: string;
}

export type { ExportQuoteInput, ExportQuoteLine };
export { assertExportable };

export async function exportQuoteErp(quote: ExportQuoteInput, format: ExportFormat): Promise<ExportArtifact> {
  const gate = assertExportable(quote);
  if (!gate.ok) {
    const err = new Error(`Export blocked: ${gate.reasons.join(",")}`) as Error & { status: number; reasons: string[] };
    err.status = 409;
    err.reasons = gate.reasons;
    throw err;
  }
  const artifact = await render(quote, gate.exportable_lines, format);
  return { ...artifact, sha256: createHash("sha256").update(artifact.bytes).digest("hex") };
}

async function render(
  quote: ExportQuoteInput,
  lines: ExportQuoteLine[],
  format: ExportFormat,
): Promise<Omit<ExportArtifact, "sha256">> {
  switch (format) {
    case "MICROSIP_TXT":
      return {
        format,
        filename: `${quote.folio}_microsip.txt`,
        content_type: "text/plain; charset=windows-1252",
        bytes: encodeWindows1252(microsipTable(quote, lines)),
      };
    case "MICROSIP_XLSX":
      return xlsxArtifact(format, `${quote.folio}_microsip.xlsx`, [
        { name: "Cotizacion", rows: microsipRows(quote, lines) },
      ]);
    case "CONTPAQI_TXT":
      return {
        format,
        filename: `${quote.folio}_contpaqi.txt`,
        content_type: "text/plain; charset=utf-8",
        bytes: Buffer.from(contpaqiTxt(quote, lines), "utf8"),
      };
    case "CONTPAQI_XLSX":
      return xlsxArtifact(format, `${quote.folio}_contpaqi.xlsx`, [
        { name: "Encabezado", rows: contpaqiHeaderRows(quote) },
        { name: "Movimientos", rows: contpaqiLineRows(quote, lines) },
      ]);
    case "ASPEL_SAE_CSV":
      return {
        format,
        filename: `${quote.folio}_aspel.csv`,
        content_type: "text/csv; charset=utf-8",
        bytes: Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(aspelCsv(quote, lines), "utf8")]),
      };
    case "ASPEL_SAE_XLSX":
      return xlsxArtifact(format, `${quote.folio}_aspel.xlsx`, [{ name: "Cotizaciones", rows: aspelRows(quote, lines) }]);
    case "SAP_B1_DTW": {
      const oqut = sapOqut(quote);
      const qut1 = sapQut1(quote, lines);
      return {
        format,
        filename: `${quote.folio}_sap_b1_dtw.zip`,
        content_type: "application/zip",
        bytes: zipStore([
          { name: "OQUT.txt", data: Buffer.from(oqut, "utf8") },
          { name: "QUT1.txt", data: Buffer.from(qut1, "utf8") },
        ]),
      };
    }
    case "ODOO_CSV":
      return {
        format,
        filename: `${quote.folio}_odoo.csv`,
        content_type: "text/csv; charset=utf-8",
        bytes: Buffer.from(odooCsv(quote, lines), "utf8"),
      };
    case "ODOO_XLSX":
      return xlsxArtifact(format, `${quote.folio}_odoo.xlsx`, [{ name: "sale.order", rows: odooRows(quote, lines) }]);
    default:
      throw new Error(`Unsupported export format: ${format}`);
  }
}

const MICROSIP_HEADERS = [
  "FOLIO",
  "FECHA",
  "CLAVE_CLIENTE",
  "MONEDA",
  "TIPO_CAMBIO",
  "COND_PAGO",
  "VIGENCIA_DIAS",
  "CLAVE_ARTICULO",
  "CANTIDAD",
  "UNIDAD",
  "PRECIO_UNITARIO",
  "PCTJE_DSCTO",
  "IMPORTE_NETO",
  "IVA_PCT",
  "OBSERVACIONES",
];

function microsipRows(quote: ExportQuoteInput, lines: ExportQuoteLine[]): string[][] {
  return [
    MICROSIP_HEADERS,
    ...lines.map((line) => [
      quote.folio,
      formatDateMx(quote.issued_at),
      quote.customer.erp_customer_id,
      quote.currency === "USD" ? "USD" : "MN",
      formatMoney2(quote.fx_rate_applied),
      String(quote.customer.payment_terms_days),
      vigenciaDias(quote),
      line.erp_code,
      String(line.quoted_qty),
      line.quoted_uom,
      formatMoney2(line.unit_net_price),
      formatMoney2(line.discount_pct),
      formatMoney2(line.line_total),
      "16",
      cfdiNote(quote, line),
    ]),
  ];
}

function microsipTable(quote: ExportQuoteInput, lines: ExportQuoteLine[]): string {
  return microsipRows(quote, lines)
    .map((row) => row.join("\t"))
    .join("\r\n") + "\r\n";
}

function contpaqiHeaderRows(quote: ExportQuoteInput): string[][] {
  return [
    [
      "CFOLIO",
      "CFECHA",
      "CCODIGOCLIENTE",
      "CRFC",
      "CMONEDA",
      "CTIPOCAMBIO",
      "CFECHAENTREGA",
      "CUSOCFDI",
      "COBSERVACIONES",
    ],
    [
      quote.folio,
      formatDateMx(quote.issued_at),
      quote.customer.erp_customer_id,
      quote.customer.rfc,
      quote.currency === "USD" ? "2" : "1",
      formatMoney2(quote.fx_rate_applied),
      formatDateMx(quote.valid_until),
      quote.customer.uso_cfdi ?? "",
      `VoltQuote ${quote.folio} CFDI pass-through only`,
    ],
  ];
}

function contpaqiLineRows(quote: ExportQuoteInput, lines: ExportQuoteLine[]): string[][] {
  return [
    [
      "CFOLIO",
      "CNUMEROMOVIMIENTO",
      "CCODIGOPRODUCTO",
      "CUNIDADES",
      "CUNIDADMEDIDA",
      "CPRECIO",
      "CPORCENTAJEDESCUENTO1",
      "CNETO",
      "CIMPUESTO1",
      "CCLAVESAT",
      "CCLAVEUNIDAD",
    ],
    ...lines.map((line, idx) => [
      quote.folio,
      String(idx + 1),
      line.erp_code,
      String(line.quoted_qty),
      line.quoted_uom,
      formatMoney2(line.unit_net_price),
      formatMoney2(line.discount_pct),
      formatMoney2(line.line_total),
      money2(D(line.line_total).mul(IVA_RATE)).toFixed(2),
      line.sat_clave_prod_serv ?? "",
      line.sat_clave_unidad ?? "",
    ]),
  ];
}

function contpaqiTxt(quote: ExportQuoteInput, lines: ExportQuoteLine[]): string {
  const header = contpaqiHeaderRows(quote)
    .map((r) => r.join("\t"))
    .join("\r\n");
  const mov = contpaqiLineRows(quote, lines)
    .map((r) => r.join("\t"))
    .join("\r\n");
  return `${header}\r\n\r\n${mov}\r\n`;
}

function aspelRows(quote: ExportQuoteInput, lines: ExportQuoteLine[]): string[][] {
  return [
    [
      "CVE_DOC",
      "CVE_CLPV",
      "FECHA_DOC",
      "FECHA_VEN",
      "NUM_MONED",
      "TIPCAMB",
      "NUM_PAR",
      "CVE_ART",
      "CANT",
      "UNI_VENTA",
      "PREC",
      "DESC1",
      "IMPU4",
      "TOT_PARTIDA",
      "CVE_PRODSERV",
      "CVE_UNIDAD",
      "OBS_PARTIDA",
    ],
    ...lines.map((line, idx) => [
      quote.folio,
      quote.customer.erp_customer_id,
      formatDateMx(quote.issued_at),
      formatDateMx(quote.valid_until),
      quote.currency === "USD" ? "2" : "1",
      formatMoney2(quote.fx_rate_applied),
      String(idx + 1),
      line.erp_code,
      String(line.quoted_qty),
      line.quoted_uom,
      formatMoney2(line.unit_net_price),
      formatMoney2(line.discount_pct),
      "16.00",
      formatMoney2(line.line_total),
      line.sat_clave_prod_serv ?? "",
      line.sat_clave_unidad ?? "",
      cfdiNote(quote, line),
    ]),
  ];
}

function aspelCsv(quote: ExportQuoteInput, lines: ExportQuoteLine[]): string {
  return aspelRows(quote, lines)
    .map((row) => row.map(csvEscape).join(","))
    .join("\r\n") + "\r\n";
}

function sapOqut(quote: ExportQuoteInput): string {
  const headers = ["DocNum", "CardCode", "DocDate", "DocDueDate", "DocCurrency", "DocRate", "Comments", "U_UsoCFDI"];
  const desc = ["DocNum", "CardCode", "DocDate", "DocDueDate", "DocCurrency", "DocRate", "Comments", "Uso CFDI"];
  const row = [
    quote.folio,
    quote.customer.erp_customer_id,
    formatDateSap(quote.issued_at),
    formatDateSap(quote.valid_until),
    quote.currency === "USD" ? "USD" : "MXP",
    formatMoney2(quote.fx_rate_applied),
    `VoltQuote ${quote.folio}`,
    quote.customer.uso_cfdi ?? "",
  ];
  return [headers.join("\t"), desc.join("\t"), row.join("\t")].join("\r\n") + "\r\n";
}

function sapQut1(quote: ExportQuoteInput, lines: ExportQuoteLine[]): string {
  const headers = [
    "ParentKey",
    "LineNum",
    "ItemCode",
    "ItemDescription",
    "Quantity",
    "UoMCode",
    "Price",
    "DiscountPercent",
    "Currency",
    "TaxCode",
    "WarehouseCode",
  ];
  const desc = [
    "ParentKey",
    "LineNum",
    "ItemCode",
    "ItemDescription",
    "Quantity",
    "UoMCode",
    "Price",
    "DiscountPercent",
    "Currency",
    "TaxCode",
    "WarehouseCode",
  ];
  const body = lines.map((line, idx) =>
    [
      quote.folio,
      String(idx),
      line.erp_code,
      line.description,
      String(line.quoted_qty),
      line.quoted_uom,
      formatMoney2(line.unit_net_price),
      formatMoney2(line.discount_pct),
      quote.currency === "USD" ? "USD" : "MXP",
      quote.tax_code ?? "IVAC16",
      line.warehouse_code ?? "01",
    ].join("\t"),
  );
  return [headers.join("\t"), desc.join("\t"), ...body].join("\r\n") + "\r\n";
}

const ODOO_HEADERS = [
  "id",
  "partner_id",
  "pricelist_id",
  "date_order",
  "validity_date",
  "client_order_ref",
  "order_line/product_id",
  "order_line/name",
  "order_line/product_uom_qty",
  "order_line/product_uom",
  "order_line/price_unit",
  "order_line/discount",
  "order_line/tax_id",
];

function odooRows(quote: ExportQuoteInput, lines: ExportQuoteLine[]): string[][] {
  return [
    ODOO_HEADERS,
    ...lines.map((line, idx) => [
      idx === 0 ? `voltquote_Q-${quote.folio}` : "",
      idx === 0 ? quote.customer.erp_customer_id : "",
      idx === 0 ? (quote.customer.price_list_code ?? "") : "",
      idx === 0 ? `${quote.issued_at.slice(0, 10)} 08:00:00` : "",
      idx === 0 ? quote.valid_until.slice(0, 10) : "",
      idx === 0 ? quote.folio : "",
      line.erp_code,
      line.description,
      String(line.quoted_qty),
      line.quoted_uom,
      formatMoney2(line.unit_net_price),
      formatMoney2(line.discount_pct),
      "IVA 16%",
    ]),
  ];
}

function odooCsv(quote: ExportQuoteInput, lines: ExportQuoteLine[]): string {
  return odooRows(quote, lines)
    .map((row) => row.map(csvEscape).join(","))
    .join("\n") + "\n";
}

async function xlsxArtifact(
  format: ExportFormat,
  filename: string,
  sheets: Array<{ name: string; rows: string[][] }>,
): Promise<Omit<ExportArtifact, "sha256">> {
  const wb = new ExcelJS.Workbook();
  wb.created = new Date("2026-12-20T00:00:00Z");
  wb.modified = new Date("2026-12-20T00:00:00Z");
  for (const sheet of sheets) {
    const ws = wb.addWorksheet(sheet.name);
    for (const row of sheet.rows) ws.addRow(row);
  }
  const bytes = Buffer.from(await wb.xlsx.writeBuffer());
  return {
    format,
    filename,
    content_type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    bytes,
  };
}

function vigenciaDias(quote: ExportQuoteInput): string {
  const start = new Date(quote.issued_at).getTime();
  const end = new Date(quote.valid_until).getTime();
  return String(Math.max(0, Math.round((end - start) / 86_400_000)));
}

function cfdiNote(quote: ExportQuoteInput, line: ExportQuoteLine): string {
  const bits = [
    quote.customer.rfc ? `RFC:${quote.customer.rfc}` : "",
    quote.customer.uso_cfdi ? `UsoCFDI:${quote.customer.uso_cfdi}` : "",
    quote.customer.regimen_fiscal ? `Regimen:${quote.customer.regimen_fiscal}` : "",
    line.sat_clave_prod_serv ? `SAT:${line.sat_clave_prod_serv}` : "",
    line.sat_clave_unidad ? `Unidad:${line.sat_clave_unidad}` : "",
  ].filter(Boolean);
  return bits.join(" ");
}

function csvEscape(value: string): string {
  return /[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}
