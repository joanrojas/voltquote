import { describe, expect, it } from "vitest";
import {
  CanonicalCustomerRecordSchema,
  CanonicalPriceRecordSchema,
  CanonicalSkuRecordSchema,
  CanonicalStockRecordSchema,
  BrandEquivalentSchema,
  QuoteLineSchema,
  QuoteSchema,
  RfqLineSchema,
  RfqSchema,
  AuditEventSchema,
  LostSaleEventSchema,
  LostSaleReasonSchema,
  RecordLostSaleRequestSchema,
  ChannelRouteSchema,
  InboundEventSchema,
  InboundChannelSchema,
} from "../src/index.js";

describe("canonical Zod validators", () => {
  it("accepts the locked CanonicalSkuRecord example", () => {
    const parsed = CanonicalSkuRecordSchema.parse({
      erp_sku_id: "SLX597",
      erp_code: "VKN-THW12-NG-100",
      manufacturer_part_number: "SLX597",
      raw_description: "CAB CU THW-LS CAL 6 NG R/100M VIAKON 600V",
      brand_raw: "VIAKON",
      category_raw: "CABLES Y CONDUCTORES",
      selling_uom: "RLL100",
      base_uom: "M",
      pack_conversion_factor: 100.0,
      is_copper_indexed: true,
      is_active: true,
      sat_clave_prod_serv: "26121636",
      updated_at: "2026-12-20T08:00:00-06:00",
    });
    expect(parsed.selling_uom).toBe("RLL100");
  });

  it("requires price_updated_at to be an offset datetime and accepts UOM_ERROR flags", () => {
    expect(() =>
      CanonicalPriceRecordSchema.parse({
        erp_sku_id: "SLX597",
        price_list_code: "LISTA_BASE",
        currency: "MXN",
        list_price: 8025.0,
        unit_cost: 6420.0,
        min_margin_pct: 12.0,
        price_updated_at: "2026-12-19",
      }),
    ).toThrow();
    expect(() =>
      CanonicalPriceRecordSchema.parse({
        erp_sku_id: "SLX597",
        price_list_code: "LISTA_BASE",
        currency: "MXN",
        list_price: 8025.0,
        unit_cost: 6420.0,
        min_margin_pct: 12.0,
        price_updated_at: "not-a-date",
      }),
    ).toThrow();
    expect(
      CanonicalPriceRecordSchema.parse({
        erp_sku_id: "SLX597",
        price_list_code: "LISTA_BASE",
        currency: "MXN",
        list_price: 8025.0,
        unit_cost: 6420.0,
        min_margin_pct: 12.0,
        price_updated_at: "2026-12-19T18:30:00-06:00",
      }).price_updated_at,
    ).toBe("2026-12-19T18:30:00-06:00");
    expect(
      QuoteLineSchema.parse({
        id: "ql1",
        quote_id: "q1",
        rfq_line_id: "l1",
        matched_sku_id: "sku-1",
        match_type: "EXACT",
        traffic_light: "RED",
        flags: ["UOM_ERROR"],
        quoted_qty: 50,
        quoted_uom: "RLL100",
        conversion_formula: null,
        unit_list_price: 100,
        discount_pct: 20,
        unit_net_price: 80,
        unit_cost: 60,
        line_total: 4000,
        line_margin_pct: 25,
        match_confidence: 0.95,
        candidate_alternatives: [],
      }).flags,
    ).toContain("UOM_ERROR");
  });

  it("accepts price, stock, and customer canonical records", () => {
    expect(
      CanonicalPriceRecordSchema.parse({
        erp_sku_id: "SLX597",
        price_list_code: "LISTA_BASE",
        currency: "MXN",
        list_price: 8025.0,
        unit_cost: 6420.0,
        min_margin_pct: 12.0,
        price_updated_at: "2026-12-19T18:30:00-06:00",
      }).currency,
    ).toBe("MXN");

    expect(
      CanonicalStockRecordSchema.parse({
        erp_sku_id: "SLX597",
        branch_code: "CEDIS_MTY",
        branch_name: "CEDIS Monterrey",
        qty_on_hand: 18.0,
        qty_committed: 3.0,
        qty_available: 15.0,
        snapshot_at: "2026-12-20T08:00:00-06:00",
      }).qty_available,
    ).toBe(15);

    expect(
      CanonicalCustomerRecordSchema.parse({
        erp_customer_id: "CLI-0482",
        rfc: "TEI180512AB9",
        legal_name: "Tableros Eléctricos Industriales del Norte S.A. de C.V.",
        segment: "TABLERISTA",
        price_list_code: "TIER_TABLERISTA_A",
        default_discount_pct: 22.0,
        brand_discounts: { SCHNEIDER: 32.0, SIEMENS: 30.0, VIAKON: 16.0 },
        credit_status: "ACTIVE",
        payment_terms_days: 30,
        uso_cfdi: "G03",
        regimen_fiscal: "601",
      }).segment,
    ).toBe("TABLERISTA");
  });

  it("accepts optional SAT CFDI 4.0 pass-through fields on SKU and customer", () => {
    const sku = CanonicalSkuRecordSchema.parse({
      erp_sku_id: "SLX597",
      erp_code: "VKN-THW12-NG-100",
      manufacturer_part_number: "SLX597",
      raw_description: "CAB CU THW-LS CAL 6 NG R/100M VIAKON 600V",
      brand_raw: "VIAKON",
      category_raw: "CABLES Y CONDUCTORES",
      selling_uom: "RLL100",
      base_uom: "M",
      pack_conversion_factor: 100.0,
      is_copper_indexed: true,
      is_active: true,
      sat_clave_prod_serv: "26121636",
      sat_clave_unidad: "MTR",
      updated_at: "2026-12-20T08:00:00-06:00",
    });
    expect(sku.sat_clave_unidad).toBe("MTR");
  });

  it("accepts a stored box pack size and rejects a non-positive size", () => {
    const base = {
      erp_sku_id: "TAU-8X1",
      erp_code: "TAU-8X1",
      manufacturer_part_number: "TAU-8X1",
      raw_description: "TORNILLO AUTORROSCANTE 8X1",
      brand_raw: "GENERICO",
      category_raw: "TORNILLERIA",
      selling_uom: "PZA",
      base_uom: "PZA",
      pack_conversion_factor: 1,
      pack_size: 100,
      is_copper_indexed: false,
      is_active: true,
      sat_clave_prod_serv: "31161500",
      updated_at: "2026-12-20T08:00:00-06:00",
    };
    expect(CanonicalSkuRecordSchema.parse(base).pack_size).toBe(100);
    expect(() => CanonicalSkuRecordSchema.parse({ ...base, pack_size: 0 })).toThrow();
    expect(() => CanonicalSkuRecordSchema.parse({ ...base, pack_size: 10.5 })).toThrow();
  });

  it("rejects a SKU missing pack_conversion_factor", () => {
    expect(() =>
      CanonicalSkuRecordSchema.parse({
        erp_sku_id: "X",
        erp_code: "X",
        manufacturer_part_number: "X",
        raw_description: "X",
        brand_raw: "X",
        category_raw: "X",
        selling_uom: "PZA",
        base_uom: "PZA",
        is_copper_indexed: false,
        is_active: true,
        sat_clave_prod_serv: "00000000",
        updated_at: "2026-12-20T08:00:00-06:00",
      }),
    ).toThrow();
  });

  it("validates RFQ, Quote, BrandEquivalent, and AuditEvent shapes", () => {
    RfqSchema.parse({
      id: "rfq-1",
      distributor_id: "d1",
      customer_id: null,
      assigned_user_id: null,
      channel: "WHATSAPP",
      status: "NEW",
      source_files: [],
      raw_message: "3 pastillas QO de 20",
      received_at: "2026-12-20T08:00:00-06:00",
    });
    RfqLineSchema.parse({
      id: "l1",
      rfq_id: "rfq-1",
      line_number: 1,
      raw_text: "3 pastillas QO de 20",
      source_ref: { message_line: 2 },
      parsed_qty: 3,
      parsed_uom: "PZA",
      parsed_specs: { series: "QO", amps: 20 },
      extraction_confidence: 0.9,
    });
    QuoteSchema.parse({
      id: "q1",
      distributor_id: "d1",
      rfq_id: "rfq-1",
      folio: "COT-0001",
      version: 1,
      currency: "MXN",
      fx_rate_applied: 20.45,
      subtotal: 100,
      iva_amount: 16,
      grand_total: 116,
      overall_margin_pct: 18,
      valid_until: "2026-12-22",
      status: "DRAFT",
      approved_by_user_id: null,
      approved_at: null,
      pdf_url: null,
      erp_export_url: null,
      loss_reason: null,
    });
    QuoteLineSchema.parse({
      id: "ql1",
      quote_id: "q1",
      rfq_line_id: "l1",
      matched_sku_id: "sku-1",
      match_type: "EXACT",
      traffic_light: "GREEN",
      flags: [],
      quoted_qty: 3,
      quoted_uom: "PZA",
      conversion_formula: null,
      unit_list_price: 100,
      discount_pct: 20,
      unit_net_price: 80,
      unit_cost: 60,
      line_total: 240,
      line_margin_pct: 25,
      match_confidence: 0.95,
      candidate_alternatives: [],
    });
    BrandEquivalentSchema.parse({
      id: "eq1",
      distributor_id: null,
      source_brand: "SCHNEIDER",
      source_mpn: "QO120",
      target_brand: "SIEMENS",
      target_mpn: "Q120",
      equivalence_type: "FUNCTIONAL_CHECK_MOUNT",
      compatibility_notes: "QP no entra en tablero QO",
      is_verified: true,
      mount_compatible: false,
      source_busbar_family: "QO",
      target_busbar_family: "QP",
    });
    AuditEventSchema.parse({
      id: "a1",
      distributor_id: "d1",
      user_id: "u1",
      entity_type: "Quote",
      entity_id: "q1",
      action: "APPROVE_QUOTE",
      payload: { folio: "COT-0001" },
      created_at: "2026-12-20T08:00:00-06:00",
    });
  });

  it("accepts LostSaleReason values and preserves leading-zero SKU codes", () => {
    expect(LostSaleReasonSchema.parse("SIN_STOCK")).toBe("SIN_STOCK");
    expect(() => LostSaleReasonSchema.parse("PRICE")).toThrow();
    const event = LostSaleEventSchema.parse({
      id: "lost-1",
      distributor_id: "d1",
      rfq_id: "rfq-1",
      quote_id: "q1",
      line_id: "ql1",
      sku_code: "00120",
      reason: "PRECIO",
      competitor_price_centavos: 185050,
      note: "Igualar lista del competidor",
      lost_amount_centavos: 24000,
      actor_id: "local-dev",
      recorded_at: "2026-12-20T08:00:00-06:00",
      scope: "LINE",
      brand: "SCHNEIDER",
      family: "breaker",
      buyer_key: "CLI-0482",
      buyer_name: "Tableros Eléctricos Industriales del Norte S.A. de C.V.",
    });
    expect(event.sku_code).toBe("00120");
    expect(event.lost_amount_centavos).toBe(24000);
  });

  it("rejects lost-sale requests that send client totals or omit a line id", () => {
    expect(() =>
      RecordLostSaleRequestSchema.parse({
        scope: "LINE",
        reason: "SIN_STOCK",
      }),
    ).toThrow();
    expect(() =>
      RecordLostSaleRequestSchema.parse({
        scope: "QUOTE",
        reason: "PRECIO",
        lost_amount_centavos: 999,
      }),
    ).toThrow();
    expect(
      RecordLostSaleRequestSchema.parse({
        scope: "QUOTE",
        reason: "PRECIO",
        competitor_price_mxn: "1850.50",
      }).reason,
    ).toBe("PRECIO");
    expect(() =>
      RecordLostSaleRequestSchema.parse({
        scope: "QUOTE",
        reason: "PRECIO",
        competitor_price_centavos: Number.MAX_SAFE_INTEGER + 1,
      }),
    ).toThrow();
  });

  it("accepts inbound channel routes and events and rejects unknown channels", () => {
    expect(InboundChannelSchema.parse("email")).toBe("email");
    expect(() => InboundChannelSchema.parse("EMAIL")).toThrow();
    const route = ChannelRouteSchema.parse({
      id: "route-1",
      distributor_id: "d1",
      channel: "whatsapp",
      address_or_phone_id: "1234567890",
      active: true,
      created_at: "2026-12-21T08:00:00-06:00",
      updated_at: "2026-12-21T08:00:00-06:00",
    });
    expect(route.address_or_phone_id).toBe("1234567890");
    const event = InboundEventSchema.parse({
      id: "evt-1",
      distributor_id: "d1",
      channel: "email",
      provider_message_id: "<rfq-1@contractor.mx>",
      sender_handle: "compras@obra.mx",
      subject: "Lista de materiales",
      payload_jsonb: { provider: "postmark" },
      status: "RECEIVED",
      rfq_id: null,
      received_at: "2026-12-21T08:00:00-06:00",
      processed_at: null,
      error_message: null,
    });
    expect(event.provider_message_id).toBe("<rfq-1@contractor.mx>");
    expect(() =>
      ChannelRouteSchema.parse({
        ...route,
        address_or_phone_id: "   ",
      }),
    ).toThrow();
    expect(() =>
      ChannelRouteSchema.parse({
        ...route,
        address_or_phone_id: "ABC123",
      }),
    ).toThrow();
    expect(
      InboundEventSchema.parse({
        ...event,
        provider_message_id: "  wamid.CASE  ",
      }).provider_message_id,
    ).toBe("wamid.CASE");
  });
});
