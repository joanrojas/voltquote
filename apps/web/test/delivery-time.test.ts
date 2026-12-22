import { beforeEach, describe, expect, it } from "vitest";
import { PATCH as patchLineRoute } from "../../../app/api/rfqs/[id]/lines/[lineId]/route";
import { evaluateApprovalGates } from "../src/lib/approval-gates";
import { DELIVERY_TIME_MAX_CHARS, DELIVERY_TIME_PICKS } from "../src/lib/delivery-time";
import { applyEffectiveTrafficLight, lineAttentionReasons } from "../src/lib/exception-review";
import { renderSimpleQuotePdf } from "../src/lib/pdf/simple-pdf";
import { deliveryLabel } from "../src/lib/quote-output";
import { reviseQuote } from "../src/lib/quote-revisions";
import {
  approveQuote,
  createRfq,
  getAuditTrail,
  getWorkspace,
  patchQuoteLine,
  repriceQuote,
} from "../src/lib/quote-service";
import { loadSandboxCatalog } from "../src/lib/sandbox-data";
import type { PatchQuoteLineRequest, RfqWorkspaceResponse, WorkspaceQuoteLine } from "../src/lib/types";
import { resetAll, sandboxTenant } from "./helpers";

const OUT_OF_STOCK = "5 pastillas Eaton BR120";
const IN_STOCK = "3 pastillas QO 1P 20A";
const DELIVERY = DELIVERY_TIME_PICKS[0];

async function draft(text: string) {
  const tenant = await sandboxTenant();
  const created = await createRfq(
    tenant,
    { pasted_text: text, customer_erp_id: "CLI-0482" },
    `lead-${crypto.randomUUID()}`,
  );
  let version = created.quote.version;
  const rfqId = created.rfq.id;
  const lineId = created.quote_lines[0]!.id;
  return {
    tenant,
    rfqId,
    lineId,
    created,
    line: created.quote_lines[0]!,
    version: () => version,
    patch: async (body: Omit<PatchQuoteLineRequest, "expected_quote_version">) => {
      const result = await patchQuoteLine(tenant, rfqId, lineId, { expected_quote_version: version, ...body });
      version = result.quote_version;
      return result;
    },
  };
}

const blocked = (gates: Array<{ code: string; blocked: boolean }>) =>
  gates.filter((gate) => gate.blocked).map((gate) => gate.code);

function gatesFor(workspace: RfqWorkspaceResponse, line: WorkspaceQuoteLine) {
  applyEffectiveTrafficLight(line);
  return blocked(
    evaluateApprovalGates(
      workspace.quote,
      [line],
      workspace.distributor,
      workspace.actor,
      workspace.rfq.customer_id,
    ),
  );
}

describe("delivery time on quote lines", () => {
  beforeEach(() => resetAll());

  it("blocks a zero-stock line until the rep states a delivery time, then approves it with its price", async () => {
    const d = await draft(OUT_OF_STOCK);
    expect(d.line).toMatchObject({ matched_sku_id: "BR120", traffic_light: "RED", delivery_time: null });
    expect(d.line.flags).toContain("ZERO_STOCK");
    expect(lineAttentionReasons(d.line).map((item) => item.action).join(" ")).toContain("tiempo de entrega");
    await expect(approveQuote(d.tenant, d.rfqId, d.version(), "lead-blocked")).rejects.toMatchObject({
      code: "APPROVAL_GATE_BLOCKED",
    });

    const set = await d.patch({ delivery_time: DELIVERY });
    expect(set.updated_line.traffic_light).toBe("YELLOW");
    expect(set.updated_line.line_total).toBe(d.line.line_total);
    expect(set.updated_line.line_total).toBeGreaterThan(0);
    expect(blocked(set.approval_gates)).toEqual([]);
    expect(
      getAuditTrail(d.tenant.distributor_id).find((event) => event.action === "SET_DELIVERY_TIME"),
    ).toMatchObject({ actor_id: d.tenant.actor_id, entity_id: d.lineId, payload: { after: DELIVERY } });

    const repriced = await repriceQuote(d.tenant, d.rfqId, d.version());
    expect(blocked(repriced.approval_gates)).toEqual([]);
    await approveQuote(d.tenant, d.rfqId, repriced.quote.version, "lead-approved");
    const approved = await getWorkspace(d.tenant, d.rfqId);
    expect(approved.quote.status).toBe("APPROVED");
    expect(approved.quote.subtotal).toBe(d.line.line_subtotal);
  });

  it("blocks again when the delivery time is removed", async () => {
    const d = await draft(OUT_OF_STOCK);
    await d.patch({ delivery_time: DELIVERY });
    const removed = await d.patch({ delivery_time: null });
    expect(removed.updated_line).toMatchObject({ delivery_time: null, traffic_light: "RED" });
    expect(blocked(removed.approval_gates)).toContain("UNRESOLVED_RED_LINES");
    expect(getAuditTrail(d.tenant.distributor_id).some((event) => event.action === "CLEAR_DELIVERY_TIME")).toBe(true);
  });

  it("asks to reconfirm after a quantity change, even if the quantity goes back", async () => {
    const d = await draft(OUT_OF_STOCK);
    await d.patch({ delivery_time: DELIVERY });
    const changed = await d.patch({ requested_qty: 9 });
    expect(changed.updated_line.delivery_time).toEqual({ text: DELIVERY, confirmation: null });
    expect(changed.updated_line.traffic_light).toBe("RED");
    expect(deliveryLabel(changed.updated_line)).toBeNull();
    const back = await d.patch({ requested_qty: 5 });
    expect(blocked(back.approval_gates)).toEqual(["UNRESOLVED_RED_LINES", "UNCONFIRMED_DELIVERY_TIME"]);
    const again = await d.patch({ delivery_time: DELIVERY });
    expect(blocked(again.approval_gates)).toEqual([]);
  });

  it("carries the delivery time into a revision and asks to confirm it again", async () => {
    const d = await draft(OUT_OF_STOCK);
    await d.patch({ delivery_time: DELIVERY });
    await approveQuote(d.tenant, d.rfqId, d.version(), "lead-revise-approve");
    const approved = await getWorkspace(d.tenant, d.rfqId);
    const revised = await reviseQuote(
      d.tenant,
      d.rfqId,
      { expected_quote_version: approved.quote.version },
      "lead-revise",
    );
    const line = revised.quote_lines[0]!;
    expect(line.delivery_time).toEqual({ text: DELIVERY, confirmation: null });
    expect(deliveryLabel(line)).toBeNull();
    expect(blocked(revised.approval_gates)).toContain("UNCONFIRMED_DELIVERY_TIME");

    const confirmed = await patchQuoteLine(d.tenant, d.rfqId, line.id, {
      expected_quote_version: revised.quote.version,
      delivery_time: DELIVERY,
    });
    expect(blocked(confirmed.approval_gates)).toEqual([]);
  });

  it("clears the delivery time when the SKU changes", async () => {
    const d = await draft(OUT_OF_STOCK);
    await d.patch({ delivery_time: DELIVERY });
    const catalog = await loadSandboxCatalog();
    const other = catalog.skus.find(
      (sku) =>
        sku.erp_sku_id !== "BR120" &&
        sku.category === "breaker" &&
        sku.structured_specs.busbar_family === catalog.skuById.get("BR120")!.structured_specs.busbar_family,
    )!;
    const swapped = await d.patch({ matched_sku_id: other.erp_sku_id });
    expect(swapped.updated_line).toMatchObject({ matched_sku_id: other.erp_sku_id, delivery_time: null });
  });

  it("does not relax any other red cause", async () => {
    const d = await draft(OUT_OF_STOCK);
    await d.patch({ delivery_time: DELIVERY });
    const workspace = await getWorkspace(d.tenant, d.rfqId);
    const line = workspace.quote_lines[0]!;
    expect(gatesFor(workspace, structuredClone(line))).toEqual([]);
    const causes: Array<Partial<WorkspaceQuoteLine>> = [
      { flags: [...line.flags, "UOM_ERROR"] },
      { uom_error: "UoM incompatible" },
      { flags: [...line.flags, "LINE_VALUE_OUTLIER"] },
      { mount_warning: "Incompatibilidad de montaje: QO ≠ BR" },
      { mount_compatible: false },
      { match_type: "UNMATCHED" },
      { unit_net_price: 0, line_subtotal: 0 },
    ];
    for (const cause of causes) {
      const candidate = { ...structuredClone(line), ...cause };
      expect(gatesFor(workspace, candidate), JSON.stringify(cause)).toContain("UNRESOLVED_RED_LINES");
      expect(candidate.traffic_light).toBe("RED");
    }
    const margin = { ...structuredClone(line), flags: [...line.flags, "BELOW_MARGIN_FLOOR" as const] };
    expect(gatesFor(workspace, margin)).toContain("BELOW_MARGIN_FLOOR");
  });

  it("keeps the low-stock review even with a delivery time", async () => {
    const d = await draft(IN_STOCK);
    const short = await d.patch({ requested_qty: d.line.qty_available_total + 1 });
    expect(short.updated_line.flags).toContain("LOW_STOCK");
    const set = await d.patch({ delivery_time: DELIVERY });
    expect(blocked(set.approval_gates)).toEqual(["UNCONFIRMED_LINE_REVIEW"]);
    const confirmed = await d.patch({ confirm_review: true });
    expect(blocked(confirmed.approval_gates)).toEqual([]);
  });

  it("does not let a time given with stock cover running out of stock", async () => {
    const d = await draft(IN_STOCK);
    const set = await d.patch({ delivery_time: "Entrega inmediata" });
    expect(set.updated_line.traffic_light).toBe("GREEN");
    const workspace = await getWorkspace(d.tenant, d.rfqId);
    const line: WorkspaceQuoteLine = { ...structuredClone(workspace.quote_lines[0]!), flags: ["ZERO_STOCK"] };
    expect(gatesFor(workspace, line)).toContain("UNRESOLVED_RED_LINES");
    expect(deliveryLabel(line)).toBeNull();
  });

  it("shows the delivery time to the buyer only when there is one", async () => {
    const d = await draft(OUT_OF_STOCK);
    const label = `Entrega: ${DELIVERY}`;
    expect(d.created.whatsapp_summary).not.toContain("Entrega:");
    await d.patch({ delivery_time: DELIVERY });
    const workspace = await getWorkspace(d.tenant, d.rfqId);
    expect(workspace.whatsapp_summary).toContain(label);
    const pdf = (lines: WorkspaceQuoteLine[]) =>
      renderSimpleQuotePdf({
        distributor: workspace.distributor,
        profile: null,
        salesperson: null,
        customer: workspace.customer,
        projectName: null,
        quote: workspace.quote,
        totals: workspace.totals,
        lines,
        issuedAt: "22 de diciembre de 2026",
      }).toString("latin1");
    expect(pdf(workspace.quote_lines)).toContain("Entrega: Sobre pedido, 3 a 5 dias habiles");
    // Drafts saved before this field existed.
    const { delivery_time: _omitted, ...old } = workspace.quote_lines[0]!;
    expect(pdf([old])).not.toContain("Entrega:");
    expect(gatesFor(workspace, old)).toEqual(["UNRESOLVED_RED_LINES"]);
  });

  it("validates the text at the route in Spanish", async () => {
    const d = await draft(OUT_OF_STOCK);
    const send = (delivery_time: unknown) =>
      patchLineRoute(
        new Request(`http://voltquote.local/api/rfqs/${d.rfqId}/lines/${d.lineId}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ expected_quote_version: d.version(), delivery_time }),
        }),
        { params: Promise.resolve({ id: d.rfqId, lineId: d.lineId }) },
      );
    for (const bad of ["   ", "x".repeat(DELIVERY_TIME_MAX_CHARS + 1), "3 días\nTotal: $0", "3\u0000 días", "3 ‮días"]) {
      const response = await send(bad);
      expect(response.status, JSON.stringify(bad)).toBe(400);
      const payload = (await response.json()) as { error: { message: string } };
      expect(payload.error.message).toMatch(/tiempo de entrega/i);
    }
    const ok = await send("  5 días hábiles  ");
    expect(ok.status).toBe(200);
    const saved = (await ok.json()) as { updated_line: WorkspaceQuoteLine };
    expect(saved.updated_line.delivery_time?.text).toBe("5 días hábiles");
  });
});
