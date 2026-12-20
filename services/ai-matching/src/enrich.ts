import type {
  CanonicalSkuRecord,
  EnrichedSkuRecord,
  SkuCategory,
  StructuredSpecs,
} from "@voltquote/schema";
import { SANDBOX_DISTRIBUTOR_ID } from "@voltquote/schema";
import { parseMexicanElectricalQuery } from "./slang.js";
import { normalizeMpn, normalizeText } from "./normalize.js";

const BRAND_CANON: Record<string, string> = {
  SQD: "Schneider Electric / Square D",
  SCHNEIDER: "Schneider Electric / Square D",
  SIEMENS: "Siemens",
  ABB: "ABB",
  EATON: "Eaton",
  BUSSMANN: "Eaton / Bussmann",
  CONDUMEX: "Condumex",
  CDMX: "Condumex",
  VIAKON: "Viakon",
  IUSA: "IUSA",
  LEVITON: "Leviton",
  LEGRAND: "Legrand",
  GENERICO: "Genérico",
};

/**
 * One-hop enrichment: parse THIS distributor's ERP SKU into structured columns.
 * Does not consult or write a global master SKU table.
 */
export function enrichSku(
  sku: CanonicalSkuRecord,
  distributorId = SANDBOX_DISTRIBUTOR_ID,
): EnrichedSkuRecord {
  const parsed = parseMexicanElectricalQuery(`${sku.raw_description} ${sku.brand_raw} ${sku.manufacturer_part_number}`);
  const brandKey = normalizeText(sku.brand_raw).split(" ")[0] ?? sku.brand_raw;
  const canonical_brand = BRAND_CANON[brandKey] ?? sku.brand_raw;
  const category = parsed.category ?? categoryFromRaw(sku.category_raw);
  const structured_specs: StructuredSpecs = { ...parsed.specs };

  if (sku.selling_uom === "RLL100") structured_specs.pack_meters = sku.pack_conversion_factor;
  if (sku.base_uom === "M") structured_specs.pack_meters = sku.pack_conversion_factor;

  let confidence = 0.55;
  if (parsed.category) confidence += 0.15;
  if (canonical_brand) confidence += 0.1;
  if (Object.keys(structured_specs).length >= 2) confidence += 0.15;

  return {
    ...sku,
    manufacturer_part_number: sku.manufacturer_part_number || normalizeMpn(sku.erp_code),
    distributor_id: distributorId,
    canonical_brand,
    category,
    structured_specs,
    normalized_uom: sku.selling_uom,
    enrichment_confidence: Math.min(confidence, 0.99),
  };
}

export function enrichCatalog(
  skus: CanonicalSkuRecord[],
  distributorId = SANDBOX_DISTRIBUTOR_ID,
): EnrichedSkuRecord[] {
  return skus.map((s) => enrichSku(s, distributorId));
}

function categoryFromRaw(raw: string): SkuCategory {
  const t = normalizeText(raw);
  if (t.includes("CABLE")) return "cable";
  if (t.includes("INTERRUPTOR")) return "breaker";
  if (t.includes("CENTRO")) return "load_center";
  if (t.includes("CONTACT")) return "contactor";
  if (t.includes("FUSIBLE")) return "fuse";
  if (t.includes("GABINETE")) return "enclosure";
  if (t.includes("ILUMIN")) return "lighting";
  if (t.includes("TUBER") || t.includes("CANAL")) return "conduit";
  if (t.includes("INSTAL")) return "wiring_device";
  return "other";
}
