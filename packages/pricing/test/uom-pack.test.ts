import { describe, expect, it } from "vitest";
import type { CanonicalSkuRecord } from "@voltquote/schema";
import { convertToSellingUom, D, formatBoxContents, priceLine, storedBoxSize } from "../src/index.js";

const NOW = new Date("2026-12-20T12:00:00-06:00");

function sku(overrides: Partial<CanonicalSkuRecord> = {}): CanonicalSkuRecord {
  return {
    erp_sku_id: "TAU-8X1",
    erp_code: "TAU-8X1",
    manufacturer_part_number: "TAU-8X1",
    raw_description: "TORNILLO AUTORROSCANTE 8X1",
    brand_raw: "GENERICO",
    category_raw: "TORNILLERIA",
    selling_uom: "PZA",
    base_uom: "PZA",
    pack_conversion_factor: 1,
    is_copper_indexed: false,
    is_active: true,
    sat_clave_prod_serv: "31161500",
    updated_at: "2026-12-20T08:00:00-06:00",
    ...overrides,
  };
}

const customer = {
  erp_customer_id: "CLI-0482",
  rfc: "TEI180512AB9",
  legal_name: "Tableros Eléctricos Industriales del Norte S.A. de C.V.",
  segment: "TABLERISTA" as const,
  price_list_code: "TIER_TABLERISTA_A",
  default_discount_pct: 0,
  brand_discounts: {},
  credit_status: "ACTIVE" as const,
  payment_terms_days: 30,
};

describe("box pack size from the catalog", () => {
  it("prices a box of screws stored as 100 pieces as 100 pieces", () => {
    const conversion = convertToSellingUom({
      requested_qty: 1,
      requested_uom: "caja",
      sku: sku({ pack_size: 100 }),
    });
    expect(conversion.error).toBeNull();
    expect(conversion.quoted_qty.toString()).toBe("100");
    expect(conversion.quoted_uom).toBe("PZA");
    expect(conversion.pack_display).toBe("1 caja (100 pzas)");
    expect(conversion.requested_base_qty.toString()).toBe("100");

    const priced = priceLine(
      {
        sku: sku({ pack_size: 100 }),
        price: {
          erp_sku_id: "TAU-8X1",
          price_list_code: "LISTA_BASE",
          currency: "MXN",
          list_price: 1.2,
          unit_cost: 0.7,
          min_margin_pct: 12,
          price_updated_at: "2026-12-20T08:00:00-06:00",
        },
        customer,
        stock: [
          {
            erp_sku_id: "TAU-8X1",
            branch_code: "CEDIS_MTY",
            branch_name: "CEDIS Monterrey",
            qty_on_hand: 500,
            qty_committed: 0,
            qty_available: 500,
            snapshot_at: "2026-12-20T08:00:00-06:00",
          },
        ],
        requested_qty: 1,
        requested_uom: "CJA10",
        match_confidence: 0.99,
        match_type: "EXACT",
      },
      { fx_usd_mxn: 20.45, now: NOW },
    );
    expect(priced.quoted_qty).toBe(100);
    expect(priced.pack_display).toBe("1 caja (100 pzas)");
    expect(priced.line_subtotal).toBe(120);
    expect(priced.uom_error).toBeNull();
  });

  it("asks how many pieces the box holds and does not price when size is missing", () => {
    const conversion = convertToSellingUom({
      requested_qty: 5,
      requested_uom: "cajas",
      sku: sku(),
    });
    expect(conversion.error).toMatch(/Cuántas piezas trae la caja/);
    expect(conversion.pack_display).toBeNull();
    expect(storedBoxSize(sku())).toBeNull();

    const priced = priceLine(
      {
        sku: sku(),
        price: {
          erp_sku_id: "TAU-8X1",
          price_list_code: "LISTA_BASE",
          currency: "MXN",
          list_price: 1.2,
          unit_cost: 0.7,
          min_margin_pct: 12,
          price_updated_at: "2026-12-20T08:00:00-06:00",
        },
        customer,
        stock: [
          {
            erp_sku_id: "TAU-8X1",
            branch_code: "CEDIS_MTY",
            branch_name: "CEDIS Monterrey",
            qty_on_hand: 500,
            qty_committed: 0,
            qty_available: 500,
            snapshot_at: "2026-12-20T08:00:00-06:00",
          },
        ],
        requested_qty: 5,
        requested_uom: "CAJA",
        match_type: "EXACT",
      },
      { fx_usd_mxn: 20.45, now: NOW },
    );
    expect(priced.uom_error).toMatch(/Cuántas piezas trae la caja/);
    expect(priced.quoted_qty).toBe(0);
    expect(priced.line_subtotal).toBe(0);
    expect(priced.traffic_light).toBe("YELLOW");
    expect(priced.flags).toContain("UOM_ERROR");
  });

  it("never defaults a missing box to 10 pieces", () => {
    const conversion = convertToSellingUom({
      requested_qty: 1,
      requested_uom: "CJA10",
      sku: sku({ selling_uom: "PZA", pack_conversion_factor: 1 }),
    });
    expect(conversion.error).toBeTruthy();
    expect(conversion.quoted_qty.toString()).not.toBe("10");
  });

  it("converts a part box with Decimal HALF_UP pieces", () => {
    const conversion = convertToSellingUom({
      requested_qty: 0.5,
      requested_uom: "caja",
      sku: sku({ pack_size: 100 }),
    });
    expect(conversion.error).toBeNull();
    expect(conversion.quoted_qty.toString()).toBe("50");
    expect(conversion.pack_display).toBe("0.5 caja (50 pzas)");
    expect(formatBoxContents(D("1.5"), 100)).toBe("1.5 cajas (150 pzas)");
  });

  it("quotes pieces of a box-sold SKU with the seller pack size, not factor 1", () => {
    const boxSku = sku({
      selling_uom: "CJA10",
      base_uom: "PZA",
      pack_conversion_factor: 1,
      pack_size: 100,
    });
    const conversion = convertToSellingUom({
      requested_qty: 50,
      requested_uom: "PZA",
      sku: boxSku,
    });
    expect(conversion.error).toBeNull();
    expect(conversion.quoted_qty.toString()).toBe("1");
    expect(conversion.quoted_uom).toBe("CJA10");
    expect(conversion.quoted_base_qty.toString()).toBe("100");
    expect(conversion.pack_display).toBe("1 caja (100 pzas)");

    const priced = priceLine(
      {
        sku: sku({
          selling_uom: "CAJA",
          base_uom: "PZA",
          pack_conversion_factor: 1,
        }),
        price: {
          erp_sku_id: "TAU-8X1",
          price_list_code: "LISTA_BASE",
          currency: "MXN",
          list_price: 120,
          unit_cost: 70,
          min_margin_pct: 12,
          price_updated_at: "2026-12-20T08:00:00-06:00",
        },
        customer,
        stock: [
          {
            erp_sku_id: "TAU-8X1",
            branch_code: "CEDIS_MTY",
            branch_name: "CEDIS Monterrey",
            qty_on_hand: 20,
            qty_committed: 0,
            qty_available: 20,
            snapshot_at: "2026-12-20T08:00:00-06:00",
          },
        ],
        requested_qty: 50,
        requested_uom: "PZA",
        pack_size_override: 100,
        match_type: "EXACT",
      },
      { fx_usd_mxn: 20.45, now: NOW },
    );
    expect(priced.quoted_qty).toBe(1);
    expect(priced.quoted_uom).toBe("CJA10");
    expect(priced.pack_display).toBe("1 caja (100 pzas)");
    expect(priced.line_subtotal).toBe(120);
  });

  it("uses a seller pack-size answer only after it is typed", () => {
    const priced = priceLine(
      {
        sku: sku(),
        price: {
          erp_sku_id: "TAU-8X1",
          price_list_code: "LISTA_BASE",
          currency: "MXN",
          list_price: 1.2,
          unit_cost: 0.7,
          min_margin_pct: 12,
          price_updated_at: "2026-12-20T08:00:00-06:00",
        },
        customer,
        stock: [],
        requested_qty: 1,
        requested_uom: "caja",
        pack_size_override: 100,
        match_type: "EXACT",
      },
      { fx_usd_mxn: 20.45, now: NOW },
    );
    expect(priced.quoted_qty).toBe(100);
    expect(priced.pack_display).toBe("1 caja (100 pzas)");
    expect(priced.line_subtotal).toBe(120);
  });
});

describe("existing roll, reel, and pipe conversions stay unchanged", () => {
  const cable = sku({
    erp_sku_id: "SLX597",
    selling_uom: "RLL100",
    base_uom: "M",
    pack_conversion_factor: 100,
    raw_description: "CAB CU THW-LS CAL 12 NG R/100M",
  });

  it("converts 100 meters of a RLL100 SKU to 1 roll", () => {
    const conversion = convertToSellingUom({
      requested_qty: 100,
      requested_uom: "M",
      sku: cable,
    });
    expect(conversion.error).toBeNull();
    expect(conversion.quoted_qty.toString()).toBe("1");
    expect(conversion.quoted_uom).toBe("RLL100");
  });

  it("converts 1 RLL100 requested as meters back to 100 M of base", () => {
    const conversion = convertToSellingUom({
      requested_qty: 1,
      requested_uom: "RLL100",
      sku: cable,
    });
    expect(conversion.quoted_base_qty.toString()).toBe("100");
  });

  it("converts CAR1000 reels with the locked 1000 m factor", () => {
    const reel = sku({
      selling_uom: "CAR1000",
      base_uom: "M",
      pack_conversion_factor: 1000,
    });
    const conversion = convertToSellingUom({
      requested_qty: 1000,
      requested_uom: "M",
      sku: reel,
    });
    expect(conversion.error).toBeNull();
    expect(conversion.quoted_qty.toString()).toBe("1");
    expect(conversion.quoted_uom).toBe("CAR1000");
  });

  it("converts TRM3M pipe lengths with the locked 3 m factor", () => {
    const pipe = sku({
      selling_uom: "TRM3M",
      base_uom: "M",
      pack_conversion_factor: 3,
    });
    const conversion = convertToSellingUom({
      requested_qty: 6,
      requested_uom: "M",
      sku: pipe,
    });
    expect(conversion.error).toBeNull();
    expect(conversion.quoted_qty.toString()).toBe("2");
    expect(conversion.quoted_uom).toBe("TRM3M");
  });

  it("keeps meter requests on a meter-sold SKU unchanged", () => {
    const meters = sku({
      selling_uom: "M",
      base_uom: "M",
      pack_conversion_factor: 1,
    });
    const conversion = convertToSellingUom({
      requested_qty: 12.5,
      requested_uom: "metros",
      sku: meters,
    });
    expect(conversion.error).toBeNull();
    expect(conversion.quoted_qty.toString()).toBe("12.5");
    expect(conversion.quoted_uom).toBe("M");
  });
});
