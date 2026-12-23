import { beforeEach, describe, expect, it } from "vitest";
import { bulkGreenShortcut } from "../src/components/rfq/workbench-utils";
import { createCustomer } from "../src/lib/customer-service";
import {
  approveQuote,
  createRfq,
  getAuditTrail,
  getWorkspace,
  patchQuoteLine,
  repriceQuote,
} from "../src/lib/quote-service";
import { getStore, persistStore } from "../src/lib/store";
import type { WorkspaceQuoteLine } from "../src/lib/types";
import { resetAll, sandboxTenant } from "./helpers";

const CLEAR_TEXT = "3 pastillas QO 1P 20A";
const reviewGate = (gates: Array<{ code: string; blocked: boolean }>) =>
  gates.find((gate) => gate.code === "UNCONFIRMED_LINE_REVIEW")?.blocked;

/** Sets the matcher doubt directly so these tests do not depend on matcher wording rules. */
async function draftWithFlag(flag: WorkspaceQuoteLine["flags"][number]) {
  const tenant = await sandboxTenant();
  const created = await createRfq(
    tenant,
    { pasted_text: CLEAR_TEXT, customer_erp_id: "CLI-0482" },
    `ux-${crypto.randomUUID()}`,
  );
  const stored = getStore(tenant.distributor_id).rfqs.get(created.rfq.id)!;
  stored.quote_lines[0]!.flags = [flag];
  await persistStore(tenant.distributor_id);
  return { tenant, rfqId: created.rfq.id, lineId: created.quote_lines[0]!.id, version: created.quote.version };
}

describe("yellow lines and credit hold on the server", () => {
  beforeEach(() => resetAll());

  it.each(["POLES_UNCONFIRMED", "MISSING_SPEC", "AMBIGUOUS_MATCH"] as const)(
    "%s survives edits and repricing, and blocks approval until an audited confirmation",
    async (flag) => {
      const { tenant, rfqId, lineId, version } = await draftWithFlag(flag);
      await expect(approveQuote(tenant, rfqId, version, "ux-blocked")).rejects.toMatchObject({
        code: "APPROVAL_GATE_BLOCKED",
      });

      const discounted = await patchQuoteLine(tenant, rfqId, lineId, {
        expected_quote_version: version,
        discount_pct: 1,
      });
      expect(discounted.updated_line.flags).toContain(flag);
      const repriced = await repriceQuote(tenant, rfqId, discounted.quote_version);
      expect(repriced.quote_lines[0]!.flags).toContain(flag);

      const confirmed = await patchQuoteLine(tenant, rfqId, lineId, {
        expected_quote_version: repriced.quote.version,
        confirm_review: true,
      });
      expect(reviewGate(confirmed.approval_gates)).toBe(false);
      expect(
        getAuditTrail(tenant.distributor_id).find(
          (event) => event.action === "CONFIRM_LINE_REVIEW" && event.entity_id === lineId,
        ),
      ).toMatchObject({ actor_id: tenant.actor_id });

      const changed = await patchQuoteLine(tenant, rfqId, lineId, {
        expected_quote_version: confirmed.quote_version,
        requested_qty: 4,
      });
      expect(changed.updated_line.review_confirmation).toBeNull();
      expect(reviewGate(changed.approval_gates)).toBe(true);
      const back = await patchQuoteLine(tenant, rfqId, lineId, {
        expected_quote_version: changed.quote_version,
        requested_qty: 3,
      });
      expect(reviewGate(back.approval_gates)).toBe(true);
    },
  );

  it("blocks more units than the stock until someone confirms or lowers the quantity", async () => {
    const tenant = await sandboxTenant();
    const created = await createRfq(tenant, { pasted_text: CLEAR_TEXT, customer_erp_id: "CLI-0482" }, "ux-stock");
    const line = created.quote_lines[0]!;
    expect(line.qty_available_total).toBeGreaterThan(3);
    const short = await patchQuoteLine(tenant, created.rfq.id, line.id, {
      expected_quote_version: created.quote.version,
      requested_qty: line.qty_available_total + 1,
    });
    expect(short.updated_line.flags).toContain("LOW_STOCK");
    expect(reviewGate(short.approval_gates)).toBe(true);
    const lowered = await patchQuoteLine(tenant, created.rfq.id, line.id, {
      expected_quote_version: short.quote_version,
      requested_qty: 3,
    });
    expect(reviewGate(lowered.approval_gates)).toBe(false);
  });

  it("rejects a confirmation when the line has no doubts", async () => {
    const tenant = await sandboxTenant();
    const created = await createRfq(tenant, { pasted_text: CLEAR_TEXT, customer_erp_id: "CLI-0482" }, "ux-none");
    await expect(
      patchQuoteLine(tenant, created.rfq.id, created.quote_lines[0]!.id, {
        expected_quote_version: created.quote.version,
        confirm_review: true,
      }),
    ).rejects.toMatchObject({ status: 400 });
  });

  it("restores a discarded line with its doubts intact", async () => {
    const { tenant, rfqId, lineId, version } = await draftWithFlag("POLES_UNCONFIRMED");
    const discarded = await patchQuoteLine(tenant, rfqId, lineId, {
      expected_quote_version: version,
      discard_line: true,
    });
    expect(discarded.updated_line.status_override).toBe("DISCARDED");
    const restored = await patchQuoteLine(tenant, rfqId, lineId, {
      expected_quote_version: discarded.quote_version,
      status_override: "ACTIVE",
    });
    expect(restored.updated_line).toMatchObject({ status_override: "ACTIVE", traffic_light: "YELLOW" });
    expect(reviewGate(restored.approval_gates)).toBe(true);
  });

  it("never approves a buyer on credit hold without an audited acknowledgement of that status", async () => {
    const tenant = await sandboxTenant();
    const customer = await createCustomer(tenant, {
      commercial_name: "Comprador en revisión",
      commercial_terms: "EN_REVISION",
      default_discount_pct: 0,
    });
    const created = await createRfq(tenant, { pasted_text: CLEAR_TEXT, customer_id: customer.id }, "ux-credit");
    expect(created.credit_hold).toEqual({ status: "HOLD", label: "Crédito en revisión", acknowledged: false });
    expect(created.approval_gates.filter((gate) => gate.blocked).map((gate) => gate.code)).toEqual(["CREDIT_HOLD"]);

    const { id } = created.rfq;
    await expect(approveQuote(tenant, id, created.quote.version, "ux-credit-1")).rejects.toMatchObject({
      code: "APPROVAL_GATE_BLOCKED",
    });
    await expect(approveQuote(tenant, id, created.quote.version, "ux-credit-2", "OVERDUE")).rejects.toMatchObject({
      code: "APPROVAL_GATE_BLOCKED",
    });
    await approveQuote(tenant, id, created.quote.version, "ux-credit-3", "HOLD");
    const approved = await getWorkspace(tenant, id);
    expect(approved.quote.status).toBe("APPROVED");
    expect(approved.credit_hold?.acknowledged).toBe(true);
    expect(
      getAuditTrail(tenant.distributor_id).find(
          (event) => event.action === "ACKNOWLEDGE_CREDIT_HOLD" && event.entity_id === created.quote.id,
        ),
    ).toMatchObject({ actor_id: tenant.actor_id });
  });

  it("reports the same maximum discount that the server enforces", async () => {
    const tenant = await sandboxTenant();
    const created = await createRfq(tenant, { pasted_text: CLEAR_TEXT, customer_erp_id: "CLI-0482" }, "ux-discount");
    const max = created.max_discount_pct!;
    const line = created.quote_lines[0]!;
    expect(max).toBeGreaterThan(line.discount_ceiling_pct);
    const patched = await patchQuoteLine(tenant, created.rfq.id, line.id, {
      expected_quote_version: created.quote.version,
      discount_pct: max,
    });
    await expect(
      patchQuoteLine(tenant, created.rfq.id, line.id, {
        expected_quote_version: patched.quote_version,
        discount_pct: max + 0.5,
      }),
    ).rejects.toMatchObject({ code: "DISCOUNT_CEILING_EXCEEDED" });
  });

  it("shows Ctrl+Enter outside macOS", () => {
    expect(bulkGreenShortcut("Mozilla/5.0 (Windows NT 10.0; Win64; x64)")).toBe("Ctrl+Enter");
    expect(bulkGreenShortcut("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)")).toBe("Cmd+Enter");
  });
});
