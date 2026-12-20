import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type {
  BrandEquivalent,
  CanonicalCustomerRecord,
  CanonicalPriceRecord,
  CanonicalStockRecord,
  GoldenRfq,
  TrafficLight,
} from "@voltquote/schema";
import { DEFAULT_FX_USD_MXN } from "@voltquote/schema";
import { priceLine, priceQuote } from "@voltquote/pricing";
import { generateSandbox, type CatalogSku } from "@voltquote/sandbox";
import { enrichCatalog } from "./enrich.js";
import { extractExcelBom, extractWhatsAppLines } from "./extract.js";
import { HybridSkuMatcher } from "./match.js";

const NOW = new Date("2026-12-20T12:00:00-06:00");

export interface EvalScorecard {
  rfq_count: number;
  line_count: number;
  line_recall: number;
  top1_accuracy: number;
  top3_accuracy: number;
  uom_error_rate: number;
  pricing_uom_error_rate: number;
  traffic_light_precision: Record<TrafficLight, number>;
  traffic_light_overall_precision: number;
  unmatched_lines: number;
}

export async function runEval(dataDir: string): Promise<EvalScorecard> {
  if (!existsSync(join(dataDir, "golden_rfqs.json"))) {
    await generateSandbox({ outDir: dataDir });
  }

  const skus = readJsonl<CatalogSku>(join(dataDir, "skus.jsonl"));
  const prices = readJsonl<CanonicalPriceRecord>(join(dataDir, "prices.jsonl"));
  const stock = readJsonl<CanonicalStockRecord>(join(dataDir, "stock.jsonl"));
  const customers = readJsonl<CanonicalCustomerRecord>(join(dataDir, "customers.jsonl"));
  const equivalents = JSON.parse(readFileSync(join(dataDir, "brand_equivalents.json"), "utf8")) as BrandEquivalent[];
  const goldens = JSON.parse(readFileSync(join(dataDir, "golden_rfqs.json"), "utf8")) as GoldenRfq[];

  const enriched = enrichCatalog(skus);
  const matcher = new HybridSkuMatcher(enriched, equivalents);
  const priceBySku = new Map(prices.map((p) => [p.erp_sku_id, p]));
  const skuById = new Map(skus.map((s) => [s.erp_sku_id, s]));
  const stockBySku = group(stock);
  const customerById = new Map(customers.map((c) => [c.erp_customer_id, c]));

  let goldLines = 0;
  let extractedLines = 0;
  let top1 = 0;
  let top3 = 0;
  let scoredMatchLines = 0;
  let uomErrors = 0;
  let uomChecked = 0;
  let pricingUomErrors = 0;
  let pricingChecked = 0;
  let unmatched = 0;
  const lightHits: Record<TrafficLight, { hit: number; pred: number }> = {
    GREEN: { hit: 0, pred: 0 },
    YELLOW: { hit: 0, pred: 0 },
    RED: { hit: 0, pred: 0 },
  };
  let lightCorrect = 0;
  let lightTotal = 0;

  for (const rfq of goldens) {
    const extracted =
      rfq.source_kind === "EXCEL" && rfq.excel_path
        ? await extractExcelBom(resolve(dataDir, rfq.excel_path))
        : extractWhatsAppLines(rfq.raw_message ?? rfq.lines.map((l) => l.raw_text).join("\n"));

    goldLines += rfq.lines.length;
    extractedLines += Math.min(extracted.length, rfq.lines.length);
    const customer = customerById.get(rfq.customer_erp_id)!;

    for (const gold of rfq.lines) {
      const extractedLine =
        extracted.find((e) => e.raw_text === gold.raw_text) ?? extracted[gold.line_number - 1];
      const raw = extractedLine?.raw_text ?? gold.raw_text;
      const match = matcher.match(raw);
      const predictedIds = match.candidates.map((c) => c.sku.erp_sku_id);
      if (match.top) predictedIds.unshift(match.top.sku.erp_sku_id);

      if (gold.expected_erp_sku_id) {
        scoredMatchLines += 1;
        if (match.top?.sku.erp_sku_id === gold.expected_erp_sku_id) top1 += 1;
        if (predictedIds.slice(0, 3).includes(gold.expected_erp_sku_id)) top3 += 1;
      } else if (!match.top) {
        top1 += 1;
        top3 += 1;
        scoredMatchLines += 1;
      } else {
        scoredMatchLines += 1;
      }

      if (!match.top) unmatched += 1;

      // Deterministic pricing on GROUND TRUTH sku — UoM/arithmetic must be 0% error.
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
      }

      // Matcher-side UoM: if Top-1 SKU is correct, quoted UoM/qty must match.
      if (match.top && gold.expected_erp_sku_id === match.top.sku.erp_sku_id && gold.expected_quoted_qty !== null) {
        const sku = skuById.get(match.top.sku.erp_sku_id)!;
        const price = priceBySku.get(sku.erp_sku_id)!;
        const qty = extractedLine?.parsed_qty ?? gold.requested_qty;
        const uom = extractedLine?.parsed_uom ?? gold.requested_uom;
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

        lightTotal += 1;
        lightHits[priced.traffic_light].pred += 1;
        if (priced.traffic_light === gold.expected_traffic_light) {
          lightCorrect += 1;
          lightHits[gold.expected_traffic_light].hit += 1;
        }
      } else if (!gold.expected_erp_sku_id) {
        lightTotal += 1;
        const predicted: TrafficLight = "RED";
        lightHits[predicted].pred += 1;
        if (gold.expected_traffic_light === "RED") {
          lightCorrect += 1;
          lightHits.RED.hit += 1;
        }
      }
    }

    // Quote-level arithmetic check using ground-truth SKUs.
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

  return {
    rfq_count: goldens.length,
    line_count: goldLines,
    line_recall: goldLines === 0 ? 0 : extractedLines / goldLines,
    top1_accuracy: scoredMatchLines === 0 ? 0 : top1 / scoredMatchLines,
    top3_accuracy: scoredMatchLines === 0 ? 0 : top3 / scoredMatchLines,
    uom_error_rate: uomChecked === 0 ? 0 : uomErrors / uomChecked,
    pricing_uom_error_rate: pricingChecked === 0 ? 0 : pricingUomErrors / pricingChecked,
    traffic_light_precision: {
      GREEN: precision("GREEN"),
      YELLOW: precision("YELLOW"),
      RED: precision("RED"),
    },
    traffic_light_overall_precision: lightTotal === 0 ? 0 : lightCorrect / lightTotal,
    unmatched_lines: unmatched,
  };
}

export function formatScorecard(card: EvalScorecard): string {
  const pct = (n: number) => `${(n * 100).toFixed(1)}%`;
  return [
    "VoltQuote MX — Wave 1 Eval Scorecard",
    "===================================",
    `Golden RFQs:              ${card.rfq_count}`,
    `Gold lines:               ${card.line_count}`,
    `Line recall:              ${pct(card.line_recall)}`,
    `Top-1 SKU accuracy:       ${pct(card.top1_accuracy)}`,
    `Top-3 SKU accuracy:       ${pct(card.top3_accuracy)}`,
    `Matcher UoM error rate:   ${pct(card.uom_error_rate)}`,
    `Pricing UoM/arith errors: ${pct(card.pricing_uom_error_rate)}`,
    `Traffic-light precision:  G ${pct(card.traffic_light_precision.GREEN)} | Y ${pct(card.traffic_light_precision.YELLOW)} | R ${pct(card.traffic_light_precision.RED)}`,
    `Traffic-light overall:    ${pct(card.traffic_light_overall_precision)}`,
    `Unmatched lines:          ${card.unmatched_lines}`,
  ].join("\n");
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
