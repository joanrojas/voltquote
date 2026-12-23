import { D, pct2, toNumber } from "./decimal.js";
import { copperAgeHours } from "./engine.js";

/** Same window as copper: a catalog observation older than this is stale on a quote. */
export const DEFAULT_CATALOG_TTL_HOURS = 48;
/** Absolute list-price move that waits for the owner's confirmation. */
export const LARGE_PRICE_JUMP_PCT = 25;
export const MANY_MISSING_COUNT = 5;
export const MANY_MISSING_RATIO = 0.2;
export const LARGEST_PRICE_CHANGES = 10;

export function catalogAgeHours(observedAt: string, now: Date): number {
  return copperAgeHours(observedAt, now);
}

export function isCatalogObservationStale(
  observedAt: string | null | undefined,
  now: Date,
  ttlHours: number = DEFAULT_CATALOG_TTL_HOURS,
): boolean {
  if (!observedAt) return true;
  return catalogAgeHours(observedAt, now) > ttlHours;
}

/** Percent change of a list price. Zero previous price is a full jump unless both are zero. */
export function priceChangePercent(previous: DecimalValue, next: DecimalValue): number {
  const before = D(previous);
  const after = D(next);
  if (before.eq(0)) return after.eq(0) ? 0 : 100;
  return toNumber(pct2(after.minus(before).div(before).times(100)));
}

export function isLargePriceJump(previous: DecimalValue, next: DecimalValue): boolean {
  return D(priceChangePercent(previous, next)).abs().gte(LARGE_PRICE_JUMP_PCT);
}

export function isManyMissing(missingCount: number, previousCount: number): boolean {
  if (previousCount <= 0 || missingCount <= 0) return false;
  if (missingCount >= MANY_MISSING_COUNT) return true;
  if (previousCount < MANY_MISSING_COUNT) return false;
  return D(missingCount).div(previousCount).gte(MANY_MISSING_RATIO);
}

type DecimalValue = string | number;
