import { describe, expect, it } from "vitest";
import { enrichSku } from "../src/enrich.js";
import { HybridSkuMatcher } from "../src/match.js";
import { parseMexicanElectricalQuery } from "../src/slang.js";
import type { BrandEquivalent, CanonicalSkuRecord } from "@voltquote/schema";

const qo: CanonicalSkuRecord = {
  erp_sku_id: "QO120",
  erp_code: "SQD-QO120",
  manufacturer_part_number: "QO120",
  raw_description: "INT TERM QO 1P 20A SQD",
  brand_raw: "SQD",
  category_raw: "INTERRUPTORES TERMOMAGNETICOS",
  selling_uom: "PZA",
  base_uom: "PZA",
  pack_conversion_factor: 1,
  is_copper_indexed: false,
  is_active: true,
  sat_clave_prod_serv: "39121004",
  updated_at: "2026-12-20T08:00:00-06:00",
};

const qp: CanonicalSkuRecord = {
  ...qo,
  erp_sku_id: "Q120",
  erp_code: "SIEMENS-Q120",
  manufacturer_part_number: "Q120",
  raw_description: "INT TERM QP 1P 20A SIEMENS",
  brand_raw: "SIEMENS",
};

const cable: CanonicalSkuRecord = {
  erp_sku_id: "VKN-THW12-RJ-RLL100",
  erp_code: "VKN-THW12-RJ-RLL100",
  manufacturer_part_number: "VKN-THW12-RJ-RLL100",
  raw_description: "CAB CU THW-2-LS CAL 12 RJ R/100M VIAKON 600V",
  brand_raw: "VIAKON",
  category_raw: "CABLES Y CONDUCTORES",
  selling_uom: "RLL100",
  base_uom: "M",
  pack_conversion_factor: 100,
  is_copper_indexed: true,
  is_active: true,
  sat_clave_prod_serv: "26121636",
  updated_at: "2026-12-20T08:00:00-06:00",
};

const equivalents: BrandEquivalent[] = [
  {
    id: "EQ-1",
    distributor_id: null,
    source_brand: "Schneider Electric / Square D",
    source_mpn: "QO120",
    target_brand: "Siemens",
    target_mpn: "Q120",
    equivalence_type: "FUNCTIONAL_CHECK_MOUNT",
    compatibility_notes: "QP no entra en tablero QO",
    is_verified: true,
    mount_compatible: false,
    source_busbar_family: "QO",
    target_busbar_family: "QP",
  },
];

describe("Mexican slang + hybrid matcher", () => {
  it("parses pastillas QO, cable 12, and poliducto slang", () => {
    const a = parseMexicanElectricalQuery("3 pastillas QO de 20");
    expect(a.qty).toBe(3);
    expect(a.category).toBe("breaker");
    expect(a.specs.amps).toBe(20);
    expect(a.specs.series).toBe("QO");
    expect(a.poles_unconfirmed).toBe(true);

    const b = parseMexicanElectricalQuery("2 rollos cable 12 rojo THW Condumex");
    expect(b.qty).toBe(2);
    expect(b.uom).toBe("RLL100");
    expect(b.specs.gauge_awg).toBe("12");
    expect(b.specs.color).toBe("rojo");
    expect(b.brand).toBe("CONDUMEX");

    const c = parseMexicanElectricalQuery("50m poliducto naranja 3/4");
    expect(c.qty).toBe(50);
    expect(c.uom).toBe("M");
    expect(c.category).toBe("conduit");
    expect(c.specs.conduit_inches).toBe("3/4");
  });

  it("matches QO slang to the Square D SKU and blocks QP mount swaps", () => {
    const matcher = new HybridSkuMatcher([enrichSku(qo), enrichSku(qp), enrichSku(cable)], equivalents);
    const hit = matcher.match("3 pastillas QO de 20");
    expect(hit.top?.sku.erp_sku_id).toBe("QO120");
    expect(matcher.isMountCompatible(enrichSku(qo), enrichSku(qp))).toBe(false);
    expect(matcher.suggestEquivalents(enrichSku(qo))).toHaveLength(0);
  });
});
