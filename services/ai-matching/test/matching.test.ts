import { describe, expect, it } from "vitest";
import { enrichSku } from "../src/enrich.js";
import { HybridSkuMatcher } from "../src/match.js";
import { parseMexicanElectricalQuery } from "../src/slang.js";
import { extractCsvBom, extractExcelBom, extractWhatsAppLines, parseBomQty } from "../src/extract.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ExcelJS from "exceljs";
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
  erp_sku_id: "SAE200001",
  erp_code: "SQD-QO120-B",
  manufacturer_part_number: "*",
  raw_description: "INTERRUPTOR TERMOMAG QO 1P 20A SQD *",
  is_active: false,
  updated_at: "2026-11-02T08:00:00-06:00",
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

describe("Fail-closed breaker series, poles, and interrupting ratings", () => {
  const catalog = [enrichSku(qo), enrichSku(qp), enrichSku(abb), enrichSku(eaton)];

  it("fails closed on GE THQL instead of swapping another breaker series", () => {
    const parsed = parseMexicanElectricalQuery("pastilla GE THQL 1P 20A");
    expect(parsed.category).toBe("breaker");
    expect(parsed.unsupported_breaker).toBe(true);
    expect(parsed.missing_critical_spec).toBe(true);
    const matcher = new HybridSkuMatcher(catalog, equivalents, [
      ...stockRows("QO120", 40),
      ...stockRows("Q120", 40),
      ...stockRows("S201-20", 40),
      ...stockRows("BR120", 40),
    ]);
    const hit = matcher.match("pastilla GE THQL 1P 20A");
    expect(hit.match_type).toBe("UNMATCHED");
    expect(hit.top).toBeNull();
    expect(hit.extra_flags).toContain("MISSING_SPEC");
    for (const alt of hit.candidates) {
      expect(["QO120", "Q120", "S201-20", "BR120"]).not.toContain(alt.sku.erp_sku_id);
    }
  });

  it("fails closed on Square D Homeline instead of quoting QO or QOB", () => {
    const parsed = parseMexicanElectricalQuery("2 pastillas Square D Homeline 1P 20A");
    expect(parsed.unsupported_breaker).toBe(true);
    const matcher = new HybridSkuMatcher(catalog, equivalents, stockRows("QO120", 40));
    const hit = matcher.match("2 pastillas Square D Homeline 1P 20A");
    expect(hit.match_type).toBe("UNMATCHED");
    expect(hit.top).toBeNull();
    expect(hit.extra_flags).toContain("MISSING_SPEC");
  });

  it("fails closed on Eaton CH instead of silently swapping Eaton BR", () => {
    const matcher = new HybridSkuMatcher(catalog, equivalents, stockRows("BR120", 40));
    for (const raw of ["pastilla Eaton CH 1P 20A", "Eaton CH 1P 20A"]) {
      const parsed = parseMexicanElectricalQuery(raw);
      expect(parsed.brand, raw).toBe("EATON");
      expect(parsed.unsupported_breaker, raw).toBe(true);
      const hit = matcher.match(raw);
      expect(hit.match_type, raw).toBe("UNMATCHED");
      expect(hit.top?.sku.erp_sku_id, raw).not.toBe("BR120");
      expect(hit.extra_flags, raw).toContain("MISSING_SPEC");
    }
  });

  it("does not concatenate QO 30 15 pzas into a 3-pole MPN", () => {
    const parsed = parseMexicanElectricalQuery("QO 30 15 pzas");
    expect(parsed.qty).toBe(15);
    expect(parsed.specs.series).toBe("QO");
    expect(parsed.specs.amps).toBe(30);
    expect(parsed.specs.poles).not.toBe(3);
    expect(parsed.mpn_guess).not.toBe("QO3015");
    const qo130: CanonicalSkuRecord = {
      ...qo,
      erp_sku_id: "QO130",
      erp_code: "SQD-QO130",
      manufacturer_part_number: "QO130",
      raw_description: "INT TERM QO 1P 30A SQD",
    };
    const qo330: CanonicalSkuRecord = {
      ...qo,
      erp_sku_id: "QO330",
      erp_code: "SQD-QO330",
      manufacturer_part_number: "QO330",
      raw_description: "INT TERM QO 3P 30A SQD",
    };
    const matcher = new HybridSkuMatcher([enrichSku(qo130), enrichSku(qo330)], equivalents);
    const hit = matcher.match("QO 30 15 pzas");
    expect(hit.top?.sku.erp_sku_id).toBe("QO130");
    expect(hit.top?.sku.erp_sku_id).not.toBe("QO330");
  });

  it("treats requested kAIC as a minimum and voltage as a hard constraint", () => {
    const qoHighKa: CanonicalSkuRecord = {
      ...qo,
      erp_sku_id: "QO120-22K",
      erp_code: "SQD-QO120-22K",
      manufacturer_part_number: "QO12022K",
      raw_description: "INT TERM QO 1P 20A SQD 22KA 120V",
    };
    const matcher = new HybridSkuMatcher(
      [
        enrichSku({
          ...qo,
          raw_description: "INT TERM QO 1P 20A SQD 10KA 120V",
        }),
        enrichSku(qoHighKa),
      ],
      equivalents,
    );
    const kaicHit = matcher.match("pastilla QO 1P 20A 22KA");
    expect(kaicHit.top?.sku.erp_sku_id).toBe("QO120-22K");
    expect(kaicHit.top?.sku.erp_sku_id).not.toBe("QO120");

    const voltHit = matcher.match("pastilla QO 1P 20A 240V");
    expect(voltHit.match_type).toBe("UNMATCHED");
    expect(voltHit.top).toBeNull();
  });
});

describe("Wave 1.1 matcher regressions", () => {
  it("E1: duplicate SKU tie-break prefers the canonical active in-stock row", () => {
    const stock = [...stockRows("QO120", 40), ...stockRows("SAE200001", 0)];
    const matcher = new HybridSkuMatcher([enrichSku(qoDup), enrichSku(qo)], equivalents, stock);
    const hit = matcher.match("INT TERM QO 1P 20A SQD");
    expect(hit.top?.sku.erp_sku_id).toBe("QO120");
    expect(hit.candidates[0]?.sku.erp_sku_id).toBe("QO120");
  });

  it("E1: resolves duplicates even when the alternate ERP id has no -DUP suffix", () => {
    const twin: CanonicalSkuRecord = {
      ...qo,
      erp_sku_id: "ALT10442",
      erp_code: "400442",
      manufacturer_part_number: "QO120",
      raw_description: "INT TERM QO 1P 20A SQD",
      is_active: true,
      updated_at: "2026-11-02T08:00:00-06:00",
    };
    const stock = [...stockRows("QO120", 40), ...stockRows("ALT10442", 0)];
    const matcher = new HybridSkuMatcher([enrichSku(twin), enrichSku(qo)], equivalents, stock);
    const hit = matcher.match("pastilla Square D QO 1P 20A");
    expect(hit.top?.sku.erp_sku_id).toBe("QO120");
    expect(hit.top?.sku.erp_sku_id).not.toMatch(/DUP/);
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

  it("parses roll counts before the 100 m pack length so 3 rollos de 100 m is 3 rolls", () => {
    for (const raw of ["3 rollos de 100 m", "3 rollos de 100m", "2 rollos de 100 mts", "3 rollos 100m"]) {
      const parsed = parseMexicanElectricalQuery(raw);
      const expectedQty = raw.startsWith("2 ") ? 2 : 3;
      expect(parsed.qty, raw).toBe(expectedQty);
      expect(parsed.uom, raw).toBe("RLL100");
      expect(parsed.wants_roll, raw).toBe(true);
      expect(parsed.wants_cut_meter, raw).toBe(false);
    }

    const meters = parseMexicanElectricalQuery("100 m cable 12 negro THW Condumex");
    expect(meters.qty).toBe(100);
    expect(meters.uom).toBe("M");
  });

  it("extracts Mexican counter gauge from cable del 12 and clears the missing-gauge flag", () => {
    const branded = parseMexicanElectricalQuery("cable del 12 rojo THW Condumex");
    expect(branded.category).toBe("cable");
    expect(branded.specs.gauge_awg).toBe("12");
    expect(branded.specs.color).toBe("rojo");
    expect(branded.brand).toBe("CONDUMEX");
    expect(branded.missing_critical_spec).toBe(false);

    for (const [raw, gauge] of [
      ["cable del 12", "12"],
      ["del 10", "10"],
      ["cable del 14", "14"],
      ["del 8 rojo", "8"],
      ["cable del 6", "6"],
      ["del 4 THW", "4"],
      ["20m del 12 THW", "12"],
    ] as const) {
      const parsed = parseMexicanElectricalQuery(raw);
      expect(parsed.category, raw).toBe("cable");
      expect(parsed.specs.gauge_awg, raw).toBe(gauge);
    }

    const missingGauge = parseMexicanElectricalQuery("cable del 12");
    expect(missingGauge.specs.gauge_awg).toBe("12");

    for (const raw of ["poliducto del 2", "tubo conduit del 2"]) {
      const parsed = parseMexicanElectricalQuery(raw);
      expect(parsed.category, raw).toBe("conduit");
      expect(parsed.specs.gauge_awg, raw).toBeUndefined();
    }

    const breaker = parseMexicanElectricalQuery("pastilla QO del 20");
    expect(breaker.category).toBe("breaker");
    expect(breaker.specs.gauge_awg).toBeUndefined();
    expect(breaker.specs.amps).toBeUndefined();

    const fuse = parseMexicanElectricalQuery("fusible del 60");
    expect(fuse.category).toBe("fuse");
    expect(fuse.specs.gauge_awg).toBeUndefined();
  });

  it("parses Mexican thousands-grouped and decimal-comma BOM quantities", () => {
    expect(parseBomQty("1,200")).toBe(1200);
    expect(parseBomQty("1,200.50")).toBe(1200.5);
    expect(parseBomQty("2,5")).toBe(2.5);
    expect(parseBomQty("10,000")).toBe(10000);

    const lines = extractCsvBom(
      'Cantidad;U.M.;Descripción\n"1,200";M;CAB CU THW-LS CAL 12 NG VIAKON\n"10,000";M;CABLE THW\n"1,200.50";M;CAB CU THW-LS CAL 12 RJ VIAKON\n"2,5";M;POLIDUCTO NARANJA 3/4 IN\n',
    );
    expect(lines.map((line) => line.parsed_qty)).toEqual([1200, 10000, 1200.5, 2.5]);
  });

  it("keeps every CSV row when descriptions contain unquoted inch marks", () => {
    const lines = extractCsvBom(
      'Cantidad,U.M.,Descripción\n10,PZA,tubo conduit 3/4"\n5,PZA,pastilla QO 20A\n8,PZA,codo 1/2"\n3,PZA,"cople ""EMT"" 1"""\n',
    );
    expect(lines.map((line) => [line.parsed_qty, line.raw_text])).toEqual([
      [10, 'tubo conduit 3/4"'],
      [5, "pastilla QO 20A"],
      [8, 'codo 1/2"'],
      [3, 'cople "EMT" 1"'],
    ]);
  });

  it("only infers headerless CSV columns for complete BOM rows with recognized units", () => {
    const [line] = extractCsvBom('2,5;M;tubo conduit 3/4"\n');
    expect(line).toMatchObject({ parsed_qty: 2.5, parsed_uom: "M", raw_text: 'tubo conduit 3/4"' });
    expect(() => extractCsvBom("10,PZA,pastilla\n2,unknown,cable")).toThrow();
    expect(() => extractCsvBom("10,PZA,pastilla\n1,200,M,cable")).toThrow();
  });

  it("extracts multi-sheet Excel BOMs with MARCA/CLAVE/MPN columns", async () => {
    const dir = mkdtempSync(join(tmpdir(), "vq-xlsx-"));
    const path = join(dir, "bom.xlsx");
    try {
      const wb = new ExcelJS.Workbook();
      const fuerza = wb.addWorksheet("FUERZA");
      fuerza.mergeCells("A1:G1");
      fuerza.getCell("A1").value = "SOLICITUD DE COTIZACION";
      fuerza.addRow([]);
      fuerza.addRow(["Partida", "Cant", "U.M.", "Marca", "Clave", "MPN", "Descripción"]);
      fuerza.addRow([1, 4, "PZA", "SQD", "QO120", "QO120", "INT TERM QO 1P 20A SQD"]);
      fuerza.addRow(["", "", "", "", "", "", "SUBTOTAL"]);
      const control = wb.addWorksheet("CONTROL");
      control.getCell("A1").value = "Hoja de control";
      control.addRow([]);
      control.addRow(["Cantidad", "U.M.", "Marca", "Código", "No. Parte", "Concepto"]);
      control.addRow(["10,000", "PZA", "BUSSMANN", "BUS-FRS-R-30", "FRS-R30", "FUSIBLE FRS-R 30A BUSSMANN 600V"]);
      await wb.xlsx.writeFile(path);

      const lines = await extractExcelBom(path);
      expect(lines).toHaveLength(2);
      expect(lines[0]?.source_ref.sheet).toBe("FUERZA");
      expect(lines[0]?.parsed_sku).toBe("QO120");
      expect(lines[0]?.parsed_brand).toBe("SQD");
      expect(lines[1]?.source_ref.sheet).toBe("CONTROL");
      expect(lines[1]?.parsed_qty).toBe(10000);
      expect(lines[1]?.parsed_mpn).toBe("FRS-R30");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("extracts CSV BOMs with accented headers, semicolon delimiters, and Latin-1", () => {
    const utf8 = [
      "Solicitud de cotización",
      "Partida;Cantidad;U.M.;Marca;Clave;MPN;Descripción",
      "1;3;PZA;VIAKON;VKN-THW12-RJ-RLL100;VKN-THW12-RJ-RLL100;CAB CU THW-2-LS CAL 12 RJ R/100M VIAKON 600V",
      ";;;TOTAL",
    ].join("\n");
    const lines = extractCsvBom(utf8);
    expect(lines).toHaveLength(1);
    expect(lines[0]?.parsed_qty).toBe(3);
    expect(lines[0]?.parsed_brand).toBe("VIAKON");
    expect(lines[0]?.parsed_sku).toBe("VKN-THW12-RJ-RLL100");

    const latin1 = Buffer.from(
      "Partida;Cantidad;U.M.;Descripción\n1;2;PZA;INT TERM QO 1P 20A SQD\n",
      "latin1",
    );
    const latinLines = extractCsvBom(latin1);
    expect(latinLines[0]?.raw_text).toContain("QO 1P 20A");
  });
});

