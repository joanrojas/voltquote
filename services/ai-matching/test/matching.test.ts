import { describe, expect, it } from "vitest";
import { enrichSku } from "../src/enrich.js";
import { HybridSkuMatcher } from "../src/match.js";
import { parseMexicanElectricalQuery } from "../src/slang.js";
import { extractWhatsAppLines } from "../src/extract.js";
import { priceLine } from "@voltquote/pricing";
import type {
  BrandEquivalent,
  CanonicalCustomerRecord,
  CanonicalPriceRecord,
  CanonicalSkuRecord,
  CanonicalStockRecord,
} from "@voltquote/schema";

const NOW = new Date("2026-12-20T12:00:00-06:00");

const customer: CanonicalCustomerRecord = {
  erp_customer_id: "CLI-0482",
  rfc: "TEI180512AB9",
  legal_name: "Tableros Eléctricos Industriales del Norte S.A. de C.V.",
  segment: "TABLERISTA",
  price_list_code: "TIER_TABLERISTA_A",
  default_discount_pct: 22,
  brand_discounts: { SCHNEIDER: 32, SIEMENS: 30, VIAKON: 16, CONDUMEX: 16 },
  credit_status: "ACTIVE",
  payment_terms_days: 30,
};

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

const qoDup: CanonicalSkuRecord = {
  ...qo,
  erp_sku_id: "QO120-DUP1",
  erp_code: "SQD-QO120-D",
  raw_description: "INTERRUPTOR TERMOMAG QO 1P 20A SQD *",
  is_active: true,
  updated_at: "2026-12-19T08:00:00-06:00",
};

const qp: CanonicalSkuRecord = {
  ...qo,
  erp_sku_id: "Q120",
  erp_code: "SIEMENS-Q120",
  manufacturer_part_number: "Q120",
  raw_description: "INT TERM QP 1P 20A SIEMENS",
  brand_raw: "SIEMENS",
};

const abb: CanonicalSkuRecord = {
  ...qo,
  erp_sku_id: "S201-20",
  erp_code: "ABB-S201-20",
  manufacturer_part_number: "S201-20",
  raw_description: "INT TERM SH200 1P 20A ABB",
  brand_raw: "ABB",
};

const eaton: CanonicalSkuRecord = {
  ...qo,
  erp_sku_id: "BR120",
  erp_code: "EATON-BR120",
  manufacturer_part_number: "BR120",
  raw_description: "INT TERM BR 1P 20A EATON",
  brand_raw: "EATON",
};

const cableRoll: CanonicalSkuRecord = {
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

const cableMeter: CanonicalSkuRecord = {
  ...cableRoll,
  erp_sku_id: "VKN-THW12-RJ-M",
  erp_code: "VKN-THW12-RJ-M",
  manufacturer_part_number: "VKN-THW12-RJ-M",
  raw_description: "CAB CU THW-2-LS CAL 12 RJ XM VIAKON 600V",
  selling_uom: "M",
  pack_conversion_factor: 1,
};

const cableCdxRoll: CanonicalSkuRecord = {
  ...cableRoll,
  erp_sku_id: "CDMX-THW12-NG-RLL100",
  erp_code: "CDMX-THW12-NG-RLL100",
  manufacturer_part_number: "CDMX-THW12-NG-RLL100",
  raw_description: "CAB CU THW-LS CAL 12 NG R/100M CONDUMEX 600V",
  brand_raw: "CONDUMEX",
};

const cableCdxMeter: CanonicalSkuRecord = {
  ...cableCdxRoll,
  erp_sku_id: "CDMX-THW12-NG-M",
  erp_code: "CDMX-THW12-NG-M",
  manufacturer_part_number: "CDMX-THW12-NG-M",
  raw_description: "CAB CU THW-LS CAL 12 NG XM CONDUMEX 600V",
  selling_uom: "M",
  pack_conversion_factor: 1,
};

const qod6: CanonicalSkuRecord = {
  erp_sku_id: "QOD6EMP",
  erp_code: "QOD6EMP",
  manufacturer_part_number: "QOD6EMP",
  raw_description: "CENTRO CARGA QOD 6P EMPOTRAR SQD",
  brand_raw: "SQD",
  category_raw: "CENTROS DE CARGA",
  selling_uom: "PZA",
  base_uom: "PZA",
  pack_conversion_factor: 1,
  is_copper_indexed: false,
  is_active: true,
  sat_clave_prod_serv: "39121300",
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
  {
    id: "EQ-2",
    distributor_id: null,
    source_brand: "Schneider Electric / Square D",
    source_mpn: "QO120",
    target_brand: "ABB",
    target_mpn: "S201-20",
    equivalence_type: "FUNCTIONAL_CHECK_MOUNT",
    compatibility_notes: "SH200 riel DIN no entra en tablero QO",
    is_verified: true,
    mount_compatible: false,
    source_busbar_family: "QO",
    target_busbar_family: "DIN",
  },
  {
    id: "EQ-3",
    distributor_id: null,
    source_brand: "Schneider Electric / Square D",
    source_mpn: "QO120",
    target_brand: "Eaton",
    target_mpn: "BR120",
    equivalence_type: "FUNCTIONAL_CHECK_MOUNT",
    compatibility_notes: "BR no entra en tablero QO",
    is_verified: true,
    mount_compatible: false,
    source_busbar_family: "QO",
    target_busbar_family: "BR",
  },
];

function stockRows(sku: string, qty: number): CanonicalStockRecord[] {
  return [
    {
      erp_sku_id: sku,
      branch_code: "CEDIS_MTY",
      branch_name: "CEDIS Monterrey",
      qty_on_hand: qty,
      qty_committed: 0,
      qty_available: qty,
      snapshot_at: "2026-12-20T08:00:00-06:00",
    },
  ];
}

function cablePrice(sku: string, overrides: Partial<CanonicalPriceRecord> = {}): CanonicalPriceRecord {
  return {
    erp_sku_id: sku,
    price_list_code: "LISTA_BASE",
    currency: "MXN",
    list_price: 8025,
    unit_cost: 5000,
    min_margin_pct: 12,
    price_updated_at: "2026-12-20T08:00:00-06:00",
    ...overrides,
  };
}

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
    const matcher = new HybridSkuMatcher([enrichSku(qo), enrichSku(qp), enrichSku(cableRoll)], equivalents);
    const hit = matcher.match("3 pastillas QO de 20");
    expect(hit.top?.sku.erp_sku_id).toBe("QO120");
    expect(matcher.isMountCompatible(enrichSku(qo), enrichSku(qp))).toBe(false);
    expect(matcher.suggestEquivalents(enrichSku(qo))).toHaveLength(0);
  });
});

describe("Wave 1.1 matcher regressions", () => {
  it("E1: duplicate SKU tie-break prefers the canonical active in-stock row", () => {
    const stock = [...stockRows("QO120", 40), ...stockRows("QO120-DUP1", 80)];
    const matcher = new HybridSkuMatcher([enrichSku(qoDup), enrichSku(qo)], equivalents, stock);
    const hit = matcher.match("INT TERM QO 1P 20A SQD");
    expect(hit.top?.sku.erp_sku_id).toBe("QO120");
    expect(hit.candidates[0]?.sku.erp_sku_id).toBe("QO120");
  });

  it("E2: ranks RLL100 over the per-meter twin and prices 100 m as 1 roll, never 100 rolls", () => {
    const parsed = parseMexicanElectricalQuery("CAB CU THW-LS CAL 12 RJ R/100M VIAKON 600V");
    expect(parsed.uom).toBe("RLL100");

    const matcher = new HybridSkuMatcher(
      [enrichSku(cableMeter), enrichSku(cableRoll), enrichSku(cableCdxMeter), enrichSku(cableCdxRoll)],
      equivalents,
      [...stockRows(cableMeter.erp_sku_id, 50), ...stockRows(cableRoll.erp_sku_id, 50)],
    );
    const hit = matcher.match("CAB CU THW-LS CAL 12 RJ R/100M VIAKON 600V");
    expect(hit.top?.sku.erp_sku_id).toBe("VKN-THW12-RJ-RLL100");
    expect(hit.top?.sku.selling_uom).toBe("RLL100");

    const priced = priceLine(
      {
        sku: cableRoll,
        price: cablePrice(cableRoll.erp_sku_id),
        customer,
        stock: stockRows(cableRoll.erp_sku_id, 20),
        requested_qty: 100,
        requested_uom: "M",
        category: "cable",
        match_confidence: 0.96,
        match_type: "EXACT",
      },
      { fx_usd_mxn: 20.45, now: NOW },
    );
    expect(priced.quoted_qty).toBe(1);
    expect(priced.quoted_uom).toBe("RLL100");
    expect(priced.line_subtotal).not.toBe(674100);
    expect(priced.flags).toContain("UOM_CONVERTED");
  });

  it("E2: a roll mention keeps the RLL100 pack even when the RFQ also states meters", () => {
    const matcher = new HybridSkuMatcher(
      [enrichSku(cableCdxMeter), enrichSku(cableCdxRoll)],
      equivalents,
      [...stockRows(cableCdxMeter.erp_sku_id, 40), ...stockRows(cableCdxRoll.erp_sku_id, 40)],
    );
    const hit = matcher.match("100 metros del cable 12 negro THW Condumex rollo 100m");
    expect(hit.top?.sku.erp_sku_id).toBe("CDMX-THW12-NG-RLL100");
  });

  it("E4: QOD6 slang resolves to the Square D 6-space flush load center", () => {
    const parsed = parseMexicanElectricalQuery("1 centro de carga QOD6 empotrar");
    expect(parsed.category).toBe("load_center");
    expect(parsed.specs.series).toBe("QOD");
    expect(parsed.specs.spaces).toBe(6);
    const matcher = new HybridSkuMatcher([enrichSku(qod6), enrichSku(qo)], equivalents);
    expect(matcher.match("1 centro de carga QOD6 empotrar").top?.sku.erp_sku_id).toBe("QOD6EMP");
  });

  it("E6: Square D QO out of stock never auto-substitutes Siemens QP, ABB SH200, or Eaton BR", () => {
    const stock = [
      ...stockRows("QO120", 0),
      ...stockRows("Q120", 40),
      ...stockRows("S201-20", 40),
      ...stockRows("BR120", 40),
    ];
    const matcher = new HybridSkuMatcher(
      [enrichSku(qo), enrichSku(qp), enrichSku(abb), enrichSku(eaton)],
      equivalents,
      stock,
    );
    const hit = matcher.match("pastilla Square D QO 1P 20A");
    expect(hit.top?.sku.erp_sku_id).toBe("QO120");
    expect(hit.match_type).not.toBe("EQUIVALENT");
    expect(matcher.isMountCompatible(enrichSku(qo), enrichSku(qp))).toBe(false);
    expect(matcher.isMountCompatible(enrichSku(qo), enrichSku(abb))).toBe(false);
    expect(matcher.isMountCompatible(enrichSku(qo), enrichSku(eaton))).toBe(false);
    expect(matcher.suggestEquivalents(enrichSku(qo))).toHaveLength(0);
    for (const alt of hit.candidates) {
      expect(["Q120", "S201-20", "BR120"]).not.toContain(alt.sku.erp_sku_id);
    }
  });

  it("downgrades copper prices older than 48h to Yellow", () => {
    const priced = priceLine(
      {
        sku: cableRoll,
        price: cablePrice(cableRoll.erp_sku_id, { price_updated_at: "2026-12-15T12:00:00-06:00" }),
        customer,
        stock: stockRows(cableRoll.erp_sku_id, 20),
        requested_qty: 1,
        requested_uom: "RLL100",
        match_confidence: 0.97,
        match_type: "EXACT",
      },
      { fx_usd_mxn: 20.45, now: NOW, copper_ttl_hours: 48 },
    );
    expect(priced.copper_age_hours).toBeGreaterThan(48);
    expect(priced.flags).toContain("STALE_COPPER");
    expect(priced.traffic_light).toBe("YELLOW");
  });

  it("locks a line Red when margin is below the floor", () => {
    const priced = priceLine(
      {
        sku: { ...cableRoll, is_copper_indexed: false },
        price: cablePrice(cableRoll.erp_sku_id, { list_price: 100, unit_cost: 95, min_margin_pct: 12 }),
        customer: { ...customer, brand_discounts: {}, default_discount_pct: 0 },
        stock: stockRows(cableRoll.erp_sku_id, 20),
        requested_qty: 1,
        requested_uom: "RLL100",
        match_confidence: 0.99,
        match_type: "EXACT",
      },
      { fx_usd_mxn: 20.45, now: NOW },
    );
    expect(priced.flags).toContain("BELOW_MARGIN_FLOOR");
    expect(priced.traffic_light).toBe("RED");
  });

  it("E7: underspecified RFQ lines never return GREEN", () => {
    const matcher = new HybridSkuMatcher(
      [enrichSku(cableRoll), enrichSku(cableCdxRoll), enrichSku(qo)],
      equivalents,
      [...stockRows(cableRoll.erp_sku_id, 40), ...stockRows(cableCdxRoll.erp_sku_id, 40)],
    );
    const ambiguous = matcher.match("cable 12 rojo THW");
    expect(ambiguous.parsed.missing_critical_spec).toBe(true);
    expect(ambiguous.extra_flags).toContain("MISSING_SPEC");

    const pricedAmbiguous = priceLine(
      {
        sku: cableCdxRoll,
        price: cablePrice(cableCdxRoll.erp_sku_id),
        customer,
        stock: stockRows(cableCdxRoll.erp_sku_id, 40),
        requested_qty: 1,
        requested_uom: "RLL100",
        category: "cable",
        match_confidence: ambiguous.top?.score ?? 0.8,
        match_type: "EXACT",
        extra_flags: ambiguous.extra_flags,
      },
      { fx_usd_mxn: 20.45, now: NOW },
    );
    expect(pricedAmbiguous.traffic_light).not.toBe("GREEN");

    const unmatched = matcher.match("interruptor principal");
    expect(unmatched.top).toBeNull();
    expect(unmatched.match_type).toBe("UNMATCHED");
  });

  it("splits inline WhatsApp RFQs and drops greeting chatter", () => {
    const lines = extractWhatsAppLines(
      "Hola inge, me cotizas urgente para obra: 3 rollos cable thw cal 12 rojo condumex, 4 pastillas qod 20a 1 polo square d, 10 tubos conduit pared delgada 3/4 y 2 contactos duplex leviton blanco. Gracias!",
    );
    expect(lines.length).toBeGreaterThanOrEqual(4);
    expect(lines.every((line) => !/^(hola|gracias|echame)/i.test(line.raw_text))).toBe(true);
  });

  it("parses 1 polo as a confirmed pole count", () => {
    const parsed = parseMexicanElectricalQuery("pastilla Square D QO 1P 20A");
    expect(parsed.specs.poles).toBe(1);
    expect(parsed.specs.amps).toBe(20);
  });
});

