import { beforeEach, describe, expect, it } from "vitest";
import { priceLine, priceQuote } from "@voltquote/pricing";
import { DEFAULT_FX_USD_MXN } from "@voltquote/schema";
import { approveQuote, createRfq, getWorkspace, listRfqs, patchQuoteLine } from "../src/lib/quote-service";
import { loadSandboxCatalog } from "../src/lib/sandbox-data";
import { getAuditTrail } from "../src/lib/quote-service";
import { ApiError } from "../src/lib/errors";
import { renderApprovedQuotePdf } from "../src/lib/pdf/render-quote-pdf";
import { sandboxNow } from "../src/lib/pricing-bridge";
import { getStore, persistStore } from "../src/lib/store";
import { TENANT_B_ID } from "../src/lib/types";
import { resetAll, sandboxTenant, tenantB } from "./helpers";
const TEST_SUPERVISOR_PIN = `pin-${crypto.randomUUID()}`;

describe("BFF pricing, gates, audit, PDF", () => {
  beforeEach(() => {
    resetAll();
    process.env.VOLTQUOTE_SUPERVISOR_PIN = TEST_SUPERVISOR_PIN;
  });

  it("keeps PATCH totals in parity with packages/pricing", async () => {
    const tenant = await sandboxTenant();
    const created = await createRfq(
      tenant,
      { pasted_text: "100 metros del cable 12 negro THW Condumex rollo 100m", customer_erp_id: "CLI-0482" },
      "idem-parity-1",
    );
    const line = created.quote_lines[0]!;
    expect(line.matched_sku_id).toBeTruthy();

    const catalog = await loadSandboxCatalog();
    const sku = catalog.skuById.get(line.matched_sku_id!)!;
    const price = catalog.priceBySku.get(sku.erp_sku_id)!;
    const customer = catalog.customerByErpId.get("CLI-0482")!;
    const priced = priceLine(
      {
        sku,
        price,
        customer,
        stock: catalog.stockBySku.get(sku.erp_sku_id) ?? [],
        requested_qty: line.requested_qty,
        requested_uom: line.requested_uom,
        category: sku.category,
        match_confidence: line.match_confidence,
        match_type: line.match_type === "UNMATCHED" ? "UNMATCHED" : line.match_type,
      },
      { fx_usd_mxn: DEFAULT_FX_USD_MXN, now: sandboxNow(), copper_ttl_hours: 48 },
    );
    const totals = priceQuote([priced], { fx_usd_mxn: DEFAULT_FX_USD_MXN, now: sandboxNow() });

    expect(line.quoted_qty).toBe(priced.quoted_qty);
    expect(line.quoted_uom).toBe(priced.quoted_uom);
    expect(line.unit_net_price).toBe(priced.unit_net_price);
    expect(line.line_total).toBe(priced.line_subtotal);
    expect(created.quote.subtotal).toBe(totals.subtotal);
    expect(created.quote.iva_amount).toBe(totals.iva_amount);
    expect(created.quote.grand_total).toBe(totals.grand_total);

    const patched = await patchQuoteLine(tenant, created.rfq.id, line.id, {
      expected_quote_version: created.quote.version,
      quoted_qty: 200,
      quoted_uom: "M",
    });
    const repriced = priceLine(
      {
        sku,
        price,
        customer,
        stock: catalog.stockBySku.get(sku.erp_sku_id) ?? [],
        requested_qty: 200,
        requested_uom: "M",
        category: sku.category,
        match_confidence: 1,
        match_type: line.match_type === "UNMATCHED" ? "UNMATCHED" : line.match_type,
      },
      { fx_usd_mxn: DEFAULT_FX_USD_MXN, now: sandboxNow(), copper_ttl_hours: 48 },
    );
    expect(patched.updated_line.quoted_qty).toBe(repriced.quoted_qty);
    expect(patched.updated_line.line_total).toBe(repriced.line_subtotal);
    expect(patched.quote_totals.subtotal).toBe(repriced.line_subtotal);
  });

  it("returns 422 when approval gates are unresolved", async () => {
    const tenant = await sandboxTenant();
    const created = await createRfq(tenant, { golden_rfq_id: "GOLD-TRAP-03" }, "idem-gate-1");
    await expect(
      approveQuote(tenant, created.rfq.id, created.quote.version, "idem-approve-blocked"),
    ).rejects.toMatchObject({ status: 422, code: "APPROVAL_GATE_BLOCKED" } satisfies Partial<ApiError>);
  });

  it("returns 409 on stale quote version", async () => {
    const tenant = await sandboxTenant();
    const created = await createRfq(tenant, { pasted_text: "3 pastillas QO de 20", customer_erp_id: "CLI-0482" }, "idem-ver-1");
    await expect(
      patchQuoteLine(tenant, created.rfq.id, created.quote_lines[0]!.id, {
        expected_quote_version: created.quote.version + 5,
        confirm_uom: true,
      }),
    ).rejects.toMatchObject({ status: 409, code: "STALE_QUOTE_VERSION" });
  });

  it("logs supervisor PIN margin overrides to immutable AuditEvent", async () => {
    const tenant = await sandboxTenant();
    const created = await createRfq(tenant, { golden_rfq_id: "GOLD-TRAP-16" }, "idem-margin-1");
    const floorLine = created.quote_lines.find((l) => l.flags.includes("BELOW_MARGIN_FLOOR"));
    expect(floorLine).toBeTruthy();

    await expect(
      patchQuoteLine(tenant, created.rfq.id, floorLine!.id, {
        expected_quote_version: created.quote.version,
        margin_override: { reason_code: "COMPETITOR_MATCH", supervisor_pin: "0000" },
      }),
    ).rejects.toMatchObject({ status: 403, code: "MARGIN_OVERRIDE_UNAUTHORIZED" });

    const workspace = await getWorkspace(tenant, created.rfq.id);
    const patched = await patchQuoteLine(tenant, created.rfq.id, floorLine!.id, {
      expected_quote_version: workspace.quote.version,
      margin_override: {
        reason_code: "STRATEGIC_ACCOUNT",
        note: "Cuenta tablerista",
        supervisor_pin: TEST_SUPERVISOR_PIN,
      },
    });
    expect(patched.updated_line.margin_approved_by_user_id).toBeTruthy();
    const events = getAuditTrail(tenant.distributor_id);
    const override = events.find((e) => e.action === "OVERRIDE_MARGIN");
    expect(override).toBeTruthy();
    expect(override?.payload.supervisor_id).toBeTruthy();
    expect(override?.payload.reason_code).toBe("STRATEGIC_ACCOUNT");
  });

  it("isolates tenant B from sandbox RFQs", async () => {
    const tenant = await sandboxTenant();
    const created = await createRfq(tenant, { pasted_text: "3 pastillas QO de 20", customer_erp_id: "CLI-0482" }, "idem-tenant-1");
    await expect(getWorkspace(tenantB(), created.rfq.id)).rejects.toMatchObject({ status: 404 });
    const listed = await listRfqs(tenantB(), {});
    expect(listed).toHaveLength(0);
  });

  it("hydrates persisted RFQs for non-sandbox tenants after a cold start", async () => {
    const sandbox = await sandboxTenant();
    const created = await createRfq(sandbox, { pasted_text: "3 pastillas QO 1P 20A", customer_erp_id: "CLI-0482" }, "idem-tenant-b-hydrate");
    const source = getStore(sandbox.distributor_id).rfqs.get(created.rfq.id);
    expect(source).toBeTruthy();

    const tenant = tenantB();
    const cloned = structuredClone(source!);
    cloned.rfq.distributor_id = TENANT_B_ID;
    cloned.quote.distributor_id = TENANT_B_ID;
    getStore(TENANT_B_ID).rfqs.set(cloned.rfq.id, cloned);
    await persistStore(TENANT_B_ID);

    const globalStores = globalThis as typeof globalThis & {
      __voltquoteStores?: Map<string, unknown>;
    };
    globalStores.__voltquoteStores?.delete(TENANT_B_ID);

    const listed = await listRfqs(tenant, {});
    expect(listed.map((item) => item.rfq.id)).toContain(cloned.rfq.id);
    const workspace = await getWorkspace(tenant, cloned.rfq.id);
    expect(workspace.rfq.id).toBe(cloned.rfq.id);
    expect(workspace.rfq.distributor_id).toBe(TENANT_B_ID);
  });

  it("replays Idempotency-Key without creating a second RFQ", async () => {
    const tenant = await sandboxTenant();
    const first = await createRfq(tenant, { pasted_text: "3 pastillas QO de 20", customer_erp_id: "CLI-0482" }, "same-key");
    const second = await createRfq(tenant, { pasted_text: "3 pastillas QO de 20", customer_erp_id: "CLI-0482" }, "same-key");
    expect(second.rfq.id).toBe(first.rfq.id);
  });

  it("reloads a Golden RFQ as a fresh review fixture", async () => {
    const tenant = await sandboxTenant();
    const first = await createRfq(tenant, { golden_rfq_id: "GOLD-TRAP-01" }, "golden-reset-1");
    const confirmed = await patchQuoteLine(tenant, first.rfq.id, first.quote_lines[0]!.id, {
      expected_quote_version: first.quote.version,
      confirm_uom: true,
    });
    expect(confirmed.updated_line.uom_confirmed_by_user_id).toBeTruthy();
    const second = await createRfq(tenant, { golden_rfq_id: "GOLD-TRAP-01" }, "golden-reset-2");
    expect(second.rfq.id).toBe(first.rfq.id);
    expect(second.quote_lines[0]!.uom_confirmed_by_user_id).toBeNull();
    expect(second.quote_lines[0]!.match_confidence).toBeLessThanOrEqual(1);
  });

  it("renders an approved quote PDF buffer with react-pdf", async () => {
    const tenant = await sandboxTenant();
    const created = await createRfq(tenant, { pasted_text: "3 pastillas QO 1P 20A", customer_erp_id: "CLI-0482" }, "idem-pdf-1");
    let version = created.quote.version;
    for (const line of created.quote_lines) {
      if (line.flags.includes("UOM_CONVERTED")) {
        const patched = await patchQuoteLine(tenant, created.rfq.id, line.id, {
          expected_quote_version: version,
          confirm_uom: true,
        });
        version = patched.quote_version;
      }
      if (line.flags.includes("STALE_COPPER")) {
        const patched = await patchQuoteLine(tenant, created.rfq.id, line.id, {
          expected_quote_version: version,
          confirm_stale_copper: true,
        });
        version = patched.quote_version;
      }
      if (line.traffic_light === "RED") {
        const patched = await patchQuoteLine(tenant, created.rfq.id, line.id, {
          expected_quote_version: version,
          status_override: "POR_COTIZAR",
        });
        version = patched.quote_version;
      }
    }
    const latest = await getWorkspace(tenant, created.rfq.id);
    const approved = await approveQuote(tenant, created.rfq.id, latest.quote.version, "idem-pdf-approve");
    expect(approved.quote.status).toBe("APPROVED");
    expect(approved.quote.approved_by_user_id).toBeTruthy();
    const pdf = await renderApprovedQuotePdf(tenant, created.rfq.id, "idem-pdf-export");
    expect(pdf.buffer.subarray(0, 4).toString()).toBe("%PDF");
    expect(pdf.buffer.byteLength).toBeGreaterThan(500);
    expect(pdf.whatsapp_summary).toContain(approved.quote.folio);
  });
});
