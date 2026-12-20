import ExcelJS from "exceljs";
import type {
  CanonicalCustomerRecord,
  CanonicalPriceRecord,
  CanonicalSkuRecord,
  CanonicalStockRecord,
  ColumnMappingProfileConfig,
} from "@voltquote/schema";
import { D } from "@voltquote/pricing";
import { parseCsv } from "../parse.js";
import {
  detectCableUomMismatch,
  nfc,
  normalizeCurrency,
  parseDecimalExact,
  parseMxDate,
} from "../normalizers.js";
import { delimiterChar, sniffFile, type SniffResult } from "./sniffer.js";
import type { RowIssue } from "../ingest/types.js";

export interface ParsedTier1 {
  sniff: SniffResult;
  skus: CanonicalSkuRecord[];
  prices: CanonicalPriceRecord[];
  stock: CanonicalStockRecord[];
  customers: CanonicalCustomerRecord[];
  errors: RowIssue[];
  warnings: RowIssue[];
}

const DEFAULT_UOMS: Record<string, { selling_uom: string; base_uom: string; pack_conversion_factor: string }> = {
  PZA: { selling_uom: "PZA", base_uom: "PZA", pack_conversion_factor: "1.0000" },
  PZ: { selling_uom: "PZA", base_uom: "PZA", pack_conversion_factor: "1.0000" },
  PIEZA: { selling_uom: "PZA", base_uom: "PZA", pack_conversion_factor: "1.0000" },
  M: { selling_uom: "M", base_uom: "M", pack_conversion_factor: "1.0000" },
  MT: { selling_uom: "M", base_uom: "M", pack_conversion_factor: "1.0000" },
  MTS: { selling_uom: "M", base_uom: "M", pack_conversion_factor: "1.0000" },
  RLL: { selling_uom: "RLL100", base_uom: "M", pack_conversion_factor: "100.0000" },
  RLL100: { selling_uom: "RLL100", base_uom: "M", pack_conversion_factor: "100.0000" },
  ROLLO: { selling_uom: "RLL100", base_uom: "M", pack_conversion_factor: "100.0000" },
  "R/100M": { selling_uom: "RLL100", base_uom: "M", pack_conversion_factor: "100.0000" },
  CAR: { selling_uom: "CAR1000", base_uom: "M", pack_conversion_factor: "1000.0000" },
  CAR1000: { selling_uom: "CAR1000", base_uom: "M", pack_conversion_factor: "1000.0000" },
  CARRETE: { selling_uom: "CAR1000", base_uom: "M", pack_conversion_factor: "1000.0000" },
  CJA: { selling_uom: "CJA10", base_uom: "PZA", pack_conversion_factor: "10.0000" },
  CJA10: { selling_uom: "CJA10", base_uom: "PZA", pack_conversion_factor: "10.0000" },
  TRM3M: { selling_uom: "TRM3M", base_uom: "M", pack_conversion_factor: "3.0000" },
  KG: { selling_uom: "KG", base_uom: "KG", pack_conversion_factor: "1.0000" },
  JGO: { selling_uom: "JGO", base_uom: "PZA", pack_conversion_factor: "1.0000" },
};

export async function parseTier1File(args: {
  bytes: Buffer;
  filename: string;
  profile: ColumnMappingProfileConfig;
  fileDateIso?: string;
}): Promise<ParsedTier1> {
  const sniff = sniffFile(args.bytes, {
    encoding: args.profile.file_options.encoding,
    delimiter: args.profile.file_options.delimiter,
  });
  if (sniff.format === "XLS") {
    throw new Error("Legacy .xls is detected; convert to .xlsx for Wave 2 Tier 1");
  }
  const rows =
    sniff.format === "XLSX"
      ? await readXlsxRows(args.bytes, args.profile)
      : readTextRows(sniff.text ?? "", sniff, args.profile);

  return mapRows(rows, args.profile, sniff, args.fileDateIso ?? new Date().toISOString());
}

function readTextRows(
  text: string,
  sniff: SniffResult,
  profile: ColumnMappingProfileConfig,
): Array<Record<string, string>> {
  const lines = text.split(/\r?\n/);
  if (profile.file_options.delimiter === "FIXED_WIDTH" && profile.file_options.fixed_width_slices) {
    return readFixedWidth(lines, profile);
  }
  const delim = delimiterChar(sniff.delimiter === "FIXED_WIDTH" ? "TAB" : sniff.delimiter);
  const headerIdx = findHeaderRow(lines, profile, delim);
  const sliced = lines.slice(headerIdx);
  const footer = profile.file_options.skip_footer_rows ?? 0;
  const body = footer > 0 ? sliced.slice(0, Math.max(0, sliced.length - footer)) : sliced;
  const table = parseCsv(body.join("\n"), delim);
  return table;
}

function findHeaderRow(lines: string[], profile: ColumnMappingProfileConfig, delim: string): number {
  if (profile.file_options.header_row_index !== undefined && profile.file_options.skip_preamble !== true) {
    return profile.file_options.header_row_index;
  }
  const sources = Object.values(profile.column_map).map((c) => String(c.source).toUpperCase());
  for (let i = 0; i < Math.min(lines.length, 20); i++) {
    const line = lines[i] ?? "";
    if (/^\s*\[.+\]\s*$/.test(line)) continue;
    const cols = line.split(delim).map((c) => c.trim().toUpperCase());
    const hits = sources.filter((s) => cols.includes(s)).length;
    if (hits >= 2) return i;
  }
  return profile.file_options.header_row_index ?? 0;
}

function readFixedWidth(
  lines: string[],
  profile: ColumnMappingProfileConfig,
): Array<Record<string, string>> {
  const slices = profile.file_options.fixed_width_slices ?? [];
  const headerIdx = profile.file_options.header_row_index ?? 0;
  const headers = Object.keys(profile.column_map);
  const out: Array<Record<string, string>> = [];
  for (let i = headerIdx + 1; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (!line.trim()) continue;
    const rec: Record<string, string> = {};
    slices.forEach((slice, idx) => {
      const header = headers[idx] ?? `COL${idx}`;
      rec[header] = line.slice(slice[0], slice[1]).trim();
    });
    out.push(rec);
  }
  return out;
}

async function readXlsxRows(
  bytes: Buffer,
  profile: ColumnMappingProfileConfig,
): Promise<Array<Record<string, string>>> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(bytes as unknown as ArrayBuffer);
  const sheet = profile.file_options.sheet_name
    ? wb.getWorksheet(profile.file_options.sheet_name)
    : wb.worksheets[0];
  if (!sheet) return [];
  const headerRowNumber = (profile.file_options.header_row_index ?? 0) + 1;
  const header = sheet.getRow(headerRowNumber);
  const headers: string[] = [];
  header.eachCell((cell, col) => {
    headers[col] = String(cell.value ?? "").trim();
  });
  const out: Array<Record<string, string>> = [];
  sheet.eachRow((row, rowNumber) => {
    if (rowNumber <= headerRowNumber) return;
    const rec: Record<string, string> = {};
    let empty = true;
    headers.forEach((h, col) => {
      if (!h) return;
      const text = cellToString(row.getCell(col).value);
      rec[h] = text;
      rec[String(col - 1)] = text;
      if (text) empty = false;
    });
    if (!empty) out.push(rec);
  });
  return out;
}

function cellToString(value: ExcelJS.CellValue): string {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "object" && "text" in value && typeof value.text === "string") return value.text;
  if (typeof value === "object" && "result" in value) return String(value.result ?? "");
  return String(value);
}

function mapRows(
  rows: Array<Record<string, string>>,
  profile: ColumnMappingProfileConfig,
  sniff: SniffResult,
  fileDateIso: string,
): ParsedTier1 {
  const errors: RowIssue[] = [];
  const warnings: RowIssue[] = [];
  const skuMap = new Map<string, CanonicalSkuRecord>();
  const prices: CanonicalPriceRecord[] = [];
  const stock: CanonicalStockRecord[] = [];
  const customers: CanonicalCustomerRecord[] = [];
  const seenSku = new Map<string, number>();
  const policy = profile.duplicate_sku_policy ?? "REJECT_FILE";
  let rejectFile = false;

  rows.forEach((row, idx) => {
    const rowNumber = idx + 1;
    try {
      const mapped = applyColumnMap(row, profile);
      if (profile.entity_type === "CUSTOMER") {
        customers.push(toCustomer(mapped));
        return;
      }
      const sku = toSku(mapped, profile, fileDateIso, warnings, rowNumber);
      const prevCount = seenSku.get(sku.erp_sku_id) ?? 0;
      seenSku.set(sku.erp_sku_id, prevCount + 1);
      if (prevCount > 0) {
        if (policy === "REJECT_FILE") {
          rejectFile = true;
          errors.push({
            row_number: rowNumber,
            column: "erp_sku_id",
            raw_value: sku.erp_sku_id,
            error_code: "DUPLICATE_SKU",
            message: `SKU duplicado ${sku.erp_sku_id}`,
          });
          return;
        }
        if (policy === "LAST_WINS_WITH_WARNING") {
          warnings.push({
            row_number: rowNumber,
            column: "erp_sku_id",
            raw_value: sku.erp_sku_id,
            error_code: "DUPLICATE_SKU",
            message: `SKU duplicado ${sku.erp_sku_id}; se conserva la última fila`,
          });
        }
        if (policy === "AGGREGATE_BRANCH_STOCK") {
          const existing = skuMap.get(sku.erp_sku_id);
          if (existing && (existing.selling_uom !== sku.selling_uom || existing.raw_description !== sku.raw_description)) {
            throw new Error("AGGREGATE_BRANCH_STOCK requiere UDM y descripción idénticas");
          }
        }
      }
      skuMap.set(sku.erp_sku_id, sku);

      if (mapped.list_price) {
        prices.push(toPrice(mapped, sku.erp_sku_id, profile, fileDateIso));
      }
      if (profile.branch_columns && Object.keys(profile.branch_columns).length > 0) {
        for (const [col, branch] of Object.entries(profile.branch_columns)) {
          const rawQty = row[col] ?? mapped[col];
          if (rawQty === undefined || rawQty === "") continue;
          stock.push(toStock(mapped, sku.erp_sku_id, branch.branch_code, branch.branch_name, rawQty, fileDateIso, profile));
        }
      } else if (mapped.qty_on_hand) {
        stock.push(
          toStock(
            mapped,
            sku.erp_sku_id,
            mapped.branch_code || "DEFAULT",
            mapped.branch_name || "Almacén principal",
            mapped.qty_on_hand,
            fileDateIso,
            profile,
          ),
        );
      }
    } catch (err) {
      errors.push({
        row_number: rowNumber,
        column: "",
        raw_value: JSON.stringify(row),
        error_code: errorCode(err),
        message: err instanceof Error ? err.message : String(err),
      });
    }
  });

  if (rejectFile) {
    return { sniff, skus: [], prices: [], stock: [], customers: [], errors, warnings };
  }

  return {
    sniff,
    skus: [...skuMap.values()],
    prices: dedupePrices(prices),
    stock,
    customers,
    errors,
    warnings,
  };
}

function applyColumnMap(row: Record<string, string>, profile: ColumnMappingProfileConfig): Record<string, string> {
  const out: Record<string, string> = { ...row };
  for (const [canonical, entry] of Object.entries(profile.column_map)) {
    const source = entry.source;
    let value =
      typeof source === "number" ? (row[String(source)] ?? "") : (row[source] ?? row[source.toUpperCase()] ?? "");
    if ((value === undefined || value === "") && entry.default_value !== undefined) {
      value = String(entry.default_value);
    }
    for (const transform of entry.transforms ?? ["TRIM"]) {
      value = applyTransform(value, transform);
    }
    out[canonical] = value;
  }
  return out;
}

function applyTransform(value: string, transform: string): string {
  if (transform === "TRIM") return value.trim();
  if (transform === "UPPER") return value.trim().toUpperCase();
  if (transform === "STRIP_CURRENCY") return value.replace(/[$]|MXN|USD|MN|DLLS/gi, "").trim();
  if (transform === "CLEAN_MPN") return value.trim();
  return value;
}

function toSku(
  mapped: Record<string, string>,
  profile: ColumnMappingProfileConfig,
  fileDateIso: string,
  warnings: RowIssue[],
  rowNumber: number,
): CanonicalSkuRecord {
  const erp_sku_id = required(mapped.erp_sku_id, "erp_sku_id");
  const erp_code = mapped.erp_code || erp_sku_id;
  const raw_description = nfc(required(mapped.raw_description, "raw_description"));
  const rawUom = mapped.selling_uom || mapped.selling_uom_raw || "PZA";
  const uom = resolveUom(rawUom, profile);
  const factor = mapped.pack_conversion_factor
    ? parseDecimalExact(
        mapped.pack_conversion_factor,
        profile.file_options.decimal_separator ?? ".",
        profile.file_options.thousands_separator ?? ",",
      )
    : D(uom.pack_conversion_factor);
  if (factor.lte(0)) throw Object.assign(new Error("pack_conversion_factor must be > 0"), { code: "INVALID_PACK_FACTOR" });
  const sku: CanonicalSkuRecord = {
    erp_sku_id,
    erp_code,
    manufacturer_part_number: mapped.manufacturer_part_number || erp_code,
    raw_description,
    brand_raw: mapped.brand_raw || "SIN MARCA",
    category_raw: mapped.category_raw || "SIN CATEGORIA",
    selling_uom: mapped.selling_uom && profile.uom_map?.[rawUom] ? uom.selling_uom : uom.selling_uom,
    base_uom: mapped.base_uom || uom.base_uom,
    pack_conversion_factor: factor.toNumber(),
    is_copper_indexed: mapped.is_copper_indexed
      ? parseBoolEs(mapped.is_copper_indexed)
      : detectCopper(raw_description, mapped.brand_raw ?? "", mapped.category_raw ?? "", profile),
    is_active: mapped.is_active ? parseBoolEs(mapped.is_active) : true,
    sat_clave_prod_serv: mapped.sat_clave_prod_serv || "00000000",
    sat_clave_unidad: mapped.sat_clave_unidad || null,
    updated_at: mapped.updated_at ? parseMxDate(mapped.updated_at, fileDateIso) : fileDateIso,
  };
  const mismatch = detectCableUomMismatch(sku);
  if (mismatch) {
    warnings.push({
      row_number: rowNumber,
      column: "selling_uom",
      raw_value: sku.selling_uom,
      error_code: mismatch.code,
      message: mismatch.message,
    });
  }
  return sku;
}

function toPrice(
  mapped: Record<string, string>,
  erpSkuId: string,
  profile: ColumnMappingProfileConfig,
  fileDateIso: string,
): CanonicalPriceRecord {
  const currencyRaw = mapped.currency || "MXN";
  const currency = normalizeCurrency(currencyRaw, { ...profile.currency_map, MXN: "MXN", USD: "USD" });
  if (!currency.currency) {
    throw Object.assign(new Error(`UNSUPPORTED_CURRENCY: ${currencyRaw}`), { code: "UNSUPPORTED_CURRENCY" });
  }
  const dec = profile.file_options.decimal_separator ?? ".";
  const thou = profile.file_options.thousands_separator ?? ",";
  return {
    erp_sku_id: erpSkuId,
    price_list_code: mapped.price_list_code || "LISTA_BASE",
    currency: currency.currency,
    list_price: parseDecimalExact(required(mapped.list_price, "list_price"), dec, thou).toNumber(),
    unit_cost: mapped.unit_cost ? parseDecimalExact(mapped.unit_cost, dec, thou).toNumber() : 0,
    min_margin_pct: mapped.min_margin_pct ? parseDecimalExact(mapped.min_margin_pct, dec, thou).toNumber() : 0,
    price_updated_at: mapped.price_updated_at ? parseMxDate(mapped.price_updated_at, fileDateIso) : fileDateIso,
  };
}

function toStock(
  mapped: Record<string, string>,
  erpSkuId: string,
  branchCode: string,
  branchName: string,
  qtyRaw: string,
  fileDateIso: string,
  profile: ColumnMappingProfileConfig,
): CanonicalStockRecord {
  const dec = profile.file_options.decimal_separator ?? ".";
  const thou = profile.file_options.thousands_separator ?? ",";
  const onHand = parseDecimalExact(qtyRaw, dec, thou);
  const committed = mapped.qty_committed ? parseDecimalExact(mapped.qty_committed, dec, thou) : D(0);
  const available = mapped.qty_available
    ? parseDecimalExact(mapped.qty_available, dec, thou)
    : D(Math.max(0, onHand.minus(committed).toNumber()));
  return {
    erp_sku_id: erpSkuId,
    branch_code: mapped.branch_code || branchCode,
    branch_name: mapped.branch_name || branchName,
    qty_on_hand: onHand.toNumber(),
    qty_committed: committed.toNumber(),
    qty_available: available.toNumber(),
    snapshot_at: mapped.snapshot_at ? parseMxDate(mapped.snapshot_at, fileDateIso) : fileDateIso,
  };
}

function toCustomer(mapped: Record<string, string>): CanonicalCustomerRecord {
  return {
    erp_customer_id: required(mapped.erp_customer_id, "erp_customer_id"),
    rfc: mapped.rfc || "XAXX010101000",
    legal_name: required(mapped.legal_name, "legal_name"),
    segment: mapped.segment || "OTHER",
    price_list_code: mapped.price_list_code || "LISTA_BASE",
    default_discount_pct: mapped.default_discount_pct ? Number(mapped.default_discount_pct) : 0,
    brand_discounts: {},
    credit_status: mapped.credit_status || "ACTIVE",
    payment_terms_days: mapped.payment_terms_days ? Number(mapped.payment_terms_days) : 0,
    uso_cfdi: mapped.uso_cfdi || null,
    regimen_fiscal: mapped.regimen_fiscal || null,
  };
}

function resolveUom(raw: string, profile: ColumnMappingProfileConfig) {
  const key = raw.trim().toUpperCase();
  const mapped = profile.uom_map?.[key] ?? profile.uom_map?.[raw] ?? DEFAULT_UOMS[key];
  if (!mapped) {
    throw Object.assign(new Error(`UNMAPPED_UOM: ${raw}`), { code: "UNMAPPED_UOM" });
  }
  return mapped;
}

function detectCopper(
  description: string,
  brand: string,
  category: string,
  profile: ColumnMappingProfileConfig,
): boolean {
  const rules = profile.copper_detection_rules ?? {};
  const cats = rules.category_keywords ?? ["CABLE", "CONDUCTOR", "ALAMBRE"];
  const brands = rules.brand_keywords ?? ["CONDUMEX", "VIAKON", "IUSA", "LATINCASA"];
  const regex = new RegExp(rules.description_regex ?? "\\b(THW|THHW|XHHW|USO RUDO|DESNUDO|CAL\\.?\\s*\\d+)\\b", "i");
  const hay = `${description} ${brand} ${category}`.toUpperCase();
  return cats.some((k) => hay.includes(k.toUpperCase())) || brands.some((k) => hay.includes(k.toUpperCase())) || regex.test(description);
}

function parseBoolEs(value: string): boolean {
  const v = value.trim().toUpperCase();
  return v === "TRUE" || v === "SI" || v === "SÍ" || v === "1" || v === "YES" || v === "S";
}

function required(value: string | undefined, column: string): string {
  if (!value) throw new Error(`Valor faltante para ${column}`);
  return value;
}

function errorCode(err: unknown): string {
  if (err && typeof err === "object" && "code" in err && typeof (err as { code: unknown }).code === "string") {
    return (err as { code: string }).code;
  }
  const message = err instanceof Error ? err.message : String(err);
  if (message.startsWith("UNMAPPED_UOM")) return "UNMAPPED_UOM";
  if (message.startsWith("UNSUPPORTED_CURRENCY")) return "UNSUPPORTED_CURRENCY";
  return "ROW_INVALID";
}

function dedupePrices(prices: CanonicalPriceRecord[]): CanonicalPriceRecord[] {
  const map = new Map<string, CanonicalPriceRecord>();
  for (const p of prices) map.set(`${p.erp_sku_id}::${p.price_list_code}`, p);
  return [...map.values()];
}
