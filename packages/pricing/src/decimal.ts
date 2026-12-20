import { Decimal } from "decimal.js";

Decimal.set({
  precision: 28,
  rounding: Decimal.ROUND_HALF_UP,
});

export { Decimal };

export function D(value: Decimal.Value): Decimal {
  return new Decimal(value);
}

/** Round to Mexican peso centavos (2 decimal places). */
export function money2(value: Decimal.Value): Decimal {
  return D(value).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
}

/** Unit prices keep 4 decimal places (NUMERIC(14,4)). */
export function money4(value: Decimal.Value): Decimal {
  return D(value).toDecimalPlaces(4, Decimal.ROUND_HALF_UP);
}

export function pct2(value: Decimal.Value): Decimal {
  return D(value).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
}

export function toNumber(value: Decimal): number {
  return value.toNumber();
}
