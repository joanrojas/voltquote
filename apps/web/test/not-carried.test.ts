import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { QuoteWorkbench } from "../src/components/rfq/quote-workbench";
import { loadOwnerDashboard } from "../src/lib/analytics";
import { evaluateApprovalGates, gatesAreClear } from "../src/lib/approval-gates";
import { lineAttentionReasons } from "../src/lib/exception-review";
import { isLiveLine } from "../src/lib/exception-review";
import { isNotCarriedLine, lineInTrafficLane, requestedProduct, unmatchedKind } from "../src/lib/not-carried";
import { renderSimpleQuotePdf } from "../src/lib/pdf/simple-pdf";
import { WHATSAPP_MAX_LINES } from "../src/lib/whatsapp-summary";
import { approveQuote, createRfq, getWorkspace, patchQuoteLine, searchCatalog } from "../src/lib/quote-service";
import { getStore, persistStore } from "../src/lib/store";
import type { RfqWorkspaceResponse } from "../src/lib/types";
import { resetAll, sandboxTenant, tenantB } from "./helpers";

const route = vi.hoisted(() => ({ id: "" }));
vi.mock("next/navigation", () => ({
  useParams: () => ({ id: route.id }),
  useRouter: () => ({ push: () => undefined }),
}));

const PRICED = "3 pastillas QO 1P 20A";
const NOT_SOLD = "1 transformador 45 kva";
const UNREAD = "lorem ipsum dolor";

function render(element: ReactElement, workspace: RfqWorkspaceResponse): string {
  const client = new QueryClient();
  route.id = workspace.rfq.id;
  client.setQueryData(["rfq", workspace.rfq.id], workspace);
  client.setQueryData(["session"], { sandbox_mode: true });
  return renderToStaticMarkup(createElement(QueryClientProvider, { client }, element));
}

async function confirmPending(tenant: Awaited<ReturnType<typeof sandboxTenant>>, rfqId: string) {
  let workspace = await getWorkspace(tenant, rfqId);
  for (const line of workspace.quote_lines) {
    const patches = [
      line.flags.includes("UOM_CONVERTED") && { confirm_uom: true },
      line.flags.includes("STALE_COPPER") && { confirm_stale_copper: true },
      line.flags.some((flag) => ["AMBIGUOUS_MATCH", "MISSING_SPEC", "POLES_UNCONFIRMED", "LOW_STOCK"].includes(flag)) &&
        line.matched_sku_id && { confirm_review: true },
    ].filter((patch) => patch !== false);
    for (const patch of patches) {
      await patchQuoteLine(tenant, rfqId, line.id, {
        expected_quote_version: workspace.quote.version,
        ...patch,
      });
      workspace = await getWorkspace(tenant, rfqId);
    }
  }
  return workspace;
}

beforeEach(() => resetAll());

describe("not-carried lines", () => {
  it("says whether a line is missing from the catalog or could not be read", async () => {
    const tenant = await sandboxTenant();
    const created = await createRfq(
      tenant,
      { pasted_text: `${PRICED}\n${NOT_SOLD}\n${UNREAD}`, customer_erp_id: "CLI-0482" },
      "nc-copy",
    );
    const missing = created.quote_lines.find((line) => /transformador/i.test(line.raw_text))!;
    const unread = created.quote_lines.find((line) => /lorem ipsum/i.test(line.raw_text))!;
    expect(unmatchedKind(missing, created.rfq_lines.find((line) => line.id === missing.rfq_line_id))).toBe(
      "NOT_IN_CATALOG",
    );
    expect(unmatchedKind(unread, created.rfq_lines.find((line) => line.id === unread.rfq_line_id))).toBe("UNREAD");
    expect(lineAttentionReasons(missing)[0]?.reason).toBe("No está en tu catálogo");
    expect(lineAttentionReasons(unread)[0]?.reason).toBe("No entendí esta línea");

    const markup = render(createElement(QuoteWorkbench), created);
    expect(markup).toContain("No está en tu catálogo");
    expect(markup).toContain("No entendí esta línea");
    expect(markup).toContain("No lo manejamos");
    expect(markup).toContain("busca otro producto en el catálogo");
  });

  it("approves a quote with not-carried lines and still lets the seller pick a catalog product", async () => {
    const tenant = await sandboxTenant();
    const created = await createRfq(
      tenant,
      { pasted_text: `${PRICED}\n${NOT_SOLD}`, customer_erp_id: "CLI-0482" },
      "nc-approve",
    );
    const missing = created.quote_lines.find((line) => line.match_type === "UNMATCHED")!;
    expect(missing.unmatched_kind).toBe("NOT_IN_CATALOG");

    await expect(
      approveQuote(tenant, created.rfq.id, created.quote.version, "nc-approve-blocked"),
    ).rejects.toMatchObject({ code: "APPROVAL_GATE_BLOCKED" });

    const marked = await patchQuoteLine(tenant, created.rfq.id, missing.id, {
      expected_quote_version: created.quote.version,
      mark_not_carried: true,
    });
    expect(marked.updated_line.not_carried).toBe(true);

    const hits = await searchCatalog(tenant, "QO 1P 20A");
    expect(hits.length).toBeGreaterThan(0);

    const ready = await confirmPending(tenant, created.rfq.id);
    expect(gatesAreClear(ready.approval_gates)).toBe(true);
    const approved = (await approveQuote(
      tenant,
      created.rfq.id,
      ready.quote.version,
      "nc-approve-ok",
    )) as RfqWorkspaceResponse;
    expect(approved.quote.status).toBe("APPROVED");
    expect(approved.quote_lines.some((line) => line.not_carried)).toBe(true);

    const again = await createRfq(
      tenant,
      { pasted_text: `${PRICED}\n${NOT_SOLD}`, customer_erp_id: "CLI-0482" },
      "nc-pick",
    );
    const pickLine = again.quote_lines.find((line) => line.match_type === "UNMATCHED")!;
    const markedAgain = await patchQuoteLine(tenant, again.rfq.id, pickLine.id, {
      expected_quote_version: again.quote.version,
      mark_not_carried: true,
    });
    const picked = await patchQuoteLine(tenant, again.rfq.id, pickLine.id, {
      expected_quote_version: markedAgain.quote_version,
      matched_sku_id: hits[0]!.erp_sku_id,
      match_type: "MANUAL",
    });
    expect(picked.updated_line.matched_sku_id).toBe(hits[0]!.erp_sku_id);
    expect(picked.updated_line.not_carried).toBeFalsy();
  });

  it("lists not-carried lines as No lo manejamos in the buyer text", async () => {
    const tenant = await sandboxTenant();
    const created = await createRfq(
      tenant,
      { pasted_text: `${PRICED}\n${NOT_SOLD}`, customer_erp_id: "CLI-0482" },
      "nc-buyer",
    );
    const missing = created.quote_lines.find((line) => line.match_type === "UNMATCHED")!;
    await patchQuoteLine(tenant, created.rfq.id, missing.id, {
      expected_quote_version: created.quote.version,
      mark_not_carried: true,
    });
    const ready = await confirmPending(tenant, created.rfq.id);
    const approved = (await approveQuote(
      tenant,
      created.rfq.id,
      ready.quote.version,
      "nc-buyer-approve",
    )) as RfqWorkspaceResponse;
    expect(approved.whatsapp_summary).toContain("No lo manejamos:");
    expect(approved.whatsapp_summary).toMatch(/• .*transformador 45 kva/i);
    expect(approved.whatsapp_summary).not.toMatch(/transformador 45 kva: por cotizar/i);
  });

  it("keeps the not-carried count inside the tenant and without buyer names", async () => {
    const tenant = await sandboxTenant();
    const created = await createRfq(
      tenant,
      { pasted_text: `${PRICED}\n${NOT_SOLD}`, customer_erp_id: "CLI-0482" },
      "nc-count",
    );
    const missing = created.quote_lines.find((line) => line.match_type === "UNMATCHED")!;
    await patchQuoteLine(tenant, created.rfq.id, missing.id, {
      expected_quote_version: created.quote.version,
      mark_not_carried: true,
    });

    const owner = await loadOwnerDashboard(tenant, {});
    expect(owner.report.top_not_carried).toEqual([
      expect.objectContaining({ request_count: 1 }),
    ]);
    expect(owner.report.top_not_carried[0]?.product).toBe("Transformador");
    const serialized = JSON.stringify(owner.report.top_not_carried);
    expect(serialized).not.toMatch(/45 kva|CLI-0482|Tableros|customer|buyer|whatsapp|rfc/i);
    expect(owner.report.top_not_carried[0]).not.toHaveProperty("customer_name");
    expect(owner.report.top_not_carried[0]).not.toHaveProperty("buyer_name");

    const other = tenantB();
    const leaked = getStore(tenant.distributor_id).rfqs.get(created.rfq.id)!;
    getStore(other.distributor_id).rfqs.set(leaked.rfq.id, leaked);
    await persistStore(other.distributor_id);
    const isolated = await loadOwnerDashboard(other, {});
    expect(isolated.report.top_not_carried).toEqual([]);
    expect(isolated.report.rfq_count).toBe(0);
  });

  it("does not mark an unread line as not carried", async () => {
    const tenant = await sandboxTenant();
    const created = await createRfq(
      tenant,
      { pasted_text: `${PRICED}\n${UNREAD}`, customer_erp_id: "CLI-0482" },
      "nc-unread",
    );
    const unread = created.quote_lines.find((line) => /lorem ipsum/i.test(line.raw_text))!;
    await expect(
      patchQuoteLine(tenant, created.rfq.id, unread.id, {
        expected_quote_version: created.quote.version,
        mark_not_carried: true,
      }),
    ).rejects.toMatchObject({ status: 422, code: "LINE_NOT_CARRIED_UNAVAILABLE" });
  });

  it("clears No lo manejamos when the line is marked Por Cotizar, discarded, or unmarked", async () => {
    const tenant = await sandboxTenant();
    const created = await createRfq(
      tenant,
      { pasted_text: `${PRICED}\n${NOT_SOLD}`, customer_erp_id: "CLI-0482" },
      "nc-clear",
    );
    const missing = created.quote_lines.find((line) => line.match_type === "UNMATCHED")!;
    const marked = await patchQuoteLine(tenant, created.rfq.id, missing.id, {
      expected_quote_version: created.quote.version,
      mark_not_carried: true,
    });
    expect(marked.updated_line.not_carried).toBe(true);

    const pending = await patchQuoteLine(tenant, created.rfq.id, missing.id, {
      expected_quote_version: marked.quote_version,
      status_override: "POR_COTIZAR",
    });
    expect(pending.updated_line.status_override).toBe("POR_COTIZAR");
    expect(pending.updated_line.not_carried).toBeFalsy();
    expect(isNotCarriedLine(pending.updated_line)).toBe(false);
    const afterPending = await getWorkspace(tenant, created.rfq.id);
    expect(afterPending.whatsapp_summary).toMatch(/transformador 45 kva.*por cotizar/i);
    expect((await loadOwnerDashboard(tenant, {})).report.top_not_carried).toEqual([]);

    const restored = await patchQuoteLine(tenant, created.rfq.id, missing.id, {
      expected_quote_version: pending.quote_version,
      status_override: "ACTIVE",
    });
    const remarked = await patchQuoteLine(tenant, created.rfq.id, missing.id, {
      expected_quote_version: restored.quote_version,
      mark_not_carried: true,
    });
    const cleared = await patchQuoteLine(tenant, created.rfq.id, missing.id, {
      expected_quote_version: remarked.quote_version,
      mark_not_carried: false,
    });
    expect(cleared.updated_line.not_carried).toBeFalsy();
    expect(cleared.updated_line.status_override).toBe("ACTIVE");

    const markedAgain = await patchQuoteLine(tenant, created.rfq.id, missing.id, {
      expected_quote_version: cleared.quote_version,
      mark_not_carried: true,
    });
    const discarded = await patchQuoteLine(tenant, created.rfq.id, missing.id, {
      expected_quote_version: markedAgain.quote_version,
      discard_line: true,
    });
    expect(discarded.updated_line.status_override).toBe("DISCARDED");
    expect(discarded.updated_line.not_carried).toBeFalsy();
  });

  it("rejects combining No lo manejamos with discard or Por Cotizar", async () => {
    const tenant = await sandboxTenant();
    const created = await createRfq(
      tenant,
      { pasted_text: `${PRICED}\n${NOT_SOLD}`, customer_erp_id: "CLI-0482" },
      "nc-conflict",
    );
    const missing = created.quote_lines.find((line) => line.match_type === "UNMATCHED")!;
    await expect(
      patchQuoteLine(tenant, created.rfq.id, missing.id, {
        expected_quote_version: created.quote.version,
        mark_not_carried: true,
        discard_line: true,
      }),
    ).rejects.toMatchObject({ status: 400, code: "VALIDATION_ERROR" });
    await expect(
      patchQuoteLine(tenant, created.rfq.id, missing.id, {
        expected_quote_version: created.quote.version,
        mark_not_carried: true,
        status_override: "POR_COTIZAR",
      }),
    ).rejects.toMatchObject({ status: 400, code: "VALIDATION_ERROR" });
    const unchanged = await getWorkspace(tenant, created.rfq.id);
    expect(unchanged.quote.version).toBe(created.quote.version);
    expect(unchanged.quote_lines.find((line) => line.id === missing.id)?.not_carried).toBeFalsy();
  });

  it("restamps unmatched_kind on the PATCH response after the reading is confirmed", async () => {
    const tenant = await sandboxTenant();
    const created = await createRfq(
      tenant,
      { pasted_text: `${PRICED}\n${NOT_SOLD}`, customer_erp_id: "CLI-0482" },
      "nc-reading",
    );
    const missing = created.quote_lines.find((line) => line.match_type === "UNMATCHED")!;
    const stored = getStore(tenant.distributor_id).rfqs.get(created.rfq.id)!;
    const storedLine = stored.quote_lines.find((line) => line.id === missing.id)!;
    storedLine.reading_note = "el renglón se lee con dificultad";
    storedLine.reading_confirmed_by_user_id = null;
    await persistStore(tenant.distributor_id);

    const unread = await getWorkspace(tenant, created.rfq.id);
    expect(unread.quote_lines.find((line) => line.id === missing.id)?.unmatched_kind).toBe("UNREAD");

    const confirmed = await patchQuoteLine(tenant, created.rfq.id, missing.id, {
      expected_quote_version: unread.quote.version,
      confirm_reading: true,
    });
    expect(confirmed.updated_line.reading_confirmed_by_user_id).toBe(tenant.user.id);
    expect(confirmed.updated_line.unmatched_kind).toBe("NOT_IN_CATALOG");
  });

  it("keeps a No lo manejamos line out of the RED lane", async () => {
    const tenant = await sandboxTenant();
    const created = await createRfq(
      tenant,
      { pasted_text: `${PRICED}\n${NOT_SOLD}`, customer_erp_id: "CLI-0482" },
      "nc-lane",
    );
    const missing = created.quote_lines.find((line) => line.match_type === "UNMATCHED")!;
    const marked = await patchQuoteLine(tenant, created.rfq.id, missing.id, {
      expected_quote_version: created.quote.version,
      mark_not_carried: true,
    });
    expect(marked.traffic.red).toBe(0);
    expect(lineInTrafficLane(marked.updated_line, "RED")).toBe(false);
    const workspace = await getWorkspace(tenant, created.rfq.id);
    const carried = workspace.quote_lines.find((line) => line.id === missing.id)!;
    expect(carried.traffic_light).toBe("RED");
    expect(lineInTrafficLane(carried, "RED")).toBe(false);
  });

  it("counts not-carried demand by product kind and never stores the buyer message", async () => {
    const tenant = await sandboxTenant();
    const first = await createRfq(
      tenant,
      { pasted_text: `${PRICED}\n${NOT_SOLD}`, customer_erp_id: "CLI-0482" },
      "nc-kind-1",
    );
    await patchQuoteLine(tenant, first.rfq.id, first.quote_lines.find((line) => line.match_type === "UNMATCHED")!.id, {
      expected_quote_version: first.quote.version,
      mark_not_carried: true,
    });
    const second = await createRfq(
      tenant,
      {
        pasted_text: `${PRICED}\n2 transformadores para Constructora Peña 8112345678`,
        customer_erp_id: "CLI-0482",
      },
      "nc-kind-2",
    );
    const secondMissing = second.quote_lines.find((line) => /transformador/i.test(line.raw_text));
    expect(secondMissing?.match_type).toBe("UNMATCHED");
    await patchQuoteLine(tenant, second.rfq.id, secondMissing!.id, {
      expected_quote_version: second.quote.version,
      mark_not_carried: true,
    });

    const owner = await loadOwnerDashboard(tenant, {});
    expect(owner.report.top_not_carried).toEqual([{ product: "Transformador", request_count: 2 }]);
    expect(JSON.stringify(owner.report.top_not_carried)).not.toMatch(/Pe[ñn]a|8112345678|Constructora/i);
    expect(requestedProduct("2 transformadores para Constructora Peña 8112345678")).toBe("Transformador");
    expect(requestedProduct("soy Juan Pérez de Constructora Peña")).toBe("Otro producto");
  });

  it("keeps not-carried lines in the WhatsApp text past the 15-line limit", async () => {
    const tenant = await sandboxTenant();
    const created = await createRfq(
      tenant,
      {
        pasted_text: [...Array.from({ length: WHATSAPP_MAX_LINES + 2 }, () => PRICED), NOT_SOLD].join("\n"),
        customer_erp_id: "CLI-0482",
      },
      "nc-wa-cap",
    );
    const missing = created.quote_lines.find((line) => line.match_type === "UNMATCHED")!;
    expect(missing.line_number).toBeGreaterThan(WHATSAPP_MAX_LINES);
    await patchQuoteLine(tenant, created.rfq.id, missing.id, {
      expected_quote_version: created.quote.version,
      mark_not_carried: true,
    });
    const ready = await confirmPending(tenant, created.rfq.id);
    const approved = (await approveQuote(
      tenant,
      created.rfq.id,
      ready.quote.version,
      "nc-wa-cap-approve",
    )) as RfqWorkspaceResponse;
    expect(approved.whatsapp_summary).toContain("No lo manejamos:");
    expect(approved.whatsapp_summary).toMatch(/• .*transformador 45 kva/i);
  });

  it("shows not-carried lines on the PDF without a price", async () => {
    const tenant = await sandboxTenant();
    const created = await createRfq(
      tenant,
      { pasted_text: `${PRICED}\n${NOT_SOLD}`, customer_erp_id: "CLI-0482" },
      "nc-pdf",
    );
    const missing = created.quote_lines.find((line) => line.match_type === "UNMATCHED")!;
    await patchQuoteLine(tenant, created.rfq.id, missing.id, {
      expected_quote_version: created.quote.version,
      mark_not_carried: true,
    });
    const workspace = await getWorkspace(tenant, created.rfq.id);
    const pdf = renderSimpleQuotePdf({
      distributor: workspace.distributor,
      profile: null,
      salesperson: null,
      customer: workspace.customer,
      projectName: null,
      quote: workspace.quote,
      totals: workspace.totals,
      lines: workspace.quote_lines,
      issuedAt: "23 de diciembre de 2026",
    });
    const text = Buffer.from(pdf).toString("latin1");
    expect(text).toContain("No lo manejamos");
    expect(text).not.toMatch(/transformador 45 kva.*\$/i);
  });

  it("uses one live-line rule for gates, totals, losses and analytics", async () => {
    const tenant = await sandboxTenant();
    const created = await createRfq(
      tenant,
      { pasted_text: `${PRICED}\n${NOT_SOLD}`, customer_erp_id: "CLI-0482" },
      "nc-live",
    );
    const missing = created.quote_lines.find((line) => line.match_type === "UNMATCHED")!;
    const marked = await patchQuoteLine(tenant, created.rfq.id, missing.id, {
      expected_quote_version: created.quote.version,
      mark_not_carried: true,
    });
    expect(isLiveLine(marked.updated_line)).toBe(false);
    const workspace = await getWorkspace(tenant, created.rfq.id);
    const priced = workspace.quote_lines.find((line) => line.matched_sku_id)!;
    expect(isLiveLine(priced)).toBe(true);
    expect(workspace.totals.grand_total).toBe(created.totals.grand_total);
    expect(workspace.approval_gates.find((gate) => gate.code === "UNRESOLVED_RED_LINES")?.blocked).toBe(false);
  });
});

describe("approval gates for not-carried lines", () => {
  it("clears a red not-carried line when another line is priced", async () => {
    const tenant = await sandboxTenant();
    const created = await createRfq(
      tenant,
      { pasted_text: `${PRICED}\n${NOT_SOLD}`, customer_erp_id: "CLI-0482" },
      "nc-gate",
    );
    const missing = created.quote_lines.find((line) => line.match_type === "UNMATCHED")!;
    const blocked = evaluateApprovalGates(
      created.quote,
      created.quote_lines,
      created.distributor,
      created.actor,
      created.rfq.customer_id,
    );
    expect(blocked.find((gate) => gate.code === "UNRESOLVED_RED_LINES")?.blocked).toBe(true);

    await patchQuoteLine(tenant, created.rfq.id, missing.id, {
      expected_quote_version: created.quote.version,
      mark_not_carried: true,
    });
    const ready = await confirmPending(tenant, created.rfq.id);
    expect(ready.approval_gates.find((gate) => gate.code === "UNRESOLVED_RED_LINES")?.blocked).toBe(false);
  });
});
