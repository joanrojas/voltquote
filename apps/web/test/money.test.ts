import { describe, expect, it } from "vitest";
import {
  copperTtlLabel,
  formatConfidence,
  formatMxnFromCentavos,
  importeConLetra,
  pesosToCentavos,
} from "../../../src/lib/money";

describe("display helpers", () => {
  it("formats Mexican importe con letra from server totals", () => {
    expect(importeConLetra(45200)).toBe("SON: CUARENTA Y CINCO MIL DOSCIENTOS PESOS 00/100 M.N.");
  });

  it("converts pesos to centavos without recomputing IVA", () => {
    expect(pesosToCentavos(116.5)).toBe(11650);
  });

  it("formats a pricing centavos snapshot without recomputing IVA", () => {
    expect(formatMxnFromCentavos(154075)).toContain("1,540.75");
  });

  it("classifies copper TTL labels", () => {
    expect(copperTtlLabel(14, 48)).toContain("Cobre vigente");
    expect(copperTtlLabel(120, 48)).toContain("desactualizado");
  });

  it("does not interpolate Infinity or NaN copper ages into the Spanish badge", () => {
    expect(copperTtlLabel(Number.POSITIVE_INFINITY, 48)).toBe(
      "Precio cobre desactualizado — confirmar antes de cotizar",
    );
    expect(copperTtlLabel(Number.NaN, 48)).toBe("Precio cobre desactualizado — confirmar antes de cotizar");
    expect(copperTtlLabel(Number.POSITIVE_INFINITY, 48)).not.toMatch(/Infinity|NaN/);
  });

  it("clamps matcher scores above 1 to 100%", () => {
    expect(formatConfidence(1.32)).toBe("100%");
  });
});
