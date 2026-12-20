import type { CanonicalCustomerRecord } from "@voltquote/schema";
import { D, Decimal, pct2, toNumber } from "./decimal.js";

/**
 * Per-customer-tier discount ceilings. Values are at least the contractual
 * brand/default discounts for that price list so listed quotes still price.
 * All comparisons use Decimal — never LLM or IEEE floats.
 */
export const CUSTOMER_TIER_MAX_DISCOUNT_PCT: Record<string, string> = {
  TIER_MOSTRADOR: "10",
  TIER_ELECTRICISTA: "22",
  TIER_CONTRATISTA: "28",
  TIER_TABLERISTA_A: "35",
  TIER_INDUSTRIAL_MRO: "32",
};

const ABSOLUTE_MAX_DISCOUNT_PCT = D("99.99");

export class DiscountCeilingError extends Error {
  readonly code = "DISCOUNT_CEILING_EXCEEDED";
  readonly requested_pct: number;
  readonly max_discount_pct: number;

  constructor(requestedPct: Decimal.Value, maxDiscountPct: Decimal.Value) {
    const requested = pct2(requestedPct);
    const max = pct2(maxDiscountPct);
    super(
      `Descuento ${requested.toString()}% excede el techo de ${max.toString()}% para este cliente`,
    );
    this.name = "DiscountCeilingError";
    this.requested_pct = toNumber(requested);
    this.max_discount_pct = toNumber(max);
  }
}

export function contractualMaxDiscountPct(customer: CanonicalCustomerRecord): Decimal {
  let max = D(customer.default_discount_pct);
  for (const value of Object.values(customer.brand_discounts)) {
    const pct = D(value);
    if (pct.gt(max)) max = pct;
  }
  return pct2(max);
}

export function customerTierMaxDiscountPct(customer: CanonicalCustomerRecord): Decimal {
  const contractual = contractualMaxDiscountPct(customer);
  const listed = CUSTOMER_TIER_MAX_DISCOUNT_PCT[customer.price_list_code];
  const tier = listed ? D(listed) : contractual.plus(5);
  const ceiling = Decimal.max(contractual, tier);
  return pct2(Decimal.min(ceiling, ABSOLUTE_MAX_DISCOUNT_PCT));
}

export function effectiveMaxDiscountPct(
  customer: CanonicalCustomerRecord,
  extraOverridePct: Decimal.Value = 0,
): Decimal {
  const extra = D(extraOverridePct);
  if (!extra.isFinite() || extra.lt(0)) {
    throw new Error(`Override de descuento inválido: ${String(extraOverridePct)}`);
  }
  return pct2(Decimal.min(customerTierMaxDiscountPct(customer).plus(extra), ABSOLUTE_MAX_DISCOUNT_PCT));
}

export function parseDiscountPct(value: unknown): Decimal {
  if (typeof value !== "number" && typeof value !== "string") {
    throw new Error(`Descuento fuera de rango: ${String(value)}`);
  }
  const pct = D(value);
  if (!pct.isFinite() || pct.lt(0) || pct.gte(100)) {
    throw new Error(`Descuento fuera de rango: ${pct.toString()}`);
  }
  return pct2(pct);
}

export interface DiscountCeilingCheck {
  ok: boolean;
  requested_pct: number;
  max_discount_pct: number;
  tier_max_discount_pct: number;
}

export function evaluateDiscountCeiling(args: {
  customer: CanonicalCustomerRecord;
  requested_pct: Decimal.Value;
  extra_override_pct?: Decimal.Value;
}): DiscountCeilingCheck {
  const requested = parseDiscountPct(args.requested_pct);
  const max = effectiveMaxDiscountPct(args.customer, args.extra_override_pct ?? 0);
  return {
    ok: requested.lte(max),
    requested_pct: toNumber(requested),
    max_discount_pct: toNumber(max),
    tier_max_discount_pct: toNumber(customerTierMaxDiscountPct(args.customer)),
  };
}

export function assertDiscountWithinCeiling(args: {
  customer: CanonicalCustomerRecord;
  requested_pct: Decimal.Value;
  extra_override_pct?: Decimal.Value;
}): number {
  const check = evaluateDiscountCeiling(args);
  if (!check.ok) {
    throw new DiscountCeilingError(check.requested_pct, check.max_discount_pct);
  }
  return check.requested_pct;
}
