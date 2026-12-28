import type { AuditEvent, RfqLine } from "@voltquote/schema";
import { evaluateDiscountCeiling } from "@voltquote/pricing";
import { resolveCustomerRecord } from "./customer-service";
import { ApiError } from "./errors";
import { applyEffectiveTrafficLight } from "./exception-review";
import { newId } from "./ids";
import { directoryDisplayName } from "./user-directory";
import { MAX_SPREADSHEET_ROWS } from "./inbound/limits";
import { readRfqSources } from "./inbound/rfq-sources";
import {
  isRevisable,
  quoteLabel,
  REP_ADDED_FROM_CATALOG,
  REP_ADDED_FROM_TEXT,
} from "./quote-revision-view";
import {
  allowedUomsForSku,
  assertTenant,
  assertVersion,
  catalogFreshness,
  enrichCandidates,
  ensureSeededInbox,
  getWorkspace,
  matchAndPriceLines,
  matcherFlags,
  priceRfqLine,
  pricingCustomer,
  readIdempotent,
  recomputeQuote,
  requireDraft,
  totalsView,
} from "./quote-service";
import { loadSandboxCatalog, type SandboxCatalog } from "./sandbox-data";
import { cloneStore, commitStoreWith, getStore, hydrateStore, idempotencyKey, type MemoryStore } from "./store";
import type { TenantContext } from "./tenant";
import type {
  QuoteRevisionReason,
  QuoteRevisionSnapshot,
  QuoteRevisionView,
  ReviseQuoteResult,
  RfqWorkspaceResponse,
  StoredRfq,
  WorkspaceQuoteLine,
} from "./types";
import { MAX_STORED_AUDIT_EVENTS, payloadTooLarge } from "./upload-limits";

export type AddLinesInput = { expected_quote_version: number } & (
  | { source: "CATALOG"; erp_sku_id: string; quantity: number; uom?: string }
  | { source: "TEXT"; text: string }
);

function quoteAudit(
  tenant: TenantContext,
  stored: StoredRfq,
  action: string,
  payload: Record<string, unknown>,
): AuditEvent {
  return Object.freeze({
    id: newId(),
    distributor_id: tenant.distributor_id,
    user_id: tenant.user.id,
    actor_id: tenant.actor_id,
    entity_type: "quote",
    entity_id: stored.quote.id,
    action,
    payload: {
      ...payload,
      folio: stored.quote.folio,
      revision: stored.revision ?? 1,
      version: stored.quote.version,
      actor_id: tenant.actor_id,
      viewer_mode: tenant.viewer_mode,
    },
    created_at: new Date().toISOString(),
  });
}

/** Writes the edited copy, its audit event and its idempotency record as one unit. Memory changes only after it. */
export async function commitQuoteChange(args: {
  tenant: TenantContext;
  /** The store the edit was read from: its revision is the optimistic lock. */
  store: MemoryStore;
  stored: StoredRfq;
  audit: AuditEvent;
  idempotent?: { route: string; key: string; body: unknown };
}): Promise<void> {
  const { distributor_id } = args.tenant;
  const next = cloneStore(args.store);
  next.rfqs.set(args.stored.rfq.id, args.stored);
  // cloneStore shares the audit array with the live store.
  next.audit = [...next.audit, args.audit].slice(-MAX_STORED_AUDIT_EVENTS);
  if (args.idempotent) {
    const { route, key, body } = args.idempotent;
    next.idempotency.set(idempotencyKey(distributor_id, route, key), {
      key,
      distributor_id,
      route,
      status: 200,
      body,
      created_at: Date.now(),
    });
  }
  await commitStoreWith(distributor_id, next, { postgres: async () => undefined, file: () => () => undefined });
}

function loadQuote(tenant: TenantContext, rfqId: string): { store: MemoryStore; stored: StoredRfq } {
  const store = getStore(tenant.distributor_id);
  return { store, stored: structuredClone(assertTenant(store.rfqs.get(rfqId), tenant.distributor_id)) };
}

function bumped(stored: StoredRfq): StoredRfq {
  return { ...stored, quote: { ...stored.quote, version: stored.quote.version + 1 } };
}

function assertLineCap(stored: StoredRfq, adding: number): void {
  if (stored.quote_lines.length + adding > MAX_SPREADSHEET_ROWS) {
    throw payloadTooLarge(`La cotización excede el máximo de ${MAX_SPREADSHEET_ROWS} partidas. Divídela en varias.`);
  }
}

export async function addQuoteLines(
  tenant: TenantContext,
  rfqId: string,
  input: AddLinesInput,
  idempotency: string,
): Promise<RfqWorkspaceResponse> {
  await hydrateStore(tenant.distributor_id);
  await ensureSeededInbox(tenant);
  const route = `POST /api/rfqs/${rfqId}/lines`;
  if (readIdempotent(tenant.distributor_id, route, idempotency)) return getWorkspace(tenant, rfqId);

  const { store, stored } = loadQuote(tenant, rfqId);
  requireDraft(stored);
  assertVersion(stored, input.expected_quote_version);
  const catalog = await loadSandboxCatalog();
  const customer = await pricingCustomer(tenant, catalog, stored);
  const lastNumber = stored.rfq_lines.reduce((max, line) => Math.max(max, line.line_number), 0);

  let added: { rfq_lines: RfqLine[]; quote_lines: WorkspaceQuoteLine[] };
  if (input.source === "TEXT") {
    const { lines } = await readRfqSources({ pasted_text: input.text }, { allowDocument: false });
    assertLineCap(stored, lines.length);
    added = matchAndPriceLines({
      catalog,
      customer,
      rfqId,
      quoteId: stored.quote.id,
      extracted: lines.map((line) => ({
        ...line,
        line_number: lastNumber + line.line_number,
        source_ref: { ...line.source_ref, file: REP_ADDED_FROM_TEXT },
      })),
    });
  } else {
    assertLineCap(stored, 1);
    const sku = catalog.skuById.get(input.erp_sku_id);
    if (!sku) throw new ApiError(404, "NOT_FOUND", "Ese SKU ya no está en el catálogo. Búscalo de nuevo.");
    if (!catalog.priceBySku.has(sku.erp_sku_id)) {
      throw new ApiError(422, "SKU_WITHOUT_PRICE", `${sku.erp_code} no tiene precio en el catálogo y no se puede cotizar.`);
    }
    const uom = input.uom?.toUpperCase() ?? sku.selling_uom;
    if (!allowedUomsForSku(sku).includes(uom)) {
      throw new ApiError(422, "VALIDATION_ERROR", `La unidad ${uom} no es válida para ${sku.erp_code}.`);
    }
    const rfqLine: RfqLine = {
      id: newId(),
      rfq_id: rfqId,
      line_number: lastNumber + 1,
      raw_text: sku.raw_description,
      source_ref: { file: REP_ADDED_FROM_CATALOG },
      parsed_qty: input.quantity,
      parsed_uom: uom,
      parsed_specs: {},
      extraction_confidence: 1,
    };
    const line = priceRfqLine({
      catalog,
      customer,
      quoteId: stored.quote.id,
      rfqLine,
      requested_qty: input.quantity,
      requested_uom: uom,
      matched_sku_id: sku.erp_sku_id,
      match_type: "EXACT",
      match_confidence: 1,
    });
    added = { rfq_lines: [rfqLine], quote_lines: [line] };
  }

  const next = bumped({
    ...stored,
    rfq_lines: [...stored.rfq_lines, ...added.rfq_lines],
    quote_lines: [...stored.quote_lines, ...added.quote_lines],
  });
  recomputeQuote(next, catalog);
  await commitQuoteChange({
    tenant,
    store,
    stored: next,
    audit: quoteAudit(tenant, next, "ADD_QUOTE_LINES", {
      source: input.source,
      line_ids: added.quote_lines.map((line) => line.id),
      matched_sku_ids: added.quote_lines.map((line) => line.matched_sku_id),
    }),
    idempotent: { route, key: idempotency, body: { rfq_id: rfqId } },
  });
  return getWorkspace(tenant, rfqId);
}

export async function renameQuoteProject(
  tenant: TenantContext,
  rfqId: string,
  input: { expected_quote_version: number; project_name: string },
  idempotency: string,
): Promise<RfqWorkspaceResponse> {
  await hydrateStore(tenant.distributor_id);
  await ensureSeededInbox(tenant);
  const route = `PATCH /api/rfqs/${rfqId}/project`;
  if (readIdempotent(tenant.distributor_id, route, idempotency)) return getWorkspace(tenant, rfqId);

  const { store, stored } = loadQuote(tenant, rfqId);
  requireDraft(stored);
  assertVersion(stored, input.expected_quote_version);
  const next = bumped({ ...stored, project_name: input.project_name });
  await commitQuoteChange({
    tenant,
    store,
    stored: next,
    audit: quoteAudit(tenant, next, "RENAME_PROJECT", {
      previous_project_name: stored.project_name,
      project_name: input.project_name,
    }),
    idempotent: { route, key: idempotency, body: { rfq_id: rfqId } },
  });
  return getWorkspace(tenant, rfqId);
}

/**
 * Freezes the approved version and returns the draft that replaces it. Every way
 * back from approved to draft uses this, so one folio and revision never has two contents.
 * The draft keeps the lines as they were; the caller decides what to reprice.
 */
export async function openDraftRevision(
  tenant: TenantContext,
  approved: StoredRfq,
  catalog: SandboxCatalog,
  reason: QuoteRevisionReason,
): Promise<{ stored: StoredRfq; audit: AuditEvent }> {
  const customer = await resolveCustomerRecord(tenant, catalog, approved.rfq.customer_id);
  const revision = approved.revision ?? 1;
  const snapshot: QuoteRevisionSnapshot = structuredClone({
    revision,
    reason,
    quote: approved.quote,
    // Alternatives are only useful while editing, and they are most of the stored size.
    quote_lines: approved.quote_lines.map((line) => ({ ...line, candidate_alternatives: [] })),
    totals: totalsView(approved),
    customer_id: approved.rfq.customer_id,
    customer_name: customer?.legal_name ?? null,
    project_name: approved.project_name ?? approved.title,
    approved_by_name:
      directoryDisplayName(tenant.distributor_id, approved.quote.approved_by_user_id) ??
      catalog.users.find((user) => user.id === approved.quote.approved_by_user_id)?.full_name ??
      null,
    sent_at: approved.sent_at ?? null,
    credit_hold_ack: approved.credit_hold_ack ?? null,
    superseded_at: new Date().toISOString(),
    superseded_by_actor_id: tenant.actor_id,
  });
  const quoteId = newId();
  const draft: StoredRfq = structuredClone({
    ...approved,
    rfq: { ...approved.rfq, status: "IN_REVIEW" as const },
    quote: {
      ...approved.quote,
      id: quoteId,
      status: "DRAFT" as const,
      approved_by_user_id: null,
      approved_at: null,
      pdf_url: null,
      erp_export_url: null,
      version: approved.quote.version + 1,
    },
    quote_lines: approved.quote_lines.map((line) => ({ ...line, quote_id: quoteId })),
    credit_hold_ack: null,
    revision: revision + 1,
    revisions: [...(approved.revisions ?? []), snapshot],
  });
  delete draft.sent_at;
  return {
    stored: draft,
    audit: quoteAudit(tenant, draft, "REOPEN_QUOTE", {
      reason,
      previous_status: approved.quote.status,
      status: "DRAFT",
      previous_quote_id: approved.quote.id,
      previous_revision: revision,
      previous_grand_total: approved.quote.grand_total,
    }),
  };
}

function assertRevisable(stored: StoredRfq): void {
  if (isRevisable(stored.quote)) return;
  const reason =
    stored.quote.status === "DRAFT"
      ? "La cotización ya está en borrador: edítala directamente."
      : stored.quote.status === "LOST"
        ? "La cotización ya se registró como perdida y no se puede revisar. Crea una nueva."
        : "El pedido ya se confirmó o se exportó al ERP y no se puede revisar. Crea una cotización nueva.";
  throw new ApiError(422, "QUOTE_NOT_REVISABLE", reason);
}

/** Keeps the item and its match. Every confirmation is dropped because only what survives is listed. */
function repriceForRevision(
  tenant: TenantContext,
  catalog: SandboxCatalog,
  customer: Awaited<ReturnType<typeof pricingCustomer>>,
  draft: StoredRfq,
  line: WorkspaceQuoteLine,
): { line: WorkspaceQuoteLine; droppedDiscount: boolean } {
  const skuId = line.matched_sku_id;
  const available = skuId !== null && catalog.skuById.has(skuId) && catalog.priceBySku.has(skuId);
  const negotiated = Boolean(line.discount_is_manual);
  const keepDiscount =
    available &&
    negotiated &&
    evaluateDiscountCeiling({
      customer,
      requested_pct: line.discount_pct,
      extra_override_pct: tenant.user.max_discount_override_pct,
    }).ok;
  // The old alternatives carry old prices, so only the match itself is reused.
  const candidates = enrichCandidates(
    catalog,
    customer,
    line.candidate_alternatives.map(({ erp_sku_id, score, reason }) => ({ erp_sku_id, score, reason })),
    line.requested_qty,
    line.requested_uom,
  );
  // No id is passed, so the line gets a new one: a loss recorded on the old version belongs to the old line.
  const repriced = priceRfqLine({
    catalog,
    customer,
    quoteId: draft.quote.id,
    rfqLine: draft.rfq_lines.find((entry) => entry.id === line.rfq_line_id)!,
    requested_qty: line.requested_qty,
    requested_uom: line.requested_uom,
    matched_sku_id: available ? skuId : null,
    match_type: available ? line.match_type : "UNMATCHED",
    match_confidence: line.match_confidence,
    extra_flags: matcherFlags(line),
    discount_pct: keepDiscount ? line.discount_pct : undefined,
    extra_discount_override_pct: tenant.user.max_discount_override_pct,
    candidates,
    ai_original_sku_id: line.ai_original_sku_id,
    preserve: {
      status_override: line.status_override,
      candidate_alternatives: candidates,
      ai_original_sku_id: line.ai_original_sku_id,
      // The reading of a photo is a fact about the original, not an approval.
      reading_note: line.reading_note ?? null,
      reading_confirmed_by_user_id: line.reading_confirmed_by_user_id ?? null,
      // The buyer was told this text. It blocks approval until the rep confirms it for the new version.
      delivery_time: available && line.delivery_time ? { ...line.delivery_time, confirmation: null } : null,
      discount_is_manual: keepDiscount,
      discount_manual_sku_id: keepDiscount ? (line.discount_manual_sku_id ?? null) : null,
      not_carried: available ? false : Boolean(line.not_carried),
    },
  });
  return { line: applyEffectiveTrafficLight(repriced), droppedDiscount: negotiated && !keepDiscount };
}

export async function reviseQuote(
  tenant: TenantContext,
  rfqId: string,
  input: { expected_quote_version: number },
  idempotency: string,
): Promise<ReviseQuoteResult> {
  await hydrateStore(tenant.distributor_id);
  await ensureSeededInbox(tenant);
  const route = `POST /api/rfqs/${rfqId}/revisions`;
  const cached = readIdempotent(tenant.distributor_id, route, idempotency) as Pick<
    ReviseQuoteResult,
    "dropped_discount_line_numbers"
  > | null;
  if (cached) {
    const { dropped_discount_line_numbers } = cached;
    return { ...(await getWorkspace(tenant, rfqId)), dropped_discount_line_numbers };
  }

  const { store, stored } = loadQuote(tenant, rfqId);
  assertVersion(stored, input.expected_quote_version);
  assertRevisable(stored);
  const catalog = await loadSandboxCatalog();
  const customer = await pricingCustomer(tenant, catalog, stored);
  const { stored: draft, audit } = await openDraftRevision(tenant, stored, catalog, "REP_REVISION");

  const repriced = draft.quote_lines.map((line) => repriceForRevision(tenant, catalog, customer, draft, line));
  draft.quote_lines = repriced.map((entry) => entry.line);
  recomputeQuote(draft, catalog);
  const dropped_discount_line_numbers = repriced
    .filter((entry) => entry.droppedDiscount)
    .map((entry) => entry.line.line_number);
  await commitQuoteChange({
    tenant,
    store,
    stored: draft,
    audit: Object.freeze({
      ...audit,
      payload: { ...audit.payload, grand_total: draft.quote.grand_total, dropped_discount_line_numbers },
    }),
    idempotent: { route, key: idempotency, body: { rfq_id: rfqId, dropped_discount_line_numbers } },
  });
  return { ...(await getWorkspace(tenant, rfqId)), dropped_discount_line_numbers };
}

export async function getQuoteRevision(
  tenant: TenantContext,
  rfqId: string,
  revision: number,
): Promise<QuoteRevisionView> {
  await ensureSeededInbox(tenant);
  const stored = assertTenant(getStore(tenant.distributor_id).rfqs.get(rfqId), tenant.distributor_id);
  const snapshot = stored.revisions?.find((entry) => entry.revision === revision);
  if (!snapshot) throw new ApiError(404, "NOT_FOUND", "Esa versión de la cotización no existe");
  const { credit_hold_ack: _ack, superseded_by_actor_id: _actor, ...view } = structuredClone(snapshot);
  const catalog = await loadSandboxCatalog();
  return {
    ...view,
    quote_lines: view.quote_lines.map((line) =>
      line.matched_sku_id && line.status_override !== "DISCARDED"
        ? { ...line, ...catalogFreshness(catalog, line.matched_sku_id) }
        : line,
    ),
    label: quoteLabel(snapshot.quote.folio, snapshot.revision),
    current_label: quoteLabel(stored.quote.folio, stored.revision),
  };
}

/** Stops a tab that still shows an older version from sending or closing the current one. */
export function assertCurrentRevision(stored: StoredRfq, expected: number | undefined): void {
  const current = stored.revision ?? 1;
  if (expected === undefined || expected === current) return;
  throw new ApiError(
    409,
    "QUOTE_SUPERSEDED",
    `Esta versión fue reemplazada por ${quoteLabel(stored.quote.folio, current)}. Recarga la página para continuar.`,
    { current_revision: current },
  );
}
