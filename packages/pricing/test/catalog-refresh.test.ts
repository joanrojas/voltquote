import { describe, expect, it } from "vitest";
import {
  catalogAgeHours,
  isCatalogObservationStale,
  isLargePriceJump,
  isManyMissing,
  priceChangePercent,
} from "../src/catalog-refresh.js";

const NOW = new Date("2026-12-20T12:00:00-06:00");

describe("catalog refresh math", () => {
  it("computes list-price jumps with Decimal HALF_UP", () => {
    expect(priceChangePercent(100, 125)).toBe(25);
    expect(priceChangePercent("199.90", "210.00")).toBe(5.05);
    expect(isLargePriceJump(100, 125)).toBe(true);
    expect(isLargePriceJump(100, 124.99)).toBe(false);
    expect(isLargePriceJump(0, 10)).toBe(true);
  });

  it("flags many missing products by count or share of the previous catalog", () => {
    expect(isManyMissing(0, 10)).toBe(false);
    expect(isManyMissing(4, 10)).toBe(true);
    expect(isManyMissing(5, 100)).toBe(true);
    expect(isManyMissing(1, 10)).toBe(false);
    expect(isManyMissing(1, 1)).toBe(false);
    expect(isManyMissing(3, 0)).toBe(false);
  });

  it("treats catalog observations older than the allowed limit as stale", () => {
    expect(catalogAgeHours("2026-12-18T12:00:00-06:00", NOW)).toBe(48);
    expect(isCatalogObservationStale("2026-12-18T12:00:00-06:00", NOW, 48)).toBe(false);
    expect(isCatalogObservationStale("2026-12-18T11:59:00-06:00", NOW, 48)).toBe(true);
    expect(isCatalogObservationStale("not-a-date", NOW, 48)).toBe(true);
  });
});
