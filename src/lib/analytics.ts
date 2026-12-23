import {
  QUOTE_STATUSES,
  type LostSaleEvent,
  type LostSaleReason,
  type QuoteStatus,
} from "@voltquote/schema";
import { D, marginPct, type Decimal } from "@voltquote/pricing";
import { analyticsWindow, type AnalyticsDetail, type AnalyticsQuery } from "./analytics-schemas";
import { resolveStoredCustomer, UNASSIGNED_CUSTOMER_LABEL } from "./customer-service";
import { ApiError } from "./errors";
import { isLiveLine, isNotCarriedLine } from "./exception-review";
import {
  aggregateLostSales,
  countedLostSaleEvents,
  currentLostSaleEvents,
  snapshotPesosToCentavos,
} from "./lost-sales";
import { quoteLabel } from "./quote-revision-view";
import { requestedProduct } from "./requested-product";
import { ensureSeededInbox } from "./quote-service";
import { getStore } from "./store";
import type { TenantContext } from "./tenant";
import type { StoredRfq, WorkspaceQuoteLine } from "./types";

const TOP_LIMIT = 10;
export const DETAIL_ROW_LIMIT = 100;

export interface AnalyticsQuoteInput {
  stored: StoredRfq;
  customer_name: string;
}

export interface MoneyGroup {
  quote_count: number;
  /** Sum of quote grand totals, IVA included. */
  total_centavos: number;
  /** Sum of quote subtotals, before IVA. */
  subtotal_centavos: number;
  average_total_centavos: number | null;
  /** Weighted by amount before IVA. Null when no quote has complete costs. */
  margin_pct: string | null;
  margin_sample_count: number;
}

export interface TopRow {
  key: string;
  label: string;
  quote_count: number;
  /** Sum of line amounts, before IVA. */
  value_centavos: number;
}

/** Counts only. No buyer, and no text beyond the product that was asked for. */
export interface NotCarriedRow {
  product: string;
  rfq_count: number;
}

export interface AnalyticsDetailRow {
  rfq_id: string;
  /** Null when the RFQ was replaced and only the loss record remains. */
  folio: string | null;
  customer_name: string;
  status: QuoteStatus | null;
  date: string;
  amount_centavos: number;
  duration_seconds: number | null;
}

export interface OwnerAnalytics {
  filters: AnalyticsQuery;
  rfq_count: number;
  /** RFQs without any priced line. They add nothing to the amounts. */
  unpriced_count: number;
  /** Quotes in another currency. They are never added to MXN amounts. */
  other_currency_count: number;
  speed: {
    average_seconds: number | null;
    median_seconds: number | null;
    sample_count: number;
    missing_count: number;
    /** Sample RFQs whose reception time is the time the demo data was loaded. */
    demo_sample_count: number;
  };
  quoted: MoneyGroup;
  won: MoneyGroup;
  by_status: Array<MoneyGroup & { status: QuoteStatus }>;
  lost: {
    total_centavos: number;
    event_count: number;
    by_reason: Array<{
      reason: LostSaleReason;
      label: string;
      lost_amount_centavos: number;
      event_count: number;
    }>;
  };
  top_skus: TopRow[];
  top_brands: TopRow[];
  /** What buyers asked for and a rep marked as not sold. Most requested first. */
  not_carried: NotCarriedRow[];
  detail: {
    kind: AnalyticsDetail;
    value: string | null;
    row_count: number;
    total_centavos: number;
    rows: AnalyticsDetailRow[];
  } | null;
}

/** Same rule as the quote totals: lines outside the quote and unmatched lines carry no money. */
function pricedLines(stored: StoredRfq): WorkspaceQuoteLine[] {
  return stored.quote_lines.filter(
    (line) =>
      isLiveLine(line) &&
      Boolean(line.matched_sku_id) &&
      line.line_subtotal > 0,
  );
}

function safeCentavos(value: Decimal): number {
  const amount = value.toNumber();
  if (!Number.isSafeInteger(amount)) {
    throw new ApiError(500, "ANALYTICS_OVERFLOW", "Los montos del tablero exceden el máximo seguro; reduce el periodo");
  }
  return amount;
}

function sumCentavos(values: number[]): number {
  return safeCentavos(values.reduce((acc, value) => acc.plus(value), D(0)));
}

function moneyGroup(quotes: StoredRfq[]): MoneyGroup {
  const total = sumCentavos(quotes.map((stored) => snapshotPesosToCentavos(stored.quote.grand_total)));
  const subtotal = sumCentavos(quotes.map((stored) => snapshotPesosToCentavos(stored.quote.subtotal)));
  let revenue = D(0);
  let cost = D(0);
  let samples = 0;
  for (const stored of quotes) {
    const lines = pricedLines(stored);
    // A missing cost would read as a 100% margin, so the whole quote leaves the sample.
    if (lines.length === 0 || lines.some((line) => !(line.unit_cost > 0))) continue;
    samples += 1;
    for (const line of lines) {
      revenue = revenue.plus(line.line_subtotal);
      cost = cost.plus(D(line.unit_cost).mul(line.quoted_qty));
    }
  }
  return {
    quote_count: quotes.length,
    total_centavos: total,
    subtotal_centavos: subtotal,
    average_total_centavos:
      quotes.length === 0 ? null : safeCentavos(D(total).div(quotes.length).toDecimalPlaces(0)),
    margin_pct: samples === 0 ? null : marginPct(revenue, cost).toFixed(2),
    margin_sample_count: samples,
  };
}

/**
 * Seconds from RFQ reception to the first approval, or null when either timestamp is absent
 * or invalid. A later revision answers a new request, so it does not change response time.
 */
function quoteSeconds(stored: StoredRfq): number | null {
  const approvedAt = stored.revisions?.[0]?.quote.approved_at ?? stored.quote.approved_at;
  if (!approvedAt) return null;
  const elapsed = Date.parse(approvedAt) - Date.parse(stored.rfq.received_at);
  if (!Number.isFinite(elapsed) || elapsed < 0) return null;
  return D(elapsed).div(1000).toDecimalPlaces(0).toNumber();
}

function speedStats(quotes: StoredRfq[]): OwnerAnalytics["speed"] {
  const timed = quotes.flatMap((stored) => {
    const seconds = quoteSeconds(stored);
    return seconds === null ? [] : [{ seconds, demo: stored.golden_rfq_id !== null }];
  });
  const sorted = timed.map((entry) => entry.seconds).sort((a, b) => a - b);
  const count = sorted.length;
  const middle = Math.floor(count / 2);
  const median =
    count === 0
      ? null
      : count % 2 === 1
        ? sorted[middle]!
        : D(sorted[middle - 1]!).plus(sorted[middle]!).div(2).toDecimalPlaces(0).toNumber();
  return {
    average_seconds:
      count === 0
        ? null
        : sorted.reduce((acc, value) => acc.plus(value), D(0)).div(count).toDecimalPlaces(0).toNumber(),
    median_seconds: median,
    sample_count: count,
    missing_count: quotes.length - count,
    demo_sample_count: timed.filter((entry) => entry.demo).length,
  };
}

function skuKey(line: WorkspaceQuoteLine): string {
  return line.sku?.erp_code || line.sku?.erp_sku_id || line.matched_sku_id!;
}

function brandKey(line: WorkspaceQuoteLine): string {
  return line.sku?.canonical_brand?.trim() || line.sku?.brand_raw?.trim() || "SIN MARCA";
}

function linesCentavos(lines: WorkspaceQuoteLine[]): number {
  return sumCentavos(lines.map((line) => snapshotPesosToCentavos(line.line_subtotal)));
}

function topRows(
  quotes: StoredRfq[],
  keyOf: (line: WorkspaceQuoteLine) => string,
  labelOf: (line: WorkspaceQuoteLine) => string,
): TopRow[] {
  const groups = new Map<string, { label: string; quotes: Set<string>; lines: WorkspaceQuoteLine[] }>();
  for (const stored of quotes) {
    for (const line of pricedLines(stored)) {
      const key = keyOf(line);
      const group = groups.get(key) ?? { label: labelOf(line), quotes: new Set<string>(), lines: [] };
      group.quotes.add(stored.quote.id);
      group.lines.push(line);
      groups.set(key, group);
    }
  }
  return [...groups.entries()]
    .map(([key, group]) => ({
      key,
      label: group.label,
      quote_count: group.quotes.size,
      value_centavos: linesCentavos(group.lines),
    }))
    .sort(
      (a, b) =>
        b.quote_count - a.quote_count || b.value_centavos - a.value_centavos || a.key.localeCompare(b.key),
    )
    .slice(0, TOP_LIMIT);
}

function notCarriedRows(quotes: StoredRfq[]): NotCarriedRow[] {
  const groups = new Map<string, Set<string>>();
  for (const stored of quotes) {
    for (const line of stored.quote_lines.filter(isNotCarriedLine)) {
      const product = requestedProduct(line.raw_text);
      groups.set(product, (groups.get(product) ?? new Set<string>()).add(stored.rfq.id));
    }
  }
  return [...groups.entries()]
    .map(([product, rfqs]) => ({ product, rfq_count: rfqs.size }))
    .sort((a, b) => b.rfq_count - a.rfq_count || a.product.localeCompare(b.product, "es-MX"))
    .slice(0, TOP_LIMIT);
}

function lostDetailRows(
  events: LostSaleEvent[],
  byId: Map<string, AnalyticsQuoteInput>,
): AnalyticsDetailRow[] {
  const byRfq = new Map<string, LostSaleEvent[]>();
  for (const event of events) {
    byRfq.set(event.rfq_id, [...(byRfq.get(event.rfq_id) ?? []), event]);
  }
  return [...byRfq.entries()].map(([rfqId, group]) => {
    const stored = byId.get(rfqId)?.stored;
    const quote = stored?.quote;
    // Reloading a demo RFQ reuses its ids for a new draft. That draft is not the quote that was lost.
    const replaced = group.some((event) => event.scope === "QUOTE") && quote?.status !== "LOST";
    const current = replaced ? undefined : quote;
    return {
      rfq_id: rfqId,
      folio: current ? quoteLabel(current.folio, stored?.revision) : null,
      customer_name: group[0]!.buyer_name,
      status: current?.status ?? null,
      date: group.map((event) => event.recorded_at).sort().at(-1)!,
      amount_centavos: sumCentavos(group.map((event) => event.lost_amount_centavos)),
      duration_seconds: null,
    };
  });
}

function buildDetail(args: {
  query: AnalyticsQuery;
  mxn: AnalyticsQuoteInput[];
  priced: AnalyticsQuoteInput[];
  events: LostSaleEvent[];
  byId: Map<string, AnalyticsQuoteInput>;
}): OwnerAnalytics["detail"] {
  const { detail, value } = args.query;
  if (!detail) return null;
  const toRow = ({ stored, customer_name }: AnalyticsQuoteInput, amount: number): AnalyticsDetailRow => ({
    rfq_id: stored.rfq.id,
    folio: quoteLabel(stored.quote.folio, stored.revision),
    customer_name,
    status: stored.quote.status,
    date: stored.rfq.received_at,
    amount_centavos: amount,
    duration_seconds: quoteSeconds(stored),
  });
  const grandTotal = (entry: AnalyticsQuoteInput) => snapshotPesosToCentavos(entry.stored.quote.grand_total);

  let rows: AnalyticsDetailRow[];
  if (detail === "lost") {
    rows = lostDetailRows(
      args.events.filter((event) => !value || event.reason === value),
      args.byId,
    );
  } else if (detail === "speed") {
    rows = args.mxn
      .filter((entry) => quoteSeconds(entry.stored) !== null)
      .map((entry) => toRow(entry, grandTotal(entry)));
  } else if (detail === "sku" || detail === "brand") {
    const keyOf = detail === "sku" ? skuKey : brandKey;
    rows = args.priced.flatMap((entry) => {
      const lines = pricedLines(entry.stored).filter((line) => keyOf(line) === value);
      return lines.length === 0 ? [] : [toRow(entry, linesCentavos(lines))];
    });
  } else {
    rows = args.priced
      .filter((entry) => detail === "quoted" || entry.stored.quote.status === value)
      .map((entry) => toRow(entry, grandTotal(entry)));
  }
  rows.sort(
    (a, b) =>
      (detail === "speed" ? b.duration_seconds! - a.duration_seconds! : 0) ||
      b.amount_centavos - a.amount_centavos ||
      a.rfq_id.localeCompare(b.rfq_id),
  );
  return {
    kind: detail,
    value: value ?? null,
    row_count: rows.length,
    total_centavos: sumCentavos(rows.map((row) => row.amount_centavos)),
    rows: rows.slice(0, DETAIL_ROW_LIMIT),
  };
}

/**
 * Pure aggregation over stored pricing snapshots. Quotes are filtered by RFQ
 * reception date and losses by the date they were recorded.
 */
export function aggregateOwnerAnalytics(args: {
  quotes: AnalyticsQuoteInput[];
  events: LostSaleEvent[];
  query: AnalyticsQuery;
  now: Date;
}): OwnerAnalytics {
  const { start, end } = analyticsWindow(args.query, args.now);
  const inWindow = (iso: string) => {
    if (start === null && end === null) return true;
    const at = Date.parse(iso);
    return Number.isFinite(at) && (start === null || at >= start) && (end === null || at < end);
  };

  const inRange = args.quotes.filter(({ stored }) => inWindow(stored.rfq.received_at));
  const mxn = inRange.filter(({ stored }) => stored.quote.currency === "MXN");
  const priced = mxn.filter(({ stored }) => pricedLines(stored).length > 0);
  const pricedStored = priced.map((entry) => entry.stored);
  const withStatus = (status: QuoteStatus) => pricedStored.filter((stored) => stored.quote.status === status);

  // Drop line losses covered by a quote loss before the date filter, so /perdidas and this page agree.
  const events = countedLostSaleEvents(args.events).filter((event) => inWindow(event.recorded_at));
  const lost = aggregateLostSales(events, []);

  return {
    filters: args.query,
    rfq_count: inRange.length,
    unpriced_count: mxn.length - priced.length,
    other_currency_count: inRange.length - mxn.length,
    speed: speedStats(mxn.map((entry) => entry.stored)),
    quoted: moneyGroup(pricedStored),
    won: moneyGroup(withStatus("WON")),
    by_status: QUOTE_STATUSES.map((status) => ({ status, ...moneyGroup(withStatus(status)) })),
    lost: {
      total_centavos: lost.total_lost_centavos,
      event_count: events.length,
      by_reason: lost.by_reason,
    },
    top_skus: topRows(pricedStored, skuKey, (line) => line.sku?.raw_description ?? ""),
    top_brands: topRows(pricedStored, brandKey, brandKey),
    not_carried: notCarriedRows(inRange.map((entry) => entry.stored)),
    detail: buildDetail({
      query: args.query,
      mxn,
      priced,
      events,
      byId: new Map(args.quotes.map((entry) => [entry.stored.rfq.id, entry])),
    }),
  };
}

export interface OwnerDashboard {
  report: OwnerAnalytics;
  customers: Array<{ id: string; name: string }>;
}

/** Tenant-scoped loader. Reads the RLS-protected workspace and adds no write path. */
export async function loadOwnerDashboard(
  tenant: TenantContext,
  query: AnalyticsQuery,
  now = new Date(),
): Promise<OwnerDashboard> {
  // Hydrates quotes and lost-sale events. Seeds the demo tenant on first use, like the inbox.
  await ensureSeededInbox(tenant);
  const store = getStore(tenant.distributor_id);
  const customer = query.customerId ? resolveStoredCustomer(tenant.distributor_id, query.customerId) : null;
  if (query.customerId && !customer) {
    throw new ApiError(404, "NOT_FOUND", "Comprador no encontrado. Elige otro comprador o quita el filtro.");
  }

  const quotes: AnalyticsQuoteInput[] = [];
  for (const stored of store.rfqs.values()) {
    if (stored.rfq.distributor_id !== tenant.distributor_id) continue;
    const buyer = resolveStoredCustomer(tenant.distributor_id, stored.rfq.customer_id);
    if (customer && buyer?.id !== customer.id) continue;
    quotes.push({ stored, customer_name: buyer?.commercial_name ?? stored.rfq.customer_id ?? UNASSIGNED_CUSTOMER_LABEL });
  }
  const events = currentLostSaleEvents(store.lostSaleEvents, store.rfqs.values()).filter(
    (event) =>
      event.distributor_id === tenant.distributor_id &&
      (!customer || event.buyer_key === customer.erp_customer_id),
  );

  return {
    report: aggregateOwnerAnalytics({ quotes, events, query, now }),
    customers: [...store.customers.values()]
      .filter((entry) => entry.distributor_id === tenant.distributor_id)
      .map((entry) => ({ id: entry.id, name: entry.commercial_name }))
      .sort((a, b) => a.name.localeCompare(b.name, "es-MX")),
  };
}
