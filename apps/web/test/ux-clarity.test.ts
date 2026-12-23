import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import QuotePreviewPage from "../../../app/rfqs/[id]/preview/page";
import { QuoteQueue } from "../src/components/inbox/quote-queue";
import { nextStep, pendingGates } from "../src/components/rfq/next-step";
import { QuoteWorkbench } from "../src/components/rfq/quote-workbench";
import { isDemoViewer } from "../src/lib/demo-mode";
import { demoViewerActor, newDemoActorId } from "../src/lib/demo-session";
import { markQuoteWon } from "../src/lib/erp-order-export";
import { markQuoteSent, recordLostSale } from "../src/lib/lost-sales";
import { formatMxn } from "../src/lib/money";
import { approveQuote, assignQuoteCustomer, createRfq, getWorkspace, patchQuoteLine } from "../src/lib/quote-service";
import type { ApprovalGateResult, RfqWorkspaceResponse } from "../src/lib/types";
import { resetAll, sandboxTenant } from "./helpers";

const route = vi.hoisted(() => ({ id: "" }));
vi.mock("next/navigation", () => ({
  useParams: () => ({ id: route.id }),
  useRouter: () => ({ push: () => undefined }),
}));

const BUYER = "cust-CLI-0482";

function render(element: ReactElement, workspace?: RfqWorkspaceResponse): string {
  const client = new QueryClient();
  if (workspace) {
    route.id = workspace.rfq.id;
    client.setQueryData(["rfq", workspace.rfq.id], workspace);
  }
  return renderToStaticMarkup(createElement(QueryClientProvider, { client }, element));
}

/** Labels of the elements styled as the primary action. */
function primaries(markup: string): string[] {
  return [...markup.matchAll(/<(button|a)\b[^>]*data-variant="primary"[^>]*>(.*?)<\/\1>/gs)].map((match) =>
    match[2]!.replace(/<[^>]+>/g, "").trim(),
  );
}

function expectPrimary(workspace: RfqWorkspaceResponse, workbench: string, preview: string) {
  expect(primaries(render(createElement(QuoteWorkbench), workspace))).toEqual([workbench]);
  expect(primaries(render(createElement(QuotePreviewPage), workspace))).toEqual([preview]);
}

describe("one primary action per quote state", () => {
  beforeEach(() => resetAll());

  it("leads a draft from the buyer to the pending lines and then to the approval", async () => {
    const tenant = await sandboxTenant();
    const created = await createRfq(
      tenant,
      { pasted_text: "500 pastillas QO 1P 20A", customer_unassigned: true },
      "ux-draft",
    );
    const id = created.rfq.id;
    expectPrimary(created, "Asignar cliente", "Ir a asignar cliente");

    const assigned = await assignQuoteCustomer(tenant, id, {
      expected_quote_version: created.quote.version,
      customer_id: BUYER,
    });
    expectPrimary(assigned, "Revisar 1 línea pendiente", "Ir a revisar 1 línea");

    await patchQuoteLine(tenant, id, assigned.quote_lines[0]!.id, {
      expected_quote_version: assigned.quote.version,
      confirm_review: true,
    });
    expectPrimary(await getWorkspace(tenant, id), "Aprobar y Generar Cotización", "Ir a aprobar la cotización");
  });

  it("leads an approved quote to sent, then to its result, then to the order", async () => {
    const tenant = await sandboxTenant();
    const created = await createRfq(tenant, { pasted_text: "3 pastillas QO 1P 20A", customer_id: BUYER }, "ux-won");
    const id = created.rfq.id;
    await approveQuote(tenant, id, created.quote.version, "ux-won-approve");
    expectPrimary(await getWorkspace(tenant, id), "Enviar por WhatsApp", "Enviar por WhatsApp");
    await markQuoteSent(tenant, id, "ux-won-send");
    expectPrimary(await getWorkspace(tenant, id), "Ganada", "Ganada");
    await markQuoteWon(tenant, id, "ux-won-won");
    expectPrimary(await getWorkspace(tenant, id), "Exportar pedido a ERP", "Exportar pedido a ERP");
  });

  it("leads a lost quote back to the inbox", async () => {
    const tenant = await sandboxTenant();
    const created = await createRfq(tenant, { pasted_text: "3 pastillas QO 1P 20A", customer_id: BUYER }, "ux-lost");
    const id = created.rfq.id;
    await approveQuote(tenant, id, created.quote.version, "ux-lost-approve");
    await markQuoteSent(tenant, id, "ux-lost-send");
    await recordLostSale(tenant, id, { scope: "QUOTE", reason: "PRECIO" }, "ux-lost-lost");
    expectPrimary(await getWorkspace(tenant, id), "Volver a la bandeja", "Volver a la bandeja");
  });

  it("asks for lines when none is left and for the credit notice last", () => {
    const gate = (code: string, line_ids: string[] = []) =>
      ({ code, blocked: true, message: code, line_ids }) as ApprovalGateResult;
    const draft = (approval_gates: ApprovalGateResult[], quote_lines: Array<{ id: string; status_override: string }>) =>
      ({ quote: { status: "DRAFT" }, approval_gates, quote_lines }) as unknown as RfqWorkspaceResponse;
    const active = [
      { id: "a", status_override: "ACTIVE" },
      { id: "b", status_override: "ACTIVE" },
    ];

    expect(nextStep(draft([gate("NO_PRICED_LINES")], [{ id: "a", status_override: "DISCARDED" }])).id).toBe("add-lines");
    expect(nextStep(draft([gate("UNRESOLVED_RED_LINES", ["b"]), gate("UNACKNOWLEDGED_UOM", ["b", "a"])], active))).toEqual({
      id: "review-lines",
      lineIds: ["a", "b"],
    });
    const credit = draft([gate("CREDIT_HOLD")], active);
    expect(nextStep(credit).id).toBe("review-credit");
    expect(nextStep(credit, true).id).toBe("approve");
    expect(pendingGates(credit)).toHaveLength(1);
    expect(pendingGates(credit, true)).toHaveLength(0);
  });

  it("shows the grand total once per screen", async () => {
    const tenant = await sandboxTenant();
    const created = await createRfq(
      tenant,
      { pasted_text: "3 pastillas QO 1P 20A\n2 contactos duplex Leviton", customer_id: BUYER },
      "ux-total",
    );
    const total = formatMxn(created.totals.grand_total, created.totals.currency);
    for (const screen of [QuoteWorkbench, QuotePreviewPage]) {
      const markup = render(createElement(screen), created).replace(/<textarea.*?<\/textarea>/gs, "");
      expect(markup.split(total)).toHaveLength(2);
    }
  });
});

describe("demo tools", () => {
  it("appear for the hosted demo login and local development only", () => {
    expect(isDemoViewer(demoViewerActor(newDemoActorId()))).toBe(true);
    expect(isDemoViewer({ actor_id: "user-1", viewer_mode: "local_dev" })).toBe(true);
    expect(isDemoViewer({ actor_id: "user-1", viewer_mode: "hosted" })).toBe(false);
  });

  it("are not rendered in the inbox outside demo mode", () => {
    const demo = render(createElement(QuoteQueue, { demoMode: true }));
    const daily = render(createElement(QuoteQueue, { demoMode: false }));
    for (const marker of ['data-testid="probar-un-ejemplo"', 'data-testid="demo-examples"', "Cargar ejemplo"]) {
      expect(demo).toContain(marker);
      expect(daily).not.toContain(marker);
    }
    expect(daily).toContain('data-testid="intake-panel"');
    expect(daily).not.toMatch(/demo|golden/i);
  });
});
