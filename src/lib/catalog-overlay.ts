import type {
  CanonicalPriceRecord,
  CanonicalSkuRecord,
  CanonicalStockRecord,
  StructuredSpecs,
} from "@voltquote/schema";
import { CanonicalSkuRecordSchema, SANDBOX_DISTRIBUTOR_ID } from "@voltquote/schema";
import { enrichCatalog, enrichSku, HybridSkuMatcher } from "@voltquote/ai-matching";
import type { CatalogSku } from "@voltquote/sandbox";
import type { SavedCatalogMapping } from "./catalog-mapping";
import { readCatalogChanges, removeCatalogFiles } from "./catalog-store";
import type { SandboxCatalog } from "./sandbox-data";
import { createRunSharer } from "./share-run";
import { hasAmbientClient } from "./store";

/** Immutable view of a tenant's saved imports. A new object means new data. */
export interface CatalogOverlay {
  readonly distributor_id: string;
  readonly revision: number;
  readonly token: string;
  readonly column_mapping: SavedCatalogMapping | null;
  readonly skus: ReadonlyMap<string, CatalogSku>;
  readonly prices: ReadonlyMap<string, CanonicalPriceRecord>;
  readonly stock: ReadonlyMap<string, CanonicalStockRecord[]>;
}

const overlays = new Map<string, CatalogOverlay>();
const shareRefresh = createRunSharer<CatalogOverlay>();

/**
 * Checks the store on every call so an import made by another instance is
 * visible at once. A failed read throws: the cached copy may hold old prices.
 */
export async function refreshCatalogOverlay(distributorId: string): Promise<CatalogOverlay> {
  // Inside a transaction, waiting for another caller's read could wait for a
  // connection while holding one. Read on the open client instead.
  if (hasAmbientClient(distributorId)) return readOverlay(distributorId);
  return shareRefresh(distributorId, () => readOverlay(distributorId));
}

async function readOverlay(distributorId: string): Promise<CatalogOverlay> {
  const known = overlays.get(distributorId);
  const changes = await readCatalogChanges(distributorId, known ?? null);
  if (known && known.token === changes.token) return known;

  const base = changes.full ? undefined : known;
  const skus = new Map(base?.skus);
  const prices = new Map(base?.prices);
  const stock = new Map(base?.stock);
  for (const entry of changes.entries) {
    skus.set(entry.erp_sku_id, entry.sku);
    if (entry.price) prices.set(entry.erp_sku_id, entry.price);
    if (entry.stock.length > 0) stock.set(entry.erp_sku_id, entry.stock);
  }
  const next: CatalogOverlay = {
    distributor_id: distributorId,
    revision: changes.revision,
    token: changes.token,
    column_mapping: changes.column_mapping,
    skus,
    prices,
    stock,
  };
  // A slower concurrent read must not replace a newer copy.
  if (overlays.get(distributorId) === known) overlays.set(distributorId, next);
  return next;
}

/** Forgets the in-memory copy, as a process restart does. */
export function dropCatalogOverlayCache(): void {
  overlays.clear();
}

/** Test helper: clears memory and the file store. */
export function resetCatalogOverlay(): void {
  overlays.clear();
  removeCatalogFiles();
}

/** `previous` is the saved SKU that `sku` was merged onto. */
export function catalogSkuFromCanonical(
  sku: CanonicalSkuRecord & { structured_specs?: StructuredSpecs },
  previous: CanonicalSkuRecord | undefined,
  distributorId: string,
): CatalogSku {
  const canonical = CanonicalSkuRecordSchema.parse(sku);
  // Specs read from an old description (series, mount) must not outlive it.
  const sameProduct =
    previous?.raw_description === canonical.raw_description &&
    previous.manufacturer_part_number === canonical.manufacturer_part_number;
  const source = sameProduct ? { ...canonical, structured_specs: sku.structured_specs } : canonical;
  const enriched = enrichSku(source, distributorId);
  return {
    ...canonical,
    category: enriched.category,
    canonical_brand: enriched.canonical_brand,
    structured_specs: enriched.structured_specs,
  };
}

export function applyCatalogOverlay(
  base: SandboxCatalog,
  overlay: CatalogOverlay,
  distributorId = SANDBOX_DISTRIBUTOR_ID,
): SandboxCatalog {
  if (overlay.skus.size === 0) return base;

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
