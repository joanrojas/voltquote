import { D } from "@voltquote/pricing";
import type { CanonicalPriceRecord, CanonicalSkuRecord, CanonicalStockRecord } from "@voltquote/schema";
import { SANDBOX_DISTRIBUTOR_ID } from "@voltquote/schema";
import { enrichCatalog, enrichSku, HybridSkuMatcher } from "@voltquote/ai-matching";
import type { CatalogSku } from "@voltquote/sandbox";
import type { SandboxCatalog } from "./sandbox-data";

export interface CatalogOverlay {
  distributor_id: string;
  skus: Map<string, CatalogSku>;
  prices: Map<string, CanonicalPriceRecord>;
  stock: Map<string, CanonicalStockRecord[]>;
}

const overlays = new Map<string, CatalogOverlay>();

export function getCatalogOverlay(distributorId: string): CatalogOverlay {
  let overlay = overlays.get(distributorId);
  if (!overlay) {
    overlay = {
      distributor_id: distributorId,
      skus: new Map(),
      prices: new Map(),
      stock: new Map(),
    };
    overlays.set(distributorId, overlay);
  }
  return overlay;
}

export function resetCatalogOverlay(): void {
  overlays.clear();
}

function keepText(next: string | null | undefined, prev: string | null | undefined): string {
  const incoming = (next ?? "").trim();
  if (incoming) return incoming;
  return (prev ?? "").trim();
}

function mergeSkuFields(prev: CatalogSku | undefined, sku: CanonicalSkuRecord): CanonicalSkuRecord {
  if (!prev) return sku;
  return {
    ...prev,
    ...sku,
    erp_code: keepText(sku.erp_code, prev.erp_code),
    manufacturer_part_number: keepText(sku.manufacturer_part_number, prev.manufacturer_part_number),
    raw_description: keepText(sku.raw_description, prev.raw_description),
    brand_raw: keepText(sku.brand_raw, prev.brand_raw),
    category_raw: keepText(sku.category_raw, prev.category_raw),
    selling_uom: keepText(sku.selling_uom, prev.selling_uom),
    base_uom: keepText(sku.base_uom, prev.base_uom),
    sat_clave_prod_serv: keepText(sku.sat_clave_prod_serv, prev.sat_clave_prod_serv),
    sat_clave_unidad: sku.sat_clave_unidad ?? prev.sat_clave_unidad ?? null,
  };
}

export function catalogSkuFromCanonical(sku: CanonicalSkuRecord, distributorId: string): CatalogSku {
  const enriched = enrichSku(sku, distributorId);
  return {
    ...sku,
    category: enriched.category,
    canonical_brand: enriched.canonical_brand,
    structured_specs: enriched.structured_specs,
  };
}

export function applyCatalogOverlay(base: SandboxCatalog, distributorId = SANDBOX_DISTRIBUTOR_ID): SandboxCatalog {
  const overlay = overlays.get(distributorId);
  if (!overlay || overlay.skus.size === 0) return base;

  const skuById = new Map(base.skuById);
  const priceBySku = new Map(base.priceBySku);
  const stockBySku = new Map(base.stockBySku);

  for (const sku of overlay.skus.values()) skuById.set(sku.erp_sku_id, sku);
  for (const price of overlay.prices.values()) priceBySku.set(price.erp_sku_id, price);
  for (const [skuId, rows] of overlay.stock) stockBySku.set(skuId, rows);

  const skus = [...skuById.values()];
  const prices = [...priceBySku.values()];
  const stock = [...stockBySku.values()].flat();
  const enriched = enrichCatalog(skus, distributorId);
  return {
    ...base,
    skus,
    prices,
    stock,
    enriched,
    matcher: new HybridSkuMatcher(enriched, base.equivalents, stock),
    skuById,
    enrichedById: new Map(enriched.map((row) => [row.erp_sku_id, row])),
    priceBySku,
    stockBySku,
  };
}

export function upsertOverlayRecords(args: {
  distributorId: string;
  skus: CanonicalSkuRecord[];
  prices: Array<CanonicalPriceRecord & { synced_at?: string }>;
  stock: CanonicalStockRecord[];
}): void {
  const overlay = getCatalogOverlay(args.distributorId);
  for (const sku of args.skus) {
    const prev = overlay.skus.get(sku.erp_sku_id);
    overlay.skus.set(sku.erp_sku_id, catalogSkuFromCanonical(mergeSkuFields(prev, sku), args.distributorId));
  }
  for (const price of args.prices) {
    const prev = overlay.prices.get(price.erp_sku_id);
    const priceUnchanged =
      prev &&
      D(prev.list_price).eq(price.list_price) &&
      D(prev.unit_cost).eq(price.unit_cost) &&
      prev.currency === price.currency;
    overlay.prices.set(price.erp_sku_id, {
      erp_sku_id: price.erp_sku_id,
      price_list_code: price.price_list_code || prev?.price_list_code || "LISTA_BASE",
      currency: price.currency || prev?.currency || "MXN",
      list_price: price.list_price,
      unit_cost: price.unit_cost,
      min_margin_pct: price.min_margin_pct ?? prev?.min_margin_pct ?? 0,
      price_updated_at: priceUnchanged && prev ? prev.price_updated_at : price.price_updated_at,
    });
  }
  const grouped = new Map<string, CanonicalStockRecord[]>();
  for (const row of args.stock) {
    const list = grouped.get(row.erp_sku_id) ?? [];
    list.push(row);
    grouped.set(row.erp_sku_id, list);
  }
  for (const [skuId, rows] of grouped) overlay.stock.set(skuId, rows);
}
