import type {
  CanonicalCustomerRecord,
  CanonicalPriceRecord,
  CanonicalSkuRecord,
  CanonicalStockRecord,
  MatchType,
  QuoteLineFlag,
} from "@voltquote/schema";
import { DEFAULT_COPPER_TTL_HOURS, IVA_RATE } from "@voltquote/schema";
import {
  applyDiscount,
  assertDiscountWithinCeiling,
  computeIva,
  copperAgeHours,
  marginPct,
  money2,
  priceLine,
  priceQuote,
  toNumber,
  trafficLightFor,
  type PricedLine,
  type PricingContext,
} from "@voltquote/pricing";
import { SANDBOX_NOW_ISO } from "./types";

/** Frozen sandbox clock for deterministic unit tests. Runtime quoting uses `runtimeNow()`. */
export function sandboxNow(): Date {
  return new Date(SANDBOX_NOW_ISO);
}

export function runtimeNow(now?: Date): Date {
  return now ?? new Date();
}

export function pricingContext(
  fxUsdMxn: number,
  copperTtlHours = DEFAULT_COPPER_TTL_HOURS,
  now?: Date,
): PricingContext {
  return {
    fx_usd_mxn: fxUsdMxn,
    copper_ttl_hours: copperTtlHours,
    now: runtimeNow(now),
    iva_rate: IVA_RATE,
  };
}

export interface BridgePriceInput {
  sku: CanonicalSkuRecord;
  price: CanonicalPriceRecord;
  customer: CanonicalCustomerRecord;
  stock: CanonicalStockRecord[];
  requested_qty: number;
  requested_uom: string;
  category?: string;
  match_confidence?: number;
  match_type?: MatchType;
  extra_flags?: QuoteLineFlag[];
  discount_pct?: number;
  extra_discount_override_pct?: number;
  pack_size_override?: number | null;
}

/**
 * Server-only pricing. All money, UoM, copper TTL, FX, IVA, and margin
 * math goes through @voltquote/pricing. Optional discount overrides reuse
 * applyDiscount / marginPct / computeIva from the same package.
 */
export function priceMatchedLine(input: BridgePriceInput, ctx: PricingContext): PricedLine {
  const priced = priceLine(
    {
      sku: input.sku,
      price: input.price,
      customer: input.customer,
      stock: input.stock,
      requested_qty: input.requested_qty,
      requested_uom: input.requested_uom,
      category: input.category,
      match_confidence: input.match_confidence,
      match_type: input.match_type,
      extra_flags: input.extra_flags,
      pack_size_override: input.pack_size_override,
    },
    ctx,
  );

  if (input.discount_pct === undefined || input.discount_pct === priced.discount_pct) {
    return priced;
  }

  const allowedDiscount = assertDiscountWithinCeiling({
    customer: input.customer,
    requested_pct: input.discount_pct,
    extra_override_pct: input.extra_discount_override_pct ?? 0,
  });
  const unitNet = applyDiscount(priced.unit_list_price_mxn, allowedDiscount);
  const lineSubtotal = unitNet.mul(priced.quoted_qty);
  const lineMargin = marginPct(unitNet, priced.unit_cost_mxn);
  const iva = computeIva(lineSubtotal, ctx.iva_rate ?? IVA_RATE);
  const flags: QuoteLineFlag[] = priced.flags.filter((flag) => flag !== "BELOW_MARGIN_FLOOR");
  if (lineMargin.lt(priced.min_margin_pct)) flags.push("BELOW_MARGIN_FLOOR");
  const uniqueFlags = [...new Set(flags)];
  const traffic = trafficLightFor(uniqueFlags, input.match_type ?? "EXACT", priced.uom_error);

  return {
    ...priced,
    discount_pct: allowedDiscount,
    unit_net_price: unitNet.toNumber(),
    line_subtotal: toNumber(money2(lineSubtotal)),
    line_iva: iva.iva_amount.toNumber(),
    line_total_with_iva: iva.grand_total.toNumber(),
    line_margin_pct: lineMargin.toNumber(),
    flags: uniqueFlags,
    traffic_light: traffic,
    lock_reason: uniqueFlags.includes("BELOW_MARGIN_FLOOR")
      ? "Margen por debajo del piso — requiere override de supervisor"
      : priced.lock_reason,
  };
}

export function aggregateActiveLines(lines: PricedLine[], ctx: PricingContext) {
  return priceQuote(lines, ctx);
}

export function copperAge(priceUpdatedAt: string, now?: Date): number {
  return copperAgeHours(priceUpdatedAt, runtimeNow(now));
}

export function recommendedValidUntil(hasCopper: boolean, now?: Date): string {
  const days = hasCopper ? 2 : 7;
  const until = new Date(runtimeNow(now).getTime() + days * 24 * 3_600_000);
  return until.toISOString().slice(0, 10);
}
