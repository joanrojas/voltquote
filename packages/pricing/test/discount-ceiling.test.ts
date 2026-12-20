import { describe, expect, it } from "vitest";
import type { CanonicalCustomerRecord } from "@voltquote/schema";
import {
  DiscountCeilingError,
  assertDiscountWithinCeiling,
  contractualMaxDiscountPct,
  customerTierMaxDiscountPct,
  effectiveMaxDiscountPct,
  evaluateDiscountCeiling,
} from "../src/index.js";

const tablerista: CanonicalCustomerRecord = {
  erp_customer_id: "CLI-0482",
  rfc: "TEI180512AB9",
  legal_name: "Tableros Eléctricos Industriales del Norte S.A. de C.V.",
  segment: "TABLERISTA",
  price_list_code: "TIER_TABLERISTA_A",
  default_discount_pct: 22,
  brand_discounts: { SCHNEIDER: 32, SIEMENS: 30, VIAKON: 16 },
  credit_status: "ACTIVE",
  payment_terms_days: 30,
};

const mostrador: CanonicalCustomerRecord = {
  ...tablerista,
  erp_customer_id: "CLI-0101",
  segment: "MOSTRADOR",
  price_list_code: "TIER_MOSTRADOR",
  default_discount_pct: 5,
  brand_discounts: { SCHNEIDER: 8, SIEMENS: 8, VIAKON: 4 },
};

describe("customer-tier discount ceilings", () => {
  it("uses Decimal contractual max from default and brand discounts", () => {
    expect(contractualMaxDiscountPct(tablerista).toString()).toBe("32");
    expect(customerTierMaxDiscountPct(tablerista).toString()).toBe("35");
    expect(customerTierMaxDiscountPct(mostrador).toString()).toBe("10");
  });

  it("allows contractual Schneider 32% for a tablerista and rejects 40%", () => {
    expect(
      assertDiscountWithinCeiling({ customer: tablerista, requested_pct: 32 }),
    ).toBe(32);
    expect(() =>
      assertDiscountWithinCeiling({ customer: tablerista, requested_pct: 40 }),
    ).toThrow(DiscountCeilingError);
  });

  it("rejects mostrador discounts above the 10% tier ceiling", () => {
    const check = evaluateDiscountCeiling({ customer: mostrador, requested_pct: 12 });
    expect(check.ok).toBe(false);
    expect(check.max_discount_pct).toBe(10);
  });

  it("adds the user override on top of the tier ceiling without exceeding 99.99", () => {
    expect(effectiveMaxDiscountPct(mostrador, 3).toString()).toBe("13");
    expect(
      assertDiscountWithinCeiling({
        customer: mostrador,
        requested_pct: 13,
        extra_override_pct: 3,
      }),
    ).toBe(13);
    expect(() =>
      assertDiscountWithinCeiling({
        customer: mostrador,
        requested_pct: 13.01,
        extra_override_pct: 3,
      }),
    ).toThrow(DiscountCeilingError);
  });

  it("rejects out-of-range discount values before ceiling comparison", () => {
    expect(() =>
      evaluateDiscountCeiling({ customer: tablerista, requested_pct: -1 }),
    ).toThrow(/fuera de rango/);
    expect(() =>
      evaluateDiscountCeiling({ customer: tablerista, requested_pct: 100 }),
    ).toThrow(/fuera de rango/);
  });
});
