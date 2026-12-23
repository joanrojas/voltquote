import type {
  BrandEquivalent,
  CanonicalStockRecord,
  EnrichedSkuRecord,
  QuoteLineFlag,
  SkuCategory,
} from "@voltquote/schema";
import { Bm25Index } from "./bm25.js";
import { catalogIndexText } from "./enrich.js";
import { hasCleanMpn, normalizeMpn, normalizeText, specRichness, trigramSimilarity } from "./normalize.js";
import { leadWordInDescription, namesProduct, productAgrees, productNoun } from "./products.js";
import {
  expandQueryForRetrieval,
  parseMexicanElectricalQuery,
  statedConduitSize,
  type ParsedQuery,
} from "./slang.js";
import { NOM_001_SEDE_SUBSTITUTE_DISCLAIMER } from "./preprocess.js";

export interface MatchHints {
  uom?: string | null;
  qty?: number | null;
  brand?: string | null;
  mpn?: string | null;
  sku?: string | null;
}

export interface MatchCandidate {
  sku: EnrichedSkuRecord;
  score: number;
  reason: string;
  stage_a: number;
  stage_b: number;
  stage_c: number;
}

export interface MatchResult {
  parsed: ParsedQuery;
  top: MatchCandidate | null;
  candidates: MatchCandidate[];
  match_type: "EXACT" | "EQUIVALENT" | "UNMATCHED";
  extra_flags: QuoteLineFlag[];
  nom_disclaimer: string | null;
  substitute_disclaimer?: string | null;
}

export class HybridSkuMatcher {
  private readonly byId = new Map<string, EnrichedSkuRecord>();
  private readonly byMpn = new Map<string, EnrichedSkuRecord[]>();
  private readonly bm25 = new Bm25Index();
  private readonly stockBySku = new Map<string, number>();
  private readonly carriedFamilies = new Map<string, boolean>();

  constructor(
    private readonly catalog: EnrichedSkuRecord[],
    private readonly equivalents: BrandEquivalent[],
    stock: CanonicalStockRecord[] = [],
  ) {
    for (const row of stock) {
      this.stockBySku.set(row.erp_sku_id, (this.stockBySku.get(row.erp_sku_id) ?? 0) + row.qty_available);
    }
    for (const sku of catalog) {
      this.byId.set(sku.erp_sku_id, sku);
      const keys = new Set([
        normalizeMpn(sku.manufacturer_part_number),
        normalizeMpn(sku.erp_sku_id),
        normalizeMpn(sku.erp_code),
      ]);
      for (const mpn of keys) {
        if (!mpn) continue;
        const list = this.byMpn.get(mpn) ?? [];
        list.push(sku);
        this.byMpn.set(mpn, list);
      }
      this.bm25.add(sku.erp_sku_id, catalogIndexText(sku));
    }
    this.bm25.finalize();
  }

  match(raw: string, hints: MatchHints = {}): MatchResult {
    const hintBits = [hints.brand, hints.mpn, hints.sku].filter((v) => Boolean(v && String(v).trim()));
    const query = hintBits.length > 0 ? `${raw} ${hintBits.join(" ")}` : raw;
    const parsed = parseMexicanElectricalQuery(query);
    parsed.raw = raw;
    if (hints.uom) parsed.uom = hints.uom;
    if (hints.qty !== undefined && hints.qty !== null) parsed.qty = hints.qty;
    if (hints.brand && !parsed.brand) parsed.brand = hints.brand.toUpperCase();
    if (hints.mpn) parsed.mpn_guess = hints.mpn;
    if (hints.sku && !parsed.mpn_guess) parsed.mpn_guess = hints.sku;

    const extra_flags: QuoteLineFlag[] = [];
    if (parsed.poles_unconfirmed) extra_flags.push("POLES_UNCONFIRMED");
    if (parsed.missing_critical_spec) extra_flags.push("MISSING_SPEC");
    // The schema has no quantity flag. MISSING_SPEC is the closest one.
    if (parsed.qty === null) {
      parsed.qty = 1;
      addFlag(extra_flags, "MISSING_SPEC");
    }
    if (parsed.qty_unclear) addFlag(extra_flags, "MISSING_SPEC");

    const leaveUnmatched = shouldLeaveUnmatched(parsed);
    if (leaveUnmatched && !keepCandidatesWhenUnmatched(parsed)) {
      if (parsed.category === "breaker" && !extra_flags.includes("MISSING_SPEC")) extra_flags.push("MISSING_SPEC");
      return withNomDisclaimer({ parsed, top: null, candidates: [], match_type: "UNMATCHED", extra_flags });
    }

    const scored = new Map<string, MatchCandidate>();
    const retrievalQuery = expandQueryForRetrieval(query, parsed);

    if (hints.sku) {
      const direct = this.byId.get(hints.sku) ?? this.catalog.find((s) => s.erp_code === hints.sku);
      if (direct) {
        scored.set(direct.erp_sku_id, {
          sku: direct,
          score: 1,
          stage_a: 1,
          stage_b: 0,
          stage_c: 0,
          reason: `Clave ERP ${direct.erp_sku_id}`,
        });
      }
    }

    const mpnGuess = parsed.mpn_guess ?? guessMpn(query, parsed);
    // Codes written in the request, not the ones derived from specs ("QO 20" -> QO120).
    // A short bare number is a quantity or a model of something else, never a code.
    const writtenCodes = new Set(
      [
        ...parsed.tokens.map(normalizeMpn).filter((code) => /^(?=.*\d)(?=.*[A-Z]).{4,}$|^\d{5,}$/.test(code)),
        normalizeMpn(hints.mpn ?? ""),
        normalizeMpn(hints.sku ?? ""),
      ].filter(Boolean),
    );
    const exactIds = new Set<string>();
    for (const code of writtenCodes) {
      for (const sku of this.byMpn.get(code) ?? []) exactIds.add(sku.erp_sku_id);
    }
    for (const code of new Set([...writtenCodes, normalizeMpn(mpnGuess ?? "")])) {
      for (const sku of this.byMpn.get(code) ?? []) {
        scored.set(sku.erp_sku_id, {
          sku,
          score: 1,
          stage_a: 1,
          stage_b: 0,
          stage_c: 0,
          reason: `MPN exacto ${sku.manufacturer_part_number}`,
        });
      }
    }

    for (const hit of this.bm25.search(retrievalQuery, 50)) {
      const sku = this.byId.get(hit.id);
      if (!sku) continue;
      const prev = scored.get(sku.erp_sku_id);
      const stage_b = Math.min(0.92, 0.45 + hit.score / 20);
      scored.set(sku.erp_sku_id, {
        sku,
        score: Math.max(prev?.score ?? 0, stage_b),
        stage_a: prev?.stage_a ?? 0,
        stage_b,
        stage_c: prev?.stage_c ?? 0,
        reason: prev?.reason ?? "BM25 descripción",
      });
    }

    for (const sku of this.catalog) {
      const tri = trigramSimilarity(retrievalQuery, catalogIndexText(sku));
      if (tri < 0.16) continue;
      const prev = scored.get(sku.erp_sku_id);
      const stage_c = Math.min(0.9, tri);
      if (!prev || stage_c > (prev.stage_c ?? 0) || stage_c > prev.score) {
        scored.set(sku.erp_sku_id, {
          sku,
          score: Math.max(prev?.score ?? 0, stage_c),
          stage_a: prev?.stage_a ?? 0,
          stage_b: prev?.stage_b ?? 0,
          stage_c,
          reason: prev?.reason ?? "Trigram descripción",
        });
      } else if (prev) {
        prev.stage_c = stage_c;
      }
    }

    const compatible = [...scored.values()]
      .map((c) => ({ ...c, score: c.score + attributeBoost(parsed, c.sku, this.totalStock(c.sku.erp_sku_id)) }))
      .filter((c) => attributeCompatible(parsed, c.sku))
      .sort((a, b) => compareCandidates(a, b, parsed, this));

    // A shared number is not evidence of the same product. Without a category,
    // only a written code or the product word in the ERP description counts.
    const wanted = productNoun(raw);
    const related = (c: MatchCandidate) =>
      exactIds.has(c.sku.erp_sku_id) ||
      (productAgrees(wanted, c.sku.raw_description) &&
        (parsed.category !== null || leadWordInDescription(raw, c.sku.raw_description) || Boolean(wanted && !wanted.known)));
    const candidates = compatible.filter(related).slice(0, 8);
    if (leaveUnmatched) {
      if (parsed.category === "breaker" && !extra_flags.includes("MISSING_SPEC")) extra_flags.push("MISSING_SPEC");
      return withNomDisclaimer({
        parsed,
        top: null,
        candidates: candidates.slice(0, 5),
        match_type: "UNMATCHED",
        extra_flags,
      });
    }
    if (candidates.length === 0 && compatible.length > 0) {
      return withNomDisclaimer({
        parsed,
        top: null,
        candidates: [],
        match_type: "UNMATCHED",
        extra_flags: addFlag(extra_flags, "AMBIGUOUS_MATCH"),
      });
    }

    if (candidates.length === 0) {
      return withNomDisclaimer({ parsed, top: null, candidates: [], match_type: "UNMATCHED", extra_flags });
    }

    let top = candidates[0]!;
    let match_type: MatchResult["match_type"] = "EXACT";

    if (parsed.brand && !brandAgrees(parsed.brand, top.sku)) {
      const sameBrandInStock = candidates.find(
        (c) => brandAgrees(parsed.brand!, c.sku) && this.totalStock(c.sku.erp_sku_id) > 0,
      );
      const sameBrand = candidates.find((c) => brandAgrees(parsed.brand!, c.sku));
      if (sameBrandInStock) top = sameBrandInStock;
      else if (sameBrand) top = sameBrand;
    }

    // Equivalent path: requested brand missing from top hit. Never auto-swap incompatible mounts.
    if (parsed.brand && !brandAgrees(parsed.brand, top.sku)) {
      const requestedInStock = this.catalog.some(
        (s) =>
          brandAgrees(parsed.brand!, s) &&
          attributeCompatible(parsed, s) &&
          this.totalStock(s.erp_sku_id) > 0 &&
          s.is_active,
      );
      if (!requestedInStock) {
        const allowed = findBidirectionalEquivalent(this.equivalents, parsed, top.sku);
        if (allowed && this.isMountCompatibleFamily(parsed, top.sku) && equivalentFamiliesAgree(parsed, allowed, top.sku)) {
          match_type = "EQUIVALENT";
          extra_flags.push("EQUIVALENT_SUGGESTED");
        }
      }
    }

    if (parsed.brand && !brandAgrees(parsed.brand, top.sku) && match_type !== "EQUIVALENT") {
      if (!extra_flags.includes("MISSING_SPEC")) extra_flags.push("MISSING_SPEC");
      return withNomDisclaimer({ parsed, top: null, candidates, match_type: "UNMATCHED", extra_flags });
    }

    if (parsed.category === "breaker" && !breakerExactFamilyMatch(parsed, top.sku) && match_type !== "EQUIVALENT") {
      if (!extra_flags.includes("MISSING_SPEC")) extra_flags.push("MISSING_SPEC");
      return withNomDisclaimer({ parsed, top: null, candidates, match_type: "UNMATCHED", extra_flags });
    }

    if (top.score < 0.55) {
      return withNomDisclaimer({ parsed, top: null, candidates, match_type: "UNMATCHED", extra_flags });
    }

    if (top.score < 0.9 || parsed.missing_critical_spec) extra_flags.push("AMBIGUOUS_MATCH");
    const exact = exactIds.has(top.sku.erp_sku_id);
    if (!productAgrees(wanted, top.sku.raw_description) || (!exact && !parsed.category)) {
      addFlag(extra_flags, "AMBIGUOUS_MATCH");
    }
    if (!exact && hasUnstatedSpec(parsed, top.sku)) addFlag(extra_flags, "MISSING_SPEC");
    if (parsed.pack_unclear && top.sku.selling_uom !== parsed.uom) addFlag(extra_flags, "MISSING_SPEC");

    return withNomDisclaimer({
      parsed,
      top,
      candidates: candidates.filter(related).slice(0, 5),
      match_type,
      extra_flags,
    });
  }

  /**
   * Whether an active product of the kind the text names is in the catalog. Null when the text
   * names no known product. Only for lines without a match: `false` means the distributor does
   * not sell it, and anything else means the matcher could not tell which one.
   */
  carriesProduct(raw: string): boolean | null {
    const wanted = productNoun(raw);
    if (!wanted) return null;
    let carried = this.carriedFamilies.get(wanted.family);
    if (carried === undefined) {
      carried = this.catalog.some((sku) => sku.is_active && namesProduct(wanted, sku.raw_description));
      this.carriedFamilies.set(wanted.family, carried);
    }
    return carried;
  }

  totalStock(erpSkuId: string): number {
    return this.stockBySku.get(erpSkuId) ?? 0;
  }

  /**
   * Hard guardrail: never auto-swap incompatible busbar families (QO vs QP / BR / DIN).
   */
  isMountCompatible(source: EnrichedSkuRecord, target: EnrichedSkuRecord): boolean {
    if (source.category !== "breaker" || target.category !== "breaker") return true;
    const a = source.structured_specs.busbar_family;
    const b = target.structured_specs.busbar_family;
    if (!a || !b) return false;
    return a === b;
  }

  isMountCompatibleFamily(parsed: ParsedQuery, target: EnrichedSkuRecord): boolean {
    if (target.category !== "breaker") return true;
    const requested = parsed.specs.busbar_family;
    const got = target.structured_specs.busbar_family;
    if (!requested || !got) return false;
    return requested === got;
  }

  suggestEquivalents(sku: EnrichedSkuRecord, limit = 3): MatchCandidate[] {
    const rows = this.equivalents.filter(
      (eq) => normalizeMpn(eq.source_mpn) === normalizeMpn(sku.manufacturer_part_number),
    );
    const out: MatchCandidate[] = [];
    for (const eq of rows) {
      const target = this.catalog.find(
        (s) => normalizeMpn(s.manufacturer_part_number) === normalizeMpn(eq.target_mpn),
      );
      if (!target) continue;
      if (!eq.mount_compatible || !this.isMountCompatible(sku, target)) continue;
      out.push({
        sku: target,
        score: 0.8,
        stage_a: 0,
        stage_b: 0,
        stage_c: 0,
        reason: eq.compatibility_notes,
      });
      if (out.length >= limit) break;
    }
    return out;
  }
}

function withNomDisclaimer(
  result: Omit<MatchResult, "nom_disclaimer" | "substitute_disclaimer">,
): MatchResult {
  const disclaimer = result.match_type === "EQUIVALENT" ? NOM_001_SEDE_SUBSTITUTE_DISCLAIMER : null;
  return {
    ...result,
    nom_disclaimer: disclaimer,
    substitute_disclaimer: disclaimer,
  };
}

function shouldLeaveUnmatched(parsed: ParsedQuery): boolean {
  if (parsed.unsupported_breaker) return true;
  if (parsed.category === "breaker" && !parsed.specs.amps) return true;
  if (parsed.category === "breaker" && !parsed.specs.series && !parsed.specs.busbar_family) return true;
  if (parsed.category === "cable" && !parsed.specs.gauge_awg) return true;
  if (parsed.category === "lighting" && (!parsed.specs.series || !parsed.specs.amps)) return true;
  if (parsed.category === "load_center" && (!parsed.specs.spaces || parsed.specs.flush_mount === undefined)) {
    return true;
  }
  if (parsed.category === "conduit" && statedConduitSize(normalizeText(parsed.raw)) && !parsed.specs.conduit_inches) {
    return true;
  }
  if (
    parsed.category === "conduit" &&
    parsed.specs.conduit_inches &&
    /\b(?:DE\s+MEDIA|MEDIA\s+PULGADA)\b/.test(normalizeText(parsed.raw)) &&
    !/\bPULGADA\s+Y\s+MEDIA\b/.test(normalizeText(parsed.raw))
  ) {
    return parsed.specs.conduit_inches !== "1/2";
  }
  if (parsed.category === "contactor" && (!parsed.specs.amps || !parsed.specs.coil_voltage_v)) return true;
  if (parsed.category === "fuse" && (!parsed.specs.amps || !parsed.specs.fuse_class)) return true;
  if (/INTERRUPTOR PRINCIPAL/.test(parsed.raw.toUpperCase()) && !parsed.specs.amps) return true;
  return false;
}

function keepCandidatesWhenUnmatched(parsed: ParsedQuery): boolean {
  return parsed.category === "load_center" && Boolean(parsed.specs.spaces);
}

function addFlag(flags: QuoteLineFlag[], flag: QuoteLineFlag): QuoteLineFlag[] {
  if (!flags.includes(flag)) flags.push(flag);
  return flags;
}

/** Specs that split a family into different SKUs. If the text omits one, the pick is a guess. */
const DECISIVE_SPECS: Partial<Record<SkuCategory, Array<"color" | "series" | "conduit_inches" | "conduit_type">>> = {
  cable: ["color"],
  conduit: ["conduit_inches", "series", "conduit_type"],
  wiring_device: ["color", "series"],
  enclosure: ["series"],
};

function hasUnstatedSpec(parsed: ParsedQuery, sku: EnrichedSkuRecord): boolean {
  return (DECISIVE_SPECS[sku.category] ?? []).some((key) => sku.structured_specs[key] && !parsed.specs[key]);
}

function guessMpn(raw: string, parsed: ParsedQuery): string | null {
  return parsed.mpn_guess ?? parseMexicanElectricalQuery(raw).mpn_guess;
}

function attributeBoost(parsed: ParsedQuery, sku: EnrichedSkuRecord, stock: number): number {
  let boost = 0;
  if (parsed.category && sku.category === parsed.category) boost += 0.12;
  if (parsed.brand && brandAgrees(parsed.brand, sku)) boost += 0.16;
  if (parsed.specs.amps && sku.structured_specs.amps === parsed.specs.amps) boost += 0.1;
  if (parsed.specs.poles && sku.structured_specs.poles === parsed.specs.poles) boost += 0.16;
  if (parsed.specs.poles && sku.structured_specs.poles && sku.structured_specs.poles !== parsed.specs.poles) {
    boost -= 0.45;
  }
  if (!parsed.specs.poles && parsed.category === "breaker" && sku.structured_specs.poles && sku.structured_specs.poles !== 1) {
    boost -= 0.35;
  }
  if (parsed.specs.gauge_awg && sku.structured_specs.gauge_awg === parsed.specs.gauge_awg) boost += 0.12;
  if (parsed.specs.color && sku.structured_specs.color === parsed.specs.color) boost += 0.1;
  if (parsed.specs.series && sku.structured_specs.series === parsed.specs.series) boost += 0.14;
  if (parsed.specs.spaces && sku.structured_specs.spaces === parsed.specs.spaces) boost += 0.14;
  if (parsed.specs.kaic && sku.structured_specs.kaic && sku.structured_specs.kaic >= parsed.specs.kaic) boost += 0.08;
  if (parsed.specs.voltage_v && sku.structured_specs.voltage_v === parsed.specs.voltage_v) boost += 0.04;
  if (
    parsed.specs.flush_mount !== undefined &&
    sku.structured_specs.flush_mount === parsed.specs.flush_mount
  ) {
    boost += 0.1;
  }
  if (parsed.specs.mount && sku.structured_specs.mount === parsed.specs.mount) boost += 0.06;
  if (parsed.specs.busbar_family && sku.structured_specs.busbar_family === parsed.specs.busbar_family) {
    boost += 0.1;
  }
  if (insulationAgrees(parsed.specs.insulation, sku.structured_specs.insulation, parsed.brand)) {
    boost += 0.08;
  }
  if (parsed.specs.conduit_inches && sku.structured_specs.conduit_inches === parsed.specs.conduit_inches) {
    boost += 0.08;
  }
  if (parsed.specs.conduit_type && sku.structured_specs.conduit_type === parsed.specs.conduit_type) {
    boost += 0.08;
  }
  if (parsed.specs.coil_voltage_v && sku.structured_specs.coil_voltage_v === parsed.specs.coil_voltage_v) {
    boost += 0.12;
  }
  if (parsed.specs.fuse_class && sku.structured_specs.fuse_class === parsed.specs.fuse_class) {
    boost += 0.14;
  }

  const wantedUom = preferredSellingUom(parsed, sku);
  if (wantedUom && sku.selling_uom === wantedUom) boost += 0.22;
  else if (wantedUom && sku.selling_uom !== wantedUom && sku.category === "cable") boost -= 0.12;

  const desc = `${sku.raw_description} ${sku.erp_sku_id}`.toUpperCase();
  const query = parsed.raw.toUpperCase();
  if (/\bTUBOS?\b/.test(query) && !/\b(CODO|COPLE|CONECTOR|MONITOR)\b/.test(query)) {
    if (/\bTUBO\b/.test(desc)) boost += 0.28;
    if (/\b(CODO|COPLE|CONECTOR|MONITOR)\b/.test(desc)) boost -= 0.4;
    if (/\bDELGADA\b/.test(query) && /\bDELGADA\b/.test(desc)) boost += 0.16;
    if (/\bDELGADA\b/.test(query) && /\bGRUESA\b/.test(desc)) boost -= 0.2;
  }
  if ((/\bCONTACTOS?\b/.test(query) || /\bDUPLEX\b/.test(query)) && !/\bAPAGADOR/.test(query)) {
    if (/\b(CONTACTO|DUPLEX)\b/.test(desc)) boost += 0.28;
    if (/\bAPAGADOR/.test(desc)) boost -= 0.45;
  }
  if (/\bDUPLEX\b/.test(query) && /\bDUPLEX\b/.test(desc)) boost += 0.12;

  if (sku.is_active) boost += 0.03;
  if (hasCleanMpn(sku.manufacturer_part_number)) boost += 0.04;
  if (stock > 0) boost += 0.02;
  return boost;
}

function preferredSellingUom(parsed: ParsedQuery, sku: EnrichedSkuRecord): string | null {
  // Ranking only: a roll mention selects the RLL100 pack even when meters are also present.
  // Pricing still converts meters → rolls; the matcher never rewrites UoMs.
  if (parsed.wants_roll) return "RLL100";
  if (parsed.wants_cut_meter) return "M";
  if (parsed.uom && parsed.uom !== "PZA") return parsed.uom;
  if (sku.category === "cable" && !parsed.uom) return "RLL100";
  if (parsed.uom === "PZA" && sku.category !== "cable") return "PZA";
  return parsed.uom;
}

function insulationAgrees(
  queryIns: string | undefined,
  skuIns: string | undefined,
  brand: string | null,
): boolean {
  if (!queryIns || !skuIns) return false;
  if (queryIns === skuIns) return true;
  const q = queryIns.replace(/-/g, "");
  const s = skuIns.replace(/-/g, "");
  if (q === s) return true;
  if ((q === "THWLS" || q === "THW") && (s === "THWLS" || s === "THW2LS")) return true;
  if (brand === "VIAKON" && s === "THW2LS" && (q === "THWLS" || q === "THW" || q === "THW2LS")) return true;
  return false;
}

function attributeCompatible(parsed: ParsedQuery, sku: EnrichedSkuRecord): boolean {
  if (parsed.category && sku.category !== parsed.category && parsed.category !== "other") {
    if (!(parsed.category === "conduit" && sku.category === "conduit")) return false;
  }
  if (parsed.specs.amps && sku.structured_specs.amps && sku.structured_specs.amps !== parsed.specs.amps) {
    return false;
  }
  if (parsed.specs.poles && sku.structured_specs.poles && sku.structured_specs.poles !== parsed.specs.poles) {
    return false;
  }
  if (
    parsed.specs.gauge_awg &&
    sku.structured_specs.gauge_awg &&
    sku.structured_specs.gauge_awg !== parsed.specs.gauge_awg
  ) {
    return false;
  }
  if (parsed.specs.color && sku.structured_specs.color && sku.structured_specs.color !== parsed.specs.color) {
    return false;
  }
  if (
    parsed.specs.busbar_family &&
    sku.structured_specs.busbar_family &&
    sku.structured_specs.busbar_family !== parsed.specs.busbar_family
  ) {
    return false;
  }
  if (parsed.category === "breaker") {
    if (parsed.specs.series && sku.structured_specs.series && sku.structured_specs.series !== parsed.specs.series) {
      return false;
    }
    if (parsed.specs.kaic) {
      if (!sku.structured_specs.kaic || sku.structured_specs.kaic < parsed.specs.kaic) return false;
    }
    if (parsed.specs.voltage_v) {
      if (!sku.structured_specs.voltage_v || sku.structured_specs.voltage_v !== parsed.specs.voltage_v) return false;
    }
  }
  if (
    parsed.specs.series &&
    sku.structured_specs.series &&
    (parsed.category === "load_center" || parsed.category === "wiring_device")
  ) {
    if (sku.structured_specs.series !== parsed.specs.series) return false;
  }
  if (parsed.specs.spaces && sku.structured_specs.spaces && sku.structured_specs.spaces !== parsed.specs.spaces) {
    return false;
  }
  if (
    parsed.specs.flush_mount !== undefined &&
    sku.structured_specs.flush_mount !== undefined &&
    sku.structured_specs.flush_mount !== parsed.specs.flush_mount
  ) {
    return false;
  }
  if (parsed.specs.series === "POWERPACT" && sku.structured_specs.series && sku.structured_specs.series !== "POWERPACT") {
    return false;
  }
  if (
    parsed.specs.coil_voltage_v &&
    sku.structured_specs.coil_voltage_v &&
    sku.structured_specs.coil_voltage_v !== parsed.specs.coil_voltage_v
  ) {
    return false;
  }
  if (
    parsed.specs.fuse_class &&
    sku.structured_specs.fuse_class &&
    sku.structured_specs.fuse_class !== parsed.specs.fuse_class
  ) {
    return false;
  }
  if (
    parsed.category === "conduit" &&
    (["conduit_inches", "series"] as const).some(
      (key) => parsed.specs[key] && sku.structured_specs[key] && parsed.specs[key] !== sku.structured_specs[key],
    )
  ) {
    return false;
  }
  if (
    parsed.specs.conduit_type &&
    sku.structured_specs.conduit_type &&
    sku.structured_specs.conduit_type !== parsed.specs.conduit_type &&
    parsed.category === "conduit"
  ) {
    return false;
  }
  return true;
}

export function brandAgrees(brand: string, sku: EnrichedSkuRecord): boolean {
  const blob = `${sku.canonical_brand} ${sku.brand_raw}`.toUpperCase();
  if (brand === "SCHNEIDER") return blob.includes("SCHNEIDER") || blob.includes("SQUARE") || blob.includes("SQD");
  if (brand === "EATON") return blob.includes("EATON") || blob.includes("BUSSMANN");
  if (brand === "CONDUMEX") return blob.includes("CONDUMEX") || blob.includes("CDMX") || blob.includes("COND");
  if (brand === "VIAKON") return blob.includes("VIAKON") || blob.includes("VKN");
  return blob.includes(brand);
}

function brandsLooselyEqual(a: string, b: string): boolean {
  return a.toUpperCase() === b.toUpperCase() || a.toUpperCase().includes(b.toUpperCase()) || b.toUpperCase().includes(a.toUpperCase());
}

function requestedBrandLabel(brand: string): string {
  if (brand === "SCHNEIDER") return "SQUARE";
  if (brand === "EATON") return "EATON";
  return brand;
}

function breakerExactFamilyMatch(parsed: ParsedQuery, sku: EnrichedSkuRecord): boolean {
  if (sku.category !== "breaker") return true;
  const requestedSeries = parsed.specs.series;
  const requestedFamily = parsed.specs.busbar_family;
  if (!requestedSeries && !requestedFamily) return false;
  if (requestedSeries && sku.structured_specs.series && sku.structured_specs.series !== requestedSeries) return false;
  if (requestedFamily && sku.structured_specs.busbar_family && sku.structured_specs.busbar_family !== requestedFamily) {
    return false;
  }
  if (requestedSeries && !sku.structured_specs.series && sku.structured_specs.busbar_family !== requestedSeries) {
    return false;
  }
  return Boolean(sku.structured_specs.series || sku.structured_specs.busbar_family);
}

function findBidirectionalEquivalent(
  equivalents: BrandEquivalent[],
  parsed: ParsedQuery,
  target: EnrichedSkuRecord,
): BrandEquivalent | undefined {
  if (!parsed.brand) return undefined;
  const requested = requestedBrandLabel(parsed.brand);
  const forward = equivalents.find(
    (eq) =>
      eq.is_verified &&
      eq.mount_compatible &&
      normalizeMpn(eq.target_mpn) === normalizeMpn(target.manufacturer_part_number) &&
      brandsLooselyEqual(eq.target_brand, target.canonical_brand) &&
      brandsLooselyEqual(eq.source_brand, requested),
  );
  if (!forward) return undefined;
  const reverse = equivalents.find(
    (eq) =>
      eq.is_verified &&
      normalizeMpn(eq.source_mpn) === normalizeMpn(forward.target_mpn) &&
      normalizeMpn(eq.target_mpn) === normalizeMpn(forward.source_mpn),
  );
  return reverse ? forward : undefined;
}

function equivalentFamiliesAgree(parsed: ParsedQuery, eq: BrandEquivalent, target: EnrichedSkuRecord): boolean {
  if (target.category !== "breaker") return true;
  const requested = parsed.specs.busbar_family ?? parsed.specs.series;
  const sourceFamily = eq.source_busbar_family ?? requested;
  const targetFamily = eq.target_busbar_family ?? target.structured_specs.busbar_family;
  if (!requested || !sourceFamily || !targetFamily) return false;
  if (sourceFamily !== requested) return false;
  if (target.structured_specs.busbar_family && target.structured_specs.busbar_family !== targetFamily) return false;
  return sourceFamily === targetFamily;
}

function compareCandidates(
  a: MatchCandidate,
  b: MatchCandidate,
  parsed: ParsedQuery,
  matcher: HybridSkuMatcher,
): number {
  if (b.score !== a.score) return b.score - a.score;
  if (parsed.brand) {
    const ab = brandAgrees(parsed.brand, a.sku) ? 1 : 0;
    const bb = brandAgrees(parsed.brand, b.sku) ? 1 : 0;
    if (bb !== ab) return bb - ab;
  }
  const wanted = parsed.wants_roll ? "RLL100" : parsed.wants_cut_meter ? "M" : parsed.uom && parsed.uom !== "PZA" ? parsed.uom : null;
  if (wanted) {
    const au = a.sku.selling_uom === wanted ? 1 : 0;
    const bu = b.sku.selling_uom === wanted ? 1 : 0;
    if (bu !== au) return bu - au;
  }
  if (a.sku.is_active !== b.sku.is_active) return a.sku.is_active ? -1 : 1;
  // Unbranded ties (canaleta 25x16 blanca) should follow description similarity, not whichever brand has more stock.
  if (!parsed.brand && b.stage_c !== a.stage_c) return b.stage_c - a.stage_c;
  const as = matcher.totalStock(a.sku.erp_sku_id);
  const bs = matcher.totalStock(b.sku.erp_sku_id);
  const aIn = as > 0 ? 1 : 0;
  const bIn = bs > 0 ? 1 : 0;
  if (bIn !== aIn) return bIn - aIn;
  if (bs !== as) return bs - as;
  const am = hasCleanMpn(a.sku.manufacturer_part_number) ? 1 : 0;
  const bm = hasCleanMpn(b.sku.manufacturer_part_number) ? 1 : 0;
  if (bm !== am) return bm - am;
  const ar = specRichness(a.sku.structured_specs as Record<string, unknown>);
  const br = specRichness(b.sku.structured_specs as Record<string, unknown>);
  if (br !== ar) return br - ar;
  if (a.sku.updated_at !== b.sku.updated_at) return a.sku.updated_at < b.sku.updated_at ? 1 : -1;
  return a.sku.erp_sku_id.localeCompare(b.sku.erp_sku_id);
}
