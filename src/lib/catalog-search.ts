import { parseMexicanElectricalQuery, type ParsedQuery } from "@voltquote/ai-matching";
import type { CatalogSku } from "@voltquote/sandbox";
import type { StructuredSpecs } from "@voltquote/schema";

const SEARCH_ALIASES: Record<string, string[]> = {
  roj: ["rj", "rojo"],
  rojo: ["rj", "roj"],
  rj: ["rojo", "roj"],
  ng: ["negro"],
  negro: ["ng"],
  bl: ["blanco"],
  blanco: ["bl"],
  thw: ["thwls", "thw-ls", "thw2ls"],
  cable: ["cab"],
  cab: ["cable"],
};

const FILLER_WORDS = new Set(["a", "al", "con", "de", "del", "el", "en", "la", "las", "los", "para", "un", "una", "y"]);

function searchTokens(q: string): string[] {
  return q
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .split(/[^a-z0-9/]+/i)
    .map((t) => t.trim())
    .filter((t) => t.length > 0);
}

function tokenHits(blob: string, token: string): boolean {
  if (blob.includes(token)) return true;
  return (SEARCH_ALIASES[token] ?? []).some((alias) => blob.includes(alias));
}

function searchBlob(sku: CatalogSku): string {
  return `${sku.erp_sku_id} ${sku.erp_code} ${sku.manufacturer_part_number} ${sku.raw_description} ${sku.canonical_brand} ${sku.brand_raw} ${sku.selling_uom} ${JSON.stringify(sku.structured_specs)}`.toLowerCase();
}

/**
 * Literal matches first, then products that fit the counter slang. Slang hits
 * must match every spec the rep typed, so "pastilla QO 20" never lists a QP.
 */
export function findCatalogSkus(skus: CatalogSku[], q: string): CatalogSku[] {
  const tokens = searchTokens(q);
  if (tokens.length === 0) return skus;
  const literal = skus.filter((sku) => {
    const blob = searchBlob(sku);
    return tokens.every((token) => tokenHits(blob, token));
  });
  const slang = slangFilter(q, tokens);
  if (!slang) return literal;
  const seen = new Set(literal.map((sku) => sku.erp_sku_id));
  return [...literal, ...skus.filter((sku) => !seen.has(sku.erp_sku_id) && slang(sku))];
}

function slangFilter(q: string, tokens: string[]): ((sku: CatalogSku) => boolean) | null {
  const parsed = parseMexicanElectricalQuery(q);
  if (!parsed.category) return null;
  const specs: StructuredSpecs = { ...parsed.specs };
  let ampsToken: string | null = null;
  if (parsed.category === "breaker" && !specs.amps) {
    // "pastilla 20": the bare number after the noun is the amperage. A number
    // before it ("20 pastillas") is a quantity.
    ampsToken = tokens.filter((token, idx) => idx > 0 && /^[1-9]\d{1,3}$/.test(token)).pop() ?? null;
    if (ampsToken) specs.amps = Number(ampsToken);
  }
  const wanted = Object.entries(specs).filter(([, value]) => value !== undefined && value !== null && value !== "");
  const fingerprint = meaning(parsed);
  // Words the slang dictionary did not use must appear in the product itself.
  const unexplained = tokens.filter((token, idx) => {
    if (token === ampsToken || FILLER_WORDS.has(token)) return false;
    const alone = parseMexicanElectricalQuery(token);
    if (alone.category || alone.brand || Object.keys(alone.specs).length > 0) return false;
    const rest = tokens.filter((_, other) => other !== idx).join(" ");
    return meaning(parseMexicanElectricalQuery(rest)) === fingerprint;
  });
  return (sku) => {
    if (sku.category !== parsed.category) return false;
    if (!wanted.every(([key, value]) => sku.structured_specs[key] === value)) return false;
    if (parsed.brand && brandOf(sku) !== parsed.brand) return false;
    if (unexplained.length === 0) return true;
    const blob = searchBlob(sku);
    return unexplained.every((token) => tokenHits(blob, token));
  };
}

function brandOf(sku: CatalogSku): string | null {
  return parseMexicanElectricalQuery(`${sku.brand_raw} ${sku.canonical_brand}`).brand;
}

function meaning(parsed: ParsedQuery): string {
  return JSON.stringify([parsed.category, parsed.brand, parsed.specs, parsed.qty, parsed.uom]);
}
