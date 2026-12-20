import type { BrandEquivalent, EnrichedSkuRecord, QuoteLineFlag } from "@voltquote/schema";
import { Bm25Index } from "./bm25.js";
import { normalizeMpn, trigramSimilarity } from "./normalize.js";
import { parseMexicanElectricalQuery, type ParsedQuery } from "./slang.js";

export interface MatchCandidate {
  sku: EnrichedSkuRecord;
  score: number;
  reason: string;
}

export interface MatchResult {
  parsed: ParsedQuery;
  top: MatchCandidate | null;
  candidates: MatchCandidate[];
  match_type: "EXACT" | "EQUIVALENT" | "UNMATCHED";
  extra_flags: QuoteLineFlag[];
}

export class HybridSkuMatcher {
  private readonly byId = new Map<string, EnrichedSkuRecord>();
  private readonly byMpn = new Map<string, EnrichedSkuRecord[]>();
  private readonly bm25 = new Bm25Index();

  constructor(
    private readonly catalog: EnrichedSkuRecord[],
    private readonly equivalents: BrandEquivalent[],
  ) {
    for (const sku of catalog) {
      this.byId.set(sku.erp_sku_id, sku);
      const mpn = normalizeMpn(sku.manufacturer_part_number);
      const list = this.byMpn.get(mpn) ?? [];
      list.push(sku);
      this.byMpn.set(mpn, list);
      this.bm25.add(
        sku.erp_sku_id,
        `${sku.raw_description} ${sku.erp_code} ${sku.manufacturer_part_number} ${sku.canonical_brand} ${sku.brand_raw}`,
      );
    }
    this.bm25.finalize();
  }

  match(raw: string): MatchResult {
    const parsed = parseMexicanElectricalQuery(raw);
    const extra_flags: QuoteLineFlag[] = [];
    if (parsed.poles_unconfirmed) extra_flags.push("POLES_UNCONFIRMED");
    if (parsed.missing_critical_spec) extra_flags.push("MISSING_SPEC");

    if (parsed.missing_critical_spec && parsed.category === "breaker" && !parsed.specs.amps) {
      return { parsed, top: null, candidates: [], match_type: "UNMATCHED", extra_flags };
    }

    const scored = new Map<string, MatchCandidate>();

    const mpnGuess = guessMpn(raw, parsed);
    if (mpnGuess) {
      for (const sku of this.byMpn.get(normalizeMpn(mpnGuess)) ?? []) {
        scored.set(sku.erp_sku_id, { sku, score: 1, reason: `MPN exacto ${sku.manufacturer_part_number}` });
      }
    }

    for (const hit of this.bm25.search(raw, 40)) {
      const sku = this.byId.get(hit.id);
      if (!sku) continue;
      const prev = scored.get(sku.erp_sku_id);
      const score = Math.min(0.92, 0.45 + hit.score / 20);
      if (!prev || score > prev.score) {
        scored.set(sku.erp_sku_id, { sku, score: Math.max(prev?.score ?? 0, score), reason: "BM25 descripción ERP" });
      }
    }

    for (const sku of this.catalog) {
      const tri = trigramSimilarity(raw, sku.raw_description);
      if (tri < 0.18) continue;
      const prev = scored.get(sku.erp_sku_id);
      const score = Math.min(0.9, tri);
      if (!prev || score > prev.score) {
        scored.set(sku.erp_sku_id, {
          sku,
          score: Math.max(prev?.score ?? 0, score),
          reason: prev?.reason ?? "Trigram descripción",
        });
      }
    }

    let candidates = [...scored.values()]
      .map((c) => ({ ...c, score: c.score + attributeBoost(parsed, c.sku) }))
      .filter((c) => attributeCompatible(parsed, c.sku))
      .sort((a, b) => b.score - a.score || preferCanonical(a.sku, b.sku));

    candidates = candidates.slice(0, 8);

    if (candidates.length === 0) {
      return { parsed, top: null, candidates: [], match_type: "UNMATCHED", extra_flags };
    }

    let top = candidates[0]!;
    let match_type: MatchResult["match_type"] = top.score >= 0.9 ? "EXACT" : "EXACT";

    if (parsed.brand && !brandAgrees(parsed.brand, top.sku)) {
      const sameBrand = candidates.find((c) => brandAgrees(parsed.brand!, c.sku));
      if (sameBrand) top = sameBrand;
    }

    // Equivalent path: requested brand missing from top hit.
    if (parsed.brand && !brandAgrees(parsed.brand, top.sku)) {
      const allowed = this.equivalents.find(
        (eq) =>
          normalizeMpn(eq.target_mpn) === normalizeMpn(top.sku.manufacturer_part_number) &&
          eq.mount_compatible,
      );
      if (allowed) {
        match_type = "EQUIVALENT";
        extra_flags.push("EQUIVALENT_SUGGESTED");
      }
    }

    if (top.score < 0.55) {
      return { parsed, top: null, candidates, match_type: "UNMATCHED", extra_flags };
    }

    if (top.score < 0.9) extra_flags.push("AMBIGUOUS_MATCH");

    return {
      parsed,
      top,
      candidates: candidates.slice(0, 3),
      match_type,
      extra_flags,
    };
  }

  /**
   * Hard guardrail: never auto-swap incompatible busbar families (QO vs QP).
   */
  isMountCompatible(source: EnrichedSkuRecord, target: EnrichedSkuRecord): boolean {
    if (source.category !== "breaker" || target.category !== "breaker") return true;
    const a = source.structured_specs.busbar_family;
    const b = target.structured_specs.busbar_family;
    if (!a || !b) return false;
    return a === b;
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
        reason: eq.compatibility_notes,
      });
      if (out.length >= limit) break;
    }
    return out;
  }
}

function guessMpn(raw: string, parsed: ParsedQuery): string | null {
  const text = raw.toUpperCase();
  const qo = text.match(/\b(QO[B]?\d{3,4})\b/);
  if (qo) return qo[1]!;
  if (parsed.specs.series === "QO" && parsed.specs.amps) {
    const poles = parsed.specs.poles ?? 1;
    return `QO${poles}${parsed.specs.amps}`;
  }
  if ((parsed.brand === "SIEMENS" || parsed.specs.series === "QP") && parsed.specs.amps) {
    const poles = parsed.specs.poles ?? 1;
    return `Q${poles}${parsed.specs.amps}`;
  }
  const explicit = text.match(/\b([A-Z]{1,5}-?[A-Z0-9]{2,}-?[A-Z0-9-]*)\b/);
  if (explicit && /\d/.test(explicit[1]!)) return explicit[1]!;
  return null;
}

function attributeBoost(parsed: ParsedQuery, sku: EnrichedSkuRecord): number {
  let boost = 0;
  if (parsed.category && sku.category === parsed.category) boost += 0.12;
  if (parsed.brand && brandAgrees(parsed.brand, sku)) boost += 0.1;
  if (parsed.specs.amps && sku.structured_specs.amps === parsed.specs.amps) boost += 0.08;
  if (parsed.specs.poles && sku.structured_specs.poles === parsed.specs.poles) boost += 0.06;
  if (parsed.specs.gauge_awg && sku.structured_specs.gauge_awg === parsed.specs.gauge_awg) boost += 0.1;
  if (parsed.specs.color && sku.structured_specs.color === parsed.specs.color) boost += 0.06;
  if (parsed.specs.series && sku.structured_specs.series === parsed.specs.series) boost += 0.08;
  if (parsed.wants_roll && sku.selling_uom === "RLL100") boost += 0.08;
  else if (parsed.uom && sku.selling_uom === parsed.uom) boost += 0.05;
  if (parsed.specs.conduit_inches && sku.structured_specs.conduit_inches === parsed.specs.conduit_inches) {
    boost += 0.08;
  }
  if (/-DUP\d+$/.test(sku.erp_sku_id)) boost -= 0.04;
  return boost;
}

function attributeCompatible(parsed: ParsedQuery, sku: EnrichedSkuRecord): boolean {
  if (parsed.category && sku.category !== parsed.category && parsed.category !== "other") {
    // Canaleta is tagged conduit in catalog.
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
  return true;
}

function brandAgrees(brand: string, sku: EnrichedSkuRecord): boolean {
  const blob = `${sku.canonical_brand} ${sku.brand_raw}`.toUpperCase();
  if (brand === "SCHNEIDER") return blob.includes("SCHNEIDER") || blob.includes("SQUARE") || blob.includes("SQD");
  if (brand === "EATON") return blob.includes("EATON") || blob.includes("BUSSMANN");
  return blob.includes(brand);
}

function preferCanonical(a: EnrichedSkuRecord, b: EnrichedSkuRecord): number {
  const ad = /-DUP\d+$/.test(a.erp_sku_id) ? 1 : 0;
  const bd = /-DUP\d+$/.test(b.erp_sku_id) ? 1 : 0;
  return ad - bd;
}
