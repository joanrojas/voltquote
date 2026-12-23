import {
  D,
  isBoxUom,
  isLargePriceJump,
  isManyMissing,
  LARGEST_PRICE_CHANGES,
  priceChangePercent,
} from "@voltquote/pricing";
import {
  CanonicalPriceRecordSchema,
  CanonicalSkuRecordSchema,
  CanonicalStockRecordSchema,
  SANDBOX_DISTRIBUTOR_ID,
  type CanonicalPriceRecord,
  type CanonicalSkuRecord,
  type CanonicalStockRecord,
} from "@voltquote/schema";
import { IngestService, parseTier1File, type LiveCatalog } from "@voltquote/erp-connectors";
import type {
  CatalogImportPreview,
  CatalogImportSummary,
  CatalogIssue,
  CatalogMapping,
  CatalogRefreshComparison,
} from "./catalog-fields";
import { catalogFieldLabel } from "./catalog-fields";
import { explainIssue, resolveMapping, type ResolvedMapping } from "./catalog-mapping";
import { catalogSkuFromCanonical, refreshCatalogOverlay, type CatalogOverlay } from "./catalog-overlay";
import { commitCatalogEntries, type CatalogImportEntry } from "./catalog-store";
import { readCatalogTable, type CatalogTable } from "./catalog-table";
import { ApiError } from "./errors";
import { newId } from "./ids";
import { scanForMalware } from "./inbound/document-intake";
import { loadSandboxCatalog } from "./sandbox-data";
import { cloneStore, hydrateStore, idempotencyKey } from "./store";
import type { TenantContext } from "./tenant";
import { assertOwnerDashboardAccess } from "./roles";
import { assertUploadSize } from "./upload-cap";
import { MAX_STORED_AUDIT_EVENTS } from "./upload-limits";

export type { CatalogImportPreview, CatalogImportSummary } from "./catalog-fields";

export const CATALOG_TEMPLATE_FILENAME = "plantilla-catalogo-voltquote.csv";
export const CATALOG_TEMPLATE_CSV = [
  "Clave,CodigoFabricante,Descripcion,Marca,Unidad,PrecioLista,Moneda,Costo,Existencia,Sucursal,FechaPrecio",
  "VQ-DEMO-THW12,THW12-NEGRO,CAB CU THW-LS CAL 12 NG R/100M,CONDUMEX,RLL100,1850.00,MXN,1420.00,12,CEDIS_MTY,18/12/2026",
  "VQ-DEMO-QO120,QO120,PASTILLA QO 20A 1P,SQUARE D,PZA,186.50,MXN,121.00,40,CEDIS_MTY,18/12/2026",
].join("\n") + "\n";

const COMMIT_ROUTE = "POST /api/catalog/import/commit";
const ALLOWED_EXT = /\.(xlsx|csv|txt)$/i;
const MAX_SKU_CHARS = 200;
const MAX_LISTED_ISSUES = 200;
const SAMPLE_ROWS = 5;
const SAMPLE_PRESERVED_PRICES = 50;

export interface CatalogFile {
  name: string;
  bytes: Buffer;
}

interface LiveBefore {
  overlay: CatalogOverlay;
  live: LiveCatalog;
}

interface CheckedRows {
  skus: CanonicalSkuRecord[];
  prices: CanonicalPriceRecord[];
  stock: CanonicalStockRecord[];
  errors: CatalogIssue[];
  warnings: CatalogIssue[];
}

export function catalogTemplateBytes(): Buffer {
  return Buffer.from(CATALOG_TEMPLATE_CSV, "utf8");
}

export async function previewCatalogUpload(
  tenant: TenantContext,
  file: CatalogFile,
  requested: CatalogMapping | null = null,
): Promise<CatalogImportPreview> {
  const { filename, table } = await readUpload(file);
  const before = await liveCatalogFor(tenant);
  const resolved = resolveMapping(table, requested, before.overlay.column_mapping);
  const rows = resolved.profile ? await checkRows(file.bytes, filename, table, resolved, before.live) : emptyRows();

  const diff = { new_skus: 0, updated_skus: 0, unchanged_skus: 0 };
  for (const sku of rows.skus) {
    const previous = before.live.skus.get(sku.erp_sku_id);
    if (!previous) diff.new_skus += 1;
    else if (
      previous.raw_description === sku.raw_description &&
      previous.selling_uom === sku.selling_uom &&
      (previous.pack_size ?? null) === (sku.pack_size ?? null)
    ) {
      diff.unchanged_skus += 1;
    } else diff.updated_skus += 1;
  }
  const priceBySku = new Map(rows.prices.map((price) => [price.erp_sku_id, price]));
  return {
    filename,
    format_label: resolved.format_label,
    mapping_source: resolved.source,
    needs_mapping: resolved.profile === null,
    missing_fields: resolved.missing,
    mapping: resolved.mapping,
    detected_columns: table.headers,
    sample_rows: table.rows.slice(0, SAMPLE_ROWS).map((row) => row.cells),
    interpreted_rows: rows.skus.slice(0, SAMPLE_ROWS).map((sku) => ({
      erp_sku_id: sku.erp_sku_id,
      raw_description: sku.raw_description,
      brand_raw: sku.brand_raw,
      list_price: priceBySku.get(sku.erp_sku_id)?.list_price ?? null,
      currency: priceBySku.get(sku.erp_sku_id)?.currency ?? null,
      selling_uom: sku.selling_uom,
      pack_size: sku.pack_size ?? null,
    })),
    total_rows: table.rows.length,
    valid_rows: rows.skus.length,
    error_rows: rows.errors.length,
    warning_rows: rows.warnings.length,
    errors: rows.errors.slice(0, MAX_LISTED_ISSUES),
    warnings: rows.warnings.slice(0, MAX_LISTED_ISSUES),
    notices: resolved.profile ? noticesFor(resolved.mapping) : [],
    diff_summary: diff,
    refresh: resolved.profile
      ? compareCatalogRefresh(before, rows)
      : emptyRefresh(),
  };
}

export function emptyRefresh(): CatalogRefreshComparison {
  return {
    new_skus: [],
    changed_skus: [],
    missing_skus: [],
    largest_price_changes: [],
    needs_confirmation: false,
    confirmation_reasons: [],
  };
}

const LISTED_REFRESH_SKUS = 50;

export function compareCatalogRefresh(before: LiveBefore, rows: CheckedRows): CatalogRefreshComparison {
  const incoming = new Set(rows.skus.map((sku) => sku.erp_sku_id));
  const new_skus: string[] = [];
  const changed_skus: string[] = [];
  const priceChanges: CatalogRefreshComparison["largest_price_changes"] = [];

  for (const sku of rows.skus) {
    const previousSku = before.live.skus.get(sku.erp_sku_id);
    const nextPrice = rows.prices.find((price) => price.erp_sku_id === sku.erp_sku_id);
    const previousPrice = nextPrice
      ? before.live.prices.get(priceKey(nextPrice))
      : [...before.live.prices.values()].find((price) => price.erp_sku_id === sku.erp_sku_id);
    if (!previousSku) {
      new_skus.push(sku.erp_sku_id);
      continue;
    }
    const textChanged =
      previousSku.raw_description !== sku.raw_description ||
      previousSku.selling_uom !== sku.selling_uom ||
      (previousSku.pack_size ?? null) !== (sku.pack_size ?? null);
    const priceChanged =
      previousPrice && nextPrice
        ? !D(previousPrice.list_price).eq(nextPrice.list_price) || previousPrice.currency !== nextPrice.currency
        : Boolean(nextPrice);
    const previousStock = before.live.stock.get(`${sku.erp_sku_id}::${rows.stock.find((row) => row.erp_sku_id === sku.erp_sku_id)?.branch_code ?? ""}`);
    const nextStock = rows.stock.find((row) => row.erp_sku_id === sku.erp_sku_id);
    const stockChanged = Boolean(
      nextStock && (!previousStock || previousStock.qty_on_hand !== nextStock.qty_on_hand),
    );
    if (textChanged || priceChanged || stockChanged) changed_skus.push(sku.erp_sku_id);
    if (previousPrice && nextPrice && previousPrice.currency === nextPrice.currency) {
      priceChanges.push({
        erp_sku_id: sku.erp_sku_id,
        previous_price: previousPrice.list_price,
        next_price: nextPrice.list_price,
        change_pct: priceChangePercent(previousPrice.list_price, nextPrice.list_price),
      });
    }
  }

  const previousImported = [...before.overlay.skus.keys()];
  const missing_skus = previousImported.filter((id) => !incoming.has(id));
  priceChanges.sort((a, b) => D(b.change_pct).abs().cmp(D(a.change_pct).abs()));
  const largest_price_changes = priceChanges
    .filter((row) => !D(row.change_pct).eq(0))
    .slice(0, LARGEST_PRICE_CHANGES);

  const confirmation_reasons: string[] = [];
  if (largest_price_changes.some((row) => isLargePriceJump(row.previous_price, row.next_price))) {
    confirmation_reasons.push("Hay precios que cambian 25% o más.");
  }
  if (isManyMissing(missing_skus.length, previousImported.length)) {
    confirmation_reasons.push("Faltan muchos productos que ya estaban en tu catálogo.");
  }

  return {
    new_skus: new_skus.slice(0, LISTED_REFRESH_SKUS),
    changed_skus: changed_skus.slice(0, LISTED_REFRESH_SKUS),
    missing_skus: missing_skus.slice(0, LISTED_REFRESH_SKUS),
    largest_price_changes,
    needs_confirmation: confirmation_reasons.length > 0,
    confirmation_reasons,
  };
}

export async function commitCatalogUpload(
  tenant: TenantContext,
  file: CatalogFile,
  idempotency: string,
  requested: CatalogMapping | null = null,
  confirmUnusual = false,
): Promise<CatalogImportSummary> {
  const distributorId = tenant.distributor_id;
  const store = await hydrateStore(distributorId);
  const replayKey = idempotencyKey(distributorId, COMMIT_ROUTE, idempotency);
  const cached = store.idempotency.get(replayKey);
  if (cached && Date.now() - cached.created_at <= 24 * 3_600_000) {
    return cached.body as CatalogImportSummary;
  }
  // Cloned before the slow parse: any write in between makes the commit fail with 409.
  const next = cloneStore(store);

  const { filename, table } = await readUpload(file);
  const { overlay, live: liveBefore } = await liveCatalogFor(tenant);
  const resolved = resolveMapping(table, requested, overlay.column_mapping);
  if (!resolved.profile) {
    throw new ApiError(
      422,
      "CATALOG_MAPPING_REQUIRED",
      resolved.missing.length > 0
        ? `Elige qué columna de tu archivo corresponde a: ${resolved.missing.map(catalogFieldLabel).join(", ")}.`
        : "Confirma qué columna de tu archivo corresponde a cada dato.",
      { missing_fields: resolved.missing },
    );
  }
  const rows = await checkRows(file.bytes, filename, table, resolved, liveBefore);
  if (rows.skus.length === 0) {
    throw new ApiError(422, "CATALOG_EMPTY", "No hay productos válidos para importar. Revisa las filas con error.", {
      errors: rows.errors.slice(0, 50),
    });
  }
  const refresh = compareCatalogRefresh({ overlay, live: liveBefore }, rows);
  if (refresh.needs_confirmation && !confirmUnusual) {
    throw new ApiError(
      409,
      "CATALOG_CONFIRMATION_REQUIRED",
      "Esta carga tiene cambios grandes. Revísalos y confírmalos antes de aplicarlos.",
      { refresh },
    );
  }
  if (refresh.needs_confirmation && confirmUnusual) {
    assertOwnerDashboardAccess(tenant);
  }

  const { run, live } = ingest(distributorId, liveBefore, rows, {
    erp_type: String(resolved.profile.erp_type),
    filename,
    preset: resolved.preset,
  });
  const imported = new Set(rows.skus.map((sku) => sku.erp_sku_id));
  const prices = new Map(
    [...live.prices.values()].filter((row) => imported.has(row.erp_sku_id)).map((row) => [priceKey(row), row]),
  );
  assertPriceDatesKept(rows.prices, liveBefore, prices);

  const entries = new Map<string, CatalogImportEntry>();
  for (const id of imported) {
    entries.set(id, {
      erp_sku_id: id,
      sku: catalogSkuFromCanonical(live.skus.get(id)!, liveBefore.skus.get(id), distributorId),
      price: null,
      stock: [],
    });
  }
  // synced_at stays out of the saved price: only price_updated_at drives the copper TTL.
  for (const price of rows.prices) {
    entries.get(price.erp_sku_id)!.price = CanonicalPriceRecordSchema.parse(prices.get(priceKey(price)));
  }
  for (const row of live.stock.values()) {
    entries.get(row.erp_sku_id)?.stock.push(CanonicalStockRecordSchema.parse(row));
  }

  const created = [...imported].filter((id) => !liveBefore.skus.has(id)).length;
  const updated = imported.size - created;
  const summary: CatalogImportSummary = {
    skus_created: created,
    skus_updated: updated,
    skus_unchanged: Math.max(0, run.unchanged),
    errors_omitted: rows.errors.length,
    prices_preserved: [...prices.values()].slice(0, SAMPLE_PRESERVED_PRICES).map((price) => ({
      erp_sku_id: price.erp_sku_id,
      price_updated_at: price.price_updated_at,
      synced_at: price.synced_at,
    })),
    message: `Catálogo importado. Productos nuevos: ${created}. Actualizados: ${updated}. Filas no importadas: ${rows.errors.length}.`,
  };

  next.audit.push({
    id: newId(),
    distributor_id: distributorId,
    user_id: tenant.user.id,
    actor_id: tenant.actor_id,
    entity_type: "ErpSyncRun",
    entity_id: run.id,
    action: "SYNC_CATALOG",
    payload: {
      filename,
      preset: resolved.preset,
      mapping_source: resolved.source,
      skus_created: created,
      skus_updated: updated,
      errors_omitted: rows.errors.length,
      read_only: true,
      actor_id: tenant.actor_id,
      actor_name: tenant.user.full_name,
      viewer_email: tenant.user.email,
      viewer_mode: tenant.viewer_mode,
    },
    created_at: new Date().toISOString(),
  });
  if (next.audit.length > MAX_STORED_AUDIT_EVENTS) {
    next.audit.splice(0, next.audit.length - MAX_STORED_AUDIT_EVENTS);
  }
  next.idempotency.set(replayKey, {
    key: idempotency,
    distributor_id: distributorId,
    route: COMMIT_ROUTE,
    status: 200,
    body: summary,
    created_at: Date.now(),
  });
  await commitCatalogEntries(distributorId, next, {
    expectedRevision: overlay.revision,
    entries: [...entries.values()],
    column_mapping:
      resolved.source === "MANUAL" ? { headers: table.headers, mapping: resolved.mapping } : undefined,
  });
  return summary;
}

export async function livePriceSnapshot(
  tenant: TenantContext,
  erpSkuId: string,
): Promise<CanonicalPriceRecord | null> {
  return (await refreshCatalogOverlay(tenant.distributor_id)).prices.get(erpSkuId) ?? null;
}

async function readUpload(file: CatalogFile): Promise<{ filename: string; table: CatalogTable }> {
  const filename = safeCatalogName(file.name);
  if (/\.xls$/i.test(filename)) {
    throw new ApiError(400, "VALIDATION_ERROR", "Convierte el archivo .xls a .xlsx");
  }
  if (!ALLOWED_EXT.test(filename)) {
    throw new ApiError(400, "VALIDATION_ERROR", "Usa un archivo .xlsx, .csv o Microsip .txt");
  }
  assertUploadSize(file.bytes.byteLength);
  if (file.bytes.byteLength === 0) {
    throw new ApiError(400, "VALIDATION_ERROR", "El archivo está vacío");
  }
  try {
    await scanForMalware(file.bytes);
  } catch (error) {
    if (error instanceof ApiError && error.code === "FILE_REJECTED") {
      throw new ApiError(422, "FILE_REJECTED", "El antivirus rechazó el archivo. No se importó nada.");
    }
    throw error;
  }
  return { filename, table: await readCatalogTable(file.bytes, filename) };
}

function emptyRows(): CheckedRows {
  return { skus: [], prices: [], stock: [], errors: [], warnings: [] };
}

/** Preview and commit share this, so the preview shows exactly what is saved. */
async function checkRows(
  bytes: Buffer,
  filename: string,
  table: CatalogTable,
  resolved: ResolvedMapping,
  live: LiveCatalog,
): Promise<CheckedRows> {
  const parsed = await parseTier1File({ bytes, filename, profile: resolved.profile! });
  const { columns } = resolved.mapping;
  const cell = (cells: Record<string, string>, column: string | undefined) =>
    column ? (cells[column] ?? "").trim() : "";
  const skuAt = (idx: number) => cell(table.rows[idx]?.cells ?? {}, columns.erp_sku_id) || null;

  const errors: CatalogIssue[] = [];
  const rejected = new Set<string>();
  const failedRows = new Set<number>();
  const reject = (row_number: number | null, erp_sku_id: string | null, error_code: string, message: string) => {
    errors.push({ row_number, erp_sku_id, error_code, message });
    if (erp_sku_id) rejected.add(erp_sku_id);
  };
  for (const issue of parsed.errors) {
    const idx = issue.row_number - 1;
    const sku = skuAt(idx);
    failedRows.add(idx);
    reject(table.rows[idx]?.line ?? null, sku, issue.error_code, explainIssue(issue.error_code, issue.message, sku));
  }
  const warnings: CatalogIssue[] = parsed.warnings.map((issue) => {
    const sku = skuAt(issue.row_number - 1);
    return {
      row_number: table.rows[issue.row_number - 1]?.line ?? null,
      erp_sku_id: sku,
      error_code: issue.error_code,
      message: explainIssue(issue.error_code, issue.message, sku),
    };
  });

  const priceBySku = new Map(parsed.prices.map((price) => [price.erp_sku_id, price]));
  const seenPrices = new Map<string, string>();
  const costInFile = new Set<string>();
  // With no SKUs at all the parser refused the whole file; its errors already say why.
  const checkable = parsed.skus.length > 0 ? table.rows : [];
  checkable.forEach(({ line, cells }, idx) => {
    const sku = skuAt(idx);
    if (!sku || failedRows.has(idx)) return;
    if (cell(cells, columns.unit_cost)) costInFile.add(sku);
    const price = priceBySku.get(sku);
    if (!price) {
      reject(line, sku, "PRICE_MISSING", "Falta el dato: Precio de lista.");
      return;
    }
    for (const key of ["list_price", "unit_cost", "qty_on_hand"] as const) {
      const raw = cell(cells, columns[key]);
      if (!hasAmbiguousComma(raw)) continue;
      reject(
        line,
        sku,
        "DECIMAL_COMMA",
        `${catalogFieldLabel(key)}: no sabemos si "${raw}" usa coma decimal. Escribe los decimales con punto, por ejemplo 1,250.50.`,
      );
      return;
    }
    const rawPrice = cell(cells, columns.list_price);
    const written = currencyWrittenIn(rawPrice);
    if (written && written !== price.currency) {
      reject(line, sku, "CURRENCY_CONFLICT", `El precio "${rawPrice}" dice ${written}, pero la moneda es ${price.currency}.`);
      return;
    }
    if (rawPrice && D(price.list_price).lte(0)) {
      reject(line, sku, "PRICE_NOT_POSITIVE", "El precio debe ser mayor que cero.");
      return;
    }
    const earlier = seenPrices.get(sku);
    if (rawPrice && earlier && earlier !== rawPrice) {
      warnings.push({
        row_number: line,
        erp_sku_id: sku,
        error_code: "PRICE_REPEATED",
        message: `El SKU ${sku} trae precios distintos (${earlier} y ${rawPrice}). Se guarda el último.`,
      });
    }
    if (rawPrice) seenPrices.set(sku, rawPrice);
    const packIssue = packSizeIssue(cell(cells, columns.pack_size));
    if (packIssue) {
      reject(line, sku, packIssue.code, packIssue.message);
      return;
    }
  });

  const packSizes = packSizeBySku(table, columns);
  const skus: CanonicalSkuRecord[] = [];
  for (const sku of parsed.skus) {
    if (rejected.has(sku.erp_sku_id)) continue;
    // A cell with mixed formatting reaches the parser as an object, not as its text.
    const readable =
      CanonicalSkuRecordSchema.safeParse(sku).success &&
      sku.erp_sku_id.length <= MAX_SKU_CHARS &&
      !`${sku.erp_sku_id}${sku.raw_description}${sku.brand_raw}`.includes("[object Object]") &&
      CanonicalPriceRecordSchema.safeParse(priceBySku.get(sku.erp_sku_id)).success;
    if (readable) {
      const withPack = applyPackSize(sku, packSizes, live.skus.get(sku.erp_sku_id));
      skus.push(keepKnownText(withPack, live.skus.get(sku.erp_sku_id), Boolean(columns.manufacturer_part_number)));
    }
    else reject(null, sku.erp_sku_id.slice(0, MAX_SKU_CHARS), "ROW_INVALID", explainIssue("ROW_INVALID", "", null));
  }
  const kept = new Set(skus.map((sku) => sku.erp_sku_id));
  return {
    skus,
    prices: parsed.prices
      .filter((price) => kept.has(price.erp_sku_id))
      .map((price) => keepKnownMargin(price, live.prices.get(priceKey(price)), costInFile.has(price.erp_sku_id))),
    stock: parsed.stock.filter((row) => kept.has(row.erp_sku_id)),
    errors,
    warnings: warnings.filter((issue) => !issue.erp_sku_id || !rejected.has(issue.erp_sku_id)),
  };
}

/** The parser drops commas, so "12,50" would silently become 1250. */
function hasAmbiguousComma(raw: string): boolean {
  const digits = raw.replace(/[^\d.,]/g, "");
  return digits.includes(",") && !/^\d{1,3}(,\d{3})+(\.\d*)?$/.test(digits);
}

function currencyWrittenIn(raw: string): "MXN" | "USD" | null {
  if (/USD|DLLS|DLS|US\$/i.test(raw)) return "USD";
  return /MXN|M\.?N\.?/i.test(raw) ? "MXN" : null;
}

/** The parser fills absent columns with placeholders. They must not erase saved data. */
function keepKnownText(
  sku: CanonicalSkuRecord,
  previous: CanonicalSkuRecord | undefined,
  hasPartNumber: boolean,
): CanonicalSkuRecord {
  if (!previous) return sku;
  return {
    ...sku,
    brand_raw: sku.brand_raw === "SIN MARCA" ? previous.brand_raw : sku.brand_raw,
    category_raw: sku.category_raw === "SIN CATEGORIA" ? previous.category_raw : sku.category_raw,
    sat_clave_prod_serv:
      sku.sat_clave_prod_serv === "00000000" ? previous.sat_clave_prod_serv : sku.sat_clave_prod_serv,
    manufacturer_part_number: hasPartNumber ? sku.manufacturer_part_number : previous.manufacturer_part_number,
    pack_size: sku.pack_size ?? previous.pack_size ?? null,
    pack_conversion_factor:
      isBoxUom(sku.selling_uom) && D(sku.pack_conversion_factor).lte(1) && previous.pack_conversion_factor > 1
        ? previous.pack_conversion_factor
        : sku.pack_conversion_factor,
  };
}

function parsePackSize(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const size = D(trimmed);
  if (!size.isInteger() || size.lte(0)) return null;
  return size.toNumber();
}

function packSizeIssue(raw: string): { code: string; message: string } | null {
  if (!raw) return null;
  if (hasAmbiguousComma(raw)) {
    return {
      code: "DECIMAL_COMMA",
      message: `Piezas por caja: no sabemos si "${raw}" usa coma decimal. Escribe un entero, por ejemplo 100.`,
    };
  }
  if (parsePackSize(raw) == null) {
    return {
      code: "INVALID_PACK_SIZE",
      message: `Piezas por caja: "${raw}" no es válido. Usa un entero mayor que cero, por ejemplo 100.`,
    };
  }
  return null;
}

/** Last row wins, matching the price-repeat rule. Built once per import. */
function packSizeBySku(table: CatalogTable, columns: CatalogMapping["columns"]): Map<string, string> {
  const sizes = new Map<string, string>();
  if (!columns.pack_size || !columns.erp_sku_id) return sizes;
  for (const row of table.rows) {
    const sku = (row.cells[columns.erp_sku_id] ?? "").trim();
    if (!sku) continue;
    sizes.set(sku, (row.cells[columns.pack_size] ?? "").trim());
  }
  return sizes;
}

function applyPackSize(
  sku: CanonicalSkuRecord,
  packSizes: Map<string, string>,
  previous: CanonicalSkuRecord | undefined,
): CanonicalSkuRecord {
  const raw = packSizes.get(sku.erp_sku_id) ?? "";
  const size = raw ? parsePackSize(raw) : null;
  if (size != null) {
    return {
      ...sku,
      pack_size: size,
      pack_conversion_factor: isBoxUom(sku.selling_uom) ? size : sku.pack_conversion_factor,
    };
  }
  if (isBoxUom(sku.selling_uom)) {
    // Parser defaults used to write 10. Without a catalog size the box stays unknown.
    const kept = previous?.pack_size ?? null;
    return {
      ...sku,
      pack_size: kept,
      pack_conversion_factor: kept ?? 1,
    };
  }
  return { ...sku, pack_size: previous?.pack_size ?? sku.pack_size ?? null };
}

/** A file without cost must not reset cost and margin floor to zero. */
function keepKnownMargin(
  price: CanonicalPriceRecord,
  previous: CanonicalPriceRecord | undefined,
  hasCost: boolean,
): CanonicalPriceRecord {
  if (!previous) return price;
  return {
    ...price,
    unit_cost: hasCost || previous.currency !== price.currency ? price.unit_cost : previous.unit_cost,
    min_margin_pct: price.min_margin_pct || previous.min_margin_pct,
  };
}

function noticesFor(mapping: CatalogMapping): string[] {
  const notices: string[] = [];
  if (!mapping.columns.unit_cost) {
    notices.push(
      "No elegiste columna de costo. En los productos sin costo no podemos avisarte si vendes por debajo de tu margen.",
    );
  }
  if (!mapping.columns.price_updated_at) {
    notices.push(
      "No elegiste columna de fecha del precio. Usaremos la fecha de hoy en los precios nuevos o que cambiaron.",
    );
  }
  return notices;
}

function priceKey(price: { erp_sku_id: string; price_list_code: string }): string {
  return `${price.erp_sku_id}::${price.price_list_code}`;
}

/** Runs the canonical ingest on a private service, so a rejected commit leaves nothing behind. */
function ingest(
  distributorId: string,
  liveBefore: LiveCatalog,
  rows: CheckedRows,
  source: { erp_type: string; filename: string; preset: string },
) {
  const service = new IngestService();
  const token = `web-catalog-${distributorId}`;
  service.registerToken({ token, distributor_id: distributorId, scopes: ["ingest"] });
  const principal = service.authenticate(`Bearer ${token}`);
  service.hydrateLiveCatalog(principal, liveBefore);
  const run = service.openRun(principal, {
    tier: 1,
    erp_type: source.erp_type,
    sync_mode: "DELTA",
    entity_types: ["SKU", "PRICE", "STOCK"],
    source_metadata: { filename: source.filename, preset: source.preset, read_only: true },
  });
  for (const [entity_type, records] of [
    ["SKU", rows.skus],
    ["PRICE", rows.prices],
    ["STOCK", rows.stock],
  ] as const) {
    if (records.length === 0) continue;
    const receipt = service.stageChunk(principal, {
      sync_run_id: run.id,
      chunk_seq: 1,
      entity_type,
      idempotency_key: `${run.id}:${entity_type}:1`,
      records,
    });
    if (receipt.rejected > 0) {
      throw new ApiError(422, "CATALOG_INVALID", "Algunas filas tienen datos que no pudimos leer. No se importó nada.");
    }
  }
  return { run: service.commit(principal, run.id).run, live: service.liveCatalog(principal) };
}

function assertPriceDatesKept(
  incoming: CanonicalPriceRecord[],
  liveBefore: LiveCatalog,
  saved: Map<string, CanonicalPriceRecord>,
): void {
  for (const price of incoming) {
    const previous = liveBefore.prices.get(priceKey(price));
    const sameValue =
      previous &&
      D(previous.list_price).eq(price.list_price) &&
      D(previous.unit_cost).eq(price.unit_cost) &&
      previous.currency === price.currency;
    const expected = sameValue ? previous.price_updated_at : price.price_updated_at;
    if (saved.get(priceKey(price))?.price_updated_at !== expected) {
      throw new ApiError(500, "PRICE_TTL_CORRUPT", "No pudimos conservar la fecha de los precios. No se importó nada.");
    }
  }
}

async function liveCatalogFor(tenant: TenantContext): Promise<LiveBefore> {
  // Read first: if another import lands in between, the commit sees an old revision and fails.
  const overlay = await refreshCatalogOverlay(tenant.distributor_id);
  const live: LiveCatalog = {
    skus: new Map(),
    prices: new Map(),
    stock: new Map(),
    customers: new Map(),
    stock_by_branch: new Map(),
  };
  const add = (
    skus: Iterable<CanonicalSkuRecord>,
    prices: Iterable<CanonicalPriceRecord>,
    stock: Iterable<CanonicalStockRecord[]>,
  ) => {
    for (const sku of skus) live.skus.set(sku.erp_sku_id, sku);
    for (const price of prices) {
      live.prices.set(priceKey(price), {
        ...price,
        last_price_value_changed_at: price.price_updated_at,
        synced_at: price.price_updated_at,
      });
    }
    for (const rows of stock) for (const row of rows) live.stock.set(`${row.erp_sku_id}::${row.branch_code}`, row);
  };
  if (tenant.distributor_id === SANDBOX_DISTRIBUTOR_ID) {
    const catalog = await loadSandboxCatalog();
    add(catalog.skus, catalog.prices, catalog.stockBySku.values());
  }
  add(overlay.skus.values(), overlay.prices.values(), overlay.stock.values());
  return { overlay, live };
}

function safeCatalogName(name: string): string {
  const base = name.replace(/\\/g, "/").split("/").pop() ?? "";
  const cleaned = base.replace(/[^\w.\- ()[\]]+/g, "_");
  if (!cleaned) throw new ApiError(400, "VALIDATION_ERROR", "Nombre de archivo inválido");
  if (cleaned.length <= 120) return cleaned;
  const ext = cleaned.match(/\.[A-Za-z0-9]+$/)?.[0] ?? "";
  const stem = cleaned.slice(0, Math.max(1, 120 - ext.length));
  return `${stem}${ext}`.slice(0, 120);
}
