import { describe, expect, it } from "vitest";
import { generateCatalog, Rng, SANDBOX_SEED } from "@voltquote/sandbox";
import { HELD_COUNTER_MESSAGES } from "../src/counter-messages-held.js";
import { COUNTER_MESSAGES } from "../src/counter-messages.js";
import { enrichCatalog } from "../src/enrich.js";
import { HybridSkuMatcher } from "../src/match.js";

const catalog = enrichCatalog(generateCatalog(new Rng(SANDBOX_SEED)).skus);
const matcher = new HybridSkuMatcher(catalog, []);

describe("whether the catalog has a kind of product", () => {
  it("tells apart sold, not sold, and not understood", () => {
    expect(matcher.carriesProduct("2 pinzas d electricista klein")).toBe(true);
    expect(matcher.carriesProduct("20 pastillas de 20")).toBe(true);
    expect(matcher.carriesProduct("1 transformador seco 15 kva 440 a 220")).toBe(false);
    expect(matcher.carriesProduct("lo mismo de la vez pasada")).toBeNull();
  });

  it("never says a product is missing when the catalog has it", () => {
    const wrong = [...COUNTER_MESSAGES, ...HELD_COUNTER_MESSAGES].flatMap((message) =>
      message.lines
        .filter((line) => line.sku && matcher.carriesProduct(line.said) === false)
        .map((line) => `${message.id}: ${line.said}`),
    );
    expect(wrong).toEqual([]);
  });

  it("counts only active products", () => {
    const pliers = catalog.filter((sku) => /PINZA/.test(sku.raw_description));
    expect(pliers.length).toBeGreaterThan(0);
    const retired = new HybridSkuMatcher(pliers.map((sku) => ({ ...sku, is_active: false })), []);
    expect(retired.carriesProduct("2 pinzas")).toBe(false);
  });
});
