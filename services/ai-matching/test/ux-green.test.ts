import { beforeAll, describe, expect, it } from "vitest";
import type { CanonicalSkuRecord, CanonicalStockRecord } from "@voltquote/schema";
import { isChatFiller, extractWhatsAppLines } from "../src/extract.js";
import { enrichSku } from "../src/enrich.js";
import { HybridSkuMatcher, type MatchResult } from "../src/match.js";
import { parseMexicanElectricalQuery } from "../src/slang.js";

function sku(id: string, raw_description: string, extra: Partial<CanonicalSkuRecord> = {}): CanonicalSkuRecord {
  return {
    erp_sku_id: id,
    erp_code: id,
    manufacturer_part_number: id,
    raw_description,
    brand_raw: "GENERICO",
    category_raw: "TUBERIA Y CANALIZACION",
    selling_uom: "PZA",
    base_uom: "PZA",
    pack_conversion_factor: 1,
    is_copper_indexed: false,
    is_active: true,
    sat_clave_prod_serv: "39121004",
    updated_at: "2026-12-20T08:00:00-06:00",
    ...extra,
  };
}

const cable = { brand_raw: "CONDUMEX", category_raw: "CABLES Y CONDUCTORES", base_uom: "M" };
const roll = { ...cable, selling_uom: "RLL100", pack_conversion_factor: 100 };
const meter = { ...cable, selling_uom: "M" };
const wiring = { brand_raw: "LEVITON", category_raw: "MATERIAL DE INSTALACION" };

const CATALOG = [
  // Lot numbers that used to win on a shared number.
  ...[45, 33, 117, 10, 81, 3].map((n) =>
    sku(`FILL-${String(n).padStart(4, "0")}`, `CAJA REGISTRO 1-1/4 IN GALV LOTE ${n}`),
  ),
  sku("QO120", "INT TERM QO 1P 20A SQD", { brand_raw: "SQD", category_raw: "INTERRUPTORES TERMOMAGNETICOS" }),
  sku("LEV-APAG-MAR", "APAGADOR SENCILLO 15A MARFIL LEVITON", wiring),
  sku("LEV-APAG-GRI", "APAGADOR SENCILLO 15A GRIS LEVITON", wiring),
  sku("LEV-DUP-BL", "CONTACTO DUPLEX POLARIZADO GRADO COMERCIAL BLANCO LEVITON", wiring),
  sku("LEV-PLA-BL", "PLACA NYLON CONTACTO DUPLEX BLANCO LEVITON", wiring),
  sku("CDMX-12-NG-R", "CAB CU THW-LS CAL 12 NG R/100M CONDUMEX 600V", roll),
  sku("CDMX-12-NG-M", "CAB CU THW-LS CAL 12 NG XM CONDUMEX 600V", meter),
  sku("CDMX-14-NG-R", "CAB CU THW-LS CAL 14 NG R/100M CONDUMEX 600V", roll),
  sku("CDMX-10-NG-R", "CAB CU THW-LS CAL 1/0 NG R/100M CONDUMEX 600V", roll),
  sku("CDMX-20-NG-R", "CAB CU THW-LS CAL 2/0 NG R/100M CONDUMEX 600V", roll),
  sku("COP-12", "COPLE PARED DELGADA 1/2 IN"),
  sku("COP-34", "COPLE PARED DELGADA 3/4 IN"),
  sku("COP-1", "COPLE PARED DELGADA 1 IN"),
  sku("COP-2", "COPLE PARED DELGADA 2 IN"),
  sku("TUB-34", "TUBO CONDUIT PARED DELGADA 3/4 IN", {
    selling_uom: "TRM3M",
    base_uom: "M",
    pack_conversion_factor: 3,
  }),
];

let matcher: HybridSkuMatcher;
beforeAll(() => {
  const stock: CanonicalStockRecord[] = CATALOG.map((row) => ({
    erp_sku_id: row.erp_sku_id,
    branch_code: "CEDIS_MTY",
    branch_name: "CEDIS Monterrey",
    qty_on_hand: 5000,
    qty_committed: 0,
    qty_available: 5000,
    snapshot_at: "2026-12-20T08:00:00-06:00",
  }));
  matcher = new HybridSkuMatcher(
    CATALOG.map((row) => enrichSku(row)),
    [],
    stock,
  );
});

function quote(message: string): Array<{ qty: number | null; uom: string | null; match: MatchResult }> {
  return extractWhatsAppLines(message).map((line) => ({
    qty: line.parsed_qty,
    uom: line.parsed_uom,
    match: matcher.match(line.raw_text, {
      qty: line.parsed_qty,
      uom: line.parsed_uom,
      brand: line.parsed_brand,
      mpn: line.parsed_mpn,
      sku: line.parsed_sku,
    }),
  }));
}

/** Pricing turns any matcher flag into YELLOW or RED. */
function matcherAllowsGreen(match: MatchResult): boolean {
  return match.top !== null && match.match_type === "EXACT" && match.extra_flags.length === 0 && match.top.score >= 0.9;
}

describe("UX-GREEN: no GREEN without the right product", () => {
  it.each([
    "1 transformador 45 kva 220/127",
    "cinta super 33",
    "multimetro fluke 117",
    "foco led 9w 10 pza",
    "3 chalupas",
    "10 abrazaderas para tubo conduit 3/4",
    "5 zapatas para cable 2/0 condumex",
  ])("leaves '%s' unmatched and flags it", (message) => {
    const lines = quote(message);
    expect(lines).toHaveLength(1);
    expect(lines[0]!.match.match_type).toBe("UNMATCHED");
    expect(lines[0]!.match.top).toBeNull();
    expect(lines[0]!.match.extra_flags.length).toBeGreaterThan(0);
  });

  it("still accepts an exact written code without a category", () => {
    const [line] = quote("5 FILL-0045");
    expect(line!.match.top?.sku.erp_sku_id).toBe("FILL-0045");
    expect(matcherAllowsGreen(line!.match)).toBe(true);
  });

  it("keeps an item outside the categories as YELLOW when the ERP description names it", () => {
    const own = new HybridSkuMatcher(
      [enrichSku(sku("VAL-1", "VALVULA SOLENOIDE 1/2", { category_raw: "VARIOS" }))],
      [],
    );
    const match = own.match("5 valvulas solenoide 1/2");
    expect(match.top?.sku.erp_sku_id).toBe("VAL-1");
    expect(match.extra_flags).toContain("AMBIGUOUS_MATCH");
  });

  it("quotes the placa, not the contacto it covers", () => {
    const [line] = quote("10 placas para contacto duplex blanco leviton");
    expect(line!.match.top?.sku.erp_sku_id).toBe("LEV-PLA-BL");
  });

  it("does not read the quantity as the conduit size", () => {
    const [line] = quote("2 coples pared delgada 3/4");
    expect(line!.qty).toBe(2);
    expect(line!.match.top?.sku.erp_sku_id).toBe("COP-34");
  });

  it("flags a conduit without size and a wiring device without color", () => {
    for (const message of ["10 coples pared delgada", "10 apagadores sencillos leviton"]) {
      expect(quote(message)[0]!.match.extra_flags, message).toContain("MISSING_SPEC");
    }
  });
});

describe("UX-GREEN: quantities", () => {
  it.each([
    ["pastillas qo 1p 20a x 6", 6, "PZA"],
    ["pastillas qo 1p 20a x6", 6, "PZA"],
    ["pastilla qo 1p 20a 6", 6, "PZA"],
    ["apagadores sencillos leviton marfil 12", 12, "PZA"],
    ["12 pzas pastilla qo 1p 20a", 12, "PZA"],
    ["20 tramos tubo conduit pared delgada 3/4", 20, "TRM3M"],
    ["2.5 rollos cable 12 negro thw condumex", 2.5, "RLL100"],
    ["2,5 rollos cable 12 negro thw condumex", 2.5, "RLL100"],
    ["2 1/2 rollos cable 12 negro thw condumex", 2.5, "RLL100"],
    ["1/2 rollo cable 14 negro thw condumex", 0.5, "RLL100"],
    ["medio rollo cable 14 negro thw condumex", 0.5, "RLL100"],
    ["cable 14 1/2 rollo negro thw condumex", 0.5, "RLL100"],
    ["1,500 m cable 12 negro thw condumex", 1500, "M"],
    ["10 coples pared delgada 1/2 pulgada", 10, "PZA"],
    ["coples pared delgada 3/4 x 6", 6, "PZA"],
  ])("reads '%s' as one unflagged line of %s %s", (message, qty, uom) => {
    const lines = quote(message);
    expect(lines).toHaveLength(1);
    expect([lines[0]!.qty, lines[0]!.uom]).toEqual([qty, uom]);
    expect(lines[0]!.match.top).not.toBeNull();
    expect(lines[0]!.match.extra_flags).not.toContain("MISSING_SPEC");
  });

  it.each([
    "pastilla qo 1p 20a",
    "cable 1/0 negro thw condumex",
    "cable 2/0 negro thw condumex",
    "cable 12 rollo negro thw condumex",
    "cable 12 rollos negro thw condumex",
    "coples pared delgada 1/2 pulgada",
    "contacto duplex comercial leviton blanco 20",
  ])("does not invent a quantity for '%s' and flags the assumed 1", (message) => {
    const [line] = quote(message);
    expect(line!.qty).toBeNull();
    expect(line!.match.parsed.qty).toBe(1);
    expect(line!.match.top).not.toBeNull();
    expect(line!.match.extra_flags).toContain("MISSING_SPEC");
  });

  it("never reads 220/127 as a quantity", () => {
    expect(parseMexicanElectricalQuery("transformador 220/127").qty).toBeNull();
  });

  it("does not turn a box or package into 1 piece", () => {
    const [box] = quote("1 caja pastilla QO 1p 20a");
    expect([box!.qty, box!.uom]).toEqual([1, "CJA10"]);
    expect(box!.match.extra_flags).toContain("MISSING_SPEC");
    const [pack] = quote("1 paquete pastillas QO 1p 20a");
    expect([pack!.qty, pack!.uom]).toEqual([1, "PAQUETE"]);
    expect(pack!.match.extra_flags).toContain("MISSING_SPEC");
    expect(matcherAllowsGreen(quote("1 caja pastilla QO")[0]!.match)).toBe(false);
    // The box itself is the product here.
    expect(parseMexicanElectricalQuery("3 cajas registro 1/2").uom).toBe("PZA");
    expect(parseMexicanElectricalQuery("1 caja moldeada Tmax 3P 100A ABB").uom).toBe("PZA");
  });

  it("flags quantities with two readings", () => {
    for (const message of ["1 500 m cable 12 negro thw condumex", "1.500 m cable 12 negro thw condumex", "3 pastillas qo 1p 20a x 6"]) {
      expect(quote(message)[0]!.match.extra_flags, message).toContain("MISSING_SPEC");
    }
  });

  it("trusts a quantity given by a spreadsheet column", () => {
    expect(matcher.match("INT TERM QO 1P 20A SQD", { qty: 1, uom: "PZA" }).extra_flags).toEqual([]);
  });
});

describe("UX-GREEN: WhatsApp noise", () => {
  it("keeps only the material", () => {
    const lines = extractWhatsAppLines(
      [
        "Hola buen día inge",
        "Tel 81 1234 5678",
        "necesito para mañana",
        "Av. Constitución 1200 Col. Centro, Monterrey",
        "3 pastillas QO 1p 20a",
        "es para el lunes a las 10 am",
        "Contacto: 8112345678",
        "gracias",
      ].join("\n"),
    );
    expect(lines.map((line) => line.raw_text)).toEqual(["3 pastillas QO 1p 20a"]);
  });

  it.each([
    "hola necesito cinta aislante",
    "hola apartarrayos",
    "necesito 2 apartarrayos para mañana",
    "urgente multimetro",
    "pedido: 3 transformadores 45 kva",
    "entregar 5 cintas aislantes",
    "3 pastillas qo 1p 20a tel 8112345678",
    "contacto duplex",
  ])("never drops '%s'", (message) => {
    expect(extractWhatsAppLines(message)).toHaveLength(1);
  });

  it("recognises chat without hiding unknown words", () => {
    expect(isChatFiller("Hola Juan")).toBe(true);
    expect(isChatFiller("¿Cuándo me lo entregan?")).toBe(true);
    expect(isChatFiller("apartarrayos para mañana")).toBe(false);
  });
});

describe("UX-GREEN: splitting one message into items", () => {
  it.each([
    [
      "50m poliducto naranja 3/4, 10 codos pared delgada 3/4",
      ["50m poliducto naranja 3/4", "10 codos pared delgada 3/4"],
    ],
    ["6 pastillas qo, 2 polos, 30 amp", ["6 pastillas qo, 2 polos, 30 amp"]],
    ["pastilla qo 1p 20a, 6 pzas", ["pastilla qo 1p 20a, 6 pzas"]],
    [
      "1,500 m cable 12 negro thw condumex, 2,5 rollos cable 14 negro y 3 pastillas qo 1p 20a",
      ["1,500 m cable 12 negro thw condumex", "2,5 rollos cable 14 negro", "3 pastillas qo 1p 20a"],
    ],
    ["3 pastillas qo 1p 20a, cable 12 rojo", ["3 pastillas qo 1p 20a", "cable 12 rojo"]],
    ["5 coples 1/2 y 3/4", ["5 coples 1/2 y 3/4"]],
  ])("splits '%s'", (message, expected) => {
    expect(extractWhatsAppLines(message).map((line) => line.raw_text)).toEqual(expected);
  });
});
