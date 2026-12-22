import { describe, expect, it } from "vitest";
import { generateBrandEquivalents, generateCatalog, Rng, SANDBOX_SEED } from "@voltquote/sandbox";
import { enrichCatalog } from "../src/enrich.js";
import { HybridSkuMatcher } from "../src/match.js";

const catalog = generateCatalog(new Rng(SANDBOX_SEED));
const priceById = new Map(catalog.prices.map((p) => [p.erp_sku_id, p.list_price]));
const matcher = new HybridSkuMatcher(
  enrichCatalog(catalog.skus),
  generateBrandEquivalents(catalog.skus),
  catalog.stock,
);

describe("demo catalog matching", () => {
  it("resolves '35 m cable 10 verde' to 10 AWG, not 1/0", () => {
    const { top } = matcher.match("35 m cable 10 verde");
    expect(top?.sku.structured_specs.gauge_awg).toBe("10");
    expect(top?.sku.structured_specs.color).toBe("verde");
    expect(top?.sku.selling_uom).toBe("M");
    expect(priceById.get(top!.sku.erp_sku_id)).toBeLessThan(30);
  });

  it("keeps an exact 10 AWG MPN away from the 1/0 SKU", () => {
    const { candidates } = matcher.match("cable 10 verde", { mpn: "CDMX-THW10-VD-M" });
    const exact = candidates.filter((c) => c.stage_a === 1).map((c) => c.sku.structured_specs.gauge_awg);
    expect(exact).toContain("10");
    expect(exact).not.toContain("1/0");
  });

  it("never picks a filler fitting from a bare number", () => {
    for (const raw of ["45 kva", "transformador 45 kva", "112 kva", "300 kcmil"]) {
      const { top } = matcher.match(raw);
      expect(top?.sku.category, raw).not.toBe("conduit");
    }
  });
});
