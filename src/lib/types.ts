import type {
  AuditEvent,
  CanonicalCustomerRecord,
  Currency,
  Distributor,
  EquivalenceType,
  MatchType,
  Quote,
  QuoteLine,
  QuoteLineFlag,
  Rfq,
  RfqLine,
  TrafficLight,
  UserRole,
} from "@voltquote/schema";
import type { BranchStockView } from "@voltquote/pricing";

export const SANDBOX_NOW_ISO = "2026-12-20T12:00:00-06:00";
export const SANDBOX_REP_ID = "00000000-0000-4000-8000-000000000101";
export const SANDBOX_SUPERVISOR_ID = "00000000-0000-4000-8000-000000000102";
export const TENANT_B_ID = "00000000-0000-4000-8000-000000000099";

export type LineStatusOverride = "ACTIVE" | "POR_COTIZAR" | "DISCARDED";

export type MarginReasonCode =
  | "COMPETITOR_MATCH"
  | "STRATEGIC_ACCOUNT"
  | "VOLUME_BUNDLE"
  | "CLEARANCE";

export interface AppUser {
  id: string;
  distributor_id: string;
  email: string;
  full_name: string;
  role: UserRole;
  max_discount_override_pct: number;
}

export interface SkuView {
  erp_sku_id: string;
  erp_code: string;
  manufacturer_part_number: string;
  raw_description: string;
  canonical_brand: string;
  brand_raw: string;
  selling_uom: string;
  pack_size?: number | null;
  is_copper_indexed: boolean;
  category: string;
  busbar_family?: string;
  mount?: string;
}

export interface CandidateAlternativeView {
  erp_sku_id: string;
  score: number;
  reason: string;
  erp_code?: string;
  raw_description?: string;
  canonical_brand?: string;
  unit_net_price?: number;
  qty_available_total?: number;
  line_margin_pct?: number;
  selling_uom?: string;
}

export interface WorkspaceQuoteLine extends Omit<QuoteLine, "candidate_alternatives"> {
  candidate_alternatives: CandidateAlternativeView[];
  line_number: number;
  raw_text: string;
  requested_qty: number;
  requested_uom: string;
  status_override: LineStatusOverride;
  uom_confirmed_by_user_id: string | null;
  equivalent_confirmed_by_user_id: string | null;
  copper_price_confirmed_at: string | null;
  copper_confirm_note: string | null;
  margin_override_reason: MarginReasonCode | null;
  margin_override_note: string | null;
  margin_approved_by_user_id: string | null;
  green_confirmed_by_user_id: string | null;
  ai_original_sku_id: string | null;
  min_margin_pct: number;
  copper_age_hours: number | null;
  price_age_hours?: number | null;
  stock_age_hours?: number | null;
  price_stale?: boolean;
  stock_stale?: boolean;
  is_copper_indexed: boolean;
  stock_by_branch: BranchStockView[];
  qty_available_total: number;
  sku: SkuView | null;
  equivalence_type: EquivalenceType | null;
  mount_compatible: boolean | null;
  compatibility_notes: string | null;
  nom_disclaimer_required: boolean;
  lock_reason: string | null;
  line_subtotal: number;
  mount_warning: string | null;
  discount_ceiling_pct: number;
  allowed_uoms: string[];
  uom_error?: string | null;
  pack_display?: string | null;
  pack_size_override?: number | null;
  discount_is_manual?: boolean;
  discount_manual_sku_id?: string | null;
  /** Why a photo/PDF line must be compared with the original. Null when the reading is clear. */
  reading_note?: string | null;
  reading_confirmed_by_user_id?: string | null;
  /** Seller marked a catalog miss. The buyer text says "No lo manejamos". */
  not_carried?: boolean;
  /** Unmatched lines only: catalog miss vs unreadable text. */
  unmatched_kind?: "NOT_IN_CATALOG" | "UNREAD" | null;
  /** Covers only this SKU, quantity, unit and these flags. Absent on drafts saved before it existed. */
  review_confirmation?: {
    user_id: string;
    confirmed_at: string;
    sku_code: string | null;
    quantity: number;
    uom: string;
    flags: QuoteLineFlag[];
  } | null;
  /** Written by the rep, never derived. A null confirmation must be confirmed again. */
  delivery_time?: {
    text: string;
    confirmation: {
      user_id: string;
      confirmed_at: string;
      sku_code: string;
      quantity: number;
      uom: string;
      zero_stock: boolean;
    } | null;
  } | null;
  approval_snapshot?: {
    sku_code: string | null;
    quantity: number;
    uom: string;
    discount_pct: number;
    margin_pct: number;
  } | null;
}

export interface ApprovalGateResult {
  code:
    | "UNRESOLVED_RED_LINES"
    | "UNACKNOWLEDGED_UOM"
    | "UNCONFIRMED_READING"
    | "UNCONFIRMED_LINE_REVIEW"
    | "UNCONFIRMED_DELIVERY_TIME"
    | "CREDIT_HOLD"
    | "UNCONFIRMED_EQUIVALENT"
    | "EXPIRED_COPPER_TTL"
    | "BELOW_MARGIN_FLOOR"
    | "UNASSIGNED_CUSTOMER"
    | "INCOMPLETE_QUOTE_HEADER"
    | "NO_PRICED_LINES"
    | "DISCOUNT_CEILING"
    | "UNRESOLVED_PACK_SIZE";
  blocked: boolean;
  message: string;
  line_ids: string[];
}

/** Status only: VoltQuote has no credit limits or balances. */
export interface CreditHoldView {
  status: string;
  label: string;
  acknowledged: boolean;
}

export interface QuoteTotalsView {
  currency: Currency;
  fx_rate_applied: string;
  subtotal: number;
  iva_rate: "0.16";
  iva_amount: number;
  grand_total: number;
  overall_margin_pct: string;
  subtotal_centavos: number;
  iva_amount_centavos: number;
  grand_total_centavos: number;
  has_copper_indexed_lines: boolean;
  has_equivalent_lines: boolean;
  recommended_valid_until: string;
}

/** One transcribed row of a photo or PDF, linked to the BOM lines it produced. */
export interface SourcePreviewLine {
  text: string;
  line_numbers: number[];
  /** [left, top, right, bottom] as fractions of the page. Approximate, display only. */
  region: [number, number, number, number] | null;
  doubtful: boolean;
}

export interface SourcePreview {
  kind: "EXCEL" | "CSV" | "TEXT" | "DOCUMENT" | "MULTI";
  sheet?: string;
  headers?: string[];
  rows?: Array<{ row: number; cells: string[]; line_number?: number }>;
  text?: string;
  file_name?: string;
  mime?: string;
  lines?: SourcePreviewLine[];
  /** Every source of a MULTI preview, in BOM order. */
  parts?: SourcePreview[];
  /** What was attached and VoltQuote could not use, in Spanish. */
  warnings?: string[];
}

export const COMMERCIAL_TERMS = ["CONTADO", "CREDITO_15D", "CREDITO_30D", "EN_REVISION"] as const;
export type CommercialTerms = (typeof COMMERCIAL_TERMS)[number];

export interface StoredCustomer {
  id: string;
  distributor_id: string;
  erp_customer_id: string;
  commercial_name: string;
  rfc: string | null;
  commercial_terms: CommercialTerms;
  default_discount_pct: number;
  contact_name: string | null;
  whatsapp_phone: string | null;
  /** Absent on customers stored before inbound contact matching. */
  email?: string | null;
  segment: string;
  price_list_code: string;
  brand_discounts: Record<string, number>;
  credit_status: string;
  payment_terms_days: number;
  created_at: string;
  source: "SANDBOX" | "MANUAL";
}

export interface CustomerView {
  id: string;
  erp_customer_id: string;
  commercial_name: string;
  rfc: string | null;
  commercial_terms: CommercialTerms;
  default_discount_pct: number;
  discount_ceiling_pct: number;
  contact_name: string | null;
  whatsapp_phone: string | null;
  email: string | null;
  payment_terms_days: number;
  credit_status: string;
  source: "SANDBOX" | "MANUAL";
}

export interface CustomerDetailView extends CustomerView {
  rfqs: RfqListItem[];
  status_breakdown: {
    draft: number;
    approved: number;
    sent: number;
    won: number;
    lost: number;
    total: number;
  };
  close_rate: number | null;
}

export interface RfqListItem {
  rfq: Rfq;
  folio: string | null;
  customer_id: string | null;
  customer_name: string | null;
  project_name: string | null;
  line_count: number;
  estimated_total_mxn: number | null;
  quote_status: Quote["status"];
  traffic: { red: number; yellow: number; green: number; por_cotizar: number };
  copper_age_hours: number | null;
  copper_ttl_hours: number;
  assigned_user_name: string | null;
  golden_rfq_id: string | null;
  title: string | null;
}

export interface RfqWorkspaceResponse {
  rfq: Rfq;
  rfq_lines: RfqLine[];
  quote: Quote;
  quote_lines: WorkspaceQuoteLine[];
  customer: CanonicalCustomerRecord | null;
  distributor: Distributor;
  actor: AppUser;
  approval_gates: ApprovalGateResult[];
  totals: QuoteTotalsView;
  source_preview: SourcePreview;
  title: string | null;
  project_name: string | null;
  golden_rfq_id: string | null;
  whatsapp_summary: string | null;
  credit_hold: CreditHoldView | null;
  /** Highest discount the server accepts for this buyer and user. */
  max_discount_pct: number | null;
  /** 1 for the first version. Not the edit counter, which is `quote.version`. */
  revision: number;
  /** Superseded versions, oldest first. */
  revisions: QuoteRevisionSummary[];
}

export type QuoteRevisionReason = "REP_REVISION" | "EXPIRED_COPPER_TTL";

/** An approved version replaced by a later one. Never edited after it is stored. */
export interface QuoteRevisionSnapshot {
  revision: number;
  reason: QuoteRevisionReason;
  quote: Quote;
  quote_lines: WorkspaceQuoteLine[];
  totals: QuoteTotalsView;
  customer_id: string | null;
  customer_name: string | null;
  project_name: string | null;
  approved_by_name: string | null;
  sent_at: string | null;
  credit_hold_ack: StoredRfq["credit_hold_ack"];
  superseded_at: string;
  superseded_by_actor_id: string;
}

export interface QuoteRevisionSummary {
  revision: number;
  label: string;
  status: Quote["status"];
  grand_total: number;
  currency: Currency;
  approved_by_name: string | null;
  approved_at: string | null;
  sent_at: string | null;
  superseded_at: string;
}

export type ReviseQuoteResult = RfqWorkspaceResponse & {
  /** Lines whose negotiated discount the revision could not keep. */
  dropped_discount_line_numbers: number[];
};

export type QuoteRevisionView = Omit<QuoteRevisionSnapshot, "credit_hold_ack" | "superseded_by_actor_id"> & {
  label: string;
  current_label: string;
};

export interface PatchQuoteLineRequest {
  expected_quote_version: number;
  matched_sku_id?: string | null;
  match_type?: MatchType;
  status_override?: LineStatusOverride;
  quoted_qty?: number;
  quoted_uom?: string;
  requested_qty?: number;
  requested_uom?: string;
  discount_pct?: number;
  discard_line?: boolean;
  mark_not_carried?: boolean;
  confirm_uom?: boolean;
  pack_size?: number;
  confirm_reading?: boolean;
  confirm_review?: boolean;
  /** Text sets or reconfirms it for the current SKU, quantity and unit; null removes it. */
  delivery_time?: string | null;
  confirm_equivalent_nom_disclaimer?: boolean;
  confirm_stale_copper?: boolean;
  copper_confirm_note?: string;
  margin_override?: {
    reason_code: MarginReasonCode;
    note?: string;
    supervisor_pin?: string;
  };
}

export interface StoredRfq {
  rfq: Rfq;
  rfq_lines: RfqLine[];
  quote: Quote;
  quote_lines: WorkspaceQuoteLine[];
  title: string | null;
  project_name: string | null;
  golden_rfq_id: string | null;
  source_preview: SourcePreview;
  credit_hold_ack?: {
    customer_id: string | null;
    credit_status: string;
    user_id: string;
    actor_id: string;
    acknowledged_at: string;
  } | null;
  /** When the rep marked the quote as sent. Missing on quotes sent before this field existed. */
  sent_at?: string;
  /** Missing on quotes that were never revised. */
  revision?: number;
  /** Superseded approved versions, oldest first. `quote` is always the current one. */
  revisions?: QuoteRevisionSnapshot[];
}

/** Original upload of a photo/PDF RFQ. Stored outside the workspace snapshot. */
export interface RfqSourceFile {
  rfq_id: string;
  file_name: string;
  mime: string;
  content: Buffer;
}

export interface IdempotencyRecord {
  key: string;
  distributor_id: string;
  route: string;
  status: number;
  body: unknown;
  created_at: number;
}

export type { AuditEvent, TrafficLight, QuoteLineFlag, Quote };
