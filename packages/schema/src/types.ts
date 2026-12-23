/**
 * Locked canonical contracts for VoltQuote MX.
 * Downstream packages MUST import these types; do not fork field names.
 */

export const CURRENCIES = ["MXN", "USD"] as const;
export type Currency = (typeof CURRENCIES)[number];

export const SELLING_UOMS = [
  "PZA",
  "M",
  "RLL100",
  "RLL500",
  "CAR1000",
  "CJA10",
  "CJA25",
  "TRM3M",
  "KG",
  "JGO",
  "PAR",
  "LT",
] as const;
export type SellingUom = (typeof SELLING_UOMS)[number] | string;

export const BASE_UOMS = ["PZA", "M", "KG", "LT"] as const;
export type BaseUom = (typeof BASE_UOMS)[number] | string;

export const SKU_CATEGORIES = [
  "breaker",
  "load_center",
  "cable",
  "conduit",
  "contactor",
  "enclosure",
  "wiring_device",
  "fuse",
  "lighting",
  "other",
] as const;
export type SkuCategory = (typeof SKU_CATEGORIES)[number];

export const CUSTOMER_SEGMENTS = [
  "MOSTRADOR",
  "ELECTRICISTA",
  "CONTRATISTA",
  "TABLERISTA",
  "INDUSTRIAL_MRO",
  "OTHER",
] as const;
export type CustomerSegment = (typeof CUSTOMER_SEGMENTS)[number];

export const CREDIT_STATUSES = ["ACTIVE", "HOLD", "OVERDUE", "INACTIVE", "CASH_ONLY"] as const;
export type CreditStatus = (typeof CREDIT_STATUSES)[number];

export const ERP_TYPES = [
  "MICROSIP",
  "CONTPAQI",
  "ASPEL_SAE",
  "SAP_B1",
  "ODOO",
  "SANDBOX",
  "GENERIC",
] as const;
export type ErpType = (typeof ERP_TYPES)[number];

export const INGEST_ENTITY_TYPES = ["SKU", "PRICE", "STOCK", "CUSTOMER"] as const;
export type IngestEntityType = (typeof INGEST_ENTITY_TYPES)[number];

export const SYNC_MODES = ["DELTA", "FULL"] as const;
export type SyncMode = (typeof SYNC_MODES)[number];

export const SYNC_RUN_STATUSES = [
  "OPEN",
  "STAGING",
  "COMMITTED",
  "FAILED",
  "ABORTED",
] as const;
export type SyncRunStatus = (typeof SYNC_RUN_STATUSES)[number];

export const DUPLICATE_SKU_POLICIES = [
  "REJECT_FILE",
  "LAST_WINS_WITH_WARNING",
  "AGGREGATE_BRANCH_STOCK",
] as const;
export type DuplicateSkuPolicy = (typeof DUPLICATE_SKU_POLICIES)[number];

export const USER_ROLES = ["OWNER", "SUPERVISOR", "REP", "ADMIN"] as const;
export type UserRole = (typeof USER_ROLES)[number];

export const RFQ_CHANNELS = ["WEB", "EMAIL", "WHATSAPP"] as const;
export type RfqChannel = (typeof RFQ_CHANNELS)[number];

/** Inbound webhook routing channels stored on channel_routes / inbound_events. */
export const INBOUND_CHANNELS = ["email", "whatsapp"] as const;
export type InboundChannel = (typeof INBOUND_CHANNELS)[number];

export const INBOUND_EVENT_STATUSES = [
  "RECEIVED",
  "PROCESSING",
  "PROCESSED",
  "FAILED",
  "IGNORED",
] as const;
export type InboundEventStatus = (typeof INBOUND_EVENT_STATUSES)[number];

export const RFQ_STATUSES = [
  "NEW",
  "PARSING",
  "IN_REVIEW",
  "QUOTED",
  "WON",
  "LOST",
] as const;
export type RfqStatus = (typeof RFQ_STATUSES)[number];

export const QUOTE_STATUSES = ["DRAFT", "APPROVED", "SENT", "WON", "LOST"] as const;
export type QuoteStatus = (typeof QUOTE_STATUSES)[number];

export const LOST_SALE_REASONS = [
  "PRECIO",
  "SIN_STOCK",
  "TIEMPO_RESPUESTA",
  "MARCA_ESPECIFICACION",
  "CREDITO_CONDICIONES",
  "PROYECTO_CANCELADO",
  "OTRO",
] as const;
export type LostSaleReason = (typeof LOST_SALE_REASONS)[number];

export const LOST_SALE_SCOPES = ["QUOTE", "LINE"] as const;
export type LostSaleScope = (typeof LOST_SALE_SCOPES)[number];

export const MATCH_TYPES = ["EXACT", "EQUIVALENT", "MANUAL", "UNMATCHED"] as const;
export type MatchType = (typeof MATCH_TYPES)[number];

export const TRAFFIC_LIGHTS = ["GREEN", "YELLOW", "RED"] as const;
export type TrafficLight = (typeof TRAFFIC_LIGHTS)[number];

export const EQUIVALENCE_TYPES = [
  "DROP_IN",
  "FUNCTIONAL_CHECK_MOUNT",
  "CABLE_NORM_PARITY",
] as const;
export type EquivalenceType = (typeof EQUIVALENCE_TYPES)[number];

export const AUDIT_ACTIONS = [
  "APPROVE_QUOTE",
  "OVERRIDE_MARGIN",
  "SWAP_EQUIVALENT",
  "EXPORT_ERP",
  "SYNC_CATALOG",
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

export const QUOTE_LINE_FLAGS = [
  "STALE_COPPER",
  "UOM_CONVERTED",
  "UOM_ROUNDING",
  "UOM_ERROR",
  "BELOW_MARGIN_FLOOR",
  "LOW_STOCK",
  "ZERO_STOCK",
  "EQUIVALENT_SUGGESTED",
  "MISSING_SPEC",
  "AMBIGUOUS_MATCH",
  "LINE_VALUE_OUTLIER",
  "USD_FX_APPLIED",
  "POLES_UNCONFIRMED",
] as const;
export type QuoteLineFlag = (typeof QUOTE_LINE_FLAGS)[number];

/** Physical / electrical attributes extracted during one-hop catalog enrichment. */
export interface StructuredSpecs {
  poles?: number;
  amps?: number;
  voltage_v?: number;
  kaic?: number;
  mount?: string;
  series?: string;
  busbar_family?: string;
  gauge_awg?: string;
  insulation?: string;
  conductor?: string;
  color?: string;
  pack_meters?: number;
  spaces?: number;
  flush_mount?: boolean;
  coil_voltage_v?: number;
  fuse_class?: string;
  conduit_inches?: string;
  conduit_type?: string;
  nom_standard?: string;
  [key: string]: string | number | boolean | undefined;
}

/**
 * Canonical SKU emitted by every ERP connector and the sandbox seeder.
 * Enrichment adds structured fields onto the same tenant-scoped ERP SKU;
 * there is no global scraped master SKU table.
 */
export interface CanonicalSkuRecord {
  erp_sku_id: string;
  erp_code: string;
  manufacturer_part_number: string;
  raw_description: string;
  brand_raw: string;
  category_raw: string;
  selling_uom: string;
  base_uom: string;
  pack_conversion_factor: number;
  /**
   * Pieces in one box, from the distributor catalog.
   * Null or omitted means the size is unknown: quoting a box must ask, never assume 10.
   */
  pack_size?: number | null;
  is_copper_indexed: boolean;
  is_active: boolean;
  sat_clave_prod_serv: string;
  /** SAT c_ClaveUnidad (e.g. H87, MTR) — CFDI 4.0 pass-through metadata only. */
  sat_clave_unidad?: string | null;
  updated_at: string;
}

export interface CanonicalPriceRecord {
  erp_sku_id: string;
  price_list_code: string;
  currency: Currency;
  list_price: number;
  unit_cost: number;
  min_margin_pct: number;
  price_updated_at: string;
}

export interface CanonicalStockRecord {
  erp_sku_id: string;
  branch_code: string;
  branch_name: string;
  qty_on_hand: number;
  qty_committed: number;
  qty_available: number;
  snapshot_at: string;
}

export interface CanonicalCustomerRecord {
  erp_customer_id: string;
  rfc: string;
  legal_name: string;
  segment: CustomerSegment | string;
  price_list_code: string;
  default_discount_pct: number;
  brand_discounts: Record<string, number>;
  credit_status: CreditStatus | string;
  payment_terms_days: number;
  /** SAT UsoCFDI (e.g. G03) — CFDI 4.0 pass-through metadata only. */
  uso_cfdi?: string | null;
  /** SAT Régimen Fiscal (e.g. 601) — CFDI 4.0 pass-through metadata only. */
  regimen_fiscal?: string | null;
}

/** Per-branch stock row persisted independently of PriceListSnapshot. */
export interface SkuStockSnapshot {
  distributor_id: string;
  sku_id: string;
  erp_sku_id: string;
  branch_code: string;
  branch_name: string;
  qty_on_hand: number;
  qty_committed: number;
  qty_available: number;
  snapshot_at: string;
}

export interface ErpSyncRun {
  id: string;
  distributor_id: string;
  tier: 1 | 2 | 3;
  erp_type: string;
  sync_mode: SyncMode;
  entity_types: IngestEntityType[];
  status: SyncRunStatus;
  source_metadata: Record<string, unknown>;
  inserted: number;
  updated: number;
  unchanged: number;
  deactivated: number;
  rejected: number;
  started_at: string;
  committed_at: string | null;
}

export interface ChunkReceipt {
  sync_run_id: string;
  entity_type: IngestEntityType;
  chunk_seq: number;
  idempotency_key: string;
  accepted: number;
  rejected: number;
  received_at: string;
}

export interface ColumnMapEntry {
  source: string | number;
  transforms?: Array<
    "TRIM" | "UPPER" | "STRIP_CURRENCY" | "CLEAN_MPN" | "PARSE_DECIMAL" | "PARSE_DATE" | "PARSE_BOOL_ES"
  >;
  default_value?: unknown;
}

export interface UomMapEntry {
  selling_uom: string;
  base_uom: string;
  pack_conversion_factor: string;
}

export interface ColumnMappingProfileConfig {
  profile_name: string;
  erp_type: ErpType | string;
  entity_type: IngestEntityType | "COMBINED_CATALOG";
  file_options: {
    encoding?: "AUTO" | "UTF-8" | "CP1252" | "LATIN-1";
    delimiter?: "AUTO" | "TAB" | "COMMA" | "SEMICOLON" | "PIPE" | "FIXED_WIDTH";
    sheet_name?: string | null;
    header_row_index?: number;
    skip_footer_rows?: number;
    skip_preamble?: boolean;
    fixed_width_slices?: Array<[number, number]> | null;
    decimal_separator?: "." | ",";
    thousands_separator?: "," | "." | "";
    date_format?: string;
  };
  column_map: Record<string, ColumnMapEntry>;
  uom_map?: Record<string, UomMapEntry>;
  currency_map?: Record<string, "MXN" | "USD">;
  copper_detection_rules?: {
    category_keywords?: string[];
    brand_keywords?: string[];
    description_regex?: string;
  };
  duplicate_sku_policy?: DuplicateSkuPolicy;
  branch_columns?: Record<string, { branch_code: string; branch_name: string }>;
}

export interface ErpColumnMappingProfile {
  id: string;
  distributor_id: string;
  name: string;
  erp_type: string;
  entity_type: string;
  version: number;
  is_default: boolean;
  config: ColumnMappingProfileConfig;
  created_at: string;
  updated_at: string;
}

export interface EnrichedSkuRecord extends CanonicalSkuRecord {
  distributor_id: string;
  canonical_brand: string;
  category: SkuCategory;
  structured_specs: StructuredSpecs;
  normalized_uom: string;
  enrichment_confidence: number;
}

export interface BrandEquivalent {
  id: string;
  /** NULL = global curated seed; UUID = tenant override. */
  distributor_id: string | null;
  source_brand: string;
  source_mpn: string;
  target_brand: string;
  target_mpn: string;
  equivalence_type: EquivalenceType;
  compatibility_notes: string;
  is_verified: boolean;
  /** Deterministic physical-mount compatibility. False blocks auto-substitution. */
  mount_compatible: boolean;
  source_mount?: string;
  target_mount?: string;
  source_busbar_family?: string;
  target_busbar_family?: string;
}

export interface RfqSourceRef {
  file?: string;
  sheet?: string;
  row?: number;
  bbox?: [number, number, number, number];
  audio_ts?: number;
  message_line?: number;
}

export interface Rfq {
  id: string;
  distributor_id: string;
  customer_id: string | null;
  assigned_user_id: string | null;
  channel: RfqChannel;
  status: RfqStatus;
  source_files: Array<{ name: string; mime: string; path?: string }>;
  raw_message: string | null;
  received_at: string;
}

export interface RfqLine {
  id: string;
  rfq_id: string;
  line_number: number;
  raw_text: string;
  source_ref: RfqSourceRef;
  parsed_qty: number | null;
  parsed_uom: string | null;
  parsed_specs: StructuredSpecs;
  extraction_confidence: number;
}

export interface Quote {
  id: string;
  distributor_id: string;
  rfq_id: string;
  folio: string;
  version: number;
  currency: Currency;
  fx_rate_applied: number;
  subtotal: number;
  iva_amount: number;
  grand_total: number;
  overall_margin_pct: number;
  valid_until: string;
  status: QuoteStatus;
  approved_by_user_id: string | null;
  approved_at: string | null;
  pdf_url: string | null;
  erp_export_url: string | null;
  loss_reason: string | null;
}

export interface QuoteLine {
  id: string;
  quote_id: string;
  rfq_line_id: string;
  matched_sku_id: string | null;
  match_type: MatchType;
  traffic_light: TrafficLight;
  flags: QuoteLineFlag[];
  quoted_qty: number;
  quoted_uom: string;
  conversion_formula: string | null;
  unit_list_price: number;
  discount_pct: number;
  unit_net_price: number;
  unit_cost: number;
  line_total: number;
  line_margin_pct: number;
  match_confidence: number;
  candidate_alternatives: Array<{
    erp_sku_id: string;
    score: number;
    reason: string;
  }>;
}

/**
 * Immutable lost-sale snapshot. lost_amount_centavos is copied from the
 * packages/pricing quote/line snapshot; it is never recomputed by the BFF.
 * sku_code is a string so leading zeros from the ERP are preserved.
 */
export interface LostSaleEvent {
  id: string;
  distributor_id: string;
  rfq_id: string;
  quote_id: string;
  /** Null for quote-level LOST; set for partial line-level losses. */
  line_id: string | null;
  sku_code: string;
  reason: LostSaleReason;
  competitor_price_centavos: number | null;
  note: string | null;
  lost_amount_centavos: number;
  /** Opaque hosted-viewer identity. Separate from the ERP app_user UUID. */
  actor_id: string;
  recorded_at: string;
  scope: LostSaleScope;
  brand: string | null;
  family: string | null;
  buyer_key: string;
  buyer_name: string;
}

/**
 * Maps an inbound email alias or authorized WhatsApp sender / phone-number ID to a tenant.
 * Unique on (channel, address_or_phone_id) so a route cannot belong to two distributors.
 */
export interface ChannelRoute {
  id: string;
  distributor_id: string;
  channel: InboundChannel;
  address_or_phone_id: string;
  active: boolean;
  created_at: string;
  updated_at: string;
}

/**
 * Normalized inbound webhook payload. Unique on
 * (distributor_id, channel, provider_message_id) so provider retries are idempotent.
 * provider_message_id matches src/lib/inbound/idempotency.ts: email Message-ID /
 * Resend email_id, or WhatsApp wamid.
 */
export interface InboundEvent {
  id: string;
  distributor_id: string;
  channel: InboundChannel;
  provider_message_id: string;
  sender_handle: string | null;
  subject: string | null;
  payload_jsonb: Record<string, unknown>;
  status: InboundEventStatus;
  rfq_id: string | null;
  received_at: string;
  processed_at: string | null;
  error_message: string | null;
}

export interface AuditEvent {
  id: string;
  distributor_id: string;
  user_id: string | null;
  /** Opaque hosted-viewer or local/dev actor key. Never display this value. */
  actor_id?: string | null;
  entity_type: string;
  entity_id: string;
  action: AuditAction | string;
  payload: Record<string, unknown>;
  created_at: string;
}

export interface Distributor {
  id: string;
  slug: string;
  legal_name: string;
  rfc: string;
  erp_type: ErpType;
  fx_usd_mxn: number;
  copper_ttl_hours: number;
  whatsapp_phone_id: string | null;
  inbound_email: string | null;
  created_at: string;
}

export interface MappingTemplate {
  id: string;
  distributor_id: string;
  name: string;
  source_kind: "CSV" | "XLSX" | "TXT";
  delimiter?: string;
  encoding?: string;
  header_row: number;
  sku_columns: Partial<Record<keyof CanonicalSkuRecord, string>>;
  price_columns?: Partial<Record<keyof CanonicalPriceRecord, string>>;
  stock_columns?: Partial<Record<keyof CanonicalStockRecord, string>>;
  customer_columns?: Partial<Record<keyof CanonicalCustomerRecord, string>>;
}

export interface GoldenRfqLine {
  line_number: number;
  raw_text: string;
  requested_qty: number;
  requested_uom: string;
  expected_erp_sku_id: string | null;
  expected_selling_uom: string | null;
  expected_quoted_qty: number | null;
  expected_traffic_light: TrafficLight;
  expected_flags: QuoteLineFlag[];
  allow_equivalent: boolean;
  notes?: string;
}

export interface GoldenRfq {
  id: string;
  title: string;
  channel: RfqChannel;
  source_kind: "EXCEL" | "WHATSAPP_TEXT" | "MIXED" | "CSV";
  customer_erp_id: string;
  raw_message: string | null;
  excel_path?: string;
  csv_path?: string;
  lines: GoldenRfqLine[];
  expected_subtotal: number;
  expected_iva: number;
  expected_grand_total: number;
}

export const IVA_RATE = 0.16;
export const DEFAULT_COPPER_TTL_HOURS = 48;
export const DEFAULT_FX_USD_MXN = 20.45;
export const SANDBOX_DISTRIBUTOR_ID = "00000000-0000-4000-8000-000000000001";
export const SANDBOX_SLUG = "electrica-del-norte-demo";
export const SANDBOX_LEGAL_NAME = "Distribuidora Eléctrica del Norte — Demo";
