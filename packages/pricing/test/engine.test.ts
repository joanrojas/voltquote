import { describe, expect, it } from "vitest";
import type {
  CanonicalCustomerRecord,
  CanonicalPriceRecord,
  CanonicalSkuRecord,
  CanonicalStockRecord,
} from "@voltquote/schema";
import {
  applyDiscount,
  canSendQuote,
  computeIva,
  convertToSellingUom,
  convertUsdToMxn,
  isCopperPriceStale,
  priceLine,
  priceQuote,
} from "../src/index.js";

const NOW = new Date("2026-12-20T12:00:00-06:00");

const customer: CanonicalCustomerRecord = {
  erp_customer_id: "CLI-0482",
  rfc: "TEI180512AB9",
  legal_name: "Tableros Eléctricos Industriales del Norte S.A. de C.V.",
  segment: "TABLERISTA",
  price_list_code: "TIER_TABLERISTA_A",
  default_discount_pct: 22,
  brand_discounts: { SCHNEIDER: 32, SIEMENS: 30, VIAKON: 16 },
  credit_status: "ACTIVE",
  payment_terms_days: 30,
};

function cableSku(overrides: Partial<CanonicalSkuRecord> = {}): CanonicalSkuRecord {
  return {
    erp_sku_id: "SLX597",
    erp_code: "VKN-THW12-NG-100",
    manufacturer_part_number: "SLX597",
    raw_description: "CAB CU THW-LS CAL 12 NG R/100M VIAKON 600V",
    brand_raw: "VIAKON",
    category_raw: "CABLES Y CONDUCTORES",
    selling_uom: "RLL100",
    base_uom: "M",
    pack_conversion_factor: 100,
    is_copper_indexed: true,
    is_active: true,
    sat_clave_prod_serv: "26121636",
    updated_at: "2026-12-20T08:00:00-06:00",
    ...overrides,
  };
}

function cablePrice(overrides: Partial<CanonicalPriceRecord> = {}): CanonicalPriceRecord {
  return {
    erp_sku_id: "SLX597",
    price_list_code: "LISTA_BASE",
    currency: "MXN",
    list_price: 8025,
    unit_cost: 5000,
    min_margin_pct: 12,
    price_updated_at: "2026-12-20T08:00:00-06:00",
    ...overrides,
  };
}

function stock(qty: number, sku = "SLX597"): CanonicalStockRecord[] {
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
    {
      erp_sku_id: sku,
      branch_code: "SUC_CDMX_VALLEJO",
      branch_name: "Sucursal CDMX Vallejo",
      qty_on_hand: 0,
      qty_committed: 0,
      qty_available: 0,
      snapshot_at: "2026-12-20T08:00:00-06:00",
    },
    {
      erp_sku_id: sku,
      branch_code: "SUC_GDL",
      branch_name: "Sucursal Guadalajara",
      qty_on_hand: 2,
      qty_committed: 0,
      qty_available: 2,
      snapshot_at: "2026-12-20T08:00:00-06:00",
    },
  ];
}

describe("deterministic decimal pricing engine", () => {
  it("converts USD list price with the configured FX rate", () => {
    expect(convertUsdToMxn(10, 20.45).toString()).toBe("204.5");
  });

  it("applies customer brand discount tiers without floating-point drift", () => {
    expect(applyDiscount(100, 35).toString()).toBe("65");
    expect(applyDiscount("8025.00", 16).toString()).toBe("6741");
  });

  it("computes 16% IVA on the quote subtotal", () => {
    const iva = computeIva(1000);
    expect(iva.iva_amount.toString()).toBe("160");
    expect(iva.grand_total.toString()).toBe("1160");
  });

  it("100× cable UoM blowup: 100 meters of a RLL100 SKU quotes 1 roll, never 100 rolls", () => {
    const conversion = convertToSellingUom({
      requested_qty: 100,
      requested_uom: "M",
      sku: cableSku(),
    });
    expect(conversion.error).toBeNull();
    expect(conversion.quoted_qty.toString()).toBe("1");
    expect(conversion.quoted_uom).toBe("RLL100");
    expect(conversion.conversion_formula).toContain("100 M ÷ 100");

    const priced = priceLine(
      {
        sku: cableSku(),
        price: cablePrice(),
        customer,
        stock: stock(20),
        requested_qty: 100,
        requested_uom: "metros",
        category: "cable",
        match_confidence: 0.96,
        match_type: "EXACT",
      },
      { fx_usd_mxn: 20.45, now: NOW },
    );

    // Viakon brand discount 16% → 8025 * 0.84 = 6741 per roll
    expect(priced.quoted_qty).toBe(1);
    expect(priced.quoted_uom).toBe("RLL100");
    expect(priced.unit_net_price).toBe(6741);
    expect(priced.line_subtotal).toBe(6741);
    // The blowup would have been 100 * 6741 = 674,100
    expect(priced.line_subtotal).not.toBe(674100);
    expect(priced.flags).toContain("UOM_CONVERTED");
    expect(priced.traffic_light).toBe("YELLOW");
  });

  it("250 m of a 100 m roll rounds UP to 3 rolls and stays Yellow", () => {
    const priced = priceLine(
      {
        sku: cableSku(),
        price: cablePrice(),
        customer,
        stock: stock(20),
        requested_qty: 250,
        requested_uom: "M",
        match_confidence: 0.95,
        match_type: "EXACT",
      },
      { fx_usd_mxn: 20.45, now: NOW },
    );
    expect(priced.quoted_qty).toBe(3);
    expect(priced.flags).toContain("UOM_ROUNDING");
    expect(priced.conversion_formula).toMatch(/3 RLL100/);
    expect(priced.line_subtotal).toBe(20223); // 3 * 6741
    expect(priced.traffic_light).toBe("YELLOW");
  });

  it("downgrades stale copper prices older than the 48h TTL to Yellow", () => {
    const stalePrice = cablePrice({
      price_updated_at: "2026-12-15T12:00:00-06:00", // 5 days
    });
    expect(isCopperPriceStale(cableSku(), stalePrice, NOW, 48)).toBe(true);

    const priced = priceLine(
      {
        sku: cableSku(),
        price: stalePrice,
        customer,
        stock: stock(20),
        requested_qty: 1,
        requested_uom: "RLL100",
        match_confidence: 0.97,
        match_type: "EXACT",
      },
      { fx_usd_mxn: 20.45, now: NOW, copper_ttl_hours: 48 },
    );
    expect(priced.flags).toContain("STALE_COPPER");
    expect(priced.traffic_light).toBe("YELLOW");
    expect(priced.copper_age_hours).toBeGreaterThan(48);
  });

  it("treats unparseable or future copper timestamps as stale", () => {
    expect(isCopperPriceStale(cableSku(), cablePrice({ price_updated_at: "not-a-date" }), NOW, 48)).toBe(
      true,
    );
    expect(
      isCopperPriceStale(cableSku(), cablePrice({ price_updated_at: "2026-12-21T12:00:00-06:00" }), NOW, 48),
    ).toBe(true);

    const nanPriced = priceLine(
      {
        sku: cableSku(),
        price: cablePrice({ price_updated_at: "totally-invalid" }),
        customer,
        stock: stock(20),
        requested_qty: 1,
        requested_uom: "RLL100",
        match_confidence: 0.97,
        match_type: "EXACT",
      },
      { fx_usd_mxn: 20.45, now: NOW, copper_ttl_hours: 48 },
    );
    expect(nanPriced.flags).toContain("STALE_COPPER");
    expect(nanPriced.traffic_light).toBe("YELLOW");
  });

  it("locks incompatible cable UoM as RED instead of pricing packs as GREEN", () => {
    const priced = priceLine(
      {
        sku: cableSku(),
        price: cablePrice(),
        customer,
        stock: stock(20),
        requested_qty: 50,
        requested_uom: "PZA",
        match_confidence: 0.97,
        match_type: "EXACT",
      },
      { fx_usd_mxn: 20.45, now: NOW },
    );
    expect(priced.uom_error).toBeTruthy();
    expect(priced.flags).toContain("UOM_ERROR");
    expect(priced.traffic_light).toBe("RED");
    expect(priced.quoted_qty).toBe(50);
  });

  it("keeps a fresh copper price Green when UoM, stock, and margin are clean", () => {
    const priced = priceLine(
      {
        sku: cableSku(),
        price: cablePrice(),
        customer,
        stock: stock(20),
        requested_qty: 2,
        requested_uom: "rollo",
        match_confidence: 0.97,
        match_type: "EXACT",
      },
      { fx_usd_mxn: 20.45, now: NOW },
    );
    expect(priced.flags).not.toContain("STALE_COPPER");
    expect(priced.traffic_light).toBe("GREEN");
    expect(priced.line_subtotal).toBe(13482);
  });

  it("locks a line Red when margin is below the floor", () => {
    const priced = priceLine(
      {
        sku: cableSku({ is_copper_indexed: false }),
        price: cablePrice({
          list_price: 100,
          unit_cost: 95,
          min_margin_pct: 12,
        }),
        customer: { ...customer, brand_discounts: {}, default_discount_pct: 0 },
        stock: stock(20),
        requested_qty: 1,
        requested_uom: "RLL100",
        match_confidence: 0.99,
        match_type: "EXACT",
      },
      { fx_usd_mxn: 20.45, now: NOW },
    );
    // margin = (100-95)/100 = 5% < 12%
    expect(priced.line_margin_pct).toBe(5);
    expect(priced.flags).toContain("BELOW_MARGIN_FLOOR");
    expect(priced.traffic_light).toBe("RED");
    expect(priced.lock_reason).toMatch(/Margen/);
  });

  it("prices a USD breaker into MXN, applies Schneider tier discount, and adds IVA at quote level", () => {
    const sku: CanonicalSkuRecord = {
      erp_sku_id: "QO120",
      erp_code: "SQD-QO120",
      manufacturer_part_number: "QO120",
      raw_description: "INT TERM QO 1P 20A SQD",
      brand_raw: "SCHNEIDER",
      category_raw: "INTERRUPTORES",
      selling_uom: "PZA",
      base_uom: "PZA",
      pack_conversion_factor: 1,
      is_copper_indexed: false,
      is_active: true,
      sat_clave_prod_serv: "39121000",
      updated_at: "2026-12-20T08:00:00-06:00",
    };
    const priced = priceLine(
      {
        sku,
        price: {
          erp_sku_id: "QO120",
          price_list_code: "LISTA_BASE",
          currency: "USD",
          list_price: 10,
          unit_cost: 6,
          min_margin_pct: 18,
          price_updated_at: "2026-12-20T08:00:00-06:00",
        },
        customer,
        stock: stock(50, "QO120"),
        requested_qty: 3,
        requested_uom: "PZA",
        match_confidence: 0.98,
        match_type: "EXACT",
      },
      { fx_usd_mxn: 20.45, now: NOW },
    );
    // 10 USD * 20.45 = 204.50 MXN; 32% Schneider discount → 139.06
    expect(priced.unit_list_price_mxn).toBe(204.5);
    expect(priced.discount_pct).toBe(32);
    expect(priced.unit_net_price).toBe(139.06);
    expect(priced.line_subtotal).toBe(417.18);
    expect(priced.flags).toContain("USD_FX_APPLIED");

    const totals = priceQuote([priced], { fx_usd_mxn: 20.45, now: NOW });
    expect(totals.subtotal).toBe(417.18);
    expect(totals.iva_amount).toBe(66.75);
    expect(totals.grand_total).toBe(483.93);
  });

  it("marks zero stock across all branches as Red", () => {
    const priced = priceLine(
      {
        sku: cableSku({ is_copper_indexed: false }),
        price: cablePrice(),
        customer,
        stock: stock(0).map((s) => ({ ...s, qty_available: 0, qty_on_hand: 0 })),
        requested_qty: 1,
        requested_uom: "RLL100",
        match_confidence: 0.99,
        match_type: "EXACT",
      },
      { fx_usd_mxn: 20.45, now: NOW },
    );
    expect(priced.traffic_light).toBe("RED");
    expect(priced.flags).toContain("ZERO_STOCK");
  });

  it("refuses to send a quote with unresolved Red lines or no approver", () => {
    expect(
      canSendQuote({
        status: "APPROVED",
        approved_by_user_id: null,
        lines: [{ traffic_light: "GREEN" }],
      }).ok,
    ).toBe(false);
    expect(
      canSendQuote({
        status: "APPROVED",
        approved_by_user_id: "user-1",
        lines: [{ traffic_light: "RED" }],
      }).ok,
    ).toBe(false);
    expect(
      canSendQuote({
        status: "APPROVED",
        approved_by_user_id: "user-1",
        lines: [{ traffic_light: "GREEN" }, { traffic_light: "YELLOW" }],
      }).ok,
    ).toBe(true);
  });
});
