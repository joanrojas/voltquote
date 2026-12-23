import {
  LOST_SALE_REASONS,
  RecordLostSaleRequestSchema,
  type LostSaleEvent,
  type LostSaleReason,
} from "@voltquote/schema";
import { D, money2 } from "@voltquote/pricing";
import { ApiError } from "./errors";
import { newId } from "./ids";
import { assertCustomerAssigned, ensureSeededCustomers, resolveStoredCustomer } from "./customer-service";
import { assertCurrentRevision, commitQuoteChange, openDraftRevision } from "./quote-revisions";
import { quoteLabel } from "./quote-revision-view";
import { ensureSeededInbox, revalidateCopperTtl } from "./quote-service";
import { loadSandboxCatalog } from "./sandbox-data";
import {
  appendAudit,
  cloneStore,
  commitLostSaleStore,
  getStore,
  hydrateStore,
  idempotencyKey,
  persistStore,
  readLostSaleEvents,
} from "./store";
import type { TenantContext } from "./tenant";
import type { StoredRfq, WorkspaceQuoteLine } from "./types";

export const LOST_SALE_REASON_LABELS: Record<LostSaleReason, string> = {
  PRECIO: "Precio",
  SIN_STOCK: "Sin existencia",
  TIEMPO_RESPUESTA: "Tiempo de respuesta",
  MARCA_ESPECIFICACION: "Marca / especificación",
  CREDITO_CONDICIONES: "Crédito / condiciones",
  PROYECTO_CANCELADO: "Proyecto cancelado",
  OTRO: "Otro",
};

export interface LostSalesSummary {
  total_lost_centavos: number;
  by_reason: Array<{
    reason: LostSaleReason;
    label: string;
    lost_amount_centavos: number;
    event_count: number;
  }>;
  top_sin_stock_skus: Array<{
    sku_code: string;
    lost_amount_centavos: number;
    event_count: number;
  }>;
  top_precio_families: Array<{
    brand: string;
    family: string;
    lost_amount_centavos: number;
    event_count: number;
  }>;
  buyers: Array<{
    buyer_key: string;
    buyer_name: string;
    won_count: number;
    lost_count: number;
    win_rate_pct: string;
    top_loss_reason: LostSaleReason | null;
    top_loss_reason_label: string | null;
  }>;
}

export interface RecordLostSaleResult {
  event: LostSaleEvent;
  quote_status: StoredRfq["quote"]["status"];
  rfq_status: StoredRfq["rfq"]["status"];
  message: string;
}

/** Convert a packages/pricing peso snapshot into exact integer centavos. */
export function snapshotPesosToCentavos(amount: number | string): number {
  const centavos = money2(amount).mul(100);
  if (!centavos.isInteger() || centavos.isNegative()) {
    throw new ApiError(500, "PRICING_SNAPSHOT_INVALID", "Los importes de la cotización no cuadran al centavo. Avisa al administrador.");
  }
  const value = centavos.toNumber();
  if (!Number.isSafeInteger(value)) {
    throw new ApiError(400, "VALIDATION_ERROR", "El monto en centavos excede el máximo seguro");
  }
  return value;
}

export function parseCompetitorPriceCentavos(input: {
  competitor_price_centavos?: number;
  competitor_price_mxn?: string;
}): number | null {
  if (input.competitor_price_centavos != null) {
    if (
      !Number.isInteger(input.competitor_price_centavos) ||
      input.competitor_price_centavos < 0 ||
      !Number.isSafeInteger(input.competitor_price_centavos)
    ) {
      throw new ApiError(400, "VALIDATION_ERROR", "El precio de la competencia no es válido");
    }
    return input.competitor_price_centavos;
  }
  if (input.competitor_price_mxn) {
    return snapshotPesosToCentavos(input.competitor_price_mxn);
  }
  return null;
}

export function countedLostSaleEvents(events: LostSaleEvent[]): LostSaleEvent[] {
  const quoteLost = new Set(events.filter((event) => event.scope === "QUOTE").map((event) => event.rfq_id));
  return events.filter((event) => event.scope === "QUOTE" || !quoteLost.has(event.rfq_id));
}

/**
 * Drops line losses that a later revision made obsolete: the same item is quoted
 * again, or its loss was recorded again. An item left out of the revision stays lost.
 */
export function currentLostSaleEvents(events: LostSaleEvent[], quotes: Iterable<StoredRfq>): LostSaleEvent[] {
  const revised = new Map<string, StoredRfq>();
  for (const stored of quotes) if (stored.revisions?.length) revised.set(stored.rfq.id, stored);
  if (revised.size === 0) return events;

  const locate = (event: LostSaleEvent) => {
    const stored = revised.get(event.rfq_id);
    if (!stored || event.scope !== "LINE") return null;
    const old = stored.revisions!.find((entry) => entry.quote.id === event.quote_id);
    const lines = old ? old.quote_lines : event.quote_id === stored.quote.id ? stored.quote_lines : [];
    const item = lines.find((line) => line.id === event.line_id)?.rfq_line_id;
    return item ? { stored, item, revision: old?.revision ?? stored.revision ?? 1, superseded: Boolean(old) } : null;
  };
  const latest = new Map<string, number>();
  for (const event of events) {
    const at = locate(event);
    if (at) latest.set(at.item, Math.max(latest.get(at.item) ?? 0, at.revision));
  }
  return events.filter((event) => {
    const at = locate(event);
    if (!at?.superseded) return true;
    const quotedAgain = at.stored.quote_lines.some(
      (line) => line.rfq_line_id === at.item && line.status_override !== "DISCARDED",
    );
    return !quotedAgain && latest.get(at.item) === at.revision;
  });
}

export function aggregateLostSales(
  events: LostSaleEvent[],
  quotes: Array<{
    status: string;
    buyer_key: string;
    buyer_name: string;
    rfq_id: string;
  }>,
): LostSalesSummary {
  const counted = countedLostSaleEvents(events);
  const byReason = new Map<LostSaleReason, { lost_amount_centavos: number; event_count: number }>();
  for (const reason of LOST_SALE_REASONS) {
    byReason.set(reason, { lost_amount_centavos: 0, event_count: 0 });
  }

  let total = D(0);
  const skuStock = new Map<string, { lost_amount_centavos: number; event_count: number }>();
  const precioFamily = new Map<string, { brand: string; family: string; lost_amount_centavos: number; event_count: number }>();
  const buyerLossReasons = new Map<string, Map<LostSaleReason, number>>();

  for (const event of counted) {
    const bucket = byReason.get(event.reason)!;
    bucket.lost_amount_centavos = D(bucket.lost_amount_centavos).plus(event.lost_amount_centavos).toNumber();
    bucket.event_count += 1;
    total = total.plus(event.lost_amount_centavos);

    if (event.reason === "SIN_STOCK" && event.sku_code) {
      const current = skuStock.get(event.sku_code) ?? { lost_amount_centavos: 0, event_count: 0 };
      current.lost_amount_centavos = D(current.lost_amount_centavos).plus(event.lost_amount_centavos).toNumber();
      current.event_count += 1;
      skuStock.set(event.sku_code, current);
    }

    if (event.reason === "PRECIO") {
      const brand = event.brand?.trim() || "SIN_MARCA";
      const family = event.family?.trim() || "SIN_FAMILIA";
      const key = `${brand}::${family}`;
      const current = precioFamily.get(key) ?? {
        brand,
        family,
        lost_amount_centavos: 0,
        event_count: 0,
      };
      current.lost_amount_centavos = D(current.lost_amount_centavos).plus(event.lost_amount_centavos).toNumber();
      current.event_count += 1;
      precioFamily.set(key, current);
    }

    const reasons = buyerLossReasons.get(event.buyer_key) ?? new Map<LostSaleReason, number>();
    reasons.set(event.reason, (reasons.get(event.reason) ?? 0) + 1);
    buyerLossReasons.set(event.buyer_key, reasons);
  }

  const buyers = new Map<
    string,
    { buyer_key: string; buyer_name: string; won_count: number; lost_count: number }
  >();
  for (const quote of quotes) {
    if (quote.status !== "WON" && quote.status !== "LOST") continue;
    const current = buyers.get(quote.buyer_key) ?? {
      buyer_key: quote.buyer_key,
      buyer_name: quote.buyer_name,
      won_count: 0,
      lost_count: 0,
    };
    if (quote.status === "WON") current.won_count += 1;
    if (quote.status === "LOST") current.lost_count += 1;
    buyers.set(quote.buyer_key, current);
  }

  return {
    total_lost_centavos: total.toNumber(),
    by_reason: LOST_SALE_REASONS.map((reason) => ({
      reason,
      label: LOST_SALE_REASON_LABELS[reason],
      lost_amount_centavos: byReason.get(reason)!.lost_amount_centavos,
      event_count: byReason.get(reason)!.event_count,
    })),
    top_sin_stock_skus: [...skuStock.entries()]
      .map(([sku_code, row]) => ({ sku_code, ...row }))
      .sort((a, b) => b.lost_amount_centavos - a.lost_amount_centavos || a.sku_code.localeCompare(b.sku_code))
      .slice(0, 5),
    top_precio_families: [...precioFamily.values()]
      .sort(
        (a, b) =>
          b.lost_amount_centavos - a.lost_amount_centavos ||
          a.brand.localeCompare(b.brand) ||
          a.family.localeCompare(b.family),
      )
      .slice(0, 5),
    buyers: [...buyers.values()]
      .map((buyer) => {
        const closed = buyer.won_count + buyer.lost_count;
        const winRate = closed === 0 ? D(0) : D(buyer.won_count).mul(100).div(closed).toDecimalPlaces(2);
        const reasons = buyerLossReasons.get(buyer.buyer_key);
        const top = reasons
          ? [...reasons.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]
          : undefined;
        return {
          ...buyer,
          win_rate_pct: winRate.toFixed(2),
          top_loss_reason: top?.[0] ?? null,
          top_loss_reason_label: top ? LOST_SALE_REASON_LABELS[top[0]] : null,
        };
      })
      .sort((a, b) => a.buyer_name.localeCompare(b.buyer_name, "es-MX")),
  };
}

export async function markQuoteSent(
  tenant: TenantContext,
  rfqId: string,
  idempotency: string,
  expectedRevision?: number,
) {
  await hydrateStore(tenant.distributor_id);
  await ensureSeededInbox(tenant);
  const route = `POST /api/rfqs/${rfqId}/send`;
  const cached = readIdempotent(tenant.distributor_id, route, idempotency);
  if (cached) return cached;

  const stored = requireTenantQuote(tenant, rfqId);
  assertCurrentRevision(stored, expectedRevision);
  if (stored.quote.status === "SENT") {
    const payload = sentPayload(stored);
    writeIdempotent(tenant.distributor_id, route, idempotency, 200, payload);
    return payload;
  }
  if (stored.quote.status !== "APPROVED") {
    throw new ApiError(
      422,
      "QUOTE_NOT_APPROVED",
      "Solo una cotización aprobada puede marcarse como enviada.",
    );
  }

  assertCustomerAssigned(stored.rfq.customer_id);

  const catalog = await loadSandboxCatalog();
  const store = getStore(tenant.distributor_id);
  const approvedLines = structuredClone(stored.quote_lines);
  revalidateCopperTtl(stored, catalog);
  const staleCopper = stored.quote_lines.filter(
    (line) =>
      line.status_override !== "DISCARDED" &&
      line.status_override !== "POR_COTIZAR" &&
      line.is_copper_indexed &&
      line.flags.includes("STALE_COPPER") &&
      !line.copper_price_confirmed_at,
  );
  if (staleCopper.length > 0) {
    const revalidated = stored.quote_lines;
    stored.quote_lines = approvedLines;
    const { stored: draft, audit } = await openDraftRevision(tenant, stored, catalog, "EXPIRED_COPPER_TTL");
    draft.quote_lines = revalidated.map((line) => ({ ...line, quote_id: draft.quote.id }));
    const line_ids = staleCopper.map((line) => line.id);
    await commitQuoteChange({
      tenant,
      store,
      stored: draft,
      audit: { ...audit, payload: { ...audit.payload, line_ids } },
    });
    const newLabel = quoteLabel(draft.quote.folio, draft.revision);
    throw new ApiError(
      422,
      "EXPIRED_COPPER_TTL",
      `${staleCopper.length} precio(s) de cobre superan el TTL. La cotización volvió a Borrador como ${newLabel}: reconfirma el cobre y aprueba de nuevo.`,
      { line_ids, quote_status: "DRAFT" },
    );
  }

  const sentAt = new Date().toISOString();
  stored.quote = { ...stored.quote, status: "SENT", version: stored.quote.version + 1 };
  stored.sent_at = sentAt;
  appendAudit({
    id: newId(),
    distributor_id: tenant.distributor_id,
    user_id: tenant.user.id,
    actor_id: tenant.actor_id,
    entity_type: "quote",
    entity_id: stored.quote.id,
    action: "MARK_SENT",
    payload: {
      folio: stored.quote.folio,
      previous_status: "APPROVED",
      status: "SENT",
      actor_id: tenant.actor_id,
      viewer_mode: tenant.viewer_mode,
    },
    created_at: sentAt,
  });
  const payload = sentPayload(stored);
  writeIdempotent(tenant.distributor_id, route, idempotency, 200, payload);
  await persistStore(tenant.distributor_id);
  return payload;
}

export async function recordLostSale(
  tenant: TenantContext,
  rfqId: string,
  rawBody: unknown,
  idempotency: string,
): Promise<RecordLostSaleResult> {
  await hydrateStore(tenant.distributor_id);
  await ensureSeededInbox(tenant);
  await ensureSeededCustomers(tenant);
  const route = `POST /api/rfqs/${rfqId}/lost`;
  const cached = readIdempotent(tenant.distributor_id, route, idempotency);
  if (cached) return cached as RecordLostSaleResult;

  const parsed = RecordLostSaleRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    throw new ApiError(400, "VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Solicitud de pérdida inválida", {
      issues: parsed.error.issues.map((issue) => issue.message),
    });
  }

  const live = requireTenantQuote(tenant, rfqId);
  const body = parsed.data;
  const competitor = parseCompetitorPriceCentavos(body);
  const note = body.note?.trim() ? body.note.trim() : null;
  const buyer = await buyerFromStored(live);
  const next = cloneStore(getStore(tenant.distributor_id));
  const stored = next.rfqs.get(rfqId);
  if (!stored) {
    throw new ApiError(404, "NOT_FOUND", "Solicitud no encontrada");
  }

  if (body.scope === "QUOTE") {
    if (stored.quote.status === "LOST") {
      const existing = next.lostSaleEvents.find((event) => event.rfq_id === rfqId && event.scope === "QUOTE");
      if (existing) {
        const payload = lostPayload(existing, stored, `Cotización ${stored.quote.folio} ya estaba marcada como perdida.`);
        writeIdempotent(tenant.distributor_id, route, idempotency, 200, payload);
        return payload;
      }
    }
    if (stored.quote.status !== "SENT") {
      throw new ApiError(
        422,
        "QUOTE_NOT_SENT",
        "Marca la cotización como enviada antes de registrarla como perdida.",
      );
    }

    const event = buildEvent({
      tenant,
      stored,
      scope: "QUOTE",
      line: null,
      reason: body.reason,
      competitor,
      note,
      buyer,
      lostAmountCentavos: snapshotPesosToCentavos(stored.quote.grand_total),
    });
    stored.quote = {
      ...stored.quote,
      status: "LOST",
      loss_reason: body.reason,
      version: stored.quote.version + 1,
    };
    stored.rfq = { ...stored.rfq, status: "LOST" };
    next.lostSaleEvents.push(Object.freeze({ ...event }));
    next.audit.push(
      Object.freeze({
        id: newId(),
        distributor_id: tenant.distributor_id,
        user_id: tenant.user.id,
        actor_id: tenant.actor_id,
        entity_type: "quote",
        entity_id: stored.quote.id,
        action: "MARK_LOST",
        payload: {
          folio: stored.quote.folio,
          previous_status: "SENT",
          status: "LOST",
          reason: body.reason,
          lost_amount_centavos: event.lost_amount_centavos,
          actor_id: tenant.actor_id,
          viewer_mode: tenant.viewer_mode,
        },
        created_at: event.recorded_at,
      }),
    );
    const payload = lostPayload(event, stored, `Cotización ${stored.quote.folio} marcada como perdida.`);
    next.idempotency.set(idempotencyKey(tenant.distributor_id, route, idempotency), {
      key: idempotency,
      distributor_id: tenant.distributor_id,
      route,
      status: 200,
      body: payload,
      created_at: Date.now(),
    });
    try {
      await commitLostSaleStore(tenant.distributor_id, next, event);
    } catch (error) {
      await hydrateStore(tenant.distributor_id);
      throw error;
    }
    return payload;
  }

  if (stored.quote.status !== "SENT" && stored.quote.status !== "WON") {
    throw new ApiError(
      422,
      "QUOTE_NOT_OPEN_FOR_LINE_LOSS",
      "Las partidas perdidas se registran solo en cotizaciones enviadas o ganadas.",
    );
  }
  const line = stored.quote_lines.find((entry) => entry.id === body.line_id);
  if (!line) {
    throw new ApiError(404, "NOT_FOUND", "Línea de cotización no encontrada");
  }
  if (line.status_override === "DISCARDED" || line.status_override === "POR_COTIZAR" || line.not_carried) {
    throw new ApiError(422, "LINE_NOT_PRICED", "Solo una línea cotizada activa puede marcarse como perdida");
  }
  const already = next.lostSaleEvents.find((event) => event.rfq_id === rfqId && event.line_id === line.id);
  if (already) {
    throw new ApiError(422, "LINE_ALREADY_LOST", "Esta línea ya tiene una pérdida registrada");
  }

  const event = buildEvent({
    tenant,
    stored,
    scope: "LINE",
    line,
    reason: body.reason,
    competitor,
    note,
    buyer,
    lostAmountCentavos: snapshotPesosToCentavos(line.line_total),
  });
  next.lostSaleEvents.push(Object.freeze({ ...event }));
  next.audit.push(
    Object.freeze({
      id: newId(),
      distributor_id: tenant.distributor_id,
      user_id: tenant.user.id,
      actor_id: tenant.actor_id,
      entity_type: "quote_line",
      entity_id: line.id,
      action: "RECORD_LINE_LOSS",
      payload: {
        folio: stored.quote.folio,
        quote_status: stored.quote.status,
        reason: body.reason,
        sku_code: event.sku_code,
        lost_amount_centavos: event.lost_amount_centavos,
        actor_id: tenant.actor_id,
        viewer_mode: tenant.viewer_mode,
      },
      created_at: event.recorded_at,
    }),
  );
  const payload = lostPayload(
    event,
    stored,
    `Línea ${line.line_number} registrada como perdida. La cotización permanece ${stored.quote.status}.`,
  );
  next.idempotency.set(idempotencyKey(tenant.distributor_id, route, idempotency), {
    key: idempotency,
    distributor_id: tenant.distributor_id,
    route,
    status: 200,
    body: payload,
    created_at: Date.now(),
  });
  try {
    await commitLostSaleStore(tenant.distributor_id, next, event);
  } catch (error) {
    await hydrateStore(tenant.distributor_id);
    throw error;
  }
  return payload;
}

export async function getLostSalesSummary(tenant: TenantContext): Promise<LostSalesSummary> {
  await hydrateStore(tenant.distributor_id);
  await ensureSeededInbox(tenant);
  await ensureSeededCustomers(tenant);
  const store = getStore(tenant.distributor_id);
  const events = (await readLostSaleEvents(tenant.distributor_id)).filter(
    (event) => event.distributor_id === tenant.distributor_id,
  );
  const quotes = [];
  for (const stored of store.rfqs.values()) {
    if (stored.rfq.distributor_id !== tenant.distributor_id) continue;
    const buyer = await buyerFromStored(stored);
    quotes.push({
      status: stored.quote.status,
      buyer_key: buyer.buyer_key,
      buyer_name: buyer.buyer_name,
      rfq_id: stored.rfq.id,
    });
  }
  return aggregateLostSales(currentLostSaleEvents(events, store.rfqs.values()), quotes);
}

function buildEvent(args: {
  tenant: TenantContext;
  stored: StoredRfq;
  scope: "QUOTE" | "LINE";
  line: WorkspaceQuoteLine | null;
  reason: LostSaleReason;
  competitor: number | null;
  note: string | null;
  buyer: { buyer_key: string; buyer_name: string };
  lostAmountCentavos: number;
}): LostSaleEvent {
  const snapshotLine = args.line ?? dominantPricedLine(args.stored);
  const skuCode =
    args.scope === "LINE"
      ? String(args.line?.sku?.erp_code ?? args.line?.sku?.erp_sku_id ?? args.line?.matched_sku_id ?? "")
      : String(snapshotLine?.sku?.erp_code ?? snapshotLine?.sku?.erp_sku_id ?? "");
  return {
    id: newId(),
    distributor_id: args.tenant.distributor_id,
    rfq_id: args.stored.rfq.id,
    quote_id: args.stored.quote.id,
    line_id: args.line?.id ?? null,
    sku_code: skuCode,
    reason: args.reason,
    competitor_price_centavos: args.competitor,
    note: args.note,
    lost_amount_centavos: args.lostAmountCentavos,
    actor_id: args.tenant.actor_id,
    recorded_at: new Date().toISOString(),
    scope: args.scope,
    brand: snapshotLine?.sku?.canonical_brand ?? snapshotLine?.sku?.brand_raw ?? null,
    family: snapshotLine?.sku?.category ?? null,
    buyer_key: args.buyer.buyer_key,
    buyer_name: args.buyer.buyer_name,
  };
}

function dominantPricedLine(stored: StoredRfq): WorkspaceQuoteLine | null {
  const priced = stored.quote_lines.filter(
    (line) => line.status_override !== "DISCARDED" && line.status_override !== "POR_COTIZAR" && line.line_total > 0,
  );
  return priced.sort((a, b) => b.line_total - a.line_total)[0] ?? null;
}

async function buyerFromStored(stored: StoredRfq): Promise<{ buyer_key: string; buyer_name: string }> {
  const key = stored.rfq.customer_id?.trim() || "MOSTRADOR";
  if (!stored.rfq.customer_id) {
    return { buyer_key: "MOSTRADOR", buyer_name: "Mostrador" };
  }
  const storedCustomer = resolveStoredCustomer(stored.rfq.distributor_id, stored.rfq.customer_id);
  if (storedCustomer) {
    return {
      buyer_key: storedCustomer.erp_customer_id,
      buyer_name: storedCustomer.commercial_name,
    };
  }
  const catalog = await loadSandboxCatalog();
  const customer =
    catalog.customers.find((entry) => `cust-${entry.erp_customer_id}` === stored.rfq.customer_id) ??
    catalog.customerByErpId.get(stored.rfq.customer_id) ??
    null;
  return {
    buyer_key: customer?.erp_customer_id ?? key,
    buyer_name: customer?.legal_name ?? key,
  };
}

function requireTenantQuote(tenant: TenantContext, rfqId: string): StoredRfq {
  const stored = getStore(tenant.distributor_id).rfqs.get(rfqId);
  if (!stored || stored.rfq.distributor_id !== tenant.distributor_id) {
    throw new ApiError(404, "NOT_FOUND", "Solicitud no encontrada");
  }
  return stored;
}

function sentPayload(stored: StoredRfq) {
  return {
    rfq_id: stored.rfq.id,
    quote_id: stored.quote.id,
    folio: stored.quote.folio,
    status: stored.quote.status,
    rfq_status: stored.rfq.status,
    version: stored.quote.version,
    message: `Cotización ${quoteLabel(stored.quote.folio, stored.revision)} marcada como enviada.`,
  };
}

function lostPayload(event: LostSaleEvent, stored: StoredRfq, message: string): RecordLostSaleResult {
  return {
    event,
    quote_status: stored.quote.status,
    rfq_status: stored.rfq.status,
    message,
  };
}

function readIdempotent(distributorId: string, route: string, key: string): unknown | null {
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
}
