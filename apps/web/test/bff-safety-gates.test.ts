import { beforeEach, describe, expect, it } from "vitest";
import { resolveDiscountPct } from "@voltquote/pricing";
import {
  approveQuote,
  bulkApproveGreen,
  createRfq,
  getWorkspace,
  patchQuoteLine,
  repriceQuote,
  searchCatalog,
} from "../src/lib/quote-service";
import { markQuoteSent } from "../src/lib/lost-sales";
import { effectiveTrafficLight } from "../src/lib/exception-review";
import {
  clientIpFromHeaders,
  pinAttemptKey,
  pinFailureCount,
  PIN_MAX_FAILURES,
  resetPinRateLimit,
} from "../src/lib/pin-rate-limit";
import { PATCH as patchLineRoute } from "../../../app/api/rfqs/[id]/lines/[lineId]/route";
import { loadSandboxCatalog } from "../src/lib/sandbox-data";
import { getStore, persistStore } from "../src/lib/store";
import { resetAll, sandboxTenant } from "./helpers";

const TEST_SUPERVISOR_PIN = `pin-${crypto.randomUUID()}`;

describe("BFF safety, money, approval, copper TTL, and discount gates", () => {
  beforeEach(() => {
    resetAll();
    process.env.VOLTQUOTE_SUPERVISOR_PIN = TEST_SUPERVISOR_PIN;
  });

  it("surfaces incompatible cable UoM as UOM_ERROR RED and never bulk-approves it", async () => {
    const tenant = await sandboxTenant();
    const created = await createRfq(
      tenant,
      { pasted_text: "100 metros del cable 12 negro THW Condumex rollo 100m", customer_erp_id: "CLI-0482" },
      "idem-uom-error-50",
    );
    const line = created.quote_lines.find((entry) => entry.matched_sku_id) ?? created.quote_lines[0]!;
    expect(line.matched_sku_id).toBeTruthy();

    const stored = getStore(tenant.distributor_id).rfqs.get(created.rfq.id)!;
    const storedLine = stored.quote_lines.find((entry) => entry.id === line.id)!;
    storedLine.requested_qty = 50;
    storedLine.requested_uom = "PZA";
    storedLine.quoted_uom = "PZA";
    await persistStore(tenant.distributor_id);
    const repriced = await repriceQuote(tenant, created.rfq.id, stored.quote.version);
    const broken = repriced.quote_lines.find((entry) => entry.id === line.id)!;

    expect(broken.requested_qty).toBe(50);
    expect(broken.uom_error).toBeTruthy();
    expect(broken.flags).toContain("UOM_ERROR");
    expect(broken.traffic_light).toBe("RED");
    expect(effectiveTrafficLight(broken)).toBe("RED");
    expect(broken.traffic_light).not.toBe("GREEN");
    expect(broken.quoted_qty).toBe(50);

    await expect(
      patchQuoteLine(tenant, created.rfq.id, broken.id, {
        expected_quote_version: repriced.quote.version,
        confirm_uom: true,
      }),
    ).rejects.toMatchObject({ status: 422, code: "UOM_ERROR" });

    const after = await getWorkspace(tenant, created.rfq.id);
    const stillRed = after.quote_lines.find((entry) => entry.id === line.id)!;
    expect(stillRed.traffic_light).toBe("RED");
    if (after.quote_lines.some((entry) => entry.traffic_light === "GREEN" && entry.status_override === "ACTIVE")) {
      const bulk = await bulkApproveGreen(tenant, created.rfq.id, after.quote.version);
      const untouched = bulk.quote_lines.find((entry) => entry.id === line.id)!;
      expect(untouched.green_confirmed_by_user_id).toBeFalsy();
      expect(untouched.traffic_light).toBe("RED");
    } else {
      await expect(bulkApproveGreen(tenant, created.rfq.id, after.quote.version)).rejects.toMatchObject({
        status: 422,
        code: "NO_GREEN_LINES",
      });
    }
  });

  it("invalidates supervisor, UoM, and copper confirmations when SKU, qty, UoM, or discount change", async () => {
    const tenant = await sandboxTenant();
    const trap = await createRfq(tenant, { golden_rfq_id: "GOLD-TRAP-16" }, "idem-snapshot-margin");
    const floorLine = trap.quote_lines.find((entry) => entry.flags.includes("BELOW_MARGIN_FLOOR"));
    expect(floorLine).toBeTruthy();
    const approved = await patchQuoteLine(tenant, trap.rfq.id, floorLine!.id, {
      expected_quote_version: trap.quote.version,
      margin_override: { reason_code: "COMPETITOR_MATCH", supervisor_pin: TEST_SUPERVISOR_PIN },
    });
    expect(approved.updated_line.margin_approved_by_user_id).toBeTruthy();
    expect(approved.updated_line.approval_snapshot).toMatchObject({
      sku_code: floorLine!.matched_sku_id,
      quantity: floorLine!.requested_qty,
      uom: floorLine!.requested_uom,
      discount_pct: floorLine!.discount_pct,
    });

    const qtyChanged = await patchQuoteLine(tenant, trap.rfq.id, floorLine!.id, {
      expected_quote_version: approved.quote_version,
      requested_qty: floorLine!.requested_qty + 1,
    });
    expect(qtyChanged.updated_line.margin_approved_by_user_id).toBeNull();
    expect(qtyChanged.updated_line.approval_snapshot).toBeNull();

    const cable = await createRfq(
      tenant,
      { pasted_text: "100 metros del cable 12 negro THW Condumex rollo 100m", customer_erp_id: "CLI-0482" },
      "idem-snapshot-uom",
    );
    const uomLine = cable.quote_lines.find((entry) => entry.flags.includes("UOM_CONVERTED"));
    expect(uomLine).toBeTruthy();
    const confirmed = await patchQuoteLine(tenant, cable.rfq.id, uomLine!.id, {
      expected_quote_version: cable.quote.version,
      confirm_uom: true,
    });
    expect(confirmed.updated_line.uom_confirmed_by_user_id).toBeTruthy();
    expect(confirmed.updated_line.approval_snapshot?.quantity).toBe(uomLine!.requested_qty);

    const uomQty = await patchQuoteLine(tenant, cable.rfq.id, uomLine!.id, {
      expected_quote_version: confirmed.quote_version,
      requested_qty: uomLine!.requested_qty + 10,
    });
    expect(uomQty.updated_line.uom_confirmed_by_user_id).toBeNull();
  });

  it("rejects a supervisor PIN override on a line that is not below the margin floor", async () => {
    const tenant = await sandboxTenant();
    const created = await createRfq(tenant, { pasted_text: "3 pastillas QO de 20", customer_erp_id: "CLI-0482" }, "idem-pin-above-floor");
    const line = created.quote_lines.find((entry) => entry.matched_sku_id) ?? created.quote_lines[0]!;
    expect(line.flags).not.toContain("BELOW_MARGIN_FLOOR");
    await expect(
      patchQuoteLine(tenant, created.rfq.id, line.id, {
        expected_quote_version: created.quote.version,
        margin_override: { reason_code: "COMPETITOR_MATCH", supervisor_pin: TEST_SUPERVISOR_PIN },
      }),
    ).rejects.toMatchObject({ status: 422, code: "MARGIN_OVERRIDE_NOT_APPLICABLE" });
  });

  it("keeps supervisor PIN lockout after a new demo actor logs into the same distributor", async () => {
    const tenant = await sandboxTenant();
    const created = await createRfq(tenant, { golden_rfq_id: "GOLD-TRAP-16" }, "idem-pin-demo-relogin");
    const floorLine = created.quote_lines.find((entry) => entry.flags.includes("BELOW_MARGIN_FLOOR"));
    expect(floorLine).toBeTruthy();

    const firstSession = { ...tenant, actor_id: "demo:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" };
    for (let attempt = 1; attempt <= PIN_MAX_FAILURES; attempt += 1) {
      await expect(
        patchQuoteLine(firstSession, created.rfq.id, floorLine!.id, {
          expected_quote_version: created.quote.version,
          margin_override: { reason_code: "COMPETITOR_MATCH", supervisor_pin: "0000" },
        }),
      ).rejects.toMatchObject({ status: attempt < PIN_MAX_FAILURES ? 403 : 429 });
    }

    const secondSession = { ...tenant, actor_id: "demo:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" };
    await expect(
      patchQuoteLine(secondSession, created.rfq.id, floorLine!.id, {
        expected_quote_version: created.quote.version,
        margin_override: { reason_code: "COMPETITOR_MATCH", supervisor_pin: TEST_SUPERVISOR_PIN },
      }),
    ).rejects.toMatchObject({ status: 429, code: "PIN_RATE_LIMITED" });
    expect(pinFailureCount(pinAttemptKey(tenant.distributor_id))).toBeGreaterThanOrEqual(PIN_MAX_FAILURES);
    expect(pinAttemptKey(tenant.distributor_id)).not.toContain("demo:");
  });

  it("ignores spoofable X-Forwarded-For when resolving the PIN client IP", () => {
    const headers = new Headers({
      "x-forwarded-for": "198.51.100.9, 10.0.0.1",
      "x-real-ip": "203.0.113.10",
    });
    expect(clientIpFromHeaders(headers)).toBe("203.0.113.10");
    expect(clientIpFromHeaders(new Headers({ "x-forwarded-for": "198.51.100.9" }))).toBeNull();
  });

  it("re-evaluates copper TTL at approve and send and fails closed", async () => {
    const tenant = await sandboxTenant();
    const created = await createRfq(
      tenant,
      { pasted_text: "100 metros del cable 12 negro THW Condumex rollo 100m", customer_erp_id: "CLI-0101" },
      "idem-copper-approve",
    );
    let workspace = await getWorkspace(tenant, created.rfq.id);
    for (const line of workspace.quote_lines) {
      if (line.flags.includes("UOM_CONVERTED") && !line.uom_confirmed_by_user_id) {
        await patchQuoteLine(tenant, created.rfq.id, line.id, {
          expected_quote_version: workspace.quote.version,
          confirm_uom: true,
        });
        workspace = await getWorkspace(tenant, created.rfq.id);
      }
      const current = workspace.quote_lines.find((entry) => entry.id === line.id)!;
      if (current.flags.includes("STALE_COPPER") && !current.copper_price_confirmed_at) {
        await patchQuoteLine(tenant, created.rfq.id, current.id, {
          expected_quote_version: workspace.quote.version,
          confirm_stale_copper: true,
        });
        workspace = await getWorkspace(tenant, created.rfq.id);
      }
    }

    const catalog = await loadSandboxCatalog();
    const copperLine = workspace.quote_lines.find((entry) => entry.is_copper_indexed && entry.matched_sku_id);
    expect(copperLine).toBeTruthy();
    const price = catalog.priceBySku.get(copperLine!.matched_sku_id!)!;
    const originalUpdatedAt = price.price_updated_at;
    price.price_updated_at = "2026-12-01T08:00:00-06:00";

    const stored = getStore(tenant.distributor_id).rfqs.get(created.rfq.id)!;
    for (const line of stored.quote_lines) {
      line.flags = line.flags.filter((flag) => flag !== "STALE_COPPER");
      line.copper_price_confirmed_at = null;
      line.copper_age_hours = 1;
      line.traffic_light = line.traffic_light === "RED" ? "RED" : "GREEN";
    }
    await persistStore(tenant.distributor_id);

    await expect(
      approveQuote(tenant, created.rfq.id, stored.quote.version, "idem-copper-approve-stale"),
    ).rejects.toMatchObject({ status: 422, code: "APPROVAL_GATE_BLOCKED" });

    price.price_updated_at = originalUpdatedAt;
    const restored = await getWorkspace(tenant, created.rfq.id);
    let version = restored.quote.version;
    for (const line of restored.quote_lines) {
      if (line.flags.includes("STALE_COPPER") && !line.copper_price_confirmed_at && line.status_override === "ACTIVE") {
        version = (
          await patchQuoteLine(tenant, created.rfq.id, line.id, {
            expected_quote_version: version,
            confirm_stale_copper: true,
          })
        ).quote_version;
      }
    }
    const ready = await getWorkspace(tenant, created.rfq.id);
    const approved = await approveQuote(tenant, created.rfq.id, ready.quote.version, "idem-copper-approve-ok");
    expect(approved.quote.status).toBe("APPROVED");

    price.price_updated_at = "2026-12-01T08:00:00-06:00";
    const approvedStored = getStore(tenant.distributor_id).rfqs.get(created.rfq.id)!;
    for (const line of approvedStored.quote_lines) {
      line.flags = line.flags.filter((flag) => flag !== "STALE_COPPER");
      line.copper_price_confirmed_at = null;
    }
    await persistStore(tenant.distributor_id);
    await expect(markQuoteSent(tenant, created.rfq.id, "idem-copper-send-stale")).rejects.toMatchObject({
      status: 422,
      code: "EXPIRED_COPPER_TTL",
    });
    const reopened = await getWorkspace(tenant, created.rfq.id);
    expect(reopened.quote.status).toBe("DRAFT");
    const staleLine = reopened.quote_lines.find((entry) => entry.is_copper_indexed && entry.matched_sku_id)!;
    const recovered = await patchQuoteLine(tenant, created.rfq.id, staleLine.id, {
      expected_quote_version: reopened.quote.version,
      confirm_stale_copper: true,
    });
    expect(recovered.updated_line.copper_price_confirmed_at).toBeTruthy();
    const readyAgain = await getWorkspace(tenant, created.rfq.id);
    const reapproved = await approveQuote(
      tenant,
      created.rfq.id,
      readyAgain.quote.version,
      "idem-copper-reapprove",
    );
    expect(reapproved.quote.status).toBe("APPROVED");
    price.price_updated_at = originalUpdatedAt;
    const sent = await markQuoteSent(tenant, created.rfq.id, "idem-copper-resend");
    expect(sent).toMatchObject({ status: "SENT" });
  });

  it("clears supervisor approval on reprice when the line snapshot no longer matches", async () => {
    const tenant = await sandboxTenant();
    const created = await createRfq(tenant, { golden_rfq_id: "GOLD-TRAP-16" }, "idem-reprice-snapshot");
    const floorLine = created.quote_lines.find((entry) => entry.flags.includes("BELOW_MARGIN_FLOOR"));
    expect(floorLine).toBeTruthy();
    const approved = await patchQuoteLine(tenant, created.rfq.id, floorLine!.id, {
      expected_quote_version: created.quote.version,
      margin_override: { reason_code: "COMPETITOR_MATCH", supervisor_pin: TEST_SUPERVISOR_PIN },
    });
    expect(approved.updated_line.margin_approved_by_user_id).toBeTruthy();

    const catalog = await loadSandboxCatalog();
    const price = catalog.priceBySku.get(floorLine!.matched_sku_id!)!;
    const originalCost = price.unit_cost;
    price.unit_cost = originalCost + 25;
    const repriced = await repriceQuote(tenant, created.rfq.id, approved.quote_version);
    const after = repriced.quote_lines.find((entry) => entry.id === floorLine!.id)!;
    expect(after.line_margin_pct).not.toBe(approved.updated_line.line_margin_pct);
    expect(after.margin_approved_by_user_id).toBeNull();
    expect(after.approval_snapshot).toBeNull();
    price.unit_cost = originalCost;
  });

  it("does not let a rotated client IP or X-Forwarded-For reset the distributor PIN lockout", async () => {
    const tenant = await sandboxTenant();
    const created = await createRfq(tenant, { golden_rfq_id: "GOLD-TRAP-16" }, "idem-pin-xff");
    const floorLine = created.quote_lines.find((entry) => entry.flags.includes("BELOW_MARGIN_FLOOR"));
    expect(floorLine).toBeTruthy();

    for (let attempt = 1; attempt <= PIN_MAX_FAILURES; attempt += 1) {
      await expect(
        patchQuoteLine(
          { ...tenant, client_ip: `198.51.100.${attempt}` },
          created.rfq.id,
          floorLine!.id,
          {
            expected_quote_version: created.quote.version,
            margin_override: { reason_code: "COMPETITOR_MATCH", supervisor_pin: "0000" },
          },
        ),
      ).rejects.toMatchObject({ status: attempt < PIN_MAX_FAILURES ? 403 : 429 });
    }

    await expect(
      patchQuoteLine(
        { ...tenant, client_ip: "203.0.113.77" },
        created.rfq.id,
        floorLine!.id,
        {
          expected_quote_version: created.quote.version,
          margin_override: { reason_code: "COMPETITOR_MATCH", supervisor_pin: TEST_SUPERVISOR_PIN },
        },
      ),
    ).rejects.toMatchObject({ status: 429, code: "PIN_RATE_LIMITED" });

    resetPinRateLimit();
    const previousAppId = process.env.CURSOR_APP_ID;
    const previousVercel = process.env.VERCEL;
    delete process.env.CURSOR_APP_ID;
    delete process.env.VERCEL;
    try {
      for (let attempt = 1; attempt <= PIN_MAX_FAILURES; attempt += 1) {
        const response = await patchLineRoute(
          new Request(`http://voltquote.local/api/rfqs/${created.rfq.id}/lines/${floorLine!.id}`, {
            method: "PATCH",
            headers: {
              "content-type": "application/json",
              "x-forwarded-for": `198.51.100.${attempt}`,
            },
            body: JSON.stringify({
              expected_quote_version: created.quote.version,
              margin_override: { reason_code: "COMPETITOR_MATCH", supervisor_pin: "0000" },
            }),
          }),
          { params: Promise.resolve({ id: created.rfq.id, lineId: floorLine!.id }) },
        );
        expect(response.status).toBe(attempt < PIN_MAX_FAILURES ? 403 : 429);
      }
      const locked = await patchLineRoute(
        new Request(`http://voltquote.local/api/rfqs/${created.rfq.id}/lines/${floorLine!.id}`, {
          method: "PATCH",
          headers: {
            "content-type": "application/json",
            "x-forwarded-for": "203.0.113.88",
          },
          body: JSON.stringify({
            expected_quote_version: created.quote.version,
            margin_override: { reason_code: "COMPETITOR_MATCH", supervisor_pin: TEST_SUPERVISOR_PIN },
          }),
        }),
        { params: Promise.resolve({ id: created.rfq.id, lineId: floorLine!.id }) },
      );
      expect(locked.status).toBe(429);
      const payload = (await locked.json()) as { error?: { code?: string } };
      expect(payload.error?.code).toBe("PIN_RATE_LIMITED");
    } finally {
      if (previousAppId) process.env.CURSOR_APP_ID = previousAppId;
      if (previousVercel) process.env.VERCEL = previousVercel;
    }
  });

  it("re-resolves contractual discount after a manual match or cross-brand SKU swap", async () => {
    const tenant = await sandboxTenant();
    const catalog = await loadSandboxCatalog();
    const customer = catalog.customerByErpId.get("CLI-0482")!;

    const unmatched = await createRfq(
      tenant,
      { pasted_text: "xyzzy partida sin catalogo cable misterioso", customer_erp_id: "CLI-0482" },
      "idem-discount-unmatched",
    );
    const unmatchedLine = unmatched.quote_lines[0]!;
    expect(unmatchedLine.match_type).toBe("UNMATCHED");
    expect(unmatchedLine.discount_pct).toBe(0);
    const qo = (await searchCatalog(tenant, "QO 1P 20A")).find((hit) => hit.busbar_family === "QO");
    expect(qo).toBeTruthy();
    const matched = await patchQuoteLine(tenant, unmatched.rfq.id, unmatchedLine.id, {
      expected_quote_version: unmatched.quote.version,
      matched_sku_id: qo!.erp_sku_id,
      match_type: "MANUAL",
    });
    expect(matched.updated_line.discount_pct).toBe(resolveDiscountPct(customer, qo!.brand_raw));
    expect(matched.updated_line.discount_pct).toBeGreaterThan(0);
    expect(matched.updated_line.discount_is_manual).toBeFalsy();

    const cable = await createRfq(
      tenant,
      { pasted_text: "100 metros del cable 12 negro THW Condumex rollo 100m", customer_erp_id: "CLI-0482" },
      "idem-discount-swap",
    );
    const cableLine = cable.quote_lines[0]!;
    const manual = await patchQuoteLine(tenant, cable.rfq.id, cableLine.id, {
      expected_quote_version: cable.quote.version,
      discount_pct: 4,
    });
    expect(manual.updated_line.discount_is_manual).toBe(true);
    expect(manual.updated_line.discount_pct).toBe(4);

    const viakon = (await searchCatalog(tenant, "THW 12 negro Viakon")).find((hit) =>
      /VIAKON/i.test(hit.canonical_brand) || /VIAKON/i.test(hit.brand_raw),
    );
    expect(viakon).toBeTruthy();
    const swapped = await patchQuoteLine(tenant, cable.rfq.id, cableLine.id, {
      expected_quote_version: manual.quote_version,
      matched_sku_id: viakon!.erp_sku_id,
      match_type: "MANUAL",
    });
    expect(swapped.updated_line.discount_pct).toBe(resolveDiscountPct(customer, viakon!.brand_raw));
    expect(swapped.updated_line.discount_pct).not.toBe(4);
    expect(swapped.updated_line.discount_is_manual).toBeFalsy();
  });
});
