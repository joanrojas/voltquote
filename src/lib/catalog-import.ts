import { writeFileSync } from "node:fs";
import { join } from "node:path";
import ExcelJS from "exceljs";
import { D } from "@voltquote/pricing";
import type { CanonicalPriceRecord, ColumnMappingProfileConfig } from "@voltquote/schema";
import { DEFAULT_COPPER_TTL_HOURS, SANDBOX_DISTRIBUTOR_ID } from "@voltquote/schema";
import {
  IngestService,
  delimiterChar,
  loadBuiltinPreset,
  parseTier1File,
  previewTier1,
  sniffFile,
  type LiveCatalog,
} from "@voltquote/erp-connectors";
import { getCatalogOverlay, upsertOverlayRecords } from "./catalog-overlay";
import { ApiError } from "./errors";
import { newId } from "./ids";
import { inspectZipArchive } from "./inbound/limits";
import { invalidateMergedCatalog, loadSandboxCatalog } from "./sandbox-data";
import { appendAudit, getStore, idempotencyKey } from "./store";
import type { TenantContext } from "./tenant";
import { assertUploadSize, withTempDir } from "./upload-cap";

export const CATALOG_TEMPLATE_FILENAME = "plantilla-catalogo-voltquote.csv";
export const CATALOG_TEMPLATE_CSV = [
  "Clave,CodigoFabricante,Descripcion,Marca,Unidad,PrecioLista,Moneda,Costo,Existencia,Sucursal,FechaPrecio",
  "VQ-DEMO-THW12,THW12-NEGRO,CAB CU THW-LS CAL 12 NG R/100M,CONDUMEX,RLL100,1850.00,MXN,1420.00,12,CEDIS_MTY,18/12/2026",
  "VQ-DEMO-QO120,QO120,PASTILLA QO 20A 1P,SQUARE D,PZA,186.50,MXN,121.00,40,CEDIS_MTY,18/12/2026",
].join("\n") + "\n";

const ALLOWED_EXT = /\.(xlsx|csv|txt)$/i;
const INGEST_TOKEN_PREFIX = "web-catalog-";

export interface CatalogColumnMapping {
  canonical: string;
  label: string;
  source: string | null;
  detected: boolean;
}

export interface CatalogImportPreview {
  filename: string;
  preset: string;
  erp_type: string;
  detected_encoding: string;
  detected_delimiter: string;
  detected_columns: string[];
  column_mapping: CatalogColumnMapping[];
  sample_rows: Array<Record<string, string>>;
  total_rows: number;
  valid_rows: number;
  error_rows: number;
  warning_rows: number;
  errors: Array<{ row_number: number; column: string; error_code: string; message: string }>;
  warnings: Array<{ row_number: number; column: string; error_code: string; message: string }>;
  diff_summary: {
    new_skus: number;
    updated_skus: number;
    unchanged_skus: number;
  };
}

export interface CatalogImportSummary {
  skus_created: number;
  skus_updated: number;
  skus_unchanged: number;
  errors_omitted: number;
  prices_preserved: Array<{ erp_sku_id: string; price_updated_at: string; synced_at: string }>;
  message: string;
}

const COLUMN_LABELS: Array<{ canonical: string; label: string }> = [
  { canonical: "erp_sku_id", label: "SKU" },
  { canonical: "raw_description", label: "descripción" },
  { canonical: "brand_raw", label: "marca" },
  { canonical: "list_price", label: "precio lista" },
  { canonical: "currency", label: "moneda MXN/USD" },
  { canonical: "selling_uom", label: "UoM" },
  { canonical: "qty_on_hand", label: "stock por sucursal" },
  { canonical: "price_updated_at", label: "price_updated_at" },
];

const ingestByTenant = new Map<string, IngestService>();

export function resetCatalogImportRuntime(): void {
  ingestByTenant.clear();
}

export function catalogTemplateBytes(): Buffer {
  return Buffer.from(CATALOG_TEMPLATE_CSV, "utf8");
}

export async function previewCatalogUpload(
  tenant: TenantContext,
  file: { name: string; bytes: Buffer },
): Promise<CatalogImportPreview> {
  const prepared = await prepareUpload(tenant, file);
  const preview = await previewTier1({
    bytes: prepared.bytes,
    filename: prepared.filename,
    profile: prepared.profile,
    live: prepared.live,
    copper_ttl_hours: DEFAULT_COPPER_TTL_HOURS,
    now: new Date(),
  });
  return {
    filename: prepared.filename,
    preset: prepared.preset,
    erp_type: String(prepared.profile.erp_type),
    detected_encoding: preview.detected_encoding,
    detected_delimiter: preview.detected_delimiter,
    detected_columns: prepared.headers,
    column_mapping: mapColumns(prepared.profile, prepared.headers),
    sample_rows: prepared.sampleRows,
    total_rows: preview.total_rows,
    valid_rows: preview.valid_rows,
    error_rows: preview.error_rows,
    warning_rows: preview.warning_rows,
    errors: preview.errors.map(simplifyIssue),
    warnings: preview.warnings.map(simplifyIssue),
    diff_summary: {
      new_skus: preview.diff_summary.new_skus,
      updated_skus: preview.diff_summary.updated_skus,
      unchanged_skus: preview.diff_summary.unchanged_skus,
    },
  };
}

export async function commitCatalogUpload(
  tenant: TenantContext,
  file: { name: string; bytes: Buffer },
  idempotency: string,
): Promise<CatalogImportSummary> {
  const route = "POST /api/catalog/import/commit";
  const cached = getStore(tenant.distributor_id).idempotency.get(idempotencyKey(tenant.distributor_id, route, idempotency));
  if (cached && Date.now() - cached.created_at <= 24 * 3_600_000) {
    return cached.body as CatalogImportSummary;
  }

  const prepared = await prepareUpload(tenant, file);
  const parsed = await parseTier1File({
    bytes: prepared.bytes,
    filename: prepared.filename,
    profile: prepared.profile,
  });
  if (parsed.skus.length === 0) {
    throw new ApiError(422, "CATALOG_EMPTY", "No se encontraron SKUs válidos para importar", {
      errors: parsed.errors.slice(0, 50),
    });
  }

  const service = ingestFor(tenant.distributor_id);
  const principal = service.authenticate(`Bearer ${tokenFor(tenant.distributor_id)}`);
  const liveBefore = await liveCatalogFromSandbox(tenant);
  service.hydrateLiveCatalog(principal, liveBefore);
  const previousPrices = new Map(
    [...liveBefore.prices.entries()].map(([key, price]) => [key, price]),
  );
  const before = await existingSkuIds(tenant);
  const run = service.openRun(principal, {
    tier: 1,
    erp_type: String(prepared.profile.erp_type),
    sync_mode: "DELTA",
    entity_types: ["SKU", "PRICE", "STOCK"],
    source_metadata: { filename: prepared.filename, preset: prepared.preset, read_only: true },
  });

  service.stageChunk(principal, {
    sync_run_id: run.id,
    chunk_seq: 1,
    entity_type: "SKU",
    idempotency_key: `${run.id}:SKU:1`,
    records: parsed.skus,
  });
  if (parsed.prices.length > 0) {
    service.stageChunk(principal, {
      sync_run_id: run.id,
      chunk_seq: 1,
      entity_type: "PRICE",
      idempotency_key: `${run.id}:PRICE:1`,
      records: parsed.prices,
    });
  }
  if (parsed.stock.length > 0) {
    service.stageChunk(principal, {
      sync_run_id: run.id,
      chunk_seq: 1,
      entity_type: "STOCK",
      idempotency_key: `${run.id}:STOCK:1`,
      records: parsed.stock,
    });
  }

  const committed = service.commit(principal, run.id);
  const live = service.liveCatalog(principal);
  const importedIds = new Set(parsed.skus.map((sku) => sku.erp_sku_id));
  const liveSkus = [...live.skus.values()].filter((sku) => importedIds.has(sku.erp_sku_id));
  const livePrices = [...live.prices.values()].filter((price) => importedIds.has(price.erp_sku_id));
  const liveStock = [...live.stock.values()].filter((row) => importedIds.has(row.erp_sku_id));

  upsertOverlayRecords({
    distributorId: tenant.distributor_id,
    skus: liveSkus,
    prices: livePrices,
    stock: liveStock,
  });
  invalidateMergedCatalog();

  let created = 0;
  let updated = 0;
  for (const sku of parsed.skus) {
    if (before.has(sku.erp_sku_id)) updated++;
    else created++;
  }

  const pricesPreserved = livePrices.map((price) => ({
    erp_sku_id: price.erp_sku_id,
    price_updated_at: price.price_updated_at,
    synced_at: price.synced_at,
  }));
  for (const parsedPrice of parsed.prices) {
    const priceKey = `${parsedPrice.erp_sku_id}::${parsedPrice.price_list_code}`;
    const livePrice = livePrices.find(
      (row) => `${row.erp_sku_id}::${row.price_list_code}` === priceKey,
    );
    if (!livePrice) continue;
    const previousPrice = previousPrices.get(priceKey);
    const priceUnchanged =
      previousPrice &&
      D(previousPrice.list_price).eq(parsedPrice.list_price) &&
      D(previousPrice.unit_cost).eq(parsedPrice.unit_cost) &&
      previousPrice.currency === parsedPrice.currency;
    if (priceUnchanged && previousPrice && livePrice.price_updated_at !== previousPrice.price_updated_at) {
      throw new ApiError(500, "PRICE_TTL_CORRUPT", "price_updated_at debe conservarse si el precio no cambió");
    }
    if (!priceUnchanged && livePrice.price_updated_at !== parsedPrice.price_updated_at) {
      throw new ApiError(500, "PRICE_TTL_CORRUPT", "price_updated_at del ERP debe conservarse");
    }
  }

  appendAudit({
    id: newId(),
    distributor_id: tenant.distributor_id,
    user_id: tenant.user.id,
    actor_id: tenant.actor_id,
    entity_type: "ErpSyncRun",
    entity_id: committed.run.id,
    action: "SYNC_CATALOG",
    payload: {
      filename: prepared.filename,
      preset: prepared.preset,
      skus_created: created,
      skus_updated: updated,
      errors_omitted: parsed.errors.length,
      read_only: true,
      actor_id: tenant.actor_id,
      actor_name: tenant.user.full_name,
      viewer_email: tenant.user.email,
      viewer_mode: tenant.viewer_mode,
    },
    created_at: new Date().toISOString(),
  });

  const summary: CatalogImportSummary = {
    skus_created: created,
    skus_updated: updated,
    skus_unchanged: Math.max(0, committed.run.unchanged),
    errors_omitted: parsed.errors.length,
    prices_preserved: pricesPreserved,
    message: `Catálogo importado: ${created} SKUs creados, ${updated} actualizados, ${parsed.errors.length} errores omitidos.`,
  };
  getStore(tenant.distributor_id).idempotency.set(idempotencyKey(tenant.distributor_id, route, idempotency), {
    key: idempotency,
    distributor_id: tenant.distributor_id,
    route,
    status: 200,
    body: summary,
    created_at: Date.now(),
  });
  return summary;
}

async function existingSkuIds(tenant: TenantContext): Promise<Set<string>> {
  const ids = new Set(getCatalogOverlay(tenant.distributor_id).skus.keys());
  if (tenant.distributor_id !== SANDBOX_DISTRIBUTOR_ID) return ids;
  const catalog = await loadSandboxCatalog();
  for (const skuId of catalog.skuById.keys()) ids.add(skuId);
  return ids;
}

export function livePriceSnapshot(tenant: TenantContext, erpSkuId: string): CanonicalPriceRecord | null {
  const service = ingestByTenant.get(tenant.distributor_id);
  if (!service) return null;
  const principal = service.authenticate(`Bearer ${tokenFor(tenant.distributor_id)}`);
  const price = [...service.liveCatalog(principal).prices.values()].find((row) => row.erp_sku_id === erpSkuId);
  if (!price) return null;
  return {
    erp_sku_id: price.erp_sku_id,
    price_list_code: price.price_list_code,
    currency: price.currency,
    list_price: price.list_price,
    unit_cost: price.unit_cost,
    min_margin_pct: price.min_margin_pct,
    price_updated_at: price.price_updated_at,
  };
}

async function prepareUpload(
  tenant: TenantContext,
  file: { name: string; bytes: Buffer },
): Promise<{
  filename: string;
  bytes: Buffer;
  preset: string;
  profile: ColumnMappingProfileConfig;
  headers: string[];
  sampleRows: Array<Record<string, string>>;
  live: LiveCatalog;
}> {
  const filename = safeCatalogName(file.name);
  if (!ALLOWED_EXT.test(filename)) {
    throw new ApiError(400, "VALIDATION_ERROR", "Usa un archivo .xlsx, .csv o Microsip .txt");
  }
  if (/\.xls$/i.test(filename) && !/\.xlsx$/i.test(filename)) {
    throw new ApiError(400, "VALIDATION_ERROR", "Convierte el archivo .xls a .xlsx");
  }
  assertUploadSize(file.bytes.byteLength);
  if (file.bytes.byteLength === 0) {
    throw new ApiError(400, "VALIDATION_ERROR", "El archivo está vacío");
  }
  if (filename.toLowerCase().endsWith(".xlsx") || isZipMagic(file.bytes)) {
    inspectZipArchive(file.bytes);
  }

  return withTempDir(async (dir) => {
    const tempPath = join(dir, filename);
    writeFileSync(tempPath, file.bytes);
    const headers = await detectHeaders(file.bytes, filename);
    const preset = detectPreset(filename, headers);
    const profile = loadBuiltinPreset(preset);
    const sampleRows = await sampleRawRows(file.bytes, filename, headers);
    const live = await liveCatalogFromSandbox(tenant);
    return { filename, bytes: file.bytes, preset, profile, headers, sampleRows, live };
  });
}

async function liveCatalogFromSandbox(tenant: TenantContext): Promise<LiveCatalog> {
  const catalog = await loadSandboxCatalog();
  const live: LiveCatalog = {
    skus: new Map(),
    prices: new Map(),
    stock: new Map(),
    customers: new Map(),
    stock_by_branch: new Map(),
  };
  if (tenant.distributor_id === SANDBOX_DISTRIBUTOR_ID) {
    for (const sku of catalog.skus) live.skus.set(sku.erp_sku_id, sku);
    for (const price of catalog.prices) {
      live.prices.set(`${price.erp_sku_id}::${price.price_list_code}`, {
        ...price,
        last_price_value_changed_at: price.price_updated_at,
        synced_at: price.price_updated_at,
      });
    }
    for (const row of catalog.stock) live.stock.set(`${row.erp_sku_id}::${row.branch_code}`, row);
  }
  const overlay = getCatalogOverlay(tenant.distributor_id);
  for (const sku of overlay.skus.values()) live.skus.set(sku.erp_sku_id, sku);
  for (const price of overlay.prices.values()) {
    live.prices.set(`${price.erp_sku_id}::${price.price_list_code}`, {
      ...price,
      last_price_value_changed_at: price.price_updated_at,
      synced_at: price.price_updated_at,
    });
  }
  for (const rows of overlay.stock.values()) {
    for (const row of rows) live.stock.set(`${row.erp_sku_id}::${row.branch_code}`, row);
  }
  return live;
}

function isZipMagic(bytes: Buffer): boolean {
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
}

function ingestFor(distributorId: string): IngestService {
  let service = ingestByTenant.get(distributorId);
  if (!service) {
    service = new IngestService();
    service.registerToken({
      token: tokenFor(distributorId),
      distributor_id: distributorId,
      scopes: ["ingest"],
    });
    ingestByTenant.set(distributorId, service);
  }
  return service;
}

function tokenFor(distributorId: string): string {
  return `${INGEST_TOKEN_PREFIX}${distributorId}`;
}

function detectPreset(filename: string, headers: string[]): string {
  const upper = headers.map((h) => h.trim().toUpperCase());
  if (filename.toLowerCase().endsWith(".txt") || upper.includes("ARTICULO_ID") || upper.includes("CLAVE_ARTICULO")) {
    return "microsip_articulos_txt";
  }
  if (upper.includes("CCODIGOPRODUCTO") || upper.includes("CNOMBREPRODUCTO")) {
    return "contpaqi_productos_xlsx";
  }
  if (upper.includes("CVE_ART") || upper.includes("UNI_MED")) {
    return "aspel_sae_inve_xlsx";
  }
  return "generic_distributor_excel";
}

async function detectHeaders(bytes: Buffer, filename: string): Promise<string[]> {
  const sniff = sniffFile(bytes);
  if (sniff.format === "XLS") {
    throw new ApiError(400, "VALIDATION_ERROR", "Convierte el archivo .xls a .xlsx");
  }
  if (sniff.format === "XLSX" || filename.toLowerCase().endsWith(".xlsx")) {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(bytes as unknown as ArrayBuffer);
    const sheet = wb.worksheets[0];
    if (!sheet) return [];
    const headers: string[] = [];
    sheet.getRow(1).eachCell((cell) => {
      const text = String(cell.value ?? "").trim();
      if (text) headers.push(text);
    });
    return headers;
  }
  const text = sniff.text ?? "";
  const delim = delimiterChar(sniff.delimiter === "FIXED_WIDTH" ? "TAB" : sniff.delimiter);
  const lines = text.split(/\r?\n/).filter((line) => line.trim() && !/^\s*\[.+\]\s*$/.test(line));
  const headerLine =
    lines.find((line) => {
      const cols = line.split(delim).map((c) => c.trim().toUpperCase());
      return cols.includes("CLAVE") || cols.includes("ARTICULO_ID") || cols.includes("CVE_ART") || cols.includes("CCODIGOPRODUCTO") || cols.includes("DESCRIPCION") || cols.includes("NOMBRE");
    }) ?? lines[0] ?? "";
  return headerLine.split(delim).map((c) => c.trim()).filter(Boolean);
}

async function sampleRawRows(
  bytes: Buffer,
  filename: string,
  headers: string[],
): Promise<Array<Record<string, string>>> {
  const sniff = sniffFile(bytes);
  if (sniff.format === "XLSX" || filename.toLowerCase().endsWith(".xlsx")) {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(bytes as unknown as ArrayBuffer);
    const sheet = wb.worksheets[0];
    if (!sheet) return [];
    const rows: Array<Record<string, string>> = [];
    sheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1 || rows.length >= 5) return;
      const rec: Record<string, string> = {};
      headers.forEach((header, idx) => {
        rec[header] = String(row.getCell(idx + 1).value ?? "");
      });
      rows.push(rec);
    });
    return rows;
  }
  const text = sniff.text ?? "";
  const delim = delimiterChar(sniff.delimiter === "FIXED_WIDTH" ? "TAB" : sniff.delimiter);
  const lines = text.split(/\r?\n/).filter((line) => line.trim());
  const headerIdx = lines.findIndex((line) => headers.every((h) => line.includes(h)) || line.split(delim).length >= 3);
  const body = lines.slice(Math.max(headerIdx, 0) + 1, Math.max(headerIdx, 0) + 6);
  return body.map((line) => {
    const cells = line.split(delim);
    const rec: Record<string, string> = {};
    headers.forEach((header, idx) => {
      rec[header] = (cells[idx] ?? "").trim();
    });
    return rec;
  });
}

function mapColumns(profile: ColumnMappingProfileConfig, headers: string[]): CatalogColumnMapping[] {
  const headerSet = new Set(headers.map((h) => h.trim().toUpperCase()));
  return COLUMN_LABELS.map(({ canonical, label }) => {
    const source = profile.column_map[canonical]?.source;
    const sourceName = source === undefined ? null : String(source);
    const detected = sourceName ? headerSet.has(sourceName.toUpperCase()) : false;
    return { canonical, label, source: sourceName, detected };
  });
}

function safeCatalogName(name: string): string {
  const base = name.replace(/\\/g, "/").split("/").pop() ?? "";
  const cleaned = base.replace(/[^\w.\- ()[\]]+/g, "_").slice(0, 120);
  if (!cleaned) throw new ApiError(400, "VALIDATION_ERROR", "Nombre de archivo inválido");
  return cleaned;
}

function simplifyIssue(issue: { row_number: number; column: string; error_code: string; message: string }) {
  return {
    row_number: issue.row_number,
    column: issue.column,
    error_code: issue.error_code,
    message: issue.message,
  };
}
