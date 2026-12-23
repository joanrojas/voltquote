import { SANDBOX_DISTRIBUTOR_ID, type LostSaleEvent, type QuoteStatus } from "@voltquote/schema";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as analyticsRoute } from "../../../app/api/analytics/route";
import TableroPage from "../../../app/tablero/page";
import { formatDuration } from "../src/components/analytics/owner-dashboard";
import { aggregateOwnerAnalytics, loadOwnerDashboard, type OwnerAnalytics } from "../src/lib/analytics";
import { analyticsWindow, parseAnalyticsQuery, type AnalyticsQuery } from "../src/lib/analytics-schemas";
import { getLostSalesSummary, snapshotPesosToCentavos } from "../src/lib/lost-sales";
import { getStore, persistStore } from "../src/lib/store";
import type { StoredRfq, WorkspaceQuoteLine } from "../src/lib/types";
import { resetAll, sandboxTenant, tenantB } from "./helpers";

vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ set: () => undefined }),
}));

const NOW = new Date("2026-12-22T18:00:00.000Z");

interface LineInput {
  sku?: string;
  brand?: string;
  subtotal: number;
  cost: number;
  qty?: number;
  override?: WorkspaceQuoteLine["status_override"];
}

function rfq(
  id: string,
  options: {
    status?: QuoteStatus;
    received?: string;
    approved?: string | null;
    golden?: string | null;
    currency?: "MXN" | "USD";
    subtotal: number;
    total: number;
    lines: LineInput[];
  },
) {
  const stored = {
    rfq: {
      id,
      distributor_id: "d1",
      customer_id: "c1",
      received_at: options.received ?? "2026-12-20T12:00:00.000Z",
    },
    quote: {
      id: `q-${id}`,
      rfq_id: id,
      folio: `COT-${id}`,
      currency: options.currency ?? "MXN",
      status: options.status ?? "DRAFT",
      approved_at: options.approved ?? null,
      subtotal: options.subtotal,
      grand_total: options.total,
    },
    quote_lines: options.lines.map((line, index) => ({
      id: `${id}-${index}`,
      matched_sku_id: line.sku ?? "SKU-A",
      status_override: line.override ?? "ACTIVE",
      line_subtotal: line.subtotal,
      unit_cost: line.cost,
      quoted_qty: line.qty ?? 1,
      sku: {
        erp_code: line.sku ?? "SKU-A",
        canonical_brand: line.brand ?? "SCHNEIDER",
        raw_description: "INT TERM",
      },
    })),
    golden_rfq_id: options.golden ?? null,
  } as unknown as StoredRfq;
  return { stored, customer_name: "Tableros" };
}

function loss(id: string, rfqId: string, overrides: Partial<LostSaleEvent> = {}): LostSaleEvent {
  return {
    id,
    distributor_id: "d1",
    rfq_id: rfqId,
    quote_id: `q-${rfqId}`,
    line_id: null,
    sku_code: "SKU-A",
    reason: "PRECIO",
    competitor_price_centavos: null,
    note: null,
    lost_amount_centavos: 11600,
    actor_id: "viewer",
    recorded_at: "2026-12-21T12:00:00.000Z",
    scope: "QUOTE",
    brand: "SCHNEIDER",
    family: "breaker",
    buyer_key: "CLI-1",
    buyer_name: "Tableros",
    ...overrides,
  };
}

function aggregate(
  quotes: ReturnType<typeof rfq>[],
  events: LostSaleEvent[] = [],
  query: AnalyticsQuery = {},
): OwnerAnalytics {
  return aggregateOwnerAnalytics({ quotes, events, query, now: NOW });
}

const parse = (search: string) => parseAnalyticsQuery(new URLSearchParams(search));

describe("analytics filters", () => {
  it("treats blank form fields as absent", () => {
    expect(parse("customerId=&from=&to=")).toEqual({});
  });

  it.each([
    ["period=1y", /periodo/],
    ["from=20-12-2026", /dd\/mm\/aaaa/],
    ["from=31/02/2026", /no existe/],
    ["from=2026-02-30", /calendario/],
    ["from=2026-12-20&to=2026-12-01", /posterior/],
    ["period=7d&from=2026-12-01", /no ambos/],
    ["detail=sku", /SKU o la marca/],
    ["detail=status&value=NOPE", /estado/],
    ["detail=lost&value=NOPE", /motivo/],
    [`customerId=${"x".repeat(81)}`, /demasiado largo/],
  ])("rejects %s with a Spanish 400", (search, message) => {
    expect(() => parse(search)).toThrow(message);
    try {
      parse(search);
    } catch (error) {
      expect(error).toMatchObject({ status: 400, code: "VALIDATION_ERROR" });
    }
  });

  it("uses whole Mexico City days, with the end date included", () => {
    const window = analyticsWindow({ from: "2026-12-01", to: "2026-12-01" }, NOW);
    expect(new Date(window.start!).toISOString()).toBe("2026-12-01T06:00:00.000Z");
    expect(new Date(window.end!).toISOString()).toBe("2026-12-02T06:00:00.000Z");
  });
});

describe("owner analytics aggregation", () => {
  it("sums exact centavos where float addition drifts", () => {
    const quotes = ["a", "b", "c"].map((id, index) =>
      rfq(id, {
        subtotal: [0.1, 0.2, 0.3][index]!,
        total: [0.1, 0.2, 0.3][index]!,
        lines: [{ subtotal: [0.1, 0.2, 0.3][index]!, cost: 0.05 }],
      }),
    );
    expect(0.1 + 0.2 + 0.3).not.toBe(0.6);
    const report = aggregate(quotes);
    expect(report.quoted).toMatchObject({ total_centavos: 60, average_total_centavos: 20, quote_count: 3 });
  });

  it("weights margin by amount and reports WON separately", () => {
    const report = aggregate([
      rfq("big", { status: "WON", subtotal: 900, total: 1044, lines: [{ subtotal: 900, cost: 80, qty: 9 }] }),
      rfq("small", { subtotal: 100, total: 116, lines: [{ subtotal: 100, cost: 40 }] }),
    ]);
    // (1000 - 720 - 40) / 1000. A simple average of 20% and 60% would be 40%.
    expect(report.quoted).toMatchObject({ margin_pct: "24.00", total_centavos: 116000, subtotal_centavos: 100000 });
    expect(report.won).toMatchObject({ margin_pct: "20.00", total_centavos: 104400, quote_count: 1 });
  });

  it("leaves quotes with a missing cost out of the margin instead of reading them as 100%", () => {
    const report = aggregate([
      rfq("ok", { subtotal: 100, total: 116, lines: [{ subtotal: 100, cost: 75 }] }),
      rfq("no-cost", { subtotal: 100, total: 116, lines: [{ subtotal: 100, cost: 0 }] }),
    ]);
    expect(report.quoted).toMatchObject({ quote_count: 2, margin_pct: "25.00", margin_sample_count: 1 });
  });

  it("reports no speed without completion timestamps, and never invents one", () => {
    const report = aggregate([
      rfq("draft", { subtotal: 1, total: 1.16, lines: [{ subtotal: 1, cost: 0.5 }] }),
      rfq("backwards", {
        status: "APPROVED",
        approved: "2026-12-20T11:00:00.000Z",
        subtotal: 1,
        total: 1.16,
        lines: [{ subtotal: 1, cost: 0.5 }],
      }),
    ]);
    expect(report.speed).toEqual({
      average_seconds: null,
      median_seconds: null,
      sample_count: 0,
      missing_count: 2,
      demo_sample_count: 0,
    });
    expect(report.won.margin_pct).toBeNull();
    expect(report.won.average_total_centavos).toBeNull();
  });

  it("averages only RFQs with both timestamps and discloses demo samples", () => {
    const base = { status: "APPROVED" as const, subtotal: 1, total: 1.16, lines: [{ subtotal: 1, cost: 0.5 }] };
    const report = aggregate(
      [
        rfq("a", { ...base, approved: "2026-12-20T12:02:00.000Z" }),
        rfq("b", { ...base, approved: "2026-12-20T12:04:00.000Z", golden: "GOLD-1" }),
        rfq("c", { ...base, status: "DRAFT" }),
      ],
      [],
      { detail: "speed" },
    );
    expect(report.speed).toEqual({
      average_seconds: 180,
      median_seconds: 180,
      sample_count: 2,
      missing_count: 1,
      demo_sample_count: 1,
    });
    expect(report.detail?.rows.map((row) => row.rfq_id)).toEqual(["b", "a"]);
  });

  it("ranks SKUs by distinct quotes and ignores discarded and por-cotizar lines", () => {
    const report = aggregate(
      [
        rfq("a", {
          subtotal: 30,
          total: 34.8,
          lines: [
            { sku: "00120", subtotal: 10, cost: 5 },
            { sku: "00120", subtotal: 20, cost: 5 },
            { sku: "DROP", subtotal: 999, cost: 5, override: "DISCARDED" },
            { sku: "WAIT", subtotal: 999, cost: 5, override: "POR_COTIZAR" },
          ],
        }),
        rfq("b", { subtotal: 5, total: 5.8, lines: [{ sku: "00120", subtotal: 5, cost: 2 }] }),
        rfq("c", { subtotal: 500, total: 580, lines: [{ sku: "BIG", brand: "ABB", subtotal: 500, cost: 2 }] }),
      ],
      [],
      { detail: "sku", value: "00120" },
    );
    expect(report.top_skus.map((row) => [row.key, row.quote_count, row.value_centavos])).toEqual([
      ["00120", 2, 3500],
      ["BIG", 1, 50000],
    ]);
    expect(report.top_brands.map((row) => row.key)).toEqual(["SCHNEIDER", "ABB"]);
    expect(report.detail).toMatchObject({ row_count: 2, total_centavos: 3500 });
  });

  it("caps rankings at ten", () => {
    const lines = Array.from({ length: 12 }, (_, i) => ({ sku: `S${i}`, brand: `B${i}`, subtotal: 1, cost: 0.5 }));
    const report = aggregate([rfq("a", { subtotal: 12, total: 13.92, lines })]);
    expect(report.top_skus).toHaveLength(10);
    expect(report.top_brands).toHaveLength(10);
  });

  it("never adds another currency or unpriced RFQs to MXN amounts", () => {
    const report = aggregate([
      rfq("usd", { currency: "USD", subtotal: 100, total: 116, lines: [{ subtotal: 100, cost: 50 }] }),
      rfq("empty", { subtotal: 0, total: 0, lines: [] }),
    ]);
    expect(report).toMatchObject({ rfq_count: 2, other_currency_count: 1, unpriced_count: 1 });
    expect(report.quoted.total_centavos).toBe(0);
  });

  it("counts a quote loss once, even when its line loss falls inside a different period", () => {
    const lost = rfq("x", { status: "LOST", subtotal: 100, total: 116, lines: [{ subtotal: 100, cost: 50 }] });
    const events = [
      loss("line", "x", {
        scope: "LINE",
        line_id: "x-0",
        lost_amount_centavos: 10000,
        recorded_at: "2026-12-21T12:00:00.000Z",
      }),
      loss("quote", "x", { recorded_at: "2026-12-01T12:00:00.000Z" }),
    ];
    expect(aggregate([lost], events).lost).toMatchObject({ total_centavos: 11600, event_count: 1 });
    expect(aggregate([lost], events, { period: "7d" }).lost).toMatchObject({ total_centavos: 0, event_count: 0 });
  });

  it("filters the loss detail by reason and does not link a reloaded demo RFQ", () => {
    const draftAgain = rfq("x", { subtotal: 100, total: 116, lines: [{ subtotal: 100, cost: 50 }] });
    const report = aggregate(
      [draftAgain],
      [loss("1", "x"), loss("2", "y", { reason: "SIN_STOCK", lost_amount_centavos: 5 })],
      { detail: "lost", value: "PRECIO" },
    );
    expect(report.detail).toMatchObject({ row_count: 1, total_centavos: 11600 });
    expect(report.detail?.rows[0]).toMatchObject({ rfq_id: "x", folio: null, status: null });
  });

  it("filters quotes by reception date", () => {
    const input = { subtotal: 100, total: 116, lines: [{ subtotal: 100, cost: 50 }] };
    const quotes = [
      rfq("new", { ...input, received: "2026-12-20T12:00:00.000Z" }),
      rfq("old", { ...input, received: "2026-10-01T12:00:00.000Z" }),
      rfq("undated", { ...input, received: "" }),
    ];
    expect(aggregate(quotes, [], { period: "30d" }).rfq_count).toBe(1);
    expect(aggregate(quotes, [], { period: "90d" }).rfq_count).toBe(2);
    expect(aggregate(quotes, [], { period: "all" }).rfq_count).toBe(3);
  });

  it("formats durations", () => {
    expect([null, 45, 180, 5400, 100_000].map(formatDuration)).toEqual(["—", "45 s", "3 min", "1 h 30 min", "1 d 3 h"]);
  });
});

describe("owner analytics over the seeded workspace", () => {
  beforeEach(() => resetAll());

  it("matches the stored quotes and has no speed or won data for seeded drafts", async () => {
    const tenant = await sandboxTenant();
    const { report } = await loadOwnerDashboard(tenant, { detail: "quoted" });
    const stored = [...getStore(tenant.distributor_id).rfqs.values()];
    expect(report.rfq_count).toBe(59);
    expect(report.quoted.total_centavos).toBe(
      stored.reduce((acc, entry) => acc + snapshotPesosToCentavos(entry.quote.grand_total), 0),
    );
    expect(report.quoted.quote_count + report.unpriced_count).toBe(59);
    expect(report.detail?.total_centavos).toBe(report.quoted.total_centavos);
    expect(report.speed).toMatchObject({ average_seconds: null, sample_count: 0, missing_count: 59 });
    expect(report.won).toMatchObject({ quote_count: 0, total_centavos: 0, margin_pct: null });
    expect(report.top_skus).toHaveLength(10);
  });

  it("agrees with the margin stored on a single quote", async () => {
    const tenant = await sandboxTenant();
    await loadOwnerDashboard(tenant, {});
    const stored = [...getStore(tenant.distributor_id).rfqs.values()].find((entry) => entry.quote.subtotal > 0)!;
    const report = aggregate([{ stored, customer_name: "x" }]);
    expect(report.quoted.margin_pct).toBe(stored.quote.overall_margin_pct.toFixed(2));
  });

  it("does not write to an already seeded workspace", async () => {
    const tenant = await sandboxTenant();
    await loadOwnerDashboard(tenant, {});
    const revision = getStore(tenant.distributor_id).revision;
    await loadOwnerDashboard(tenant, { period: "30d", detail: "quoted" });
    expect(getStore(tenant.distributor_id).revision).toBe(revision);
  });

  it("filters quotes and losses by buyer and agrees with /perdidas", async () => {
    const tenant = await sandboxTenant();
    await loadOwnerDashboard(tenant, {});
    const store = getStore(tenant.distributor_id);
    const [first, second] = ["CLI-0482", "CLI-0101"];
    store.lostSaleEvents.push(
      loss("a", "gone-1", { distributor_id: SANDBOX_DISTRIBUTOR_ID, buyer_key: first }),
      loss("b", "gone-2", {
        distributor_id: SANDBOX_DISTRIBUTOR_ID,
        buyer_key: second,
        reason: "SIN_STOCK",
        lost_amount_centavos: 700,
      }),
    );
    await persistStore(tenant.distributor_id);

    const all = await loadOwnerDashboard(tenant, {});
    const summary = await getLostSalesSummary(tenant);
    expect(all.report.lost.total_centavos).toBe(summary.total_lost_centavos);
    expect(all.report.lost.by_reason).toEqual(summary.by_reason);

    const buyer = await loadOwnerDashboard(tenant, { customerId: `cust-${first}` });
    const expected = [...getStore(tenant.distributor_id).rfqs.values()].filter(
      (entry) => entry.rfq.customer_id === `cust-${first}`,
    );
    expect(expected.length).toBeGreaterThan(0);
    expect(buyer.report.rfq_count).toBe(expected.length);
    expect(buyer.report.lost.total_centavos).toBe(11600);
  });

  it("keeps tenant B isolated and drops rows owned by another distributor", async () => {
    const tenant = await sandboxTenant();
    await loadOwnerDashboard(tenant, {});
    const other = tenantB();
    const leaked = [...getStore(tenant.distributor_id).rfqs.values()][0]!;
    getStore(other.distributor_id).rfqs.set(leaked.rfq.id, leaked);
    getStore(other.distributor_id).lostSaleEvents.push(loss("a", "x", { distributor_id: SANDBOX_DISTRIBUTOR_ID }));
    await persistStore(other.distributor_id);
    const { report, customers } = await loadOwnerDashboard(other, {});
    expect(report.rfq_count).toBe(0);
    expect(report.quoted.total_centavos).toBe(0);
    expect(report.lost.total_centavos).toBe(0);
    expect(customers).toEqual([]);
    await expect(loadOwnerDashboard(other, { customerId: "cust-CLI-0482" })).rejects.toMatchObject({ status: 404 });
  });
});

describe("GET /api/analytics and /tablero", () => {
  beforeEach(() => resetAll());
  afterEach(() => vi.unstubAllEnvs());

  const get = (search = "") => analyticsRoute(new Request(`http://voltquote.test/api/analytics${search}`));
  const page = async (params: Record<string, string | string[]> = {}) =>
    renderToStaticMarkup(await TableroPage({ searchParams: Promise.resolve(params) }));

  it("returns the report without actor identity", async () => {
    const response = await get("?period=30d");
    expect(response.status).toBe(200);
    const body = await response.text();
    expect(JSON.parse(body)).toMatchObject({ rfq_count: 59, filters: { period: "30d" }, detail: null });
    expect(body).not.toMatch(/actor_id|user_id|email|rfc/i);
  });

  it("returns Spanish 400 and 404 envelopes", async () => {
    const invalid = await get("?period=forever");
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toMatchObject({ error: { code: "VALIDATION_ERROR", message: /periodo/ } });
    const missing = await get("?customerId=cust-NOPE");
    expect(missing.status).toBe(404);
  });

  it("fails closed when hosted without an identity", async () => {
    vi.stubEnv("CURSOR_APP_ID", "voltquote-hosted-test");
    expect((await get()).status).toBe(401);
    // Authentication comes before validation, so a signed-out caller learns nothing about filters.
    expect((await get("?period=forever")).status).toBe(401);
  });

  it("renders the signed-out state instead of an HTTP 401", async () => {
    vi.stubEnv("CURSOR_APP_ID", "voltquote-hosted-test");
    const markup = await page();
    expect(markup).toContain("tablero-signed-out");
    expect(markup).toContain("Inicia sesión");
    expect(markup).toContain('href="/entrar"');
    expect(markup).not.toMatch(/UNAUTHENTICATED|401|Monto cotizado/);
  });

  it("renders KPIs, an honest empty speed sample and drill-down links", async () => {
    const markup = await page();
    expect(markup).toContain("Tablero del dueño");
    expect(markup).toContain("Sin datos");
    expect(markup).toMatch(/Margen promedio: \d+\.\d{2}%/);
    expect(markup).toContain("0 de 59 solicitudes con ambas fechas");
    expect(markup).toContain("/tablero?detail=quoted#detalle");
    expect(markup).not.toContain('id="detalle"');
  });

  it("links the drill-down rows to their RFQs and keeps the filters", async () => {
    const markup = await page({ period: "30d", detail: ["quoted", "speed"] });
    expect(markup).toContain('id="detalle"');
    expect(markup).toMatch(/href="\/rfqs\/[0-9a-f-]{36}"/);
    expect(markup).toContain("/tablero?period=30d&amp;detail=status&amp;value=DRAFT#detalle");
  });

  it("shows an actionable message for invalid filters", async () => {
    const markup = await page({ from: "2026-12-20", to: "2026-12-01" });
    expect(markup).toContain("La fecha inicial no puede ser posterior a la fecha final");
    expect(markup).toContain("Ver el tablero sin filtros");
  });
});
