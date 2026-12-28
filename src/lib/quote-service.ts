import { createHash, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve, sep } from "node:path";
import type {
  CanonicalCustomerRecord,
  GoldenRfq,
  MatchType,
  Quote,
  QuoteLineFlag,
  Rfq,
  RfqChannel,
  RfqLine,
} from "@voltquote/schema";
import { IVA_RATE, SANDBOX_DISTRIBUTOR_ID } from "@voltquote/schema";
import { extractCsvBom, extractExcelBom, extractWhatsAppLines } from "@voltquote/ai-matching";
import {
  canSendQuote,
  copperAgeHours,
  DiscountCeilingError,
  assertDiscountWithinCeiling,
  evaluateDiscountCeiling,
  discountCeilingPct,
  isCopperPriceStale,
  catalogAgeHours,
  isCatalogObservationStale,
  DEFAULT_CATALOG_TTL_HOURS,
} from "@voltquote/pricing";
import { creditHoldView, evaluateApprovalGates, gatesAreClear } from "./approval-gates";
import {
  applyEffectiveTrafficLight,
  brandsDiffer,
  isLiveLine,
  pendingReviewFlags,
  requestedBrandDiffers,
  requiresNomDisclaimer,
} from "./exception-review";
import { ApiError } from "./errors";
import { goldenLineId, goldenQuoteId, goldenRfqId, newId } from "./ids";
import { pesosToCentavos } from "./money";
import {
  aggregateActiveLines,
  copperAge,
  priceMatchedLine,
  pricingContext,
  recommendedValidUntil,
  runtimeNow,
} from "./pricing-bridge";
import { findCatalogSkus } from "./catalog-search";
import { loadSandboxCatalog, type SandboxCatalog } from "./sandbox-data";
import { directoryDisplayName } from "./user-directory";
import { createRunSharer } from "./share-run";
import {
  assertPinAttemptsAllowed,
  pinAttemptKeys,
  recordPinFailures,
  recordPinSuccesses,
} from "./pin-rate-limit";
import {
  appendAudit,
  boundIdempotencyRecords,
  boundStoredQuotes,
  cloneStore,
  emptyStore,
  getStore,
  hydrateStore,
  idempotencyKey,
  listAudit,
  formatQuoteFolio,
  nextFolio,
  persistStore,
  postgresStoreEnabled,
  readLostSaleEvents,
  readRfqSourceFile,
  readSandboxInboxSeedSnapshot,
  readWorkspaceSnapshot,
  replaceStore,
  withSeedLock,
  writeSandboxInboxSeedSnapshot,
  writeWorkspaceSnapshot,
} from "./store";
import { readRfqSources, type RfqSourceFileInput, type RfqSources } from "./inbound/rfq-sources";
import { assertOriginalDocumentSafe, assertStoredOriginalServable } from "./original-document";
import { MAX_RFQ_FILES } from "./upload-limits";
import type { TenantContext } from "./tenant";
import type {
  AppUser,
  PatchQuoteLineRequest,
  QuoteTotalsView,
  RfqListItem,
  RfqSourceFile,
  RfqWorkspaceResponse,
  SourcePreview,
  StoredRfq,
  WorkspaceQuoteLine,
} from "./types";
import { stampUnmatchedKind } from "./not-carried";
import { requestTitle } from "./plain-copy";
import { quoteLabel } from "./quote-revision-view";
import { buildWhatsAppSummary } from "./whatsapp-summary";
import {
  assertCustomerAssigned,
  customerIdForErp,
  ensureSeededCustomers,
  findCustomerByContact,
  resolveCustomerRecord,
  resolveStoredCustomer,
  toCanonicalCustomer,
  UNASSIGNED_CUSTOMER,
} from "./customer-service";

function resolveInside(root: string, relativePath: string): string {
  const resolvedRoot = resolve(root);
  const resolved = resolve(root, relativePath);
  if (resolved !== resolvedRoot && !resolved.startsWith(resolvedRoot + sep)) {
    throw new ApiError(400, "VALIDATION_ERROR", "Ruta de archivo inválida");
  }
  return resolved;
}

function pinsMatch(provided: string | undefined, expected: string): boolean {
  if (!provided) return false;
  const left = createHash("sha256").update(provided).digest();
  const right = createHash("sha256").update(expected).digest();
  return timingSafeEqual(left, right);
}

export function allowedUomsForSku(sku: { selling_uom: string; base_uom?: string } | null): string[] {
  if (!sku) return ["PZA", "M", "RLL100", "CAR1000", "CJA10", "TRM3M"];
  const set = new Set<string>([sku.selling_uom]);
  if (sku.base_uom) set.add(sku.base_uom);
  if (sku.selling_uom === "RLL100" || sku.base_uom === "M") {
    set.add("M");
    set.add("RLL100");
  }
  if (sku.base_uom === "PZA" || sku.selling_uom === "PZA" || sku.selling_uom === "CJA10") {
    set.add("CJA10");
    set.add("PZA");
  }
  return [...set];
}

export function detectRequestedBusbarFamilies(raw: string): string[] {
  const text = raw.toUpperCase();
  const families: string[] = [];
  if (/\bQO\d/.test(text) || /\bQOB\d/.test(text) || /\bQO\b/.test(text) || /SQUARE\s*D/.test(text) || /\bQOD\b/.test(text)) {
    families.push("QO");
  }
  if (/\bQP\b/.test(text) || /\bQ[123]\d{2}\b/.test(text) || (/\bSIEMENS\b/.test(text) && /\b(QP|PASTILLA|INT)/.test(text))) {
    families.push("QP");
  }
  if (/\bSH200\b/.test(text) || /\bSH2\d{2}/.test(text) || (/\bABB\b/.test(text) && /\b(PASTILLA|BREAKER|INT)/.test(text))) {
    families.push("DIN");
  }
  if ((/\bBR\b/.test(text) || /\bBR\d/.test(text)) && (/\bEATON\b/.test(text) || /\bBR\d/.test(text))) families.push("BR");
  return [...new Set(families)];
}

export function detectMountWarning(raw: string): string | null {
  const unique = detectRequestedBusbarFamilies(raw);
  if (unique.includes("QO") && unique.includes("QP")) return "Incompatibilidad de montaje: QO ≠ QP";
  if (unique.includes("QO") && unique.includes("DIN")) return "Incompatibilidad de montaje: QO ≠ SH200";
  if (unique.includes("QO") && unique.includes("BR")) return "Incompatibilidad de montaje: QO ≠ BR";
  if (unique.length >= 2) return `Incompatibilidad de montaje: ${unique.join(" ≠ ")}`;
  return null;
}

function requestedBusbarFamily(
  raw: string,
  currentFamily?: string | null,
  originalFamily?: string | null,
): string | null {
  if (currentFamily) return currentFamily;
  if (originalFamily) return originalFamily;
  const families = detectRequestedBusbarFamilies(raw);
  if (families.includes("QO")) return "QO";
  return families[0] ?? null;
}

function assertMountCompatibleTarget(
  catalog: SandboxCatalog,
  current: WorkspaceQuoteLine,
  rfqRaw: string,
  nextSku: string,
): void {
  const target = catalog.skuById.get(nextSku);
  if (!target || target.category !== "breaker" || !target.structured_specs.busbar_family) return;
  const original = current.ai_original_sku_id ? catalog.skuById.get(current.ai_original_sku_id) : null;
  const requested = requestedBusbarFamily(
    `${current.raw_text} ${rfqRaw}`,
    current.sku?.busbar_family,
    original?.structured_specs.busbar_family,
  );
  if (requested && requested !== target.structured_specs.busbar_family) {
    throw new ApiError(
      422,
      "MOUNT_INCOMPATIBLE",
      "Montaje físico incompatible (p. ej. Siemens QP no entra en tablero Square D QO)",
    );
  }
}

function nomDisclaimerRequired(args: {
  matchType: MatchType;
  raw: string;
  selectedBrand?: string | null;
  originalBrand?: string | null;
}): boolean {
  if (args.matchType === "EQUIVALENT") return true;
  if (brandsDiffer(args.originalBrand, args.selectedBrand)) return true;
  return requestedBrandDiffers(args.raw, args.selectedBrand);
}

function resolvePatchedMatchType(
  current: WorkspaceQuoteLine,
  nextSku: string | null,
  requested?: MatchType,
): MatchType {
  if (!nextSku) return "UNMATCHED";
  const swappedAwayFromOriginal = Boolean(current.ai_original_sku_id && nextSku !== current.ai_original_sku_id);
  if (current.match_type === "EQUIVALENT" && nextSku === current.matched_sku_id) {
    return "EQUIVALENT";
  }
  if (swappedAwayFromOriginal) {
    return requested === "EQUIVALENT" ? "EQUIVALENT" : "MANUAL";
  }
  if (nextSku === current.ai_original_sku_id) return "EXACT";
  if (requested && requested !== "EXACT") return requested;
  return current.match_type === "UNMATCHED" ? "MANUAL" : current.match_type;
}

export function enrichCandidates(
  catalog: SandboxCatalog,
  customer: CanonicalCustomerRecord,
  candidates: Array<{ erp_sku_id: string; score: number; reason: string }>,
  requested_qty: number,
  requested_uom: string,
): WorkspaceQuoteLine["candidate_alternatives"] {
  return candidates.map((candidate) => {
    const sku = catalog.skuById.get(candidate.erp_sku_id);
    const price = catalog.priceBySku.get(candidate.erp_sku_id);
    if (!sku || !price) return candidate;
    try {
      const priced = priceMatchedLine(
        {
          sku,
          price,
          customer,
          stock: catalog.stockBySku.get(candidate.erp_sku_id) ?? [],
          requested_qty,
          requested_uom,
          pack_size_override: sku.pack_size ?? null,
          category: sku.category,
          match_confidence: candidate.score,
          match_type: "EXACT",
        },
        pricingContext(catalog.distributor.fx_usd_mxn, catalog.distributor.copper_ttl_hours),
      );
      return {
        ...candidate,
        erp_code: sku.erp_code,
        raw_description: sku.raw_description,
        canonical_brand: sku.canonical_brand,
        unit_net_price: priced.unit_net_price,
        qty_available_total: priced.qty_available_total,
        line_margin_pct: priced.line_margin_pct,
        selling_uom: sku.selling_uom,
      };
    } catch {
      return {
        ...candidate,
        erp_code: sku.erp_code,
        raw_description: sku.raw_description,
        canonical_brand: sku.canonical_brand,
      };
    }
  });
}

function customerIdFor(erpId: string): string {
  return customerIdForErp(erpId);
}

async function resolveCustomer(
  tenant: TenantContext,
  catalog: SandboxCatalog,
  customerId: string | null,
): Promise<CanonicalCustomerRecord | null> {
  return resolveCustomerRecord(tenant, catalog, customerId);
}

export async function pricingCustomer(
  tenant: TenantContext,
  catalog: SandboxCatalog,
  stored: StoredRfq,
): Promise<CanonicalCustomerRecord> {
  if (!stored.rfq.customer_id) return UNASSIGNED_CUSTOMER;
  const customer = await resolveCustomer(tenant, catalog, stored.rfq.customer_id);
  if (!customer) throw new ApiError(422, "INCOMPLETE_QUOTE_HEADER", "Selecciona un cliente");
  return customer;
}

function oldestCopperAgeHours(lines: WorkspaceQuoteLine[]): number | null {
  const ages = lines
    .filter((line) => line.is_copper_indexed && line.status_override !== "DISCARDED")
    .map((line) => line.copper_age_hours)
    .filter((age): age is number => age !== null);
  if (ages.length === 0) return null;
  return Math.max(...ages);
}

function skuView(catalog: SandboxCatalog, skuId: string | null) {
  if (!skuId) return null;
  const sku = catalog.skuById.get(skuId);
  if (!sku) return null;
  return {
    erp_sku_id: sku.erp_sku_id,
    erp_code: sku.erp_code,
    manufacturer_part_number: sku.manufacturer_part_number,
    raw_description: sku.raw_description,
    canonical_brand: sku.canonical_brand,
    brand_raw: sku.brand_raw,
    selling_uom: sku.selling_uom,
    pack_size: sku.pack_size ?? null,
    is_copper_indexed: sku.is_copper_indexed,
    category: sku.category,
    busbar_family: sku.structured_specs.busbar_family,
    mount: sku.structured_specs.mount,
  };
}

function findEquivalentMeta(
  catalog: SandboxCatalog,
  requestedBrand: string | null,
  skuId: string | null,
) {
  if (!skuId) return { equivalence_type: null, mount_compatible: null, compatibility_notes: null };
  const sku = catalog.skuById.get(skuId);
  if (!sku) return { equivalence_type: null, mount_compatible: null, compatibility_notes: null };
  const hit = catalog.equivalents.find(
    (eq) =>
      eq.target_mpn === sku.manufacturer_part_number ||
      eq.source_mpn === sku.manufacturer_part_number,
  );
  if (!hit) {
    return {
      equivalence_type: requestedBrand ? ("FUNCTIONAL_CHECK_MOUNT" as const) : null,
      mount_compatible: null,
      compatibility_notes: requestedBrand
        ? "Equivalente comercial — no garantiza NOM-001-SEDE / UVIE"
        : null,
    };
  }
  return {
    equivalence_type: hit.equivalence_type,
    mount_compatible: hit.mount_compatible,
    compatibility_notes: hit.compatibility_notes,
  };
}

function unmatchedLine(args: {
  quoteId: string;
  rfqLine: RfqLine;
  requested_qty: number;
  requested_uom: string;
}): WorkspaceQuoteLine {
  return {
    id: newId(),
    quote_id: args.quoteId,
    rfq_line_id: args.rfqLine.id,
    matched_sku_id: null,
    match_type: "UNMATCHED",
    traffic_light: "RED",
    flags: [],
    quoted_qty: args.requested_qty,
    quoted_uom: args.requested_uom,
    conversion_formula: null,
    unit_list_price: 0,
    discount_pct: 0,
    unit_net_price: 0,
    unit_cost: 0,
    line_total: 0,
    line_margin_pct: 0,
    match_confidence: 0,
    candidate_alternatives: [],
    line_number: args.rfqLine.line_number,
    raw_text: args.rfqLine.raw_text,
    requested_qty: args.requested_qty,
    requested_uom: args.requested_uom,
    status_override: "ACTIVE",
    uom_confirmed_by_user_id: null,
    equivalent_confirmed_by_user_id: null,
    copper_price_confirmed_at: null,
    copper_confirm_note: null,
    margin_override_reason: null,
    margin_override_note: null,
    margin_approved_by_user_id: null,
    green_confirmed_by_user_id: null,
    ai_original_sku_id: null,
    min_margin_pct: 0,
    copper_age_hours: null,
    price_age_hours: null,
    stock_age_hours: null,
    price_stale: false,
    stock_stale: false,
    is_copper_indexed: false,
    stock_by_branch: [],
    qty_available_total: 0,
    sku: null,
    equivalence_type: null,
    mount_compatible: null,
    compatibility_notes: null,
    nom_disclaimer_required: false,
    lock_reason: "SKU no identificado",
    line_subtotal: 0,
    mount_warning: detectMountWarning(args.rfqLine.raw_text),
    discount_ceiling_pct: 0,
    allowed_uoms: allowedUomsForSku(null),
    uom_error: null,
    discount_is_manual: false,
    discount_manual_sku_id: null,
    reading_note: null,
    reading_confirmed_by_user_id: null,
    approval_snapshot: null,
    not_carried: false,
    unmatched_kind: null,
  };
}

export function priceRfqLine(args: {
  catalog: SandboxCatalog;
  customer: CanonicalCustomerRecord;
  quoteId: string;
  rfqLine: RfqLine;
  requested_qty: number;
  requested_uom: string;
  matched_sku_id?: string | null;
  match_type?: MatchType;
  match_confidence?: number;
  extra_flags?: QuoteLineFlag[];
  discount_pct?: number;
  extra_discount_override_pct?: number;
  candidates?: Array<{ erp_sku_id: string; score: number; reason: string }>;
  ai_original_sku_id?: string | null;
  preserve?: Partial<WorkspaceQuoteLine>;
}): WorkspaceQuoteLine {
  const { catalog, customer, rfqLine } = args;
  const skuId = args.matched_sku_id ?? null;
  if (!skuId || args.match_type === "UNMATCHED") {
    const line = unmatchedLine({
      quoteId: args.quoteId,
      rfqLine,
      requested_qty: args.requested_qty,
      requested_uom: args.requested_uom,
    });
    return applyEffectiveTrafficLight(
      stampUnmatchedKind({ ...line, ...args.preserve, id: args.preserve?.id ?? line.id }, rfqLine),
    );
  }

  const sku = catalog.skuById.get(skuId);
  const price = catalog.priceBySku.get(skuId);
  if (!sku || !price) {
    return unmatchedLine({
      quoteId: args.quoteId,
      rfqLine,
      requested_qty: args.requested_qty,
      requested_uom: args.requested_uom,
    });
  }

  const ctx = pricingContext(catalog.distributor.fx_usd_mxn, catalog.distributor.copper_ttl_hours);
  const priced = priceMatchedLine(
    {
      sku,
      price,
      customer,
      stock: catalog.stockBySku.get(skuId) ?? [],
      requested_qty: args.requested_qty,
      requested_uom: args.requested_uom,
      category: sku.category,
      match_confidence: args.match_confidence ?? 0.95,
      match_type: args.match_type ?? "EXACT",
      extra_flags: args.extra_flags,
      discount_pct: args.discount_pct,
      extra_discount_override_pct: args.extra_discount_override_pct,
      pack_size_override: sku.pack_size ?? args.preserve?.pack_size_override ?? null,
    },
    ctx,
  );

  const eq = findEquivalentMeta(catalog, null, skuId);
  const preserve = args.preserve ?? {};

  const pricedLine: WorkspaceQuoteLine = {
    id: preserve.id ?? newId(),
    quote_id: args.quoteId,
    rfq_line_id: rfqLine.id,
    matched_sku_id: skuId,
    match_type: args.match_type ?? "EXACT",
    traffic_light: priced.traffic_light,
    flags: priced.flags,
    quoted_qty: priced.quoted_qty,
    quoted_uom: priced.quoted_uom,
    conversion_formula: priced.conversion_formula,
    unit_list_price: priced.unit_list_price_mxn,
    discount_pct: priced.discount_pct,
    unit_net_price: priced.unit_net_price,
    unit_cost: priced.unit_cost_mxn,
    line_total: priced.line_subtotal,
    line_margin_pct: priced.line_margin_pct,
    match_confidence: args.match_confidence ?? 0.95,
    candidate_alternatives: enrichCandidates(
      catalog,
      customer,
      args.candidates ?? preserve.candidate_alternatives ?? [],
      args.requested_qty,
      args.requested_uom,
    ),
    line_number: rfqLine.line_number,
    raw_text: rfqLine.raw_text,
    requested_qty: args.requested_qty,
    requested_uom: args.requested_uom,
    status_override: preserve.status_override ?? "ACTIVE",
    uom_confirmed_by_user_id: preserve.uom_confirmed_by_user_id ?? null,
    equivalent_confirmed_by_user_id: preserve.equivalent_confirmed_by_user_id ?? null,
    copper_price_confirmed_at: preserve.copper_price_confirmed_at ?? null,
    copper_confirm_note: preserve.copper_confirm_note ?? null,
    margin_override_reason: preserve.margin_override_reason ?? null,
    margin_override_note: preserve.margin_override_note ?? null,
    margin_approved_by_user_id: preserve.margin_approved_by_user_id ?? null,
    green_confirmed_by_user_id: preserve.green_confirmed_by_user_id ?? null,
    ai_original_sku_id: args.ai_original_sku_id ?? preserve.ai_original_sku_id ?? skuId,
    min_margin_pct: priced.min_margin_pct,
    copper_age_hours: priced.copper_age_hours,
    is_copper_indexed: sku.is_copper_indexed,
    stock_by_branch: priced.stock_by_branch,
    qty_available_total: priced.qty_available_total,
    sku: skuView(catalog, skuId),
    equivalence_type: args.match_type === "EQUIVALENT" ? eq.equivalence_type : null,
    mount_compatible: args.match_type === "EQUIVALENT" ? eq.mount_compatible : null,
    compatibility_notes:
      args.match_type === "EQUIVALENT"
        ? eq.compatibility_notes
        : nomDisclaimerRequired({
              matchType: args.match_type ?? "EXACT",
              raw: rfqLine.raw_text,
              selectedBrand: sku.canonical_brand,
              originalBrand: catalog.skuById.get(args.ai_original_sku_id ?? preserve.ai_original_sku_id ?? "")
                ?.canonical_brand,
            })
          ? "Cambio de marca — no garantiza NOM-001-SEDE / UVIE"
          : null,
    nom_disclaimer_required: nomDisclaimerRequired({
      matchType: args.match_type ?? "EXACT",
      raw: rfqLine.raw_text,
      selectedBrand: sku.canonical_brand,
      originalBrand: catalog.skuById.get(args.ai_original_sku_id ?? preserve.ai_original_sku_id ?? "")
        ?.canonical_brand,
    }),
    lock_reason: priced.lock_reason,
    line_subtotal: priced.line_subtotal,
    mount_warning: detectMountWarning(rfqLine.raw_text),
    discount_ceiling_pct: discountCeilingPct(customer, sku.brand_raw),
    allowed_uoms: allowedUomsForSku(sku),
    uom_error: priced.uom_error,
    pack_display: priced.pack_display,
    pack_size_override: sku.pack_size ? null : (preserve.pack_size_override ?? null),
    discount_is_manual: preserve.discount_is_manual ?? false,
    discount_manual_sku_id: preserve.discount_manual_sku_id ?? null,
    reading_note: preserve.reading_note ?? null,
    reading_confirmed_by_user_id: preserve.reading_confirmed_by_user_id ?? null,
    review_confirmation: preserve.review_confirmation ?? null,
    delivery_time: preserve.delivery_time ?? null,
    approval_snapshot: preserve.approval_snapshot ?? null,
  };
  if (priced.uom_error && !pricedLine.flags.includes("UOM_ERROR")) {
    pricedLine.flags = [...pricedLine.flags, "UOM_ERROR"];
  }
  return applyEffectiveTrafficLight(pricedLine);
}

/** Pricing cannot derive these from the catalog, so repricing the same SKU must carry them over. */
export function matcherFlags(line: WorkspaceQuoteLine): QuoteLineFlag[] {
  return line.flags.filter(
    (flag) => flag === "POLES_UNCONFIRMED" || flag === "MISSING_SPEC" || flag === "AMBIGUOUS_MATCH",
  );
}

function lineApprovalSnapshot(line: WorkspaceQuoteLine): NonNullable<WorkspaceQuoteLine["approval_snapshot"]> {
  return {
    sku_code: line.matched_sku_id,
    quantity: line.requested_qty,
    uom: line.requested_uom,
    discount_pct: line.discount_pct,
    margin_pct: line.line_margin_pct,
  };
}

function stampApprovalSnapshot(line: WorkspaceQuoteLine): void {
  line.approval_snapshot = lineApprovalSnapshot(line);
}

function clearLineApprovals(line: WorkspaceQuoteLine): void {
  line.uom_confirmed_by_user_id = null;
  line.copper_price_confirmed_at = null;
  line.copper_confirm_note = null;
  line.margin_approved_by_user_id = null;
  line.margin_override_reason = null;
  line.margin_override_note = null;
  line.approval_snapshot = null;
}

export function approvalSnapshotMatches(line: WorkspaceQuoteLine): boolean {
  const snapshot = line.approval_snapshot;
  if (!snapshot) return false;
  return (
    snapshot.sku_code === line.matched_sku_id &&
    snapshot.quantity === line.requested_qty &&
    snapshot.uom === line.requested_uom &&
    snapshot.discount_pct === line.discount_pct &&
    snapshot.margin_pct === line.line_margin_pct
  );
}

export function invalidateStaleApprovals(line: WorkspaceQuoteLine): WorkspaceQuoteLine {
  const hasApproval = Boolean(
    line.uom_confirmed_by_user_id || line.copper_price_confirmed_at || line.margin_approved_by_user_id,
  );
  if (hasApproval && !approvalSnapshotMatches(line)) {
    clearLineApprovals(line);
  }
  return line;
}

function commercialPatchChanged(
  current: WorkspaceQuoteLine,
  next: { sku: string | null; qty: number; uom: string; discount: number },
): boolean {
  return (
    next.sku !== current.matched_sku_id ||
    next.qty !== current.requested_qty ||
    next.uom !== current.requested_uom ||
    next.discount !== current.discount_pct
  );
}

export function catalogFreshness(
  catalog: SandboxCatalog,
  skuId: string,
  now = runtimeNow(),
): Pick<WorkspaceQuoteLine, "price_age_hours" | "stock_age_hours" | "price_stale" | "stock_stale"> {
  const price = catalog.priceBySku.get(skuId);
  const stock = catalog.stockBySku.get(skuId) ?? [];
  const stockAt = stock
    .map((row) => row.snapshot_at)
    .filter(Boolean)
    .sort()[0];
  const ttl = catalog.distributor.copper_ttl_hours || DEFAULT_CATALOG_TTL_HOURS;
  return {
    price_age_hours: price ? Math.round(catalogAgeHours(price.price_updated_at, now)) : null,
    stock_age_hours: stockAt ? Math.round(catalogAgeHours(stockAt, now)) : null,
    price_stale: price ? isCatalogObservationStale(price.price_updated_at, now, ttl) : false,
    stock_stale: stockAt ? isCatalogObservationStale(stockAt, now, ttl) : false,
  };
}

export function revalidateCopperTtl(stored: StoredRfq, catalog: SandboxCatalog, now = runtimeNow()): void {
  const ttl = catalog.distributor.copper_ttl_hours;
  for (const line of stored.quote_lines) {
    if (!line.is_copper_indexed || line.status_override === "DISCARDED" || !line.matched_sku_id) continue;
    const sku = catalog.skuById.get(line.matched_sku_id);
    const price = catalog.priceBySku.get(line.matched_sku_id);
    const flags: QuoteLineFlag[] = line.flags.filter((flag) => flag !== "STALE_COPPER");
    if (!sku || !price) {
      flags.push("STALE_COPPER");
      line.flags = flags;
      line.copper_age_hours = Number.POSITIVE_INFINITY;
      applyEffectiveTrafficLight(line);
      continue;
    }
    const age = copperAgeHours(price.price_updated_at, now);
    line.copper_age_hours = age;
    if (isCopperPriceStale(sku, price, now, ttl)) flags.push("STALE_COPPER");
    line.flags = flags;
    applyEffectiveTrafficLight(line);
  }
}

export function recomputeQuote(stored: StoredRfq, catalog: SandboxCatalog): void {
  const ctx = pricingContext(catalog.distributor.fx_usd_mxn, catalog.distributor.copper_ttl_hours);
  const active = stored.quote_lines.filter((line) => isLiveLine(line) && line.matched_sku_id);
  const pricedLike = active.map((line) => ({
    erp_sku_id: line.matched_sku_id!,
    currency_original: "MXN" as const,
    fx_rate_applied: stored.quote.fx_rate_applied,
    requested_qty: line.requested_qty,
    requested_uom: line.requested_uom,
    quoted_qty: line.quoted_qty,
    quoted_uom: line.quoted_uom,
    conversion_formula: line.conversion_formula,
    unit_list_price_mxn: line.unit_list_price,
    discount_pct: line.discount_pct,
    unit_net_price: line.unit_net_price,
    unit_cost_mxn: line.unit_cost,
    line_subtotal: line.line_subtotal,
    line_iva: 0,
    line_total_with_iva: 0,
    line_margin_pct: line.line_margin_pct,
    min_margin_pct: line.min_margin_pct,
    copper_age_hours: line.copper_age_hours,
    stock_by_branch: line.stock_by_branch,
    qty_available_total: line.qty_available_total,
    traffic_light: line.traffic_light,
    flags: line.flags,
    lock_reason: line.lock_reason,
    uom_error: line.uom_error ?? (line.flags.includes("UOM_ERROR") ? "UOM_ERROR" : null),
    pack_display: line.pack_display ?? null,
  }));
  const totals = aggregateActiveLines(pricedLike, ctx);
  const hasCopper = stored.quote_lines.some((l) => l.is_copper_indexed && l.status_override !== "DISCARDED");
  stored.quote = {
    ...stored.quote,
    subtotal: totals.subtotal,
    iva_amount: totals.iva_amount,
    grand_total: totals.grand_total,
    overall_margin_pct: totals.overall_margin_pct,
    fx_rate_applied: totals.fx_rate_applied,
    valid_until: recommendedValidUntil(hasCopper),
    version: stored.quote.version,
  };
}

export function totalsView(stored: StoredRfq): QuoteTotalsView {
  const hasCopper = stored.quote_lines.some((l) => l.is_copper_indexed && l.status_override !== "DISCARDED");
  const hasEq = stored.quote_lines.some((l) => requiresNomDisclaimer(l) && isLiveLine(l));
  return {
    currency: stored.quote.currency,
    fx_rate_applied: stored.quote.fx_rate_applied.toFixed(4),
    subtotal: stored.quote.subtotal,
    iva_rate: "0.16",
    iva_amount: stored.quote.iva_amount,
    grand_total: stored.quote.grand_total,
    overall_margin_pct: stored.quote.overall_margin_pct.toFixed(2),
    subtotal_centavos: pesosToCentavos(stored.quote.subtotal),
    iva_amount_centavos: pesosToCentavos(stored.quote.iva_amount),
    grand_total_centavos: pesosToCentavos(stored.quote.grand_total),
    has_copper_indexed_lines: hasCopper,
    has_equivalent_lines: hasEq,
    recommended_valid_until: stored.quote.valid_until,
  };
}

function trafficCounts(lines: WorkspaceQuoteLine[]) {
  const live = lines.filter(isLiveLine);
  return {
    red: live.filter((l) => l.traffic_light === "RED").length,
    yellow: live.filter((l) => l.traffic_light === "YELLOW").length,
    green: live.filter((l) => l.traffic_light === "GREEN").length,
    por_cotizar: lines.filter((l) => l.status_override === "POR_COTIZAR").length,
  };
}

export function assertTenant(stored: StoredRfq | undefined, distributorId: string): StoredRfq {
  if (!stored || stored.rfq.distributor_id !== distributorId) {
    throw new ApiError(404, "NOT_FOUND", "Solicitud no encontrada");
  }
  return stored;
}

export function assertVersion(stored: StoredRfq, expected: number) {
  if (stored.quote.version !== expected) {
    throw new ApiError(409, "STALE_QUOTE_VERSION", "La cotización cambió; recarga la página", {
      current_version: stored.quote.version,
    });
  }
}

function bumpVersion(stored: StoredRfq) {
  stored.quote = { ...stored.quote, version: stored.quote.version + 1 };
}

export function requireDraft(stored: StoredRfq) {
  if (stored.quote.status !== "DRAFT") {
    throw new ApiError(422, "QUOTE_LOCKED", "La cotización ya fue aprobada y no admite ediciones");
  }
}

async function sourcePreviewFromGolden(catalog: SandboxCatalog, golden: GoldenRfq): Promise<SourcePreview> {
  if (golden.source_kind === "CSV" && golden.csv_path) {
    const extracted = extractCsvBom(readFileSync(resolveInside(catalog.dataDir, golden.csv_path)), {
      file: golden.csv_path,
    });
    return {
      kind: "CSV",
      text: extracted.map((line) => line.raw_text).join("\n"),
      file_name: golden.csv_path,
    };
  }
  if (golden.source_kind === "EXCEL" && golden.excel_path) {
    const extracted = await extractExcelBom(resolveInside(catalog.dataDir, golden.excel_path));
    return {
      kind: "EXCEL",
      sheet: extracted[0]?.source_ref.sheet ?? "Lista",
      headers: ["Partida", "Cant", "U.M.", "Descripción"],
      rows: golden.lines.map((line) => ({
        row: line.line_number + 6,
        cells: [String(line.line_number), String(line.requested_qty), line.requested_uom, line.raw_text],
      })),
      file_name: golden.excel_path,
      text: golden.raw_message ?? undefined,
    };
  }
  return {
    kind: "TEXT",
    text: golden.raw_message ?? golden.lines.map((l) => l.raw_text).join("\n"),
  };
}

export function matchAndPriceLines(args: {
  catalog: SandboxCatalog;
  customer: CanonicalCustomerRecord;
  rfqId: string;
  quoteId: string;
  extracted: Array<{
    line_number: number;
    raw_text: string;
    source_ref: RfqLine["source_ref"];
    parsed_qty: number | null;
    parsed_uom: string | null;
    parsed_brand?: string | null;
    parsed_mpn?: string | null;
    parsed_sku?: string | null;
    extraction_confidence?: number;
    reading_note?: string | null;
  }>;
  golden_rfq_id?: string | null;
}): { rfq_lines: RfqLine[]; quote_lines: WorkspaceQuoteLine[] } {
  const rfq_lines: RfqLine[] = [];
  const quote_lines: WorkspaceQuoteLine[] = [];

  for (const item of args.extracted) {
    const rfqLine: RfqLine = {
      id: args.golden_rfq_id ? goldenLineId(args.golden_rfq_id, item.line_number, "rfq") : newId(),
      rfq_id: args.rfqId,
      line_number: item.line_number,
      raw_text: item.raw_text,
      source_ref: item.source_ref,
      parsed_qty: item.parsed_qty,
      parsed_uom: item.parsed_uom,
      parsed_specs: {},
      extraction_confidence: item.extraction_confidence ?? 0.9,
    };
    rfq_lines.push(rfqLine);
    const match = args.catalog.matcher.match(item.raw_text, {
      qty: item.parsed_qty,
      uom: item.parsed_uom,
      brand: item.parsed_brand,
      mpn: item.parsed_mpn,
      sku: item.parsed_sku,
    });
    const qty = item.parsed_qty ?? match.parsed.qty ?? 1;
    const uom = item.parsed_uom ?? match.parsed.uom ?? match.top?.sku.selling_uom ?? "PZA";
    const candidates = enrichCandidates(
      args.catalog,
      args.customer,
      match.candidates.map((c) => ({
        erp_sku_id: c.sku.erp_sku_id,
        score: Math.max(0, Math.min(1, c.score)),
        reason: c.reason,
      })),
      qty,
      uom,
    );

    if (!match.top || match.match_type === "UNMATCHED") {
      const unmatched = unmatchedLine({
        quoteId: args.quoteId,
        rfqLine,
        requested_qty: qty,
        requested_uom: uom,
      });
      unmatched.candidate_alternatives = candidates;
      unmatched.reading_note = item.reading_note ?? null;
      stampUnmatchedKind(unmatched, rfqLine);
      if (args.golden_rfq_id) unmatched.id = goldenLineId(args.golden_rfq_id, item.line_number, "quote");
      quote_lines.push(unmatched);
      continue;
    }

    const priced = priceRfqLine({
      catalog: args.catalog,
      customer: args.customer,
      quoteId: args.quoteId,
      rfqLine,
      requested_qty: qty,
      requested_uom: uom,
      matched_sku_id: match.top.sku.erp_sku_id,
      match_type: match.match_type,
      match_confidence: Math.max(0, Math.min(1, match.top.score)),
      extra_flags: match.extra_flags,
      candidates,
      ai_original_sku_id: match.top.sku.erp_sku_id,
      preserve: { reading_note: item.reading_note ?? null },
    });
    if (args.golden_rfq_id) priced.id = goldenLineId(args.golden_rfq_id, item.line_number, "quote");
    quote_lines.push(priced);
  }

  return { rfq_lines, quote_lines };
}

async function persistNewRfq(args: {
  catalog: SandboxCatalog;
  tenant: TenantContext;
  channel: RfqChannel;
  customer: CanonicalCustomerRecord;
  /** Null is an explicit "Cliente sin asignar". */
  customer_id: string | null;
  extracted: Array<{
    line_number: number;
    raw_text: string;
    source_ref: RfqLine["source_ref"];
    parsed_qty: number | null;
    parsed_uom: string | null;
    extraction_confidence?: number;
    reading_note?: string | null;
  }>;
  raw_message: string | null;
  source_files: Rfq["source_files"];
  source_preview: SourcePreview;
  title: string | null;
  project_name?: string | null;
  golden_rfq_id: string | null;
  rfq_id?: string;
  quote_id?: string;
  folio?: string;
  persist?: boolean;
  source_file?: Omit<RfqSourceFile, "rfq_id">;
}): Promise<StoredRfq> {
  const rfqId = args.rfq_id ?? (args.golden_rfq_id ? goldenRfqId(args.golden_rfq_id) : newId());
  const quoteId = args.quote_id ?? (args.golden_rfq_id ? goldenQuoteId(args.golden_rfq_id) : newId());
  const { rfq_lines, quote_lines } = matchAndPriceLines({
    catalog: args.catalog,
    customer: args.customer,
    rfqId,
    quoteId,
    extracted: args.extracted,
    golden_rfq_id: args.golden_rfq_id,
  });

  const rfq: Rfq = {
    id: rfqId,
    distributor_id: args.tenant.distributor_id,
    customer_id: args.customer_id,
    assigned_user_id: args.tenant.user.id,
    channel: args.channel,
    status: "IN_REVIEW",
    source_files: args.source_files,
    raw_message: args.raw_message,
    received_at: new Date().toISOString(),
  };

  const quote: Quote = {
    id: quoteId,
    distributor_id: args.tenant.distributor_id,
    rfq_id: rfqId,
    folio: args.folio ?? nextFolio(),
    version: 1,
    currency: "MXN",
    fx_rate_applied: args.catalog.distributor.fx_usd_mxn,
    subtotal: 0,
    iva_amount: 0,
    grand_total: 0,
    overall_margin_pct: 0,
    valid_until: recommendedValidUntil(false),
    status: "DRAFT",
    approved_by_user_id: null,
    approved_at: null,
    pdf_url: null,
    erp_export_url: null,
    loss_reason: null,
  };

  const stored: StoredRfq = {
    rfq,
    rfq_lines,
    quote,
    quote_lines,
    title: args.title,
    project_name: args.project_name ?? null,
    golden_rfq_id: args.golden_rfq_id,
    source_preview: args.source_preview,
  };
  recomputeQuote(stored, args.catalog);
  getStore(args.tenant.distributor_id).rfqs.set(rfqId, stored);
  if (args.golden_rfq_id) getStore(args.tenant.distributor_id).goldenIndex.set(args.golden_rfq_id, rfqId);
  boundStoredQuotes(args.tenant.distributor_id);
  if (args.persist !== false) {
    try {
      await persistStore(
        args.tenant.distributor_id,
        args.source_file ? { ...args.source_file, rfq_id: rfqId } : undefined,
      );
    } catch (error) {
      // Nothing was committed, so the RFQ must not stay visible in memory.
      getStore(args.tenant.distributor_id).rfqs.delete(rfqId);
      if (args.golden_rfq_id) getStore(args.tenant.distributor_id).goldenIndex.delete(args.golden_rfq_id);
      throw error;
    }
  }
  return stored;
}

async function seedInboxInMemory(tenant: TenantContext): Promise<boolean> {
  await ensureSeededCustomers(tenant, { persist: false, hydrate: false });
  if (tenant.distributor_id !== SANDBOX_DISTRIBUTOR_ID) {
    return getStore(tenant.distributor_id).customersSeeded;
  }
  const store = getStore(tenant.distributor_id);
  if (store.seeded && store.rfqs.size > 0) return false;
  const catalog = await loadSandboxCatalog();
  const customer = catalog.customerByErpId.get("CLI-0482")!;
  let folioIndex = 0;
  for (const golden of catalog.goldens) {
    folioIndex += 1;
    const deterministicId = goldenRfqId(golden.id);
    if (store.rfqs.has(deterministicId) || store.goldenIndex.has(golden.id)) {
      store.goldenIndex.set(golden.id, deterministicId);
      continue;
    }
    const extracted = await extractGoldenLines(catalog, golden);
    const preview = await sourcePreviewFromGolden(catalog, golden);
    await persistNewRfq({
      catalog,
      tenant,
      channel: golden.channel,
      customer: catalog.customerByErpId.get(golden.customer_erp_id) ?? customer,
      customer_id: customerIdFor(golden.customer_erp_id),
      extracted:
        extracted.length > 0
          ? extracted
          : golden.lines.map((line) => ({
              line_number: line.line_number,
              raw_text: line.raw_text,
              source_ref: { message_line: line.line_number },
              parsed_qty: line.requested_qty,
              parsed_uom: line.requested_uom,
            })),
      raw_message: golden.raw_message,
      source_files: golden.excel_path
        ? [{ name: golden.excel_path, mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }]
        : [],
      source_preview: preview,
      title: requestTitle(golden.title),
      project_name: requestTitle(golden.title),
      golden_rfq_id: golden.id,
      rfq_id: deterministicId,
      quote_id: goldenQuoteId(golden.id),
      folio: formatQuoteFolio(folioIndex),
      persist: false,
    });
  }
  store.folioSeq = Math.max(store.folioSeq, catalog.goldens.length + 1);
  store.seeded = true;
  return true;
}

// One seed check per tenant and instance: waiting on the advisory lock would
// hold a pool connection for as long as the first seed takes.
const shareSeed = createRunSharer<void>();

async function seedInboxWithPostgresLock(tenant: TenantContext): Promise<void> {
  const distributorId = tenant.distributor_id;
  await withSeedLock(distributorId, async (client) => {
    const snapshot = (await readWorkspaceSnapshot(client, distributorId)) ?? emptyStore();
    replaceStore(distributorId, snapshot);
    const store = getStore(distributorId);
    if (
      tenant.distributor_id === SANDBOX_DISTRIBUTOR_ID
        ? store.seeded && store.rfqs.size > 0 && store.customersSeeded
        : store.customersSeeded
    ) {
      return;
    }
    const changed = await seedInboxInMemory(tenant);
    if (!changed && snapshot.revision === store.revision) return;
    const next = cloneStore(store);
    next.revision = store.revision + 1;
    await writeWorkspaceSnapshot(client, distributorId, next);
    store.revision = next.revision;
  });
  getStore(distributorId).lostSaleEvents = await readLostSaleEvents(distributorId);
}

export async function ensureSeededInbox(tenant: TenantContext): Promise<void> {
  if (postgresStoreEnabled()) {
    await shareSeed(tenant.distributor_id, () => seedInboxWithPostgresLock(tenant));
    return;
  }
  await hydrateStore(tenant.distributor_id);
  const store = getStore(tenant.distributor_id);
  const alreadySeeded =
    tenant.distributor_id === SANDBOX_DISTRIBUTOR_ID
      ? store.seeded && store.rfqs.size > 0 && store.customersSeeded
      : true;
  if (alreadySeeded) {
    if (tenant.distributor_id !== SANDBOX_DISTRIBUTOR_ID) {
      await ensureSeededCustomers(tenant, { persist: false, hydrate: false });
    }
    return;
  }
  if (tenant.distributor_id === SANDBOX_DISTRIBUTOR_ID && store.rfqs.size === 0) {
    const pendingCustomers = new Map(store.customers);
    const pendingRevision = store.revision;
    if (restoreSandboxInboxSeedSnapshot(tenant.distributor_id)) {
      const restored = getStore(tenant.distributor_id);
      for (const [id, customer] of pendingCustomers) {
        restored.customers.set(id, customer);
      }
      if (pendingCustomers.size > 0) restored.customersSeeded = true;
      restored.revision = pendingRevision;
      await persistStore(tenant.distributor_id);
      return;
    }
  }
  const changed = await seedInboxInMemory(tenant);
  if (changed) {
    await persistStore(tenant.distributor_id);
    if (tenant.distributor_id === SANDBOX_DISTRIBUTOR_ID) {
      writeSandboxInboxSeedSnapshot(getStore(tenant.distributor_id));
    }
  }
}

function restoreSandboxInboxSeedSnapshot(distributorId: string): boolean {
  const snapshot = readSandboxInboxSeedSnapshot();
  if (!snapshot) return false;
  const restored = cloneStore(snapshot);
  restored.revision = getStore(distributorId).revision;
  replaceStore(distributorId, restored);
  return true;
}

export async function listRfqs(
  tenant: TenantContext,
  query: {
    status?: string;
    quote_status?: string;
    channel?: string;
    q?: string;
    customer_id?: string;
    project?: string;
  },
): Promise<RfqListItem[]> {
  await ensureSeededInbox(tenant);
  const catalog = await loadSandboxCatalog();
  const items: RfqListItem[] = [];
  for (const stored of getStore(tenant.distributor_id).rfqs.values()) {
    stored.quote_lines.forEach((line) => {
      stampUnmatchedKind(
        line,
        stored.rfq_lines.find((entry) => entry.id === line.rfq_line_id),
      );
      applyEffectiveTrafficLight(line);
    });
    if (stored.rfq.distributor_id !== tenant.distributor_id) continue;
    if (query.status && stored.rfq.status !== query.status) continue;
    if (query.quote_status && stored.quote.status !== query.quote_status) continue;
    if (query.channel && stored.rfq.channel !== query.channel) continue;
    if (query.customer_id && stored.rfq.customer_id !== query.customer_id) {
      const storedCustomer = resolveStoredCustomer(tenant.distributor_id, stored.rfq.customer_id);
      if (!storedCustomer || storedCustomer.id !== query.customer_id) continue;
    }
    const customer = await resolveCustomer(tenant, catalog, stored.rfq.customer_id);
    const projectName = stored.project_name ?? stored.title;
    const haystack =
      `${quoteLabel(stored.quote.folio, stored.revision)} ${customer?.legal_name ?? ""} ${stored.title ?? ""} ${projectName ?? ""}`.toLowerCase();
    if (query.q && !haystack.includes(query.q.toLowerCase())) continue;
    if (query.project && !(projectName ?? "").toLowerCase().includes(query.project.toLowerCase())) continue;
    const assignee = catalog.users.find((u) => u.id === stored.rfq.assigned_user_id);
    const assignedName =
      directoryDisplayName(tenant.distributor_id, stored.rfq.assigned_user_id) ?? assignee?.full_name ?? null;
    items.push({
      rfq: stored.rfq,
      folio: quoteLabel(stored.quote.folio, stored.revision),
      customer_id: stored.rfq.customer_id,
      customer_name: customer?.legal_name ?? null,
      project_name: projectName,
      line_count: stored.quote_lines.length,
      estimated_total_mxn: stored.quote.grand_total,
      quote_status: stored.quote.status,
      traffic: trafficCounts(stored.quote_lines),
      copper_age_hours: oldestCopperAgeHours(stored.quote_lines),
      copper_ttl_hours: catalog.distributor.copper_ttl_hours,
      assigned_user_name: assignedName,
      golden_rfq_id: stored.golden_rfq_id,
      title: stored.title,
    });
  }
  return items.sort((a, b) => b.rfq.received_at.localeCompare(a.rfq.received_at));
}

export async function getWorkspace(tenant: TenantContext, rfqId: string): Promise<RfqWorkspaceResponse> {
  await ensureSeededInbox(tenant);
  const stored = assertTenant(getStore(tenant.distributor_id).rfqs.get(rfqId), tenant.distributor_id);
  stored.quote_lines.forEach((line) => {
    stampUnmatchedKind(
      line,
      stored.rfq_lines.find((entry) => entry.id === line.rfq_line_id),
    );
    applyEffectiveTrafficLight(line);
  });
  const catalog = await loadSandboxCatalog();
  const quote_lines = stored.quote_lines.map((line) =>
    line.matched_sku_id && line.status_override !== "DISCARDED"
      ? { ...line, ...catalogFreshness(catalog, line.matched_sku_id) }
      : line,
  );
  const customer = await resolveCustomer(tenant, catalog, stored.rfq.customer_id);
  const creditHold = creditHoldView(stored, customer);
  const gates = evaluateApprovalGates(
    stored.quote,
    quote_lines,
    catalog.distributor,
    tenant.user,
    stored.rfq.customer_id,
    creditHold,
  );
  const totals = totalsView(stored);
  // The rep pastes this summary to the buyer, so it also waits for a customer.
  const summary = stored.rfq.customer_id
    ? buildWhatsAppSummary({
        folio: quoteLabel(stored.quote.folio, stored.revision),
        distributorName: catalog.distributor.legal_name,
        customerName: customer?.legal_name ?? "Cliente",
        projectName: stored.project_name,
        quote: stored.quote,
        totals,
        lines: stored.quote_lines,
        pdfAttached: Boolean(stored.quote.pdf_url),
      })
    : null;

  return {
    rfq: stored.rfq,
    rfq_lines: stored.rfq_lines,
    quote: stored.quote,
    quote_lines,
    customer,
    distributor: catalog.distributor,
    actor: tenant.user,
    approval_gates: gates,
    totals,
    source_preview: stored.source_preview,
    title: stored.title,
    project_name: stored.project_name ?? stored.title,
    golden_rfq_id: stored.golden_rfq_id,
    whatsapp_summary: summary,
    credit_hold: creditHold,
    max_discount_pct: customer
      ? evaluateDiscountCeiling({
          customer,
          requested_pct: 0,
          extra_override_pct: tenant.user.max_discount_override_pct,
        }).max_discount_pct
      : null,
    revision: stored.revision ?? 1,
    revisions: (stored.revisions ?? []).map((entry) => ({
      revision: entry.revision,
      label: quoteLabel(entry.quote.folio, entry.revision),
      status: entry.quote.status,
      grand_total: entry.totals.grand_total,
      currency: entry.totals.currency,
      approved_by_name: entry.approved_by_name,
      approved_at: entry.quote.approved_at,
      sent_at: entry.sent_at,
      superseded_at: entry.superseded_at,
    })),
  };
}

async function extractGoldenLines(
  catalog: SandboxCatalog,
  golden: GoldenRfq,
): Promise<
  Array<{
    line_number: number;
    raw_text: string;
    source_ref: RfqLine["source_ref"];
    parsed_qty: number | null;
    parsed_uom: string | null;
    parsed_brand?: string | null;
    parsed_mpn?: string | null;
    parsed_sku?: string | null;
  }>
> {
  if (golden.source_kind === "EXCEL" && golden.excel_path) {
    return extractExcelBom(resolveInside(catalog.dataDir, golden.excel_path));
  }
  if (golden.source_kind === "CSV" && golden.csv_path) {
    return extractCsvBom(readFileSync(resolveInside(catalog.dataDir, golden.csv_path)), {
      file: golden.csv_path,
    });
  }
  return extractWhatsAppLines(golden.raw_message ?? golden.lines.map((l) => l.raw_text).join("\n"));
}

async function resolveCreateCustomer(
  tenant: TenantContext,
  catalog: SandboxCatalog,
  input: { customer_id?: string; customer_erp_id?: string },
): Promise<{ customer: CanonicalCustomerRecord; customer_id: string | null }> {
  await ensureSeededCustomers(tenant);
  if (input.customer_id) {
    const stored = resolveStoredCustomer(tenant.distributor_id, input.customer_id);
    const canonical = await resolveCustomer(tenant, catalog, input.customer_id);
    if (!stored || !canonical) {
      throw new ApiError(404, "NOT_FOUND", "Comprador no encontrado");
    }
    return { customer: canonical, customer_id: stored.id };
  }
  if (!input.customer_erp_id) return { customer: UNASSIGNED_CUSTOMER, customer_id: null };
  const canonical = await resolveCustomer(tenant, catalog, input.customer_erp_id);
  if (!canonical) throw new ApiError(404, "NOT_FOUND", "Comprador no encontrado");
  const stored = resolveStoredCustomer(tenant.distributor_id, input.customer_erp_id);
  return { customer: canonical, customer_id: stored?.id ?? customerIdFor(canonical.erp_customer_id) };
}

export async function createRfq(
  tenant: TenantContext,
  input: {
    golden_rfq_id?: string;
    pasted_text?: string;
    customer_erp_id?: string;
    customer_id?: string;
    customer_unassigned?: boolean;
    project_name?: string;
    files?: Array<{ name: string; mime: string; buffer: Buffer }>;
  },
  idempotency: string,
): Promise<RfqWorkspaceResponse> {
  await hydrateStore(tenant.distributor_id);
  const cached = readIdempotent(tenant.distributor_id, "POST /api/rfqs", idempotency);
  if (cached) return cached as RfqWorkspaceResponse;

  if (tenant.distributor_id !== SANDBOX_DISTRIBUTOR_ID) {
    throw new ApiError(403, "TENANT_FORBIDDEN", "Tu distribuidora no puede crear solicitudes en este entorno");
  }

  if ((input.files?.length ?? 0) > MAX_RFQ_FILES) {
    throw new ApiError(400, "VALIDATION_ERROR", `Máximo ${MAX_RFQ_FILES} archivos por solicitud`);
  }
  if (input.golden_rfq_id && (input.files?.length || input.pasted_text?.trim())) {
    throw new ApiError(400, "VALIDATION_ERROR", "Un ejemplo de la demo no se combina con archivos ni texto pegado.");
  }
  const sources = input.golden_rfq_id ? null : await readRfqSources(input, { allowDocument: true });
  if (sources) {
    // Reading files can take seconds: reload so parallel edits do not make this write stale.
    await hydrateStore(tenant.distributor_id);
    const finished = readIdempotent(tenant.distributor_id, "POST /api/rfqs", idempotency);
    if (finished) return finished as RfqWorkspaceResponse;
  }

  const catalog = await loadSandboxCatalog();
  await ensureSeededInbox(tenant);

  if (input.golden_rfq_id) {
    const existingId = getStore(tenant.distributor_id).goldenIndex.get(input.golden_rfq_id);
    if (existingId) {
      getStore(tenant.distributor_id).rfqs.delete(existingId);
      getStore(tenant.distributor_id).goldenIndex.delete(input.golden_rfq_id);
    }
  }

  const selected = await resolveCreateCustomer(tenant, catalog, input);
  const customer = selected.customer;

  if (!sources) {
    const golden = catalog.goldens.find((g) => g.id === input.golden_rfq_id);
    if (!golden) throw new ApiError(404, "NOT_FOUND", "No encontramos ese ejemplo de la demo");
    const extractedRaw = await extractGoldenLines(catalog, golden);
    const extracted =
      extractedRaw.length > 0
        ? extractedRaw
        : golden.lines.map((line) => ({
            line_number: line.line_number,
            raw_text: line.raw_text,
            source_ref: { message_line: line.line_number },
            parsed_qty: line.requested_qty,
            parsed_uom: line.requested_uom,
          }));
    const folioIndex = catalog.goldens.findIndex((g) => g.id === golden.id) + 1;
    const stored = await persistNewRfq({
      catalog,
      tenant,
      channel: golden.channel,
      customer: input.customer_id || input.customer_erp_id || input.customer_unassigned
        ? customer
        : (catalog.customerByErpId.get(golden.customer_erp_id) ?? customer),
      customer_id:
        input.customer_id || input.customer_erp_id || input.customer_unassigned
          ? selected.customer_id
          : customerIdFor(golden.customer_erp_id),
      extracted,
      raw_message: golden.raw_message,
      source_files: [],
      source_preview: await sourcePreviewFromGolden(catalog, golden),
      title: requestTitle(golden.title),
      project_name: input.project_name?.trim() || requestTitle(golden.title),
      golden_rfq_id: golden.id,
      rfq_id: goldenRfqId(golden.id),
      quote_id: goldenQuoteId(golden.id),
      folio: formatQuoteFolio(folioIndex),
    });
    const workspace = await getWorkspace(tenant, stored.rfq.id);
    writeIdempotent(tenant.distributor_id, "POST /api/rfqs", idempotency, 201, workspace);
    await persistStore(tenant.distributor_id);
    return workspace;
  }

  return persistExtractedRfq({
    tenant,
    catalog,
    customer,
    customer_id: selected.customer_id,
    sources,
    pasted_text: input.pasted_text,
    idempotency,
    route: "POST /api/rfqs",
    channel: "WEB",
    titleFallback: "Solicitud web",
    project_name: input.project_name?.trim() || null,
  });
}

export async function getRfqSourceFile(tenant: TenantContext, rfqId: string): Promise<RfqSourceFile> {
  await ensureSeededInbox(tenant);
  assertTenant(getStore(tenant.distributor_id).rfqs.get(rfqId), tenant.distributor_id);
  const file = await readRfqSourceFile(tenant.distributor_id, rfqId);
  if (!file) throw new ApiError(404, "NOT_FOUND", "Esta solicitud no tiene un archivo original guardado");
  await assertStoredOriginalServable(file);
  return file;
}

async function persistExtractedRfq(args: {
  tenant: TenantContext;
  catalog: SandboxCatalog;
  customer: CanonicalCustomerRecord;
  customer_id: string | null;
  sources: RfqSources;
  pasted_text?: string;
  title?: string;
  idempotency: string;
  route: string;
  channel: RfqChannel;
  titleFallback: string;
  project_name?: string | null;
}): Promise<RfqWorkspaceResponse> {
  const { lines, source_files, document, original_document } = args.sources;
  let preview = args.sources.preview;
  let storedOriginal = document
    ? { file_name: document.name, mime: document.mime, content: document.buffer }
    : original_document
      ? { file_name: original_document.name, mime: original_document.mime, content: original_document.buffer }
      : undefined;
  if (storedOriginal) {
    try {
      await assertOriginalDocumentSafe({
        name: storedOriginal.file_name,
        mime: storedOriginal.mime,
        buffer: storedOriginal.content,
      });
    } catch (error) {
      if (error instanceof ApiError && (error.status === 503 || error.code === "SCAN_UNAVAILABLE")) {
        throw error;
      }
      const reason = error instanceof ApiError ? error.message : "no pasó la revisión de seguridad.";
      preview = {
        ...preview,
        warnings: [...(preview.warnings ?? []), `«${storedOriginal.file_name}» no se guardó como original: ${reason}`],
      };
      storedOriginal = undefined;
    }
  }
  const stored = await persistNewRfq({
    catalog: args.catalog,
    tenant: args.tenant,
    channel: args.channel,
    customer: args.customer,
    customer_id: args.customer_id,
    extracted: lines,
    raw_message: args.pasted_text ?? preview.text ?? null,
    source_files,
    source_preview: preview,
    title: args.project_name || args.title || source_files[0]?.name || args.titleFallback,
    project_name: args.project_name ?? null,
    golden_rfq_id: null,
    source_file: storedOriginal,
  });
  const workspace = await getWorkspace(args.tenant, stored.rfq.id);
  writeIdempotent(args.tenant.distributor_id, args.route, args.idempotency, 201, workspace);
  await persistStore(args.tenant.distributor_id);
  return workspace;
}

export async function createInboundRfq(
  tenant: TenantContext,
  input: {
    pasted_text?: string;
    files?: RfqSourceFileInput[];
    /** Attachments the channel could not fetch, in Spanish. */
    warnings?: string[];
    title?: string;
    /** Channel sender. Personal data: never log it. */
    contact?: { phone?: string | null; email?: string | null };
  },
  idempotency: string,
  channel: Extract<RfqChannel, "EMAIL" | "WHATSAPP">,
): Promise<RfqWorkspaceResponse> {
  await hydrateStore(tenant.distributor_id);
  const route = `INBOUND:${channel}`;
  const cached = readIdempotent(tenant.distributor_id, route, idempotency);
  if (cached) return cached as RfqWorkspaceResponse;

  const sources = await readRfqSources(input, { allowDocument: false });
  await hydrateStore(tenant.distributor_id);
  const finished = readIdempotent(tenant.distributor_id, route, idempotency);
  if (finished) return finished as RfqWorkspaceResponse;

  const catalog = await loadSandboxCatalog();
  await ensureSeededInbox(tenant);
  const matched = findCustomerByContact(tenant.distributor_id, input.contact ?? {});
  return persistExtractedRfq({
    tenant,
    catalog,
    customer: matched ? toCanonicalCustomer(matched) : UNASSIGNED_CUSTOMER,
    customer_id: matched?.id ?? null,
    sources,
    pasted_text: input.pasted_text,
    title: input.title,
    idempotency,
    route,
    channel,
    titleFallback: channel === "EMAIL" ? "Solicitud por correo" : "Solicitud por WhatsApp",
  });
}

export function readIdempotent(distributorId: string, route: string, key: string): unknown | null {
  const rec = getStore(distributorId).idempotency.get(idempotencyKey(distributorId, route, key));
  if (!rec) return null;
  if (Date.now() - rec.created_at > 24 * 3_600_000) return null;
  return rec.body;
}

function writeIdempotent(distributorId: string, route: string, key: string, status: number, body: unknown) {
  getStore(distributorId).idempotency.set(idempotencyKey(distributorId, route, key), {
    key,
    distributor_id: distributorId,
    route,
    status,
    body,
    created_at: Date.now(),
  });
  boundIdempotencyRecords();
}

function supervisorFromPin(
  catalog: SandboxCatalog,
  pin: string | undefined,
  tenant: TenantContext,
): AppUser {
  const keys = pinAttemptKeys(tenant.distributor_id, tenant.client_ip);
  const expected = process.env.VOLTQUOTE_SUPERVISOR_PIN?.trim();
  if (!expected) {
    throw new ApiError(
      503,
      "PIN_NOT_CONFIGURED",
      "El PIN de supervisor no está configurado en este entorno",
    );
  }
  assertPinAttemptsAllowed(keys);
  if (!pinsMatch(pin, expected)) {
    recordPinFailures(keys);
    assertPinAttemptsAllowed(keys);
    throw new ApiError(403, "MARGIN_OVERRIDE_UNAUTHORIZED", "PIN de supervisor inválido");
  }
  const supervisor = catalog.users.find((u) => u.role === "SUPERVISOR");
  if (!supervisor) {
    throw new ApiError(403, "MARGIN_OVERRIDE_UNAUTHORIZED", "PIN de supervisor inválido");
  }
  recordPinSuccesses(keys);
  return supervisor;
}

function assertRequestedDiscount(
  customer: CanonicalCustomerRecord,
  discountPct: number,
  tenant: TenantContext,
): void {
  try {
    assertDiscountWithinCeiling({
      customer,
      requested_pct: discountPct,
      extra_override_pct: tenant.user.max_discount_override_pct,
    });
  } catch (error) {
    if (error instanceof DiscountCeilingError) {
      throw new ApiError(422, error.code, error.message, {
        requested_pct: error.requested_pct,
        max_discount_pct: error.max_discount_pct,
      });
    }
    throw new ApiError(
      400,
      "VALIDATION_ERROR",
      error instanceof Error ? error.message : "Descuento inválido",
    );
  }
}

export async function patchQuoteLine(
  tenant: TenantContext,
  rfqId: string,
  lineId: string,
  body: PatchQuoteLineRequest,
) {
  await hydrateStore(tenant.distributor_id);
  await ensureSeededInbox(tenant);
  const stored = assertTenant(getStore(tenant.distributor_id).rfqs.get(rfqId), tenant.distributor_id);
  requireDraft(stored);
  assertVersion(stored, body.expected_quote_version);
  const catalog = await loadSandboxCatalog();
  const customer = await pricingCustomer(tenant, catalog, stored);

  const idx = stored.quote_lines.findIndex((l) => l.id === lineId);
  if (idx < 0) throw new ApiError(404, "NOT_FOUND", "Línea no encontrada");
  const current = stored.quote_lines[idx]!;
  const rfqLine = stored.rfq_lines.find((l) => l.id === current.rfq_line_id)!;
  const before = { ...current };

  if (body.mark_not_carried === true) {
    if (body.discard_line || body.status_override === "POR_COTIZAR" || body.status_override === "DISCARDED") {
      throw new ApiError(
        400,
        "VALIDATION_ERROR",
        "No lo manejamos no se combina con descartar la línea ni con Por Cotizar.",
      );
    }
    stampUnmatchedKind(current, rfqLine);
    if (current.matched_sku_id || current.unmatched_kind !== "NOT_IN_CATALOG") {
      throw new ApiError(
        422,
        "LINE_NOT_CARRIED_UNAVAILABLE",
        "Solo una línea que no está en tu catálogo puede marcarse como No lo manejamos. Aclara la línea o busca el producto.",
      );
    }
  }

  if (body.discard_line) current.status_override = "DISCARDED";
  else if (body.status_override) current.status_override = body.status_override;
  if (body.status_override || body.discard_line || body.mark_not_carried === false) {
    current.not_carried = false;
  }

  const nextSku = body.matched_sku_id === undefined ? current.matched_sku_id : body.matched_sku_id;
  const nextMatchType = resolvePatchedMatchType(current, nextSku, body.match_type);

  if (nextSku) {
    assertMountCompatibleTarget(catalog, current, rfqLine.raw_text, nextSku);
  }

  const requested_qty = body.requested_qty ?? body.quoted_qty ?? current.requested_qty;
  const requested_uom = body.requested_uom ?? body.quoted_uom ?? current.requested_uom;
  let nextPackSizeOverride = current.pack_size_override ?? null;
  if (body.pack_size !== undefined) {
    if (!Number.isInteger(body.pack_size) || body.pack_size <= 0) {
      throw new ApiError(400, "VALIDATION_ERROR", "Las piezas por caja deben ser un entero mayor que cero");
    }
    nextPackSizeOverride = body.pack_size;
  }
  if (!Number.isFinite(requested_qty) || requested_qty <= 0) {
    throw new ApiError(400, "VALIDATION_ERROR", "La cantidad debe ser un número mayor a cero");
  }
  const skuChanged = nextSku !== current.matched_sku_id;
  let discountIsManual = Boolean(current.discount_is_manual);
  let discountManualSkuId = current.discount_manual_sku_id ?? null;
  let discount: number | undefined;
  if (body.discount_pct !== undefined) {
    if (body.discount_pct > 0 && !stored.rfq.customer_id) {
      throw new ApiError(422, "CUSTOMER_UNASSIGNED", "Asigna un cliente antes de aplicar un descuento.");
    }
    assertRequestedDiscount(customer, body.discount_pct, tenant);
    discount = body.discount_pct;
    discountIsManual = true;
    discountManualSkuId = nextSku;
  } else if (skuChanged) {
    if (current.discount_is_manual && current.discount_manual_sku_id === nextSku) {
      discount = current.discount_pct;
    } else {
      discount = undefined;
      discountIsManual = false;
      discountManualSkuId = null;
    }
  } else {
    discount = current.discount_pct;
  }
  if (body.requested_uom || body.quoted_uom) {
    const skuForUom = nextSku ? catalog.skuById.get(nextSku) : null;
    const allowed = allowedUomsForSku(skuForUom ?? null);
    const wanted = (body.requested_uom ?? body.quoted_uom ?? "").toUpperCase();
    if (wanted && skuForUom && !allowed.includes(wanted) && !allowed.includes(requested_uom)) {
      throw new ApiError(422, "VALIDATION_ERROR", `La unidad ${wanted} no es válida para este SKU`);
    }
  }

  let updated = priceRfqLine({
    catalog,
    customer,
    quoteId: stored.quote.id,
    rfqLine,
    requested_qty,
    requested_uom,
    matched_sku_id: nextSku,
    match_type: nextSku ? nextMatchType : "UNMATCHED",
    match_confidence: nextSku === current.matched_sku_id ? current.match_confidence : 1,
    extra_flags: skuChanged ? undefined : matcherFlags(current),
    discount_pct: discount,
    extra_discount_override_pct: tenant.user.max_discount_override_pct,
    candidates: current.candidate_alternatives,
    ai_original_sku_id: current.ai_original_sku_id,
    preserve: {
      ...current,
      status_override: current.status_override,
      discount_is_manual: discountIsManual,
      discount_manual_sku_id: discountManualSkuId,
      pack_size_override: skuChanged ? null : nextPackSizeOverride,
    },
  });
  updated.discount_is_manual = discountIsManual;
  updated.discount_manual_sku_id = discountManualSkuId;
  if (nextSku) {
    updated.not_carried = false;
    updated.unmatched_kind = null;
  } else if (body.mark_not_carried === true) {
    updated.not_carried = true;
    updated.status_override = "ACTIVE";
    audit(tenant, "MARK_NOT_CARRIED", updated.id, {
      raw_text: updated.raw_text,
      requested_qty: updated.requested_qty,
      requested_uom: updated.requested_uom,
    });
  } else {
    updated.not_carried = Boolean(current.not_carried);
  }

  const packSizeChanged =
    (updated.pack_size_override ?? null) !== (current.pack_size_override ?? null) ||
    updated.quoted_qty !== current.quoted_qty;
  if (
    commercialPatchChanged(current, {
      sku: updated.matched_sku_id,
      qty: updated.requested_qty,
      uom: updated.requested_uom,
      discount: updated.discount_pct,
    }) ||
    packSizeChanged
  ) {
    clearLineApprovals(updated);
  }
  if (
    skuChanged ||
    updated.requested_qty !== current.requested_qty ||
    updated.requested_uom !== current.requested_uom ||
    packSizeChanged
  ) {
    updated.review_confirmation = null;
    updated.delivery_time =
      skuChanged || !updated.delivery_time ? null : { ...updated.delivery_time, confirmation: null };
  }

  if (body.delivery_time !== undefined && (body.delivery_time || updated.delivery_time)) {
    if (body.delivery_time && !updated.matched_sku_id) {
      throw new ApiError(422, "VALIDATION_ERROR", "Elige un SKU antes de indicar el tiempo de entrega");
    }
    updated.delivery_time = body.delivery_time
      ? {
          text: body.delivery_time,
          confirmation: {
            user_id: tenant.user.id,
            confirmed_at: new Date().toISOString(),
            sku_code: updated.matched_sku_id!,
            quantity: updated.requested_qty,
            uom: updated.requested_uom,
            zero_stock: updated.flags.includes("ZERO_STOCK"),
          },
        }
      : null;
    audit(tenant, body.delivery_time ? "SET_DELIVERY_TIME" : "CLEAR_DELIVERY_TIME", updated.id, {
      before: before.delivery_time?.text ?? null,
      after: body.delivery_time,
      matched_sku_id: updated.matched_sku_id,
      requested_qty: updated.requested_qty,
      requested_uom: updated.requested_uom,
      qty_available_total: updated.qty_available_total,
    });
  }

  if (body.confirm_uom) {
    if (updated.uom_error || updated.flags.includes("UOM_ERROR")) {
      throw new ApiError(
        422,
        "UOM_ERROR",
        updated.uom_error ?? "La unidad de medida no se puede convertir para este SKU",
      );
    }
    updated.uom_confirmed_by_user_id = tenant.user.id;
    stampApprovalSnapshot(updated);
    audit(tenant, "CONFIRM_UOM", updated.id, {
      conversion_formula: updated.conversion_formula,
      before,
      after: { quoted_qty: updated.quoted_qty, quoted_uom: updated.quoted_uom },
    });
  }
  if (body.confirm_reading) {
    if (!updated.reading_note) {
      throw new ApiError(400, "VALIDATION_ERROR", "La línea no tiene una lectura por confirmar");
    }
    updated.reading_confirmed_by_user_id = tenant.user.id;
    audit(tenant, "CONFIRM_READING", updated.id, {
      reading_note: updated.reading_note,
      requested_qty: updated.requested_qty,
      requested_uom: updated.requested_uom,
      matched_sku_id: updated.matched_sku_id,
    });
  }
  if (body.confirm_review) {
    const flags = pendingReviewFlags(updated);
    if (flags.length === 0) {
      throw new ApiError(400, "VALIDATION_ERROR", "La línea no tiene dudas por confirmar");
    }
    updated.review_confirmation = {
      user_id: tenant.user.id,
      confirmed_at: new Date().toISOString(),
      sku_code: updated.matched_sku_id,
      quantity: updated.requested_qty,
      uom: updated.requested_uom,
      flags: [...new Set([...(updated.review_confirmation?.flags ?? []), ...flags])],
    };
    audit(tenant, "CONFIRM_LINE_REVIEW", updated.id, {
      flags,
      matched_sku_id: updated.matched_sku_id,
      requested_qty: updated.requested_qty,
      requested_uom: updated.requested_uom,
      qty_available_total: updated.qty_available_total,
    });
  }
  if (body.confirm_equivalent_nom_disclaimer) {
    if (!requiresNomDisclaimer(updated)) {
      throw new ApiError(400, "VALIDATION_ERROR", "La línea no requiere el aviso NOM-001-SEDE");
    }
    updated.equivalent_confirmed_by_user_id = tenant.user.id;
    audit(tenant, "CONFIRM_EQUIVALENT", updated.id, {
      ai_original_sku_id: updated.ai_original_sku_id,
      human_selected_sku_id: updated.matched_sku_id,
      nom_disclaimer_acknowledged: true,
    });
  }
  if (body.confirm_stale_copper) {
    updated.copper_price_confirmed_at = new Date().toISOString();
    updated.copper_confirm_note = body.copper_confirm_note ?? "Precio cobre confirmado por ventas";
    stampApprovalSnapshot(updated);
    audit(tenant, "CONFIRM_STALE_COPPER", updated.id, {
      copper_age_hours: updated.copper_age_hours,
      note: updated.copper_confirm_note,
    });
  }
  if (body.margin_override) {
    if (!updated.flags.includes("BELOW_MARGIN_FLOOR")) {
      throw new ApiError(
        422,
        "MARGIN_OVERRIDE_NOT_APPLICABLE",
        "El PIN de supervisor solo autoriza líneas bajo el piso de margen",
      );
    }
    const supervisor = supervisorFromPin(catalog, body.margin_override.supervisor_pin, tenant);
    updated.margin_override_reason = body.margin_override.reason_code;
    updated.margin_override_note = body.margin_override.note ?? null;
    updated.margin_approved_by_user_id = supervisor.id;
    stampApprovalSnapshot(updated);
    audit(tenant, "OVERRIDE_MARGIN", updated.id, {
      reason_code: body.margin_override.reason_code,
      note: body.margin_override.note ?? null,
      supervisor_id: supervisor.id,
      supervisor_name: supervisor.full_name,
      line_margin_pct: updated.line_margin_pct,
      min_margin_pct: updated.min_margin_pct,
    });
  }

  if (body.matched_sku_id && body.matched_sku_id !== current.matched_sku_id) {
    audit(tenant, "SWAP_EQUIVALENT", updated.id, {
      ai_original_sku_id: current.ai_original_sku_id,
      human_selected_sku_id: body.matched_sku_id,
      before: { matched_sku_id: current.matched_sku_id },
      after: { matched_sku_id: body.matched_sku_id },
    });
    updated.equivalent_confirmed_by_user_id = null;
  }

  stampUnmatchedKind(updated, rfqLine);
  applyEffectiveTrafficLight(updated);
  stored.quote_lines[idx] = updated;
  bumpVersion(stored);
  recomputeQuote(stored, catalog);

  const gates = evaluateApprovalGates(
    stored.quote,
    stored.quote_lines,
    catalog.distributor,
    tenant.user,
    stored.rfq.customer_id,
    creditHoldView(stored, customer),
  );
  await persistStore(tenant.distributor_id);
  return {
    quote_version: stored.quote.version,
    quote_totals: totalsView(stored),
    updated_line: updated,
    approval_gates: gates,
    traffic: trafficCounts(stored.quote_lines),
  };
}

/** Marks the live green lines as accepted by this person and returns the ones that were not yet. */
function acceptGreenLines(lines: WorkspaceQuoteLine[], userId: string): string[] {
  const accepted: string[] = [];
  for (const line of lines) {
    applyEffectiveTrafficLight(line);
    if (line.traffic_light === "GREEN" && isLiveLine(line) && !line.green_confirmed_by_user_id) {
      line.green_confirmed_by_user_id = userId;
      accepted.push(line.id);
    }
  }
  return accepted;
}

export async function bulkApproveGreen(tenant: TenantContext, rfqId: string, expectedVersion: number) {
  await hydrateStore(tenant.distributor_id);
  await ensureSeededInbox(tenant);
  const stored = assertTenant(getStore(tenant.distributor_id).rfqs.get(rfqId), tenant.distributor_id);
  requireDraft(stored);
  assertVersion(stored, expectedVersion);
  const approved = acceptGreenLines(stored.quote_lines, tenant.user.id);
  if (approved.length === 0) {
    throw new ApiError(
      422,
      "NO_GREEN_LINES",
      "No hay líneas verdes pendientes de aprobar. Resuelve las excepciones o marca Por Cotizar.",
    );
  }
  bumpVersion(stored);
  audit(tenant, "BULK_APPROVE_GREEN", stored.quote.id, { line_ids: approved, count: approved.length });
  await persistStore(tenant.distributor_id);
  return getWorkspace(tenant, rfqId);
}

export async function repriceQuote(tenant: TenantContext, rfqId: string, expectedVersion: number) {
  await hydrateStore(tenant.distributor_id);
  await ensureSeededInbox(tenant);
  const stored = assertTenant(getStore(tenant.distributor_id).rfqs.get(rfqId), tenant.distributor_id);
  requireDraft(stored);
  assertVersion(stored, expectedVersion);
  const catalog = await loadSandboxCatalog();
  const customer = await pricingCustomer(tenant, catalog, stored);

  stored.quote_lines = stored.quote_lines.map((line) => {
    const rfqLine = stored.rfq_lines.find((l) => l.id === line.rfq_line_id)!;
    return priceRfqLine({
      catalog,
      customer,
      quoteId: stored.quote.id,
      rfqLine,
      requested_qty: line.requested_qty,
      requested_uom: line.requested_uom,
      matched_sku_id: line.matched_sku_id,
      match_type: line.match_type,
      match_confidence: line.match_confidence,
      extra_flags: matcherFlags(line),
      discount_pct: line.discount_pct,
      extra_discount_override_pct: tenant.user.max_discount_override_pct,
      candidates: line.candidate_alternatives,
      ai_original_sku_id: line.ai_original_sku_id,
      preserve: line,
    });
  }).map((line) => applyEffectiveTrafficLight(invalidateStaleApprovals(line)));
  bumpVersion(stored);
  recomputeQuote(stored, catalog);
  audit(tenant, "REPRICE_QUOTE", stored.quote.id, { version: stored.quote.version });
  await persistStore(tenant.distributor_id);
  return getWorkspace(tenant, rfqId);
}

/** Matcher findings about the request itself. Pricing does not derive them, so repricing must carry them over. */
const REQUEST_FLAGS: QuoteLineFlag[] = ["MISSING_SPEC", "POLES_UNCONFIRMED", "AMBIGUOUS_MATCH"];

/**
 * Assigns or changes the buyer of a draft and reprices every line with that
 * buyer's contract terms. Negotiated discounts and the approvals that depended
 * on the old price are dropped: they were agreed for another customer.
 */
export async function assignQuoteCustomer(
  tenant: TenantContext,
  rfqId: string,
  input: { expected_quote_version: number; customer_id: string },
): Promise<RfqWorkspaceResponse> {
  await hydrateStore(tenant.distributor_id);
  await ensureSeededInbox(tenant);
  const catalog = await loadSandboxCatalog();
  const store = getStore(tenant.distributor_id);
  const stored = assertTenant(store.rfqs.get(rfqId), tenant.distributor_id);
  requireDraft(stored);
  assertVersion(stored, input.expected_quote_version);
  const next = resolveStoredCustomer(tenant.distributor_id, input.customer_id);
  if (!next) throw new ApiError(404, "NOT_FOUND", "Comprador no encontrado");
  const previousCustomerId = stored.rfq.customer_id;
  if (resolveStoredCustomer(tenant.distributor_id, previousCustomerId)?.id === next.id) {
    return getWorkspace(tenant, rfqId);
  }

  const customer = toCanonicalCustomer(next);
  // cloneStore is shallow, so the draft itself is copied for the rollback.
  const before = structuredClone(stored);
  const auditBefore = [...store.audit];
  const droppedDiscounts = stored.quote_lines.filter((line) => line.discount_is_manual).map((line) => line.id);
  try {
    stored.quote_lines = stored.quote_lines.map((line) => {
      // Only the match itself carries over. The old prices belong to the previous buyer.
      const candidates = line.candidate_alternatives.map(({ erp_sku_id, score, reason }) => ({
        erp_sku_id,
        score,
        reason,
      }));
      const repriced = priceRfqLine({
        catalog,
        customer,
        quoteId: stored.quote.id,
        rfqLine: stored.rfq_lines.find((entry) => entry.id === line.rfq_line_id)!,
        requested_qty: line.requested_qty,
        requested_uom: line.requested_uom,
        matched_sku_id: line.matched_sku_id,
        match_type: line.match_type,
        match_confidence: line.match_confidence,
        extra_flags: line.flags.filter((flag) => REQUEST_FLAGS.includes(flag)),
        candidates,
        ai_original_sku_id: line.ai_original_sku_id,
        preserve: {
          ...line,
          candidate_alternatives: enrichCandidates(
            catalog,
            customer,
            candidates,
            line.requested_qty,
            line.requested_uom,
          ),
          discount_is_manual: false,
          discount_manual_sku_id: null,
          green_confirmed_by_user_id: null,
        },
      });
      clearLineApprovals(repriced);
      return applyEffectiveTrafficLight(repriced);
    });
    stored.rfq = { ...stored.rfq, customer_id: next.id };
    stored.credit_hold_ack = null;
    bumpVersion(stored);
    recomputeQuote(stored, catalog);
    audit(tenant, "ASSIGN_CUSTOMER", stored.quote.id, {
      previous_customer_id: previousCustomerId,
      customer_id: next.id,
      dropped_manual_discount_line_ids: droppedDiscounts,
      version: stored.quote.version,
    });
    await persistStore(tenant.distributor_id);
  } catch (error) {
    // Nothing was committed, so the new buyer and prices must not stay in memory.
    store.rfqs.set(rfqId, before);
    store.audit = auditBefore;
    throw error;
  }
  return getWorkspace(tenant, rfqId);
}

export async function approveQuote(
  tenant: TenantContext,
  rfqId: string,
  expectedVersion: number,
  idempotency: string,
  acknowledgedCreditStatus?: string,
) {
  await hydrateStore(tenant.distributor_id);
  await ensureSeededInbox(tenant);
  const cached = readIdempotent(tenant.distributor_id, `POST /api/rfqs/${rfqId}/approve`, idempotency);
  if (cached) return cached;

  const stored = assertTenant(getStore(tenant.distributor_id).rfqs.get(rfqId), tenant.distributor_id);
  if (stored.quote.status === "APPROVED") {
    const workspace = await getWorkspace(tenant, rfqId);
    writeIdempotent(tenant.distributor_id, `POST /api/rfqs/${rfqId}/approve`, idempotency, 200, workspace);
    return workspace;
  }
  requireDraft(stored);
  assertVersion(stored, expectedVersion);
  assertCustomerAssigned(stored.rfq.customer_id);
  const catalog = await loadSandboxCatalog();
  revalidateCopperTtl(stored, catalog);
  stored.quote_lines.forEach((line) => applyEffectiveTrafficLight(invalidateStaleApprovals(line)));
  const customer = await resolveCustomer(tenant, catalog, stored.rfq.customer_id);
  const creditHold = creditHoldView(stored, customer);
  const gates = evaluateApprovalGates(
    stored.quote,
    stored.quote_lines,
    catalog.distributor,
    tenant.user,
    stored.rfq.customer_id,
    creditHold && { ...creditHold, acknowledged: creditHold.status === acknowledgedCreditStatus },
  );
  if (!gatesAreClear(gates)) {
    await persistStore(tenant.distributor_id);
    throw new ApiError(422, "APPROVAL_GATE_BLOCKED", "La cotización no puede aprobarse", {
      approval_gates: gates.filter((g) => g.blocked),
    });
  }

  const sendCheck = canSendQuote({
    status: "APPROVED",
    approved_by_user_id: tenant.user.id,
    lines: stored.quote_lines
      .filter((l) => isLiveLine(l))
      .map((l) => ({
        traffic_light:
          l.flags.includes("BELOW_MARGIN_FLOOR") && l.margin_approved_by_user_id ? "YELLOW" : l.traffic_light,
      })),
  });
  if (!sendCheck.ok) {
    throw new ApiError(422, "APPROVAL_GATE_BLOCKED", sendCheck.reason ?? "Gate de envío bloqueado");
  }

  if (creditHold) {
    stored.credit_hold_ack = {
      customer_id: stored.rfq.customer_id,
      credit_status: creditHold.status,
      user_id: tenant.user.id,
      actor_id: tenant.actor_id,
      acknowledged_at: new Date().toISOString(),
    };
    audit(tenant, "ACKNOWLEDGE_CREDIT_HOLD", stored.quote.id, {
      customer_id: stored.rfq.customer_id,
      credit_status: creditHold.status,
    });
  }

  const acceptedGreens = acceptGreenLines(stored.quote_lines, tenant.user.id);
  stored.quote = {
    ...stored.quote,
    status: "APPROVED",
    approved_by_user_id: tenant.user.id,
    approved_at: new Date().toISOString(),
    version: stored.quote.version + 1,
  };
  stored.rfq = { ...stored.rfq, status: "QUOTED" };
  audit(tenant, "APPROVE_QUOTE", stored.quote.id, {
    folio: stored.quote.folio,
    approved_by_user_id: tenant.user.id,
    grand_total: stored.quote.grand_total,
    accepted_green_line_ids: acceptedGreens,
  });
  await persistStore(tenant.distributor_id);
  const workspace = await getWorkspace(tenant, rfqId);
  writeIdempotent(tenant.distributor_id, `POST /api/rfqs/${rfqId}/approve`, idempotency, 200, workspace);
  await persistStore(tenant.distributor_id);
  return workspace;
}

export async function searchCatalog(tenant: TenantContext, q: string) {
  if (tenant.distributor_id !== SANDBOX_DISTRIBUTOR_ID) return [];
  const catalog = await loadSandboxCatalog();
  const hits = findCatalogSkus(catalog.skus, q)
    .slice(0, 20)
    .map((sku) => {
      const stock = catalog.stockBySku.get(sku.erp_sku_id) ?? [];
      const price = catalog.priceBySku.get(sku.erp_sku_id) ?? null;
      return {
        ...skuView(catalog, sku.erp_sku_id)!,
        stock,
        price,
        qty_available_total: stock.reduce((acc, row) => acc + row.qty_available, 0),
        allowed_uoms: allowedUomsForSku(sku),
        list_price: price?.list_price ?? null,
        currency: price?.currency ?? "MXN",
      };
    });
  return hits;
}

export async function listGoldenRfqs() {
  const catalog = await loadSandboxCatalog();
  return catalog.goldens.map((g) => ({
    id: g.id,
    title: g.title,
    channel: g.channel,
    source_kind: g.source_kind,
    line_count: g.lines.length,
  }));
}

export function getAuditTrail(distributorId: string) {
  return listAudit(distributorId);
}

function audit(
  tenant: TenantContext,
  action: string,
  entityId: string,
  payload: Record<string, unknown>,
) {
  appendAudit({
    id: newId(),
    distributor_id: tenant.distributor_id,
    user_id: tenant.user.id,
    actor_id: tenant.actor_id,
    entity_type: "quote_line",
    entity_id: entityId,
    action,
    payload: {
      ...payload,
      actor_id: tenant.actor_id,
      actor_name: tenant.user.full_name,
      viewer_mode: tenant.viewer_mode,
    },
    created_at: new Date().toISOString(),
  });
}

export async function requireApprovedQuote(tenant: TenantContext, rfqId: string): Promise<StoredRfq> {
  await hydrateStore(tenant.distributor_id);
  await ensureSeededInbox(tenant);
  const stored = assertTenant(getStore(tenant.distributor_id).rfqs.get(rfqId), tenant.distributor_id);
  if (stored.quote.status !== "APPROVED" && stored.quote.status !== "SENT" && stored.quote.status !== "WON") {
    throw new ApiError(422, "APPROVAL_GATE_BLOCKED", "Aprueba la cotización antes de exportarla");
  }
  if (!stored.quote.approved_by_user_id) {
    throw new ApiError(422, "APPROVAL_GATE_BLOCKED", "Falta la identidad de quien aprobó la cotización. Solicita una revisión.");
  }
  assertCustomerAssigned(stored.rfq.customer_id);
  return stored;
}

export { copperAge, IVA_RATE };
