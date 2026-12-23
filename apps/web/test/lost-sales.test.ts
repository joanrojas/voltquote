import { pendingReviewFlags } from "../src/lib/exception-review";
import { beforeEach, describe, expect, it } from "vitest";
import { POST as lostRoute } from "../../../app/api/rfqs/[id]/lost/route";
import { POST as sendRoute } from "../../../app/api/rfqs/[id]/send/route";
import { GET as summaryRoute } from "../../../app/api/lost-sales/summary/route";
import { createCustomer } from "../src/lib/customer-service";
import { approveQuote, createRfq, getWorkspace, patchQuoteLine } from "../src/lib/quote-service";
import { markQuoteWon } from "../src/lib/erp-order-export";
import {
  aggregateLostSales,
  getLostSalesSummary,
  markQuoteSent,
  recordLostSale,
  snapshotPesosToCentavos,
} from "../src/lib/lost-sales";
import { getStore } from "../src/lib/store";
import { TENANT_B_ID } from "../src/lib/types";
import type { LostSaleEvent } from "@voltquote/schema";
import { resetAll, sandboxTenant, tenantB } from "./helpers";

const TEST_SUPERVISOR_PIN = `pin-${crypto.randomUUID()}`;

async function clearLineGates(
  tenant: Awaited<ReturnType<typeof sandboxTenant>>,
  rfqId: string,
  line: {
    id: string;
    flags: string[];
    match_type: string;
    traffic_light: string;
    matched_sku_id: string | null;
  },
  version: number,
) {
  const patch: {
    expected_quote_version: number;
    confirm_uom?: boolean;
    confirm_equivalent_nom_disclaimer?: boolean;
    confirm_stale_copper?: boolean;
    status_override?: "POR_COTIZAR";
    margin_override?: { reason_code: "STRATEGIC_ACCOUNT"; supervisor_pin: string };
    confirm_review?: boolean;
  } = { expected_quote_version: version };
  if (line.flags.includes("UOM_CONVERTED")) patch.confirm_uom = true;
  if (line.match_type === "EQUIVALENT") patch.confirm_equivalent_nom_disclaimer = true;
  if (line.flags.includes("STALE_COPPER")) patch.confirm_stale_copper = true;
  if (pendingReviewFlags(line).length > 0) patch.confirm_review = true;
  if ((!line.matched_sku_id || line.traffic_light === "RED") && !line.flags.includes("BELOW_MARGIN_FLOOR")) {
    patch.status_override = "POR_COTIZAR";
  }
  if (line.flags.includes("BELOW_MARGIN_FLOOR") && patch.status_override !== "POR_COTIZAR") {
    patch.margin_override = { reason_code: "STRATEGIC_ACCOUNT", supervisor_pin: TEST_SUPERVISOR_PIN };
  }
  if (
    patch.confirm_uom ||
    patch.confirm_equivalent_nom_disclaimer ||
    patch.confirm_stale_copper ||
    patch.confirm_review ||
    patch.status_override ||
    patch.margin_override
  ) {
    const updated = await patchQuoteLine(tenant, rfqId, line.id, patch);
    return updated.quote_version;
  }
  return version;
}

async function sentPricedQuote(text = "3 pastillas QO de 20") {
  const tenant = await sandboxTenant();
  const created = await createRfq(tenant, { pasted_text: text, customer_erp_id: "CLI-0482" }, `idem-${crypto.randomUUID()}`);
  let version = created.quote.version;
  for (const line of created.quote_lines) {
    version = await clearLineGates(tenant, created.rfq.id, line, version);
  }
  const approved = await approveQuote(tenant, created.rfq.id, version, `approve-${crypto.randomUUID()}`);
  await markQuoteSent(tenant, approved.rfq.id, `send-${crypto.randomUUID()}`);
  const workspace = await getWorkspace(tenant, approved.rfq.id);
  return { tenant, workspace };
}

describe("lost-sale tracking", () => {
  beforeEach(() => {
    resetAll();
    process.env.VOLTQUOTE_SUPERVISOR_PIN = TEST_SUPERVISOR_PIN;
  });

  it("converts pricing snapshots to exact integer centavos", () => {
    expect(snapshotPesosToCentavos(1540.75)).toBe(154075);
    expect(snapshotPesosToCentavos("1850.50")).toBe(185050);
  });

  it("aggregates lost MXN with integer centavos and does not double-count quote + line events", () => {
    const events: LostSaleEvent[] = [
      {
        id: "1",
        distributor_id: "d1",
        rfq_id: "rfq-quote",
        quote_id: "q1",
        line_id: null,
        sku_code: "QO120",
        reason: "PRECIO",
        competitor_price_centavos: 100,
        note: null,
        lost_amount_centavos: 11600,
        actor_id: "viewer",
        recorded_at: "2026-12-20T12:00:00.000Z",
        scope: "QUOTE",
        brand: "SCHNEIDER",
        family: "breaker",
        buyer_key: "CLI-0482",
        buyer_name: "Tableros",
      },
      {
        id: "2",
        distributor_id: "d1",
        rfq_id: "rfq-quote",
        quote_id: "q1",
        line_id: "line-1",
        sku_code: "QO120",
        reason: "PRECIO",
        competitor_price_centavos: null,
        note: null,
        lost_amount_centavos: 10000,
        actor_id: "viewer",
        recorded_at: "2026-12-20T12:00:00.000Z",
        scope: "LINE",
        brand: "SCHNEIDER",
        family: "breaker",
        buyer_key: "CLI-0482",
        buyer_name: "Tableros",
      },
      {
        id: "3",
        distributor_id: "d1",
        rfq_id: "rfq-line",
        quote_id: "q2",
        line_id: "line-2",
        sku_code: "00120",
        reason: "SIN_STOCK",
        competitor_price_centavos: null,
        note: null,
        lost_amount_centavos: 25050,
        actor_id: "viewer",
        recorded_at: "2026-12-20T12:00:00.000Z",
        scope: "LINE",
        brand: "SCHNEIDER",
        family: "breaker",
        buyer_key: "CLI-0101",
        buyer_name: "Mostrador Norte",
      },
    ];
    const summary = aggregateLostSales(events, [
      { status: "LOST", buyer_key: "CLI-0482", buyer_name: "Tableros", rfq_id: "rfq-quote" },
      { status: "WON", buyer_key: "CLI-0101", buyer_name: "Mostrador Norte", rfq_id: "rfq-line" },
    ]);
    expect(summary.total_lost_centavos).toBe(11600 + 25050);
    expect(summary.by_reason.find((row) => row.reason === "PRECIO")?.lost_amount_centavos).toBe(11600);
    expect(summary.by_reason.find((row) => row.reason === "SIN_STOCK")?.lost_amount_centavos).toBe(25050);
    expect(summary.top_sin_stock_skus[0]).toMatchObject({ sku_code: "00120", lost_amount_centavos: 25050 });
    expect(summary.top_precio_families[0]).toMatchObject({ brand: "SCHNEIDER", family: "breaker" });
    expect(summary.buyers.find((row) => row.buyer_key === "CLI-0482")?.win_rate_pct).toBe("0.00");
    expect(summary.buyers.find((row) => row.buyer_key === "CLI-0101")?.win_rate_pct).toBe("100.00");
  });

  it("records SENT -> LOST using the stored pricing grand total, ignoring client totals", async () => {
    const { tenant, workspace } = await sentPricedQuote();
    const expected = snapshotPesosToCentavos(workspace.totals.grand_total);
    await expect(
      recordLostSale(
        tenant,
        workspace.rfq.id,
        { scope: "QUOTE", reason: "PRECIO", lost_amount_centavos: 1 },
        "lost-client-total",
      ),
    ).rejects.toMatchObject({ status: 400, code: "VALIDATION_ERROR" });

    const recorded = await recordLostSale(
      tenant,
      workspace.rfq.id,
      { scope: "QUOTE", reason: "PRECIO", competitor_price_mxn: "10.00", note: "Ganó el competidor" },
      "lost-quote-1",
    );
    expect(recorded.quote_status).toBe("LOST");
    expect(recorded.event.lost_amount_centavos).toBe(expected);
    expect(recorded.event.actor_id).toBe(tenant.actor_id);
    expect(recorded.event.competitor_price_centavos).toBe(1000);

    const summary = await getLostSalesSummary(tenant);
    expect(summary.total_lost_centavos).toBe(expected);
    expect(summary.by_reason.find((row) => row.reason === "PRECIO")?.lost_amount_centavos).toBe(expected);
  });

  it("records a partial line loss on a WON quote without changing WON or ERP export state", async () => {
    const { tenant, workspace } = await sentPricedQuote();
    await markQuoteWon(tenant, workspace.rfq.id, "won-line-loss");
    const won = await getWorkspace(tenant, workspace.rfq.id);
    const line = won.quote_lines.find((entry) => entry.line_total > 0)!;
    const recorded = await recordLostSale(
      tenant,
      won.rfq.id,
      { scope: "LINE", line_id: line.id, reason: "SIN_STOCK" },
      "lost-line-1",
    );
    expect(recorded.quote_status).toBe("WON");
    expect(recorded.event.lost_amount_centavos).toBe(snapshotPesosToCentavos(line.line_total));
    expect(recorded.event.sku_code).toBe(line.sku?.erp_code);
    const after = await getWorkspace(tenant, won.rfq.id);
    expect(after.quote.status).toBe("WON");
    expect(after.quote.erp_export_url).toBeNull();
  });

  it("rejects LOST from APPROVED and keeps tenant B isolated", async () => {
    const tenant = await sandboxTenant();
    const created = await createRfq(tenant, { pasted_text: "3 pastillas QO de 20", customer_erp_id: "CLI-0482" }, "idem-approved-lost");
    let version = created.quote.version;
    for (const line of created.quote_lines) {
      version = await clearLineGates(tenant, created.rfq.id, line, version);
    }
    await approveQuote(tenant, created.rfq.id, version, "approve-lost");
    await expect(
      recordLostSale(tenant, created.rfq.id, { scope: "QUOTE", reason: "OTRO" }, "lost-too-early"),
    ).rejects.toMatchObject({ status: 422, code: "QUOTE_NOT_SENT" });

    const { workspace } = await sentPricedQuote();
    await recordLostSale(tenant, workspace.rfq.id, { scope: "QUOTE", reason: "TIEMPO_RESPUESTA" }, "lost-a");
    const other = await getLostSalesSummary(tenantB());
    expect(other.total_lost_centavos).toBe(0);
    expect(getStore(TENANT_B_ID).lostSaleEvents).toEqual([]);
  });

  it("attributes lost-sale summaries to tenant directory buyers", async () => {
    const tenant = await sandboxTenant();
    const buyer = await createCustomer(tenant, {
      commercial_name: "Constructora Sierra Madre",
      commercial_terms: "CONTADO",
      default_discount_pct: 4,
    });
    const created = await createRfq(
      tenant,
      { pasted_text: "3 pastillas QO de 20", customer_id: buyer.id },
      `idem-buyer-${crypto.randomUUID()}`,
    );
    let version = created.quote.version;
    for (const line of created.quote_lines) {
      version = await clearLineGates(tenant, created.rfq.id, line, version);
    }
    const approved = await approveQuote(tenant, created.rfq.id, version, `approve-buyer-${crypto.randomUUID()}`);
    await markQuoteSent(tenant, approved.rfq.id, `send-buyer-${crypto.randomUUID()}`);
    const recorded = await recordLostSale(
      tenant,
      approved.rfq.id,
      { scope: "QUOTE", reason: "PRECIO" },
      `lost-buyer-${crypto.randomUUID()}`,
    );
    expect(recorded.event.buyer_key).toBe(buyer.erp_customer_id);
    expect(recorded.event.buyer_name).toBe("Constructora Sierra Madre");
    const summary = await getLostSalesSummary(tenant);
    expect(summary.buyers.find((row) => row.buyer_key === buyer.erp_customer_id)?.buyer_name).toBe(
      "Constructora Sierra Madre",
    );
  });

  it("validates the lost API, requires Idempotency-Key, and fails closed in hosted mode", async () => {
    const { workspace } = await sentPricedQuote();
    const missingKey = await lostRoute(
      new Request(`http://voltquote.test/api/rfqs/${workspace.rfq.id}/lost`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ scope: "QUOTE", reason: "PRECIO" }),
      }),
      { params: Promise.resolve({ id: workspace.rfq.id }) },
    );
    expect(missingKey.status).toBe(400);
    const missingBody = (await missingKey.json()) as { error: { message: string } };
    expect(missingBody.error.message).toMatch(/No se pudo identificar la operación/);

    const invalid = await lostRoute(
      new Request(`http://voltquote.test/api/rfqs/${workspace.rfq.id}/lost`, {
        method: "POST",
        headers: { "content-type": "application/json", "Idempotency-Key": "lost-invalid" },
        body: JSON.stringify({ scope: "QUOTE", reason: "NOPE" }),
      }),
      { params: Promise.resolve({ id: workspace.rfq.id }) },
    );
    expect(invalid.status).toBe(400);
    const invalidBody = (await invalid.json()) as { error: { code: string; message: string } };
    expect(invalidBody.error.code).toBe("VALIDATION_ERROR");
    expect(invalidBody.error.message.length).toBeGreaterThan(0);

    const sent = await sendRoute(
      new Request(`http://voltquote.test/api/rfqs/${workspace.rfq.id}/send`, {
        method: "POST",
        headers: { "Idempotency-Key": "send-again" },
      }),
      { params: Promise.resolve({ id: workspace.rfq.id }) },
    );
    expect(sent.status).toBe(200);

    const previousAppId = process.env.CURSOR_APP_ID;
    process.env.CURSOR_APP_ID = "voltquote-hosted-test";
    try {
      const unauthenticated = await summaryRoute(new Request("http://voltquote.test/api/lost-sales/summary"));
      expect(unauthenticated.status).toBe(401);
    } finally {
      if (previousAppId) process.env.CURSOR_APP_ID = previousAppId;
      else delete process.env.CURSOR_APP_ID;
    }
  });
});
