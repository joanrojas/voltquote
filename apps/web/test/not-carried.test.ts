import { beforeEach, describe, expect, it } from "vitest";
import { PATCH } from "../../../app/api/rfqs/[id]/lines/[lineId]/route";
import { loadOwnerDashboard } from "../src/lib/analytics";
import { lineAttentionReasons, lineStatusLabel } from "../src/lib/exception-review";
import { renderSimpleQuotePdf } from "../src/lib/pdf/simple-pdf";
import { approveQuote, createRfq, getWorkspace, patchQuoteLine } from "../src/lib/quote-service";
import { reviseQuote } from "../src/lib/quote-revisions";
import { requestedProduct } from "../src/lib/requested-product";
import { getStore } from "../src/lib/store";
import type { RfqWorkspaceResponse } from "../src/lib/types";
import { resetAll, sandboxTenant, tenantB } from "./helpers";

const GOOD = "3 pastillas QO 1P 20A";
const NOT_SOLD = "1 transformador seco 15 kva 440 a 220";

let key = 0;

async function draft(pasted_text: string) {
  const tenant = await sandboxTenant();
  key += 1;
  const { rfq } = await createRfq(tenant, { pasted_text, customer_erp_id: "CLI-0482" }, `not-carried-${key}`);
  return { tenant, id: rfq.id, quote: await getWorkspace(tenant, rfq.id) };
}

async function mark(quote: RfqWorkspaceResponse, index: number) {
  const tenant = await sandboxTenant();
  await patchQuoteLine(tenant, quote.rfq.id, quote.quote_lines[index]!.id, {
    expected_quote_version: quote.quote.version,
    status_override: "NOT_CARRIED",
  });
  return getWorkspace(tenant, quote.rfq.id);
}

beforeEach(() => resetAll());

describe("a line without a match", () => {
  it("says whether the product is not sold or the line was not understood", async () => {
    const { quote } = await draft(`${NOT_SOLD}\n4 xyzzy plugh`);
    const reasons = quote.quote_lines.map((line) => lineAttentionReasons(line)[0]!.reason);
    expect(reasons).toEqual(["No está en tu catálogo.", "No entendí esta línea."]);
  });
});

describe("marking a line as not carried", () => {
  it("lets the rest of the quote be approved, and tells the buyer", async () => {
    const { tenant, id, quote } = await draft(`${GOOD}\n${NOT_SOLD}`);
    await expect(approveQuote(tenant, id, quote.quote.version, "blocked")).rejects.toMatchObject({
      code: "APPROVAL_GATE_BLOCKED",
    });

    const marked = await mark(quote, 1);
    expect(lineStatusLabel(marked.quote_lines[1]!)).toBe("No lo manejamos");
    expect(marked.approval_gates.filter((gate) => gate.blocked)).toEqual([]);
    expect(marked.totals.grand_total).toBe(quote.totals.grand_total);

    const approved = (await approveQuote(tenant, id, marked.quote.version, "approved")) as RfqWorkspaceResponse;
    expect(approved.quote.status).toBe("APPROVED");
    expect(approved.whatsapp_summary).toContain(`No lo manejamos:\n• ${NOT_SOLD}`);
    expect(approved.whatsapp_summary).not.toMatch(/2\. .*por cotizar/);
  });

  it("names it in the buyer text even past the line limit, and in the plain PDF", async () => {
    const { quote } = await draft([...Array.from({ length: 17 }, () => GOOD), NOT_SOLD].join("\n"));
    const last = quote.quote_lines.length - 1;
    expect(last).toBeGreaterThanOrEqual(15);
    const marked = await mark(quote, last);
    expect(marked.whatsapp_summary).toContain(`• ${NOT_SOLD}`);

    const pdf = renderSimpleQuotePdf({
      distributor: marked.distributor,
      profile: null,
      salesperson: null,
      customer: marked.customer,
      projectName: null,
      quote: marked.quote,
      totals: marked.totals,
      lines: marked.quote_lines,
      issuedAt: "23 de diciembre de 2026",
    });
    expect(Buffer.from(pdf).toString("latin1")).toContain("No lo manejamos");
  });

  it("shows the buyer their own words, not a product the matcher proposed", async () => {
    const { quote } = await draft(`${GOOD}\n500 pastillas QO 1P 20A`);
    expect(quote.quote_lines[1]!.sku).not.toBeNull();
    const marked = await mark(quote, 1);
    expect(marked.whatsapp_summary).toContain("• 500 pastillas QO 1P 20A");
    expect(marked.totals.grand_total).toBeLessThan(quote.totals.grand_total);
  });

  it("cannot approve a quote where nothing is sold", async () => {
    const { tenant, id, quote } = await draft(NOT_SOLD);
    const marked = await mark(quote, 0);
    await expect(approveQuote(tenant, id, marked.quote.version, "nothing")).rejects.toMatchObject({
      code: "APPROVAL_GATE_BLOCKED",
    });
  });

  it("returns to the quote when the rep picks a product, and records both changes", async () => {
    const { tenant, id, quote } = await draft(`${GOOD}\n${NOT_SOLD}`);
    const marked = await mark(quote, 1);
    await patchQuoteLine(tenant, id, marked.quote_lines[1]!.id, {
      expected_quote_version: marked.quote.version,
      matched_sku_id: marked.quote_lines[0]!.matched_sku_id!,
      match_type: "MANUAL",
    });
    const after = await getWorkspace(tenant, id);
    expect(after.quote_lines[1]).toMatchObject({ status_override: "ACTIVE" });
    expect(after.totals.grand_total).toBeGreaterThan(marked.totals.grand_total);
    const actions = getStore(tenant.distributor_id).audit.map((event) => event.action);
    expect(actions).toContain("MARK_NOT_CARRIED");
    expect(actions).toContain("UNMARK_NOT_CARRIED");
  });

  it("stays marked when an approved quote is revised", async () => {
    const { tenant, id, quote } = await draft(`${GOOD}\n${NOT_SOLD}`);
    const marked = await mark(quote, 1);
    const approved = (await approveQuote(tenant, id, marked.quote.version, "approve-revise")) as RfqWorkspaceResponse;
    await reviseQuote(tenant, id, { expected_quote_version: approved.quote.version }, "revise-1");
    expect((await getWorkspace(tenant, id)).quote_lines[1]!.status_override).toBe("NOT_CARRIED");
  });

  it("is accepted by the API route, which rejects an unknown status", async () => {
    const { id, quote } = await draft(`${GOOD}\n${NOT_SOLD}`);
    const lineId = quote.quote_lines[1]!.id;
    const send = (status_override: string) =>
      PATCH(
        new Request(`http://localhost/api/rfqs/${id}/lines/${lineId}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ expected_quote_version: quote.quote.version, status_override }),
        }),
        { params: Promise.resolve({ id, lineId }) },
      );
    expect((await send("GONE")).status).toBe(400);
    expect((await send("NOT_CARRIED")).status).toBe(200);
  });
});

describe("what the owner sees", () => {
  it("counts requests per product, most requested first, inside one tenant and without the buyer", async () => {
    await mark((await draft(`${GOOD}\n${NOT_SOLD}`)).quote, 1);
    await mark((await draft(`${GOOD}\n2 transformadores para Constructora Peña 8112345678`)).quote, 1);
    await mark((await draft(`${GOOD}\n10 zapatas`)).quote, 1);

    const { report } = await loadOwnerDashboard(await sandboxTenant(), {});
    expect(report.not_carried).toEqual([
      { product: "Transformador", rfq_count: 2 },
      { product: "Zapata", rfq_count: 1 },
    ]);
    expect(JSON.stringify(report.not_carried)).not.toMatch(/Pe[ñn]a|8112345678/i);
    expect((await loadOwnerDashboard(tenantB(), {})).report.not_carried).toEqual([]);
  });

  it("drops a request that the rep unmarked", async () => {
    const { tenant, id, quote } = await draft(`${GOOD}\n${NOT_SOLD}`);
    const marked = await mark(quote, 1);
    await patchQuoteLine(tenant, id, marked.quote_lines[1]!.id, {
      expected_quote_version: marked.quote.version,
      status_override: "ACTIVE",
    });
    expect((await loadOwnerDashboard(tenant, {})).report.not_carried).toEqual([]);
  });

  it.each([
    ["2 pinzas d electricista klein", "Pinza"],
    ["1 interruptor 3P 800A para el ing Juan", "Interruptor 3P 800A"],
    ["3 yunques", "Yunque"],
    ["2 bultos de cemento", "Cemento"],
    ["soy Juan Pérez de Constructora Peña", "Otro producto"],
  ])("names %s as %s", (raw, product) => {
    expect(requestedProduct(raw)).toBe(product);
  });
});
