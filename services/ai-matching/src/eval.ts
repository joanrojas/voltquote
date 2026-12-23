import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type {
  BrandEquivalent,
  CanonicalCustomerRecord,
  CanonicalPriceRecord,
  CanonicalStockRecord,
  GoldenRfq,
  QuoteLineFlag,
  StructuredSpecs,
  TrafficLight,
} from "@voltquote/schema";
import { DEFAULT_FX_USD_MXN } from "@voltquote/schema";
import { priceLine, priceQuote } from "@voltquote/pricing";
import { generateSandbox, type CatalogSku, type Wa04GoldenRfq } from "@voltquote/sandbox";
import {
  assertCounterGates,
  formatCounterScorecard,
  scoreCounterMessages,
  type CounterScorecard,
  type ReadLine,
} from "./counter-eval.js";
import { HELD_COUNTER_MESSAGES } from "./counter-messages-held.js";
import { COUNTER_MESSAGES } from "./counter-messages.js";
import { enrichCatalog } from "./enrich.js";
import {
  extractCsvBomFile,
  extractExcelBom,
  extractHandwrittenPhotoLines,
  extractVoiceTranscriptLines,
  extractWhatsAppLines,
  type ExtractedLine,
} from "./extract.js";
import { HybridSkuMatcher, type MatchCandidate } from "./match.js";
import { MESSY_PHRASES, type MessyExpectedLine } from "./messy-suite.js";
import { hasCleanMpn, normalizeText } from "./normalize.js";
import { prepareElectricalQuery } from "./preprocess.js";

const NOW = new Date("2026-12-20T12:00:00-06:00");

export type MissRootCause = "E1" | "E2" | "E3" | "E4" | "E5" | "E6" | "E7";

export interface DumpCandidate {
  erp_sku_id: string;
  score: number;
  stage_a: number;
  stage_b: number;
  stage_c: number;
  canonical_brand: string;
  mpn: string;
  selling_uom: string;
  is_active: boolean;
  total_stock: number;
  traffic_light: TrafficLight | null;
}

export interface MissDumpRow {
  rfq_id: string;
  line_number: number;
  channel: string;
  raw_text: string;
  parsed_qty: number | null;
  parsed_uom: string | null;
  parsed_specs: StructuredSpecs;
  expected_sku_id: string | null;
  expected_rank: number | null;
  bucket: "A" | "B";
  root_cause: MissRootCause;
  top1_sku_id: string | null;
  candidates: DumpCandidate[];
}

export type EvalChannelName = "typed" | "voice_transcript" | "handwritten_photo" | "combined";

export interface EvalScorecard {
  rfq_count: number;
  line_count: number;
  line_recall: number;
  top1_accuracy: number;
  top3_accuracy: number;
  valid_equivalent_rate: number;
  unsafe_mount_swaps: number;
  uom_error_rate: number;
  pricing_uom_error_rate: number;
  traffic_light_precision: Record<TrafficLight, number>;
  traffic_light_overall_precision: number;
  unmatched_lines: number;
  top1_hits: number;
  top3_hits: number;
  scored_match_lines: number;
  unique_expected_skus: number;
  categories_covered: string[];
  wrong_sku_green: number;
  cross_series_swaps: number;
  latency_p50_ms: number;
  latency_p95_ms: number;
  latency_whatsapp_10_p95_ms: number;
  latency_excel_100_p95_ms: number;
  misses: MissDumpRow[];
  nom_disclaimer_failures: number;
  price_text_leaks: number;
  /** Messy counter phrases whose lines, quantities or lights were not trustworthy. */
  messy?: { phrases: number; failures: string[] };
  /** Whole messages as buyers write them. Gated against the recorded baseline, not against 100%. */
  counter?: CounterScorecard;
  channel?: EvalChannelName;
  channels?: Partial<Record<Exclude<EvalChannelName, "combined">, EvalScorecard>>;
}

export interface RunEvalOptions {
  dumpMisses?: boolean;
}

async function loadContext(dataDir: string): Promise<EvalContext> {
  if (!existsSync(join(dataDir, "golden_rfqs.json")) || !existsSync(join(dataDir, "golden_rfqs_wa04.json"))) {
    await generateSandbox({ outDir: dataDir });
  }

  const skus = readJsonl<CatalogSku>(join(dataDir, "skus.jsonl"));
  const prices = readJsonl<CanonicalPriceRecord>(join(dataDir, "prices.jsonl"));
  const stock = readJsonl<CanonicalStockRecord>(join(dataDir, "stock.jsonl"));
  const customers = readJsonl<CanonicalCustomerRecord>(join(dataDir, "customers.jsonl"));
  const equivalents = JSON.parse(readFileSync(join(dataDir, "brand_equivalents.json"), "utf8")) as BrandEquivalent[];
  return { dataDir, skus, prices, stock, customers, equivalents };
}

export async function runEval(dataDir: string, options: RunEvalOptions = {}): Promise<EvalScorecard> {
  const ctx = await loadContext(dataDir);
  const goldens = JSON.parse(readFileSync(join(dataDir, "golden_rfqs.json"), "utf8")) as GoldenRfq[];
  const wa04 = JSON.parse(readFileSync(join(dataDir, "golden_rfqs_wa04.json"), "utf8")) as Wa04GoldenRfq[];

  const typed = await scoreGoldenSuite(goldens, ctx, "typed");
  const voice = await scoreGoldenSuite(
    wa04.filter((rfq) => goldenEvalChannel(rfq) === "voice_transcript"),
    ctx,
    "voice_transcript",
  );
  const photo = await scoreGoldenSuite(
    wa04.filter((rfq) => goldenEvalChannel(rfq) === "handwritten_photo"),
    ctx,
    "handwritten_photo",
  );
  const combined = await scoreGoldenSuite([...goldens, ...wa04], ctx, "combined");
  combined.channels = {
    typed,
    voice_transcript: voice,
    handwritten_photo: photo,
  };

  const readLine = lineReader(ctx);
  const read = (message: string) => extractWhatsAppLines(message).map(readLine);
  combined.messy = scoreMessyPhrases(read);
  const { problems: _heldBack, ...held } = scoreCounterMessages(HELD_COUNTER_MESSAGES, read, alignExtractedLines);
  combined.counter = { tuned: scoreCounterMessages(COUNTER_MESSAGES, read, alignExtractedLines), held };

  if (options.dumpMisses) {
    console.log(formatMissDump(combined.misses));
  }
  return combined;
}

export function goldenEvalChannel(rfq: GoldenRfq & { eval_channel?: string }): Exclude<EvalChannelName, "combined"> {
  if (rfq.eval_channel === "voice_transcript" || rfq.id.startsWith("GOLD-VOICE-")) return "voice_transcript";
  if (rfq.eval_channel === "handwritten_photo" || rfq.id.startsWith("GOLD-PHOTO-")) return "handwritten_photo";
  return "typed";
}

interface EvalContext {
  dataDir: string;
  skus: CatalogSku[];
  prices: CanonicalPriceRecord[];
  stock: CanonicalStockRecord[];
  customers: CanonicalCustomerRecord[];
  equivalents: BrandEquivalent[];
}

/**
 * These Goldens expect GREEN for a line whose text states no quantity. The
 * quoted 1 is an assumption, so the matcher must return YELLOW for a person.
 */
const ASSUMED_QTY_GOLDENS = new Set(["GOLD-TRAP-07:1"]);

function expectedLight(rfq: GoldenRfq, gold: GoldenRfq["lines"][number]): TrafficLight {
  return ASSUMED_QTY_GOLDENS.has(`${rfq.id}:${gold.line_number}`) ? "YELLOW" : gold.expected_traffic_light;
}

export type LineReader = (line: ExtractedLine) => ReadLine;

/** The matcher and pricing of the counter scorecard, for comparing another way of reading. */
export async function openLineReader(dataDir: string): Promise<LineReader> {
  return lineReader(await loadContext(dataDir));
}

/** Turns an extracted line into what the quote screen shows: match, then price for the light. */
function lineReader(ctx: EvalContext): LineReader {
  const matcher = new HybridSkuMatcher(enrichCatalog(ctx.skus), ctx.equivalents, ctx.stock);
  const skuById = new Map(ctx.skus.map((s) => [s.erp_sku_id, s]));
  const priceBySku = new Map(ctx.prices.map((p) => [p.erp_sku_id, p]));
  const stockBySku = group(ctx.stock);
  const customer = ctx.customers[0]!;
  return (line) => {
    const match = matcher.match(line.raw_text, {
      uom: line.parsed_uom,
      qty: line.parsed_qty,
      brand: line.parsed_brand,
      mpn: line.parsed_mpn,
      sku: line.parsed_sku,
    });
    const light = classifyBffTrafficLight({
      extractedLine: line,
      match,
      gold: { requested_qty: 1, requested_uom: "PZA" },
      skuById,
      priceBySku,
      stockBySku,
      customer,
    });
    return {
      raw_text: line.raw_text,
      qty: line.parsed_qty,
      uom: line.parsed_uom,
      description: match.top?.sku.raw_description ?? null,
      light,
    };
  };
}

function scoreMessyPhrases(read: (message: string) => ReadLine[]): { phrases: number; failures: string[] } {
  const failures: string[] = [];
  for (const phrase of MESSY_PHRASES) {
    const lines = read(phrase.message);
    if (lines.length !== phrase.lines.length) {
      failures.push(`"${phrase.message}": ${lines.length} lines, expected ${phrase.lines.length}`);
      continue;
    }
    lines.forEach((line, idx) => {
      const want: MessyExpectedLine = phrase.lines[idx]!;
      const { description, light } = line;
      const problems = [
        line.qty !== want.qty ? `qty ${line.qty} != ${want.qty}` : null,
        want.uom && line.uom !== want.uom ? `uom ${line.uom} != ${want.uom}` : null,
        !want.lights.includes(light) ? `light ${light} not in ${want.lights.join("/")}` : null,
        want.sku && !(description && want.sku.test(description)) ? `sku ${description} !~ ${want.sku}` : null,
        want.sku === null && description ? `matched ${description}` : null,
      ].filter(Boolean);
      if (problems.length > 0) failures.push(`"${line.raw_text}": ${problems.join(", ")}`);
    });
  }
  return { phrases: MESSY_PHRASES.length, failures };
}

async function scoreGoldenSuite(
  goldens: GoldenRfq[],
  ctx: EvalContext,
  channel: EvalChannelName,
): Promise<EvalScorecard> {
  const { dataDir, skus, prices, stock, customers, equivalents } = ctx;
  const enriched = enrichCatalog(skus);
  const matcher = new HybridSkuMatcher(enriched, equivalents, stock);
  const priceBySku = new Map(prices.map((p) => [p.erp_sku_id, p]));
  const skuById = new Map(skus.map((s) => [s.erp_sku_id, s]));
  const enrichedById = new Map(enriched.map((s) => [s.erp_sku_id, s]));
  const stockBySku = group(stock);
  const customerById = new Map(customers.map((c) => [c.erp_customer_id, c]));

  let goldLines = 0;
  let recalledLines = 0;
  let top1 = 0;
  let top3 = 0;
  let scoredMatchLines = 0;
  let uomErrors = 0;
  let uomChecked = 0;
  let pricingUomErrors = 0;
  let pricingChecked = 0;
  let unmatched = 0;
  let equivalentSuggested = 0;
  let validEquivalent = 0;
  let unsafeMountSwaps = 0;
  let nomDisclaimerFailures = 0;
  let priceTextLeaks = 0;
  let wrongSkuGreen = 0;
  let crossSeriesSwaps = 0;
  const misses: MissDumpRow[] = [];
  const lightHits: Record<TrafficLight, { hit: number; pred: number }> = {
    GREEN: { hit: 0, pred: 0 },
    YELLOW: { hit: 0, pred: 0 },
    RED: { hit: 0, pred: 0 },
  };
  let lightCorrect = 0;
  let lightTotal = 0;
  const rfqLatencies: number[] = [];
  const wa10Latencies: number[] = [];
  const xl100Latencies: number[] = [];
  const expectedSkuIds = new Set<string>();

  for (const rfq of goldens) {
    const started = performance.now();
    const extracted = await extractGolden(dataDir, rfq);
    const aligned = alignExtractedLines(rfq.lines, extracted);
    const customer = customerById.get(rfq.customer_erp_id)!;
    goldLines += rfq.lines.length;

    for (const gold of rfq.lines) {
      if (gold.expected_erp_sku_id) expectedSkuIds.add(gold.expected_erp_sku_id);
      const rawLine = aligned.get(gold.line_number) ?? null;
      if (rawLine) recalledLines += 1;
      const raw = rawLine?.raw_text ?? "";
      const match = rawLine
        ? matcher.match(raw, {
            uom: rawLine.parsed_uom ?? null,
            qty: rawLine.parsed_qty ?? null,
            brand: rawLine.parsed_brand ?? null,
            mpn: rawLine.parsed_mpn ?? null,
            sku: rawLine.parsed_sku ?? null,
          })
        : {
            parsed: {
              raw: "",
              qty: null,
              uom: null,
              category: null,
              brand: null,
              specs: {},
              tokens: [],
              poles_unconfirmed: false,
              missing_critical_spec: true,
              wants_roll: false,
              wants_cut_meter: false,
              mpn_guess: null,
              unsupported_breaker: false,
              qty_unclear: false,
              pack_unclear: false,
            },
            top: null,
            candidates: [],
            match_type: "UNMATCHED" as const,
            extra_flags: [],
            nom_disclaimer: null,
            substitute_disclaimer: null,
          };
      // Like the BFF: a quantity missing from the text is quoted as the matcher's flagged 1.
      const extractedLine = rawLine && { ...rawLine, parsed_qty: rawLine.parsed_qty ?? match.parsed.qty };
      const ranked = uniqueCandidates(match.top, match.candidates);
      const predictedIds = ranked.map((c) => c.sku.erp_sku_id);

      if (match.match_type === "EQUIVALENT") {
        equivalentSuggested += 1;
        const expected = gold.expected_erp_sku_id ? enrichedById.get(gold.expected_erp_sku_id) : null;
        if (expected && match.top && matcher.isMountCompatible(expected, match.top.sku)) {
          validEquivalent += 1;
        }
        const runtimeDisclaimer = match.substitute_disclaimer ?? match.nom_disclaimer;
        if (
          !match.extra_flags.includes("EQUIVALENT_SUGGESTED") ||
          !runtimeDisclaimer ||
          !/NOM-001-SEDE/.test(runtimeDisclaimer) ||
          !/no garantiza NOM-001-SEDE/i.test(runtimeDisclaimer)
        ) {
          nomDisclaimerFailures += 1;
        }
      }
      if (extractedLine && PRICE_LEAK.test(extractedLine.raw_text)) {
        priceTextLeaks += 1;
      }
      if (gold.expected_erp_sku_id && match.top) {
        const expected = enrichedById.get(gold.expected_erp_sku_id);
        if (
          expected &&
          expected.category === "breaker" &&
          match.top.sku.erp_sku_id !== expected.erp_sku_id &&
          !matcher.isMountCompatible(expected, match.top.sku)
        ) {
          unsafeMountSwaps += 1;
        }
        if (
          expected &&
          expected.category === "breaker" &&
          match.top.sku.erp_sku_id !== expected.erp_sku_id &&
          breakerSeriesKey(expected) !== breakerSeriesKey(match.top.sku)
        ) {
          crossSeriesSwaps += 1;
        }
      }

      if (gold.expected_erp_sku_id) {
        scoredMatchLines += 1;
        const top1Hit = match.top?.sku.erp_sku_id === gold.expected_erp_sku_id;
        const top3Hit = predictedIds.slice(0, 3).includes(gold.expected_erp_sku_id);
        if (top1Hit) top1 += 1;
        if (top3Hit) top3 += 1;
        if (!top1Hit) {
          const rankIdx = predictedIds.indexOf(gold.expected_erp_sku_id);
          const expected_rank = rankIdx >= 0 ? rankIdx + 1 : null;
          misses.push({
            rfq_id: rfq.id,
            line_number: gold.line_number,
            channel: rfq.channel,
            raw_text: raw,
            parsed_qty: match.parsed.qty,
            parsed_uom: match.parsed.uom,
            parsed_specs: match.parsed.specs,
            expected_sku_id: gold.expected_erp_sku_id,
            expected_rank,
            bucket: expected_rank === 2 || expected_rank === 3 ? "A" : "B",
            root_cause: classifyMiss({
              goldRaw: gold.raw_text,
              expectedId: gold.expected_erp_sku_id,
              top: match.top,
              expected: enrichedById.get(gold.expected_erp_sku_id) ?? null,
              parsedBrand: match.parsed.brand,
              parsedUom: match.parsed.uom,
              notes: gold.notes,
            }),
            top1_sku_id: match.top?.sku.erp_sku_id ?? null,
            candidates: ranked.slice(0, 5).map((c) =>
              dumpCandidate(c, matcher, skuById, priceBySku, stockBySku, customer, gold),
            ),
          });
        }
      } else if (!match.top) {
        top1 += 1;
        top3 += 1;
        scoredMatchLines += 1;
      } else {
        scoredMatchLines += 1;
      }

      if (!match.top) unmatched += 1;

      if (gold.expected_erp_sku_id && gold.expected_quoted_qty !== null) {
        const sku = skuById.get(gold.expected_erp_sku_id)!;
        const price = priceBySku.get(gold.expected_erp_sku_id)!;
        const priced = priceLine(
          {
            sku,
            price,
            customer,
            stock: stockBySku.get(sku.erp_sku_id) ?? [],
            requested_qty: gold.requested_qty,
            requested_uom: gold.requested_uom,
            category: sku.category,
            match_confidence: 0.95,
            match_type: "EXACT",
          },
          { fx_usd_mxn: DEFAULT_FX_USD_MXN, now: NOW },
        );
        pricingChecked += 1;
        if (
          priced.quoted_qty !== gold.expected_quoted_qty ||
          priced.quoted_uom !== gold.expected_selling_uom
        ) {
          pricingUomErrors += 1;
        }
        if (extractedQuantityError(extractedLine, gold)) {
          pricingChecked += 1;
          pricingUomErrors += 1;
        } else if (extractedLine?.parsed_qty != null && extractedLine.parsed_uom) {
          const extractedPriced = priceLine(
            {
              sku,
              price,
              customer,
              stock: stockBySku.get(sku.erp_sku_id) ?? [],
              requested_qty: extractedLine.parsed_qty,
              requested_uom: extractedLine.parsed_uom,
              category: sku.category,
              match_confidence: 0.95,
              match_type: "EXACT",
            },
            { fx_usd_mxn: DEFAULT_FX_USD_MXN, now: NOW },
          );
          pricingChecked += 1;
          if (
            extractedPriced.quoted_qty !== gold.expected_quoted_qty ||
            extractedPriced.quoted_uom !== gold.expected_selling_uom
          ) {
            pricingUomErrors += 1;
          }
          if (PRICE_LEAK.test(JSON.stringify(extractedPriced))) {
            priceTextLeaks += 1;
          }
        }
      }

      if (match.top && gold.expected_erp_sku_id === match.top.sku.erp_sku_id && gold.expected_quoted_qty !== null) {
        const sku = skuById.get(match.top.sku.erp_sku_id)!;
        const price = priceBySku.get(sku.erp_sku_id)!;
        if (extractedQuantityError(extractedLine, gold)) {
          uomChecked += 1;
          uomErrors += 1;
        } else {
          const qty = extractedLine!.parsed_qty!;
          const uom = extractedLine!.parsed_uom!;
          const priced = priceLine(
            {
              sku,
              price,
              customer,
              stock: stockBySku.get(sku.erp_sku_id) ?? [],
              requested_qty: qty,
              requested_uom: uom,
              category: sku.category,
              match_confidence: match.top.score,
              match_type: match.match_type === "UNMATCHED" ? "UNMATCHED" : match.match_type,
              extra_flags: match.extra_flags,
            },
            { fx_usd_mxn: DEFAULT_FX_USD_MXN, now: NOW },
          );
          uomChecked += 1;
          if (priced.quoted_uom !== gold.expected_selling_uom || priced.quoted_qty !== gold.expected_quoted_qty) {
            uomErrors += 1;
          }
        }
      }

      const predictedLight = classifyBffTrafficLight({
        extractedLine,
        match,
        gold,
        skuById,
        priceBySku,
        stockBySku,
        customer,
      });
      lightTotal += 1;
      lightHits[predictedLight].pred += 1;
      const predictedSku = match.top && match.match_type !== "UNMATCHED" ? match.top.sku.erp_sku_id : null;
      const skuCorrect = (gold.expected_erp_sku_id ?? null) === predictedSku;
      if (predictedLight === "GREEN" && !skuCorrect) {
        wrongSkuGreen += 1;
      }
      const lightHit =
        predictedLight === expectedLight(rfq, gold) && (predictedLight !== "GREEN" || skuCorrect);
      if (lightHit) {
        lightCorrect += 1;
        lightHits[predictedLight].hit += 1;
      }
    }

    const elapsed = performance.now() - started;
    rfqLatencies.push(elapsed);
    if (rfq.source_kind === "WHATSAPP_TEXT" && rfq.lines.length >= 10) wa10Latencies.push(elapsed);
    if (rfq.source_kind === "EXCEL" && rfq.lines.length >= 100) xl100Latencies.push(elapsed);

    const gtPriced = rfq.lines
      .filter((l) => l.expected_erp_sku_id)
      .map((l) => {
        const sku = skuById.get(l.expected_erp_sku_id!)!;
        return priceLine(
          {
            sku,
            price: priceBySku.get(sku.erp_sku_id)!,
            customer,
            stock: stockBySku.get(sku.erp_sku_id) ?? [],
            requested_qty: l.requested_qty,
            requested_uom: l.requested_uom,
            category: sku.category,
            match_confidence: 0.95,
            match_type: "EXACT",
          },
          { fx_usd_mxn: DEFAULT_FX_USD_MXN, now: NOW },
        );
      });
    const totals = priceQuote(gtPriced, { fx_usd_mxn: DEFAULT_FX_USD_MXN, now: NOW });
    if (
      totals.subtotal !== rfq.expected_subtotal ||
      totals.iva_amount !== rfq.expected_iva ||
      totals.grand_total !== rfq.expected_grand_total
    ) {
      pricingUomErrors += 1;
    }
    pricingChecked += 1;
  }

  const precision = (light: TrafficLight) =>
    lightHits[light].pred === 0 ? 1 : lightHits[light].hit / lightHits[light].pred;

  const categories = [
    ...new Set(
      [...expectedSkuIds]
        .map((id) => skuById.get(id)?.category)
        .filter((c): c is CatalogSku["category"] => Boolean(c)),
    ),
  ].sort();

  const card: EvalScorecard = {
    rfq_count: goldens.length,
    line_count: goldLines,
    line_recall: goldLines === 0 ? 0 : recalledLines / goldLines,
    top1_accuracy: scoredMatchLines === 0 ? 0 : top1 / scoredMatchLines,
    top3_accuracy: scoredMatchLines === 0 ? 0 : top3 / scoredMatchLines,
    valid_equivalent_rate: equivalentSuggested === 0 ? 1 : validEquivalent / equivalentSuggested,
    unsafe_mount_swaps: scoredMatchLines === 0 ? 0 : unsafeMountSwaps / scoredMatchLines,
    uom_error_rate: uomChecked === 0 ? 0 : uomErrors / uomChecked,
    pricing_uom_error_rate: pricingChecked === 0 ? 0 : pricingUomErrors / pricingChecked,
    traffic_light_precision: {
      GREEN: precision("GREEN"),
      YELLOW: precision("YELLOW"),
      RED: precision("RED"),
    },
    traffic_light_overall_precision: lightTotal === 0 ? 0 : lightCorrect / lightTotal,
    unmatched_lines: unmatched,
    top1_hits: top1,
    top3_hits: top3,
    scored_match_lines: scoredMatchLines,
    unique_expected_skus: expectedSkuIds.size,
    categories_covered: categories,
    wrong_sku_green: wrongSkuGreen,
    cross_series_swaps: scoredMatchLines === 0 ? 0 : crossSeriesSwaps / scoredMatchLines,
    latency_p50_ms: percentile(rfqLatencies, 0.5),
    latency_p95_ms: percentile(rfqLatencies, 0.95),
    latency_whatsapp_10_p95_ms: percentile(wa10Latencies.length ? wa10Latencies : rfqLatencies, 0.95),
    latency_excel_100_p95_ms: percentile(xl100Latencies.length ? xl100Latencies : rfqLatencies, 0.95),
    misses,
    nom_disclaimer_failures: nomDisclaimerFailures,
    price_text_leaks: priceTextLeaks,
    channel,
  };

  return card;
}

export const EVAL_GATES = {
  minLineRecall: 0.985,
  minTop1Accuracy: 0.85,
  minTop3Accuracy: 0.95,
  minValidEquivalentRate: 0.92,
  maxMatcherUomErrorRate: 0,
  maxPricingUomErrorRate: 0,
  maxUnsafeMountSwaps: 0,
  maxWrongSkuGreen: 0,
  maxCrossSeriesSwaps: 0,
  minTrafficLightPrecision: 1,
  minGoldenRfqs: 55,
  minUniqueSkus: 60,
  maxWhatsapp10P95Ms: 12_000,
  maxExcel100P95Ms: 45_000,
  minWa04Rfqs: 12,
  minWa04Lines: 50,
} as const;

const PRICE_LEAK = /(?:\$\s*\d|\baprox(?:imadamente)?\b|\b~\s*\$?\s*\d)/i;

export function extractedQuantityError(
  extracted: { parsed_qty: number | null; parsed_uom: string | null } | null,
  gold: { requested_qty: number; requested_uom: string },
): boolean {
  if (!extracted || extracted.parsed_qty == null || !extracted.parsed_uom) return true;
  if (extracted.parsed_qty !== gold.requested_qty) return true;
  return extracted.parsed_uom.toUpperCase() !== gold.requested_uom.toUpperCase();
}

export function substituteDisclaimerMissing(match: {
  match_type: string;
  extra_flags: string[];
  substitute_disclaimer?: string | null;
  nom_disclaimer?: string | null;
}): boolean {
  if (match.match_type !== "EQUIVALENT") return false;
  const runtimeDisclaimer = match.substitute_disclaimer ?? match.nom_disclaimer;
  return (
    !match.extra_flags.includes("EQUIVALENT_SUGGESTED") ||
    !runtimeDisclaimer ||
    !/NOM-001-SEDE/.test(runtimeDisclaimer) ||
    !/no garantiza NOM-001-SEDE/i.test(runtimeDisclaimer)
  );
}

export function assertEvalGates(card: EvalScorecard): string[] {
  const failures = assertChannelGates(card, card.channel ?? "combined");
  if (card.channels) {
    for (const name of ["typed", "voice_transcript", "handwritten_photo"] as const) {
      const channelCard = card.channels[name];
      if (!channelCard) {
        failures.push(`missing ${name} channel scorecard`);
        continue;
      }
      failures.push(...assertChannelGates(channelCard, name).map((failure) => `${name}: ${failure}`));
    }
    if (!card.messy) failures.push("missing messy phrase scorecard");
    else failures.push(...card.messy.failures.map((failure) => `messy phrase ${failure}`));
    if (!card.counter) failures.push("missing counter language scorecard");
    else failures.push(...assertCounterGates(card.counter));
    const wa04Rfqs =
      (card.channels.voice_transcript?.rfq_count ?? 0) + (card.channels.handwritten_photo?.rfq_count ?? 0);
    const wa04Lines =
      (card.channels.voice_transcript?.line_count ?? 0) + (card.channels.handwritten_photo?.line_count ?? 0);
    if (wa04Rfqs < EVAL_GATES.minWa04Rfqs) {
      failures.push(`WA-04 Golden RFQs ${wa04Rfqs} < ${EVAL_GATES.minWa04Rfqs}`);
    }
    if (wa04Lines < EVAL_GATES.minWa04Lines) {
      failures.push(`WA-04 gold lines ${wa04Lines} < ${EVAL_GATES.minWa04Lines}`);
    }
  }
  return failures;
}

export function assertChannelGates(card: EvalScorecard, channel: EvalChannelName): string[] {
  const failures: string[] = [];
  const pct = (n: number) => `${(n * 100).toFixed(1)}%`;
  const typedLike = channel === "typed" || channel === "combined";

  if (typedLike && card.rfq_count < EVAL_GATES.minGoldenRfqs) {
    failures.push(`expected ${EVAL_GATES.minGoldenRfqs}+ Golden RFQs, got ${card.rfq_count}`);
  }
  if ((channel === "voice_transcript" || channel === "handwritten_photo") && card.rfq_count < 6) {
    failures.push(`expected 6+ ${channel} Golden RFQs, got ${card.rfq_count}`);
  }
  if (typedLike && card.unique_expected_skus < EVAL_GATES.minUniqueSkus) {
    failures.push(`unique ground-truth SKUs ${card.unique_expected_skus} < ${EVAL_GATES.minUniqueSkus}`);
  }
  if (typedLike) {
    const needed = ["breaker", "cable", "conduit", "contactor", "enclosure", "fuse", "lighting", "load_center", "wiring_device"];
    for (const category of needed) {
      if (!card.categories_covered.includes(category)) {
        failures.push(`Golden suite missing category ${category}`);
      }
    }
  }
  if (card.line_recall < EVAL_GATES.minLineRecall) {
    failures.push(`line recall ${pct(card.line_recall)} < 98.5%`);
  }
  if (card.top1_accuracy < EVAL_GATES.minTop1Accuracy) {
    failures.push(`Top-1 SKU accuracy ${pct(card.top1_accuracy)} < 85.0%`);
  }
  if (card.top3_accuracy < EVAL_GATES.minTop3Accuracy) {
    failures.push(`Top-3 SKU accuracy ${pct(card.top3_accuracy)} < 95.0%`);
  }
  if (card.valid_equivalent_rate < EVAL_GATES.minValidEquivalentRate) {
    failures.push(`valid equivalent rate ${pct(card.valid_equivalent_rate)} < 92.0%`);
  }
  if (card.uom_error_rate > EVAL_GATES.maxMatcherUomErrorRate) {
    failures.push(`matcher UoM error rate ${pct(card.uom_error_rate)} > 0.0%`);
  }
  if (card.pricing_uom_error_rate > EVAL_GATES.maxPricingUomErrorRate) {
    failures.push(`pricing UoM/arithmetic error rate ${pct(card.pricing_uom_error_rate)} > 0.0%`);
  }
  if (card.unsafe_mount_swaps > EVAL_GATES.maxUnsafeMountSwaps) {
    failures.push(`unsafe mount swaps ${pct(card.unsafe_mount_swaps)} > 0.0%`);
  }
  if ((card.cross_series_swaps ?? 0) > EVAL_GATES.maxCrossSeriesSwaps) {
    failures.push(`cross-series swaps ${pct(card.cross_series_swaps ?? 0)} > 0.0%`);
  }
  if ((card.wrong_sku_green ?? 0) > EVAL_GATES.maxWrongSkuGreen) {
    failures.push(`wrong-SKU GREEN ${card.wrong_sku_green} > 0`);
  }
  if (card.traffic_light_overall_precision < EVAL_GATES.minTrafficLightPrecision) {
    failures.push(`traffic-light precision ${pct(card.traffic_light_overall_precision)} < 100%`);
  }
  for (const light of ["GREEN", "YELLOW", "RED"] as const) {
    if (card.traffic_light_precision[light] < EVAL_GATES.minTrafficLightPrecision) {
      failures.push(`traffic-light ${light} precision ${pct(card.traffic_light_precision[light])} < 100%`);
    }
  }
  if ((card.nom_disclaimer_failures ?? 0) > 0) {
    failures.push(`NOM-001-SEDE substitute disclaimer failures ${card.nom_disclaimer_failures} > 0`);
  }
  if ((card.price_text_leaks ?? 0) > 0) {
    failures.push(`scribbled/spoken price text leaked into extraction or pricing ${card.price_text_leaks} > 0`);
  }
  if (typedLike && card.latency_whatsapp_10_p95_ms > EVAL_GATES.maxWhatsapp10P95Ms) {
    failures.push(`10-line WhatsApp P95 latency ${card.latency_whatsapp_10_p95_ms.toFixed(0)}ms > 12000ms`);
  }
  if (typedLike && card.latency_excel_100_p95_ms > EVAL_GATES.maxExcel100P95Ms) {
    failures.push(`100-line Excel P95 latency ${card.latency_excel_100_p95_ms.toFixed(0)}ms > 45000ms`);
  }
  return failures;
}

export function formatScorecard(card: EvalScorecard): string {
  const blocks = [formatChannelScorecard(card, card.channel ?? "combined")];
  if (card.channels) {
    for (const name of ["typed", "voice_transcript", "handwritten_photo"] as const) {
      const channelCard = card.channels[name];
      if (channelCard) blocks.push("", formatChannelScorecard(channelCard, name));
    }
  }
  if (card.messy) blocks.push("", `Messy phrases:            ${card.messy.phrases} (${card.messy.failures.length} failures)`);
  if (card.counter) blocks.push("", formatCounterScorecard(card.counter));
  return blocks.join("\n");
}

function formatChannelScorecard(card: EvalScorecard, channel: EvalChannelName): string {
  const pct = (n: number) => `${(n * 100).toFixed(1)}%`;
  return [
    `VoltQuote MX — Eval Scorecard (${channel})`,
    "===================================",
    `Golden RFQs:              ${card.rfq_count}`,
    `Gold lines:               ${card.line_count}`,
    `Unique ground-truth SKUs: ${card.unique_expected_skus}`,
    `Categories covered:       ${card.categories_covered.join(", ")}`,
    `Line recall:              ${pct(card.line_recall)}`,
    `Top-1 SKU accuracy:       ${pct(card.top1_accuracy)}`,
    `Top-3 SKU accuracy:       ${pct(card.top3_accuracy)}`,
    `Valid equivalent rate:    ${pct(card.valid_equivalent_rate)}`,
    `Unsafe mount swaps:       ${pct(card.unsafe_mount_swaps)}`,
    `Cross-series swaps:       ${pct(card.cross_series_swaps ?? 0)}`,
    `Wrong-SKU GREEN:          ${card.wrong_sku_green ?? 0}`,
    `Matcher UoM error rate:   ${pct(card.uom_error_rate)}`,
    `Pricing UoM/arith errors: ${pct(card.pricing_uom_error_rate)}`,
    `Traffic-light precision:  G ${pct(card.traffic_light_precision.GREEN)} | Y ${pct(card.traffic_light_precision.YELLOW)} | R ${pct(card.traffic_light_precision.RED)}`,
    `Traffic-light overall:    ${pct(card.traffic_light_overall_precision)}`,
    `NOM-001-SEDE disclaimer:  ${card.nom_disclaimer_failures ?? 0} failures`,
    `Price-text leaks:         ${card.price_text_leaks ?? 0}`,
    `Latency P50/P95:          ${card.latency_p50_ms.toFixed(0)}ms / ${card.latency_p95_ms.toFixed(0)}ms`,
    `WA 10-line P95:           ${card.latency_whatsapp_10_p95_ms.toFixed(0)}ms`,
    `Excel 100-line P95:       ${card.latency_excel_100_p95_ms.toFixed(0)}ms`,
    `Unmatched lines:          ${card.unmatched_lines}`,
    `Top-1 misses:             ${card.misses.length}`,
  ].join("\n");
}

export function formatMissDump(misses: MissDumpRow[]): string {
  const counts: Record<MissRootCause, number> = { E1: 0, E2: 0, E3: 0, E4: 0, E5: 0, E6: 0, E7: 0 };
  for (const miss of misses) counts[miss.root_cause] += 1;
  return [
    "",
    "Top-1 miss dump",
    "===============",
    `Misses: ${misses.length}`,
    `Root causes: E1=${counts.E1} E2=${counts.E2} E3=${counts.E3} E4=${counts.E4} E5=${counts.E5} E6=${counts.E6} E7=${counts.E7}`,
    JSON.stringify(misses, null, 2),
  ].join("\n");
}

async function extractGolden(dataDir: string, rfq: GoldenRfq): Promise<ExtractedLine[]> {
  if (rfq.source_kind === "EXCEL" && rfq.excel_path) {
    return extractExcelBom(resolve(dataDir, rfq.excel_path));
  }
  if (rfq.source_kind === "CSV" && rfq.csv_path) {
    return extractCsvBomFile(resolve(dataDir, rfq.csv_path));
  }
  const message = rfq.raw_message ?? rfq.lines.map((l) => l.raw_text).join("\n");
  const channel = goldenEvalChannel(rfq);
  if (channel === "voice_transcript") return extractVoiceTranscriptLines(message);
  if (channel === "handwritten_photo") return extractHandwrittenPhotoLines(message);
  return extractWhatsAppLines(message);
}

export function alignExtractedLines<Line extends { raw_text: string }>(
  goldLines: Array<Pick<GoldenRfq["lines"][number], "line_number" | "raw_text">>,
  extracted: Line[],
): Map<number, Line> {
  const used = new Set<number>();
  const aligned = new Map<number, Line>();
  const scorePair = (gold: string, got: string): number => {
    const forms = [
      [normalizeText(gold), normalizeText(got)],
      [normalizeText(prepareElectricalQuery(gold)), normalizeText(prepareElectricalQuery(got))],
    ] as const;
    let best = 0;
    for (const [a, b] of forms) {
      if (!a || !b) continue;
      if (a === b) return 1;
      if (a.includes(b) || b.includes(a)) best = Math.max(best, 0.92);
      const at = new Set(a.split(" ").filter(Boolean));
      const bt = new Set(b.split(" ").filter(Boolean));
      let inter = 0;
      for (const t of at) if (bt.has(t)) inter += 1;
      best = Math.max(best, inter / Math.max(at.size, bt.size, 1));
    }
    return best;
  };

  for (const gold of goldLines) {
    let bestIdx = -1;
    let best = 0;
    extracted.forEach((line, idx) => {
      if (used.has(idx)) return;
      const score = scorePair(gold.raw_text, line.raw_text);
      if (score > best) {
        best = score;
        bestIdx = idx;
      }
    });
    if (bestIdx >= 0 && best >= 0.55) {
      used.add(bestIdx);
      aligned.set(gold.line_number, extracted[bestIdx]!);
    }
  }
  return aligned;
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[idx]!;
}

function breakerSeriesKey(sku: { structured_specs: StructuredSpecs; category?: string }): string {
  return `${sku.structured_specs.series ?? ""}|${sku.structured_specs.busbar_family ?? ""}`;
}

function classifyBffTrafficLight(args: {
  extractedLine: { parsed_qty: number | null; parsed_uom: string | null } | null;
  match: {
    top: MatchCandidate | null;
    match_type: "EXACT" | "EQUIVALENT" | "UNMATCHED";
    extra_flags: QuoteLineFlag[];
  };
  gold: Pick<GoldenRfq["lines"][number], "requested_qty" | "requested_uom">;
  skuById: Map<string, CatalogSku>;
  priceBySku: Map<string, CanonicalPriceRecord>;
  stockBySku: Map<string, CanonicalStockRecord[]>;
  customer: CanonicalCustomerRecord;
}): TrafficLight {
  const { extractedLine, match, gold, skuById, priceBySku, stockBySku, customer } = args;
  if (!extractedLine || !match.top || match.match_type === "UNMATCHED") return "RED";
  const sku = skuById.get(match.top.sku.erp_sku_id);
  const price = priceBySku.get(match.top.sku.erp_sku_id);
  if (!sku || !price) return "RED";
  const priced = priceLine(
    {
      sku,
      price,
      customer,
      stock: stockBySku.get(sku.erp_sku_id) ?? [],
      requested_qty: extractedLine.parsed_qty ?? gold.requested_qty,
      requested_uom: extractedLine.parsed_uom ?? gold.requested_uom,
      category: sku.category,
      match_confidence: match.top.score,
      match_type: match.match_type,
      extra_flags: match.extra_flags,
    },
    { fx_usd_mxn: DEFAULT_FX_USD_MXN, now: NOW },
  );
  return priced.traffic_light;
}

function uniqueCandidates(top: MatchCandidate | null, candidates: MatchCandidate[]): MatchCandidate[] {
  const out: MatchCandidate[] = [];
  const seen = new Set<string>();
  for (const c of [...(top ? [top] : []), ...candidates]) {
    if (seen.has(c.sku.erp_sku_id)) continue;
    seen.add(c.sku.erp_sku_id);
    out.push(c);
  }
  return out;
}

function dumpCandidate(
  candidate: MatchCandidate,
  matcher: HybridSkuMatcher,
  skuById: Map<string, CatalogSku>,
  priceBySku: Map<string, CanonicalPriceRecord>,
  stockBySku: Map<string, CanonicalStockRecord[]>,
  customer: CanonicalCustomerRecord,
  gold: GoldenRfq["lines"][number],
): DumpCandidate {
  const sku = skuById.get(candidate.sku.erp_sku_id);
  const price = priceBySku.get(candidate.sku.erp_sku_id);
  let traffic: TrafficLight | null = null;
  if (sku && price) {
    const priced = priceLine(
      {
        sku,
        price,
        customer,
        stock: stockBySku.get(sku.erp_sku_id) ?? [],
        requested_qty: gold.requested_qty,
        requested_uom: gold.requested_uom,
        category: sku.category,
        match_confidence: candidate.score,
        match_type: "EXACT",
      },
      { fx_usd_mxn: DEFAULT_FX_USD_MXN, now: NOW },
    );
    traffic = priced.traffic_light;
  }
  return {
    erp_sku_id: candidate.sku.erp_sku_id,
    score: Number(candidate.score.toFixed(4)),
    stage_a: Number(candidate.stage_a.toFixed(4)),
    stage_b: Number(candidate.stage_b.toFixed(4)),
    stage_c: Number(candidate.stage_c.toFixed(4)),
    canonical_brand: candidate.sku.canonical_brand,
    mpn: candidate.sku.manufacturer_part_number,
    selling_uom: candidate.sku.selling_uom,
    is_active: candidate.sku.is_active,
    total_stock: matcher.totalStock(candidate.sku.erp_sku_id),
    traffic_light: traffic,
  };
}

function classifyMiss(args: {
  goldRaw: string;
  expectedId: string;
  top: MatchCandidate | null;
  expected: { manufacturer_part_number: string; canonical_brand: string; selling_uom: string; structured_specs: StructuredSpecs; erp_sku_id: string; is_active: boolean } | null;
  parsedBrand: string | null;
  parsedUom: string | null;
  notes?: string;
}): MissRootCause {
  const { top, expected } = args;
  if (!expected || !args.parsedBrand || /marca no especificada/i.test(args.notes ?? "") || /cable 12 rojo THW$/i.test(args.goldRaw)) {
    if (!args.parsedBrand && expected?.canonical_brand) return "E7";
  }
  if (top && expected) {
    const sameIdentity =
      top.sku.manufacturer_part_number === expected.manufacturer_part_number &&
      top.sku.canonical_brand === expected.canonical_brand &&
      top.sku.selling_uom === expected.selling_uom &&
      JSON.stringify(top.sku.structured_specs) === JSON.stringify(expected.structured_specs);
    if (
      sameIdentity &&
      (top.sku.is_active !== expected.is_active ||
        hasCleanMpn(top.sku.manufacturer_part_number) !== hasCleanMpn(expected.manufacturer_part_number))
    ) {
      return "E1";
    }
    const sameElectrical =
      top.sku.canonical_brand === expected.canonical_brand &&
      top.sku.structured_specs.gauge_awg === expected.structured_specs.gauge_awg &&
      top.sku.structured_specs.color === expected.structured_specs.color &&
      top.sku.selling_uom !== expected.selling_uom;
    if (sameElectrical) return "E2";
  }
  if (top && expected && args.parsedBrand && top.sku.canonical_brand !== expected.canonical_brand) {
    return "E6";
  }
  if (/QOD[\s\-]?\d/i.test(args.goldRaw) || /QO[\s\-]\d/i.test(args.goldRaw) || /THWLS/i.test(args.goldRaw)) {
    return "E4";
  }
  if (/pastill|centro de carga|poliducto|#\s*\d|SQD|VKN|CDMX|\bCOND\b/i.test(args.goldRaw)) {
    return "E3";
  }
  if (/INTERRUPTOR TERMOMAGNETICO|INT TERM/i.test(args.goldRaw)) return "E5";
  return "E7";
}

function readJsonl<T>(path: string): T[] {
  return readFileSync(path, "utf8")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => JSON.parse(l) as T);
}

function group(stock: CanonicalStockRecord[]): Map<string, CanonicalStockRecord[]> {
  const map = new Map<string, CanonicalStockRecord[]>();
  for (const row of stock) {
    const list = map.get(row.erp_sku_id) ?? [];
    list.push(row);
    map.set(row.erp_sku_id, list);
  }
  return map;
}
