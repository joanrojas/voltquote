import { describe, expect, it } from "vitest";
import { assertUniqueCatalogKeys, generateCatalog } from "../src/catalog.js";
import { Rng, SANDBOX_SEED } from "../src/rng.js";

const catalog = generateCatalog(new Rng(SANDBOX_SEED));

describe("sandbox catalog keys", () => {
  it("gives every SKU its own id, price and stock rows", () => {
    expect(catalog.skus).toHaveLength(2500);
    expect(new Set(catalog.skus.map((s) => s.erp_sku_id)).size).toBe(2500);
    expect(new Set(catalog.prices.map((p) => p.erp_sku_id)).size).toBe(2500);
    expect(new Set(catalog.stock.map((s) => `${s.erp_sku_id}|${s.branch_code}`)).size).toBe(catalog.stock.length);
  });

  it("separates 10 AWG from 1/0 and keeps the 10 AWG id", () => {
    const gaugeOf = (id: string) => catalog.skus.find((s) => s.erp_sku_id === id)?.structured_specs.gauge_awg;
    expect(gaugeOf("CDMX-THW10-VD-M")).toBe("10");
    for (const n of [1, 2, 3, 4]) expect(gaugeOf(`CDMX-THW${n}CERO-VD-M`)).toBe(`${n}/0`);
  });

  it("fails loudly on a repeated id or a repeated brand MPN", () => {
    const [first, second] = catalog.skus;
    expect(() => assertUniqueCatalogKeys([first!, first!])).toThrow(/erp_sku_id CDMX-THW14-NG-M/);
    const sameMpn = { ...second!, manufacturer_part_number: "CDMX THW14/NG-M" };
    expect(() => assertUniqueCatalogKeys([first!, sameMpn])).toThrow(/MPN Condumex\|CDMXTHW14NGM/);
    expect(() => assertUniqueCatalogKeys([first!, sameMpn], new Set([sameMpn.erp_sku_id]))).not.toThrow();
  });

  it("keeps filler fittings free of bare numbers and lot names", () => {
    const filler = catalog.skus.filter((s) => FILLER_RE.test(s.raw_description));
    expect(filler.length).toBeGreaterThan(1400);
    for (const sku of filler) expect(sku.raw_description).not.toMatch(/(^|\s)\d+(\s|$)/);
    expect(catalog.skus.some((s) => /FILL-|LOTE/.test(`${s.erp_sku_id} ${s.raw_description}`))).toBe(false);
  });
});

const FILLER_RE =
  /^(CAJA REGISTRO|MONITOR|CONTRATUERCA|ABRAZADERA|CONDULET|TAPA|EMPAQUE|NIPLE|REDUCCION|TUERCA|MUFA|COLGADOR|GRAPA)\b/;
