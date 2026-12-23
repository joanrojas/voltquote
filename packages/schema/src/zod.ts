import { z } from "zod";
import {
  AUDIT_ACTIONS,
  CREDIT_STATUSES,
  CURRENCIES,
  CUSTOMER_SEGMENTS,
  EQUIVALENCE_TYPES,
  ERP_TYPES,
  INBOUND_CHANNELS,
  INBOUND_EVENT_STATUSES,
  LOST_SALE_REASONS,
  LOST_SALE_SCOPES,
  MATCH_TYPES,
  QUOTE_LINE_FLAGS,
  QUOTE_STATUSES,
  RFQ_CHANNELS,
  RFQ_STATUSES,
  SKU_CATEGORIES,
  TRAFFIC_LIGHTS,
  USER_ROLES,
} from "./types.js";

const isoDateTime = z.string().min(1);
const isoDateTimeWithOffset = z.string().datetime({ offset: true });
const money = z.number().finite();
const pct = z.number().finite();
const safeCentavos = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);

export const CurrencySchema = z.enum(CURRENCIES);
export const SkuCategorySchema = z.enum(SKU_CATEGORIES);
export const CustomerSegmentSchema = z.enum(CUSTOMER_SEGMENTS);
export const CreditStatusSchema = z.enum(CREDIT_STATUSES);
export const ErpTypeSchema = z.enum(ERP_TYPES);
export const UserRoleSchema = z.enum(USER_ROLES);
export const RfqChannelSchema = z.enum(RFQ_CHANNELS);
export const InboundChannelSchema = z.enum(INBOUND_CHANNELS);
export const InboundEventStatusSchema = z.enum(INBOUND_EVENT_STATUSES);
export const RfqStatusSchema = z.enum(RFQ_STATUSES);
export const QuoteStatusSchema = z.enum(QUOTE_STATUSES);
export const MatchTypeSchema = z.enum(MATCH_TYPES);
export const TrafficLightSchema = z.enum(TRAFFIC_LIGHTS);
export const EquivalenceTypeSchema = z.enum(EQUIVALENCE_TYPES);
export const AuditActionSchema = z.enum(AUDIT_ACTIONS);
export const QuoteLineFlagSchema = z.enum(QUOTE_LINE_FLAGS);
export const LostSaleReasonSchema = z.enum(LOST_SALE_REASONS);
export const LostSaleScopeSchema = z.enum(LOST_SALE_SCOPES);

export const StructuredSpecsSchema = z
  .object({
    poles: z.number().int().positive().optional(),
    amps: z.number().positive().optional(),
    voltage_v: z.number().positive().optional(),
    kaic: z.number().positive().optional(),
    mount: z.string().optional(),
    series: z.string().optional(),
    busbar_family: z.string().optional(),
    gauge_awg: z.string().optional(),
    insulation: z.string().optional(),
    conductor: z.string().optional(),
    color: z.string().optional(),
    pack_meters: z.number().positive().optional(),
    spaces: z.number().int().positive().optional(),
    flush_mount: z.boolean().optional(),
    coil_voltage_v: z.number().positive().optional(),
    fuse_class: z.string().optional(),
    conduit_inches: z.string().optional(),
    conduit_type: z.string().optional(),
    nom_standard: z.string().optional(),
  })
  .passthrough();

export const CanonicalSkuRecordSchema = z.object({
  erp_sku_id: z.string().min(1),
  erp_code: z.string().min(1),
  manufacturer_part_number: z.string().min(1),
  raw_description: z.string().min(1),
  brand_raw: z.string().min(1),
  category_raw: z.string().min(1),
  selling_uom: z.string().min(1),
  base_uom: z.string().min(1),
  pack_conversion_factor: z.number().positive(),
  pack_size: z.number().int().positive().nullable().optional(),
  is_copper_indexed: z.boolean(),
  is_active: z.boolean(),
  sat_clave_prod_serv: z.string().min(1),
  sat_clave_unidad: z.string().nullable().optional(),
  updated_at: isoDateTime,
});

export const CanonicalPriceRecordSchema = z.object({
  erp_sku_id: z.string().min(1),
  price_list_code: z.string().min(1),
  currency: CurrencySchema,
  list_price: money.nonnegative(),
  unit_cost: money.nonnegative(),
  min_margin_pct: pct,
  price_updated_at: isoDateTimeWithOffset,
});

export const CanonicalStockRecordSchema = z.object({
  erp_sku_id: z.string().min(1),
  branch_code: z.string().min(1),
  branch_name: z.string().min(1),
  qty_on_hand: z.number().finite(),
  qty_committed: z.number().finite(),
  qty_available: z.number().finite(),
  snapshot_at: isoDateTime,
});

export const CanonicalCustomerRecordSchema = z.object({
  erp_customer_id: z.string().min(1),
  rfc: z.string().min(1),
  legal_name: z.string().min(1),
  segment: z.string().min(1),
  price_list_code: z.string().min(1),
  default_discount_pct: pct,
  brand_discounts: z.record(z.number()),
  credit_status: z.string().min(1),
  payment_terms_days: z.number().int().nonnegative(),
  uso_cfdi: z.string().nullable().optional(),
  regimen_fiscal: z.string().nullable().optional(),
});

export const SkuStockSnapshotSchema = z.object({
  distributor_id: z.string().min(1),
  sku_id: z.string().min(1),
  erp_sku_id: z.string().min(1),
  branch_code: z.string().min(1),
  branch_name: z.string().min(1),
  qty_on_hand: z.number().finite(),
  qty_committed: z.number().finite(),
  qty_available: z.number().finite(),
  snapshot_at: isoDateTime,
});

export const ColumnMapEntrySchema = z.object({
  source: z.union([z.string(), z.number().int().nonnegative()]),
  transforms: z
    .array(
      z.enum(["TRIM", "UPPER", "STRIP_CURRENCY", "CLEAN_MPN", "PARSE_DECIMAL", "PARSE_DATE", "PARSE_BOOL_ES"]),
    )
    .optional(),
  default_value: z.unknown().optional(),
});

export const ColumnMappingProfileConfigSchema = z.object({
  profile_name: z.string().min(1),
  erp_type: z.string().min(1),
  entity_type: z.enum(["SKU", "PRICE", "STOCK", "CUSTOMER", "COMBINED_CATALOG"]),
  file_options: z.object({
    encoding: z.enum(["AUTO", "UTF-8", "CP1252", "LATIN-1"]).optional(),
    delimiter: z.enum(["AUTO", "TAB", "COMMA", "SEMICOLON", "PIPE", "FIXED_WIDTH"]).optional(),
    sheet_name: z.string().nullable().optional(),
    header_row_index: z.number().int().nonnegative().optional(),
    skip_footer_rows: z.number().int().nonnegative().optional(),
    skip_preamble: z.boolean().optional(),
    fixed_width_slices: z.array(z.tuple([z.number().int(), z.number().int()])).nullable().optional(),
    decimal_separator: z.enum([".", ","]).optional(),
    thousands_separator: z.enum([",", ".", ""]).optional(),
    date_format: z.string().optional(),
  }),
  column_map: z.record(ColumnMapEntrySchema),
  uom_map: z
    .record(
      z.object({
        selling_uom: z.string().min(1),
        base_uom: z.string().min(1),
        pack_conversion_factor: z.string().min(1),
      }),
    )
    .optional(),
  currency_map: z.record(z.enum(["MXN", "USD"])).optional(),
  copper_detection_rules: z
    .object({
      category_keywords: z.array(z.string()).optional(),
      brand_keywords: z.array(z.string()).optional(),
      description_regex: z.string().optional(),
    })
    .optional(),
  duplicate_sku_policy: z.enum(["REJECT_FILE", "LAST_WINS_WITH_WARNING", "AGGREGATE_BRANCH_STOCK"]).optional(),
  branch_columns: z
    .record(z.object({ branch_code: z.string().min(1), branch_name: z.string().min(1) }))
    .optional(),
});

export const EnrichedSkuRecordSchema = CanonicalSkuRecordSchema.extend({
  distributor_id: z.string().min(1),
  canonical_brand: z.string().min(1),
  category: SkuCategorySchema,
  structured_specs: StructuredSpecsSchema,
  normalized_uom: z.string().min(1),
  enrichment_confidence: z.number().min(0).max(1),
});

export const BrandEquivalentSchema = z.object({
  id: z.string().min(1),
  distributor_id: z.string().nullable(),
  source_brand: z.string().min(1),
  source_mpn: z.string().min(1),
  target_brand: z.string().min(1),
  target_mpn: z.string().min(1),
  equivalence_type: EquivalenceTypeSchema,
  compatibility_notes: z.string(),
  is_verified: z.boolean(),
  mount_compatible: z.boolean(),
  source_mount: z.string().optional(),
  target_mount: z.string().optional(),
  source_busbar_family: z.string().optional(),
  target_busbar_family: z.string().optional(),
});

export const RfqSourceRefSchema = z.object({
  file: z.string().optional(),
  sheet: z.string().optional(),
  row: z.number().int().optional(),
  bbox: z.tuple([z.number(), z.number(), z.number(), z.number()]).optional(),
  audio_ts: z.number().optional(),
  message_line: z.number().int().optional(),
});

export const RfqSchema = z.object({
  id: z.string().min(1),
  distributor_id: z.string().min(1),
  customer_id: z.string().nullable(),
  assigned_user_id: z.string().nullable(),
  channel: RfqChannelSchema,
  status: RfqStatusSchema,
  source_files: z.array(
    z.object({
      name: z.string(),
      mime: z.string(),
      path: z.string().optional(),
    }),
  ),
  raw_message: z.string().nullable(),
  received_at: isoDateTime,
});

export const RfqLineSchema = z.object({
  id: z.string().min(1),
  rfq_id: z.string().min(1),
  line_number: z.number().int().positive(),
  raw_text: z.string(),
  source_ref: RfqSourceRefSchema,
  parsed_qty: z.number().nullable(),
  parsed_uom: z.string().nullable(),
  parsed_specs: StructuredSpecsSchema,
  extraction_confidence: z.number().min(0).max(1),
});

export const QuoteSchema = z.object({
  id: z.string().min(1),
  distributor_id: z.string().min(1),
  rfq_id: z.string().min(1),
  folio: z.string().min(1),
  version: z.number().int().positive(),
  currency: CurrencySchema,
  fx_rate_applied: z.number().positive(),
  subtotal: money,
  iva_amount: money,
  grand_total: money,
  overall_margin_pct: pct,
  valid_until: z.string().min(1),
  status: QuoteStatusSchema,
  approved_by_user_id: z.string().nullable(),
  approved_at: isoDateTime.nullable(),
  pdf_url: z.string().nullable(),
  erp_export_url: z.string().nullable(),
  loss_reason: z.string().nullable(),
});

export const QuoteLineSchema = z.object({
  id: z.string().min(1),
  quote_id: z.string().min(1),
  rfq_line_id: z.string().min(1),
  matched_sku_id: z.string().nullable(),
  match_type: MatchTypeSchema,
  traffic_light: TrafficLightSchema,
  flags: z.array(QuoteLineFlagSchema),
  quoted_qty: z.number(),
  quoted_uom: z.string(),
  conversion_formula: z.string().nullable(),
  unit_list_price: money,
  discount_pct: pct,
  unit_net_price: money,
  unit_cost: money,
  line_total: money,
  line_margin_pct: pct,
  match_confidence: z.number().min(0).max(1),
  candidate_alternatives: z.array(
    z.object({
      erp_sku_id: z.string(),
      score: z.number(),
      reason: z.string(),
    }),
  ),
});

export const LostSaleEventSchema = z.object({
  id: z.string().min(1),
  distributor_id: z.string().min(1),
  rfq_id: z.string().min(1),
  quote_id: z.string().min(1),
  line_id: z.string().min(1).nullable(),
  sku_code: z.string(),
  reason: LostSaleReasonSchema,
  competitor_price_centavos: safeCentavos.nullable(),
  note: z.string().max(280).nullable(),
  lost_amount_centavos: safeCentavos,
  actor_id: z.string().min(1),
  recorded_at: isoDateTime,
  scope: LostSaleScopeSchema,
  brand: z.string().nullable(),
  family: z.string().nullable(),
  buyer_key: z.string().min(1),
  buyer_name: z.string().min(1),
});

export const RecordLostSaleRequestSchema = z
  .object({
    scope: LostSaleScopeSchema,
    line_id: z.string().min(1).optional(),
    reason: LostSaleReasonSchema,
    competitor_price_centavos: safeCentavos.optional(),
    competitor_price_mxn: z
      .string()
      .regex(/^\d+(\.\d{1,2})?$/, "competitor_price_mxn debe ser un monto MXN con hasta 2 decimales")
      .refine((value) => {
        const [pesos, cents = ""] = value.split(".");
        const centavos = BigInt(pesos ?? "0") * 100n + BigInt((cents + "00").slice(0, 2));
        return centavos <= BigInt(Number.MAX_SAFE_INTEGER);
      }, "competitor_price_mxn excede el máximo seguro en centavos")
      .optional(),
    note: z.string().max(280).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.scope === "LINE" && !value.line_id) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "line_id es obligatorio para una pérdida de línea",
        path: ["line_id"],
      });
    }
    if (value.scope === "QUOTE" && value.line_id) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "line_id no aplica al marcar la cotización completa como perdida",
        path: ["line_id"],
      });
    }
    if (value.competitor_price_centavos != null && value.competitor_price_mxn != null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Envía el precio de competencia en centavos o en MXN, no ambos",
        path: ["competitor_price_centavos"],
      });
    }
  });

export const ChannelRouteSchema = z.object({
  id: z.string().min(1),
  distributor_id: z.string().min(1),
  channel: InboundChannelSchema,
  address_or_phone_id: z
    .string()
    .trim()
    .min(1)
    .refine((value) => value === value.toLowerCase(), "address_or_phone_id debe estar en minúsculas"),
  active: z.boolean(),
  created_at: isoDateTime,
  updated_at: isoDateTime,
});

export const InboundEventSchema = z.object({
  id: z.string().min(1),
  distributor_id: z.string().min(1),
  channel: InboundChannelSchema,
  provider_message_id: z.string().trim().min(1),
  sender_handle: z.string().nullable(),
  subject: z.string().nullable(),
  payload_jsonb: z.record(z.unknown()),
  status: InboundEventStatusSchema,
  rfq_id: z.string().min(1).nullable(),
  received_at: isoDateTime,
  processed_at: isoDateTime.nullable(),
  error_message: z.string().nullable(),
});

export const AuditEventSchema = z.object({
  id: z.string().min(1),
  distributor_id: z.string().min(1),
  user_id: z.string().nullable(),
  actor_id: z.string().nullable().optional(),
  entity_type: z.string().min(1),
  entity_id: z.string().min(1),
  action: z.string().min(1),
  payload: z.record(z.unknown()),
  created_at: isoDateTime,
});

export const MappingTemplateSchema = z.object({
  id: z.string().min(1),
  distributor_id: z.string().min(1),
  name: z.string().min(1),
  source_kind: z.enum(["CSV", "XLSX", "TXT"]),
  delimiter: z.string().optional(),
  encoding: z.string().optional(),
  header_row: z.number().int().positive(),
  sku_columns: z.record(z.string()),
  price_columns: z.record(z.string()).optional(),
  stock_columns: z.record(z.string()).optional(),
  customer_columns: z.record(z.string()).optional(),
});

export function parseCanonicalSku(input: unknown) {
  return CanonicalSkuRecordSchema.parse(input);
}
export function parseCanonicalPrice(input: unknown) {
  return CanonicalPriceRecordSchema.parse(input);
}
export function parseCanonicalStock(input: unknown) {
  return CanonicalStockRecordSchema.parse(input);
}
export function parseCanonicalCustomer(input: unknown) {
  return CanonicalCustomerRecordSchema.parse(input);
}
