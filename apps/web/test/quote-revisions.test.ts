import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as addLinesRoute } from "../../app/api/rfqs/[id]/lines/route";
import { PATCH as projectRoute } from "../../app/api/rfqs/[id]/project/route";
import { POST as reviseRoute } from "../../app/api/rfqs/[id]/revisions/route";
import { GET as revisionRoute } from "../../app/api/rfqs/[id]/revisions/[revision]/route";
import { POST as sendRoute } from "../../app/api/rfqs/[id]/send/route";
import { loadOwnerDashboard } from "../src/lib/analytics";
import { exportWonOrder, markQuoteWon } from "../src/lib/erp-order-export";
import { pendingReviewFlags } from "../src/lib/exception-review";
import { loadFollowUp } from "../src/lib/follow-up-service";
import { MAX_SPREADSHEET_ROWS } from "../src/lib/inbound/limits";
import { getLostSalesSummary, markQuoteSent, recordLostSale } from "../src/lib/lost-sales";
import { renderApprovedQuotePdf } from "../src/lib/pdf/render-quote-pdf";
import {
  addQuoteLines,
  getQuoteRevision,
  renameQuoteProject,
  reviseQuote,
  type AddLinesInput,
} from "../src/lib/quote-revisions";
import { isRepAddedLine } from "../src/lib/quote-revision-view";
import {
  approveQuote,
  createRfq,
  getAuditTrail,
  getWorkspace,
  listRfqs,
  patchQuoteLine,
} from "../src/lib/quote-service";
import { loadSandboxCatalog } from "../src/lib/sandbox-data";
import * as storeModule from "../src/lib/store";
import { getStore, hydrateStore, persistStore } from "../src/lib/store";
import type { TenantContext } from "../src/lib/tenant";
import type { RfqWorkspaceResponse } from "../src/lib/types";
import { resetAll, sandboxTenant, tenantB } from "./helpers";

const BUYER = "cust-CLI-0482";
const BREAKER = "3 pastillas QO 1P 20A";
const key = () => crypto.randomUUID();

async function clearGates(tenant: TenantContext, workspace: RfqWorkspaceResponse) {
  let version = workspace.quote.version;
  for (const line of workspace.quote_lines) {
    if (line.status_override !== "ACTIVE") continue;
    const patch = {
      confirm_uom: line.flags.includes("UOM_CONVERTED") || undefined,
      confirm_equivalent_nom_disclaimer:
        line.match_type === "EQUIVALENT" || line.nom_disclaimer_required || undefined,
      confirm_stale_copper: line.flags.includes("STALE_COPPER") || undefined,
      confirm_review: pendingReviewFlags(line).length > 0 || undefined,
    };
    if (!Object.values(patch).some(Boolean)) continue;
    version = (await patchQuoteLine(tenant, workspace.rfq.id, line.id, { expected_quote_version: version, ...patch }))
      .quote_version;
  }
  return version;
}

async function approve(tenant: TenantContext, workspace: RfqWorkspaceResponse) {
  const version = await clearGates(tenant, workspace);
  await approveQuote(tenant, workspace.rfq.id, version, key());
  return getWorkspace(tenant, workspace.rfq.id);
}

function draft(tenant: TenantContext, text = BREAKER, customerId = BUYER) {
  return createRfq(tenant, { pasted_text: text, customer_id: customerId, project_name: "Nave 4" }, key());
}

async function sent(tenant: TenantContext, text = BREAKER) {
  const approved = await approve(tenant, await draft(tenant, text));
  await markQuoteSent(tenant, approved.rfq.id, key());
  return getWorkspace(tenant, approved.rfq.id);
}

function revise(tenant: TenantContext, workspace: RfqWorkspaceResponse, idempotency = key()) {
  return reviseQuote(tenant, workspace.rfq.id, { expected_quote_version: workspace.quote.version }, idempotency);
}

function add(tenant: TenantContext, workspace: RfqWorkspaceResponse, lines: Record<string, unknown>, idempotency = key()) {
  const input = { expected_quote_version: workspace.quote.version, ...lines } as AddLinesInput;
  return addQuoteLines(tenant, workspace.rfq.id, input, idempotency);
}

function request(method: string, body: unknown, idempotency: string | null = key()) {
  return new Request("http://voltquote.local/api/rfqs/x", {
    method,
    headers: { "content-type": "application/json", ...(idempotency ? { "Idempotency-Key": idempotency } : {}) },
    body: JSON.stringify(body),
  });
}

const params = (id: string) => ({ params: Promise.resolve({ id }) });

beforeEach(() => resetAll());
afterEach(() => vi.restoreAllMocks());

describe("adding lines to a draft", () => {
  it("prices a catalog line exactly like the same item in the original request", async () => {
    const tenant = await sandboxTenant();
    const before = await draft(tenant);
    const original = before.quote_lines[0]!;
    const after = await add(tenant, before, {
      source: "CATALOG",
      erp_sku_id: original.matched_sku_id,
      quantity: original.requested_qty,
    });
    const added = after.quote_lines[1]!;
    expect(after.quote_lines).toHaveLength(2);
    expect(added.line_number).toBe(2);
    expect(added.discount_pct).toBeGreaterThan(0);
    expect(added).toMatchObject({
      discount_pct: original.discount_pct,
      unit_net_price: original.unit_net_price,
      line_total: original.line_total,
      min_margin_pct: original.min_margin_pct,
    });
    expect(after.quote.version).toBe(before.quote.version + 1);
    expect(after.totals.subtotal_centavos).toBe(before.totals.subtotal_centavos * 2);
    expect(after.rfq_lines.map(isRepAddedLine)).toEqual([false, true]);
  });

  it("gives typed lines the same match, flags and gates as the intake", async () => {
    const tenant = await sandboxTenant();
    const text = "500 pastillas QO 1P 20A\n7 cosas imposibles zzqx";
    const intake = await draft(tenant, text);
    const after = await add(tenant, await draft(tenant), { source: "TEXT", text });
    const added = after.quote_lines.slice(1);
    expect(added.map((line) => line.line_number)).toEqual([2, 3]);
    for (const [index, line] of added.entries()) {
      const same = intake.quote_lines[index]!;
      expect(line).toMatchObject({
        matched_sku_id: same.matched_sku_id,
        match_type: same.match_type,
        flags: same.flags,
        traffic_light: same.traffic_light,
        line_total: same.line_total,
      });
    }
    expect(after.rfq_lines.slice(1).every(isRepAddedLine)).toBe(true);
    await expect(approveQuote(tenant, after.rfq.id, after.quote.version, key())).rejects.toMatchObject({
      code: "APPROVAL_GATE_BLOCKED",
    });
  });

  it("replays the same key once and rejects a stale version", async () => {
    const tenant = await sandboxTenant();
    const before = await draft(tenant);
    const lines = { source: "TEXT", text: BREAKER };
    await add(tenant, before, lines, "same-key");
    expect((await add(tenant, before, lines, "same-key")).quote_lines).toHaveLength(2);
    await expect(add(tenant, before, lines)).rejects.toMatchObject({ status: 409, code: "STALE_QUOTE_VERSION" });
  });

  it("applies the existing line cap", async () => {
    const tenant = await sandboxTenant();
    const before = await draft(tenant);
    const stored = getStore(tenant.distributor_id).rfqs.get(before.rfq.id)!;
    stored.quote_lines = Array.from({ length: MAX_SPREADSHEET_ROWS }, () => stored.quote_lines[0]!);
    await persistStore(tenant.distributor_id);
    await expect(add(tenant, before, { source: "TEXT", text: BREAKER })).rejects.toMatchObject({ status: 413 });
  });

  it("refuses an approved quote, another tenant, an unknown SKU and a wrong unit", async () => {
    const tenant = await sandboxTenant();
    const open = await draft(tenant);
    const sku = open.quote_lines[0]!.matched_sku_id;
    const lines = { source: "CATALOG", erp_sku_id: sku, quantity: 1 };
    await expect(add(tenantB(), open, lines)).rejects.toMatchObject({ status: 404 });
    await expect(add(tenant, open, { ...lines, erp_sku_id: "NOPE" })).rejects.toMatchObject({ status: 404 });
    await expect(add(tenant, open, { ...lines, uom: "CAR1000" })).rejects.toMatchObject({ status: 422 });
    const approved = await approve(tenant, open);
    await expect(add(tenant, approved, lines)).rejects.toMatchObject({ code: "QUOTE_LOCKED" });
  });

  it("validates the route body in Spanish", async () => {
    const { rfq, quote } = await draft(await sandboxTenant());
    const base = { expected_quote_version: quote.version };
    for (const body of [
      {},
      { ...base, source: "TEXT", text: "   " },
      { ...base, source: "CATALOG", erp_sku_id: "x", quantity: 0 },
      { ...base, source: "CATALOG", erp_sku_id: "x", quantity: "2" },
      { ...base, source: "TEXT", text: BREAKER, extra: true },
    ]) {
      const response = await addLinesRoute(request("POST", body), params(rfq.id));
      expect(response.status).toBe(400);
      const { error } = (await response.json()) as { error: { message: string } };
      expect(error.message).toMatch(/Partidas inválidas|Escribe o pega|mayor a cero/);
    }
    const noKey = await addLinesRoute(request("POST", { ...base, source: "TEXT", text: BREAKER }, null), params(rfq.id));
    expect(noKey.status).toBe(400);
    const ok = await addLinesRoute(request("POST", { ...base, source: "TEXT", text: BREAKER }), params(rfq.id));
    expect(ok.status).toBe(201);
  });
});

describe("renaming the project", () => {
  it("changes a draft, reaches the buyer text and is audited with actor_id", async () => {
    const tenant = await sandboxTenant();
    const before = await draft(tenant);
    const response = await projectRoute(
      request("PATCH", { expected_quote_version: before.quote.version, project_name: "  Torre Norte " }),
      params(before.rfq.id),
    );
    expect(response.status).toBe(200);
    const after = await getWorkspace(tenant, before.rfq.id);
    expect(after.project_name).toBe("Torre Norte");
    expect(after.whatsapp_summary).toContain("Obra / Proyecto: Torre Norte");
    expect(getAuditTrail(tenant.distributor_id).at(-1)).toMatchObject({
      action: "RENAME_PROJECT",
      actor_id: "user:dev",
      payload: { previous_project_name: "Nave 4", project_name: "Torre Norte" },
    });
    const empty = await projectRoute(
      request("PATCH", { expected_quote_version: after.quote.version, project_name: " " }),
      params(before.rfq.id),
    );
    expect(empty.status).toBe(400);
    const approved = await approve(tenant, after);
    await expect(
      renameQuoteProject(tenant, approved.rfq.id, { expected_quote_version: approved.quote.version, project_name: "X" }, key()),
    ).rejects.toMatchObject({ code: "QUOTE_LOCKED" });
  });
});

describe("revising an approved or sent quote", () => {
  it("keeps the approved version unchanged while the revision is edited", async () => {
    const tenant = await sandboxTenant();
    const original = await sent(tenant);
    const revised = await revise(tenant, original);
    expect(revised.quote).toMatchObject({
      status: "DRAFT",
      folio: original.quote.folio,
      approved_by_user_id: null,
      approved_at: null,
      pdf_url: null,
    });
    expect(revised.revision).toBe(2);
    expect(revised.quote.id).not.toBe(original.quote.id);
    expect(revised.whatsapp_summary).toContain(`${original.quote.folio} R2`);
    const stored = getStore(tenant.distributor_id).rfqs.get(original.rfq.id)!;
    expect(stored.sent_at).toBeUndefined();
    expect(stored.credit_hold_ack).toBeNull();

    const frozen = await getQuoteRevision(tenant, original.rfq.id, 1);
    await patchQuoteLine(tenant, original.rfq.id, revised.quote_lines[0]!.id, {
      expected_quote_version: revised.quote.version,
      requested_qty: 9,
    });
    await hydrateStore(tenant.distributor_id);
    expect(await getQuoteRevision(tenant, original.rfq.id, 1)).toEqual(frozen);
    expect(frozen).toMatchObject({
      label: original.quote.folio,
      current_label: `${original.quote.folio} R2`,
      quote: original.quote,
      totals: original.totals,
      approved_by_name: tenant.user.full_name,
      sent_at: expect.any(String),
      customer_name: original.customer!.legal_name,
    });
    expect(frozen.quote_lines).toEqual(
      original.quote_lines.map((line) => ({ ...line, candidate_alternatives: [] })),
    );
  });

  it("reprices with current prices and drops every confirmation", async () => {
    const tenant = await sandboxTenant();
    const text = `${BREAKER}\n100 metros del cable 12 negro THW Condumex rollo 100m`;
    const original = await approve(tenant, await draft(tenant, text, "cust-CLI-0101"));
    const stored = getStore(tenant.distributor_id).rfqs.get(original.rfq.id)!;
    for (const line of stored.quote_lines) {
      line.uom_confirmed_by_user_id = "u";
      line.copper_price_confirmed_at = "2026-12-20T00:00:00.000Z";
      line.margin_approved_by_user_id = "u";
      line.green_confirmed_by_user_id = "u";
      line.equivalent_confirmed_by_user_id = "u";
      line.review_confirmation = { user_id: "u", confirmed_at: "x", sku_code: null, quantity: 1, uom: "PZA", flags: [] };
    }
    await persistStore(tenant.distributor_id);
    const catalog = await loadSandboxCatalog();
    const line = original.quote_lines[0]!;
    const price = catalog.priceBySku.get(line.matched_sku_id!)!;
    const listPrice = price.list_price;
    price.list_price = listPrice * 2;
    try {
      const revised = await revise(tenant, original);
      expect(revised.quote_lines[0]!.unit_list_price).toBeCloseTo(line.unit_list_price * 2, 6);
      expect(revised.totals.grand_total).toBeGreaterThan(original.totals.grand_total);
      for (const next of revised.quote_lines) {
        expect(next).toMatchObject({
          uom_confirmed_by_user_id: null,
          copper_price_confirmed_at: null,
          margin_approved_by_user_id: null,
          green_confirmed_by_user_id: null,
          equivalent_confirmed_by_user_id: null,
          review_confirmation: null,
          approval_snapshot: null,
        });
      }
    } finally {
      price.list_price = listPrice;
    }
  });

  it("keeps a negotiated discount and reports one the rep can no longer give", async () => {
    const tenant = await sandboxTenant();
    const open = await draft(tenant);
    const line = open.quote_lines[0]!;
    const wanted = line.discount_pct + 1;
    await patchQuoteLine(tenant, open.rfq.id, line.id, {
      expected_quote_version: open.quote.version,
      discount_pct: wanted,
    });
    const approved = await approve(tenant, await getWorkspace(tenant, open.rfq.id));
    const kept = await revise(tenant, approved);
    expect(kept.quote_lines[0]).toMatchObject({ discount_pct: wanted, discount_is_manual: true });
    expect(kept.dropped_discount_line_numbers).toEqual([]);

    const again = await approve(tenant, kept);
    getStore(tenant.distributor_id).rfqs.get(open.rfq.id)!.quote_lines[0]!.discount_pct = 90;
    await persistStore(tenant.distributor_id);
    const dropped = await revise(tenant, again);
    expect(dropped.dropped_discount_line_numbers).toEqual([1]);
    expect(dropped.quote_lines[0]).toMatchObject({ discount_pct: line.discount_pct, discount_is_manual: false });
  });

  it("keeps discarded lines discarded and blocks a SKU that left the catalog", async () => {
    const tenant = await sandboxTenant();
    const open = await draft(tenant, `${BREAKER}\n2 contactos duplex Leviton`);
    const { quote_version } = await patchQuoteLine(tenant, open.rfq.id, open.quote_lines[1]!.id, {
      expected_quote_version: open.quote.version,
      discard_line: true,
    });
    expect(quote_version).toBeGreaterThan(open.quote.version);
    const approved = await approve(tenant, await getWorkspace(tenant, open.rfq.id));
    const catalog = await loadSandboxCatalog();
    const removed = approved.quote_lines.map((line) => line.matched_sku_id!);
    const prices = removed.map((id) => catalog.priceBySku.get(id)!);
    removed.forEach((id) => catalog.priceBySku.delete(id));
    try {
      const revised = await revise(tenant, approved);
      expect(revised.quote_lines[0]).toMatchObject({ match_type: "UNMATCHED", traffic_light: "RED", line_total: 0 });
      expect(revised.quote_lines[1]!.status_override).toBe("DISCARDED");
    } finally {
      removed.forEach((id, index) => catalog.priceBySku.set(id, prices[index]!));
    }
  });

  it("needs a new approval and then prints the revision on the PDF and WhatsApp text", async () => {
    const tenant = await sandboxTenant();
    const revised = await revise(tenant, await sent(tenant));
    const id = revised.rfq.id;
    await expect(markQuoteSent(tenant, id, key())).rejects.toMatchObject({ code: "QUOTE_NOT_APPROVED" });
    await expect(renderApprovedQuotePdf(tenant, id, key())).rejects.toMatchObject({ code: "APPROVAL_GATE_BLOCKED" });
    await approve(tenant, revised);
    const pdf = await renderApprovedQuotePdf(tenant, id, key(), 2);
    expect(pdf.filename).toBe(`${revised.quote.folio}-R2.pdf`);
    expect(pdf.whatsapp_summary).toContain(`*Cotización ${revised.quote.folio} R2*`);
  });

  it("blocks drafts, won, exported and lost quotes", async () => {
    const tenant = await sandboxTenant();
    await expect(revise(tenant, await draft(tenant))).rejects.toMatchObject({ code: "QUOTE_NOT_REVISABLE" });

    const won = await sent(tenant);
    await markQuoteWon(tenant, won.rfq.id, key());
    await expect(revise(tenant, await getWorkspace(tenant, won.rfq.id))).rejects.toMatchObject({
      status: 422,
      code: "QUOTE_NOT_REVISABLE",
    });
    await exportWonOrder(tenant, won.rfq.id, "MICROSIP", key());
    const exported = getStore(tenant.distributor_id).rfqs.get(won.rfq.id)!;
    exported.quote = { ...exported.quote, status: "SENT" };
    await persistStore(tenant.distributor_id);
    await expect(revise(tenant, await getWorkspace(tenant, won.rfq.id))).rejects.toMatchObject({
      code: "QUOTE_NOT_REVISABLE",
    });

    const lost = await sent(tenant);
    await recordLostSale(tenant, lost.rfq.id, { scope: "QUOTE", reason: "PRECIO" }, key());
    await expect(revise(tenant, await getWorkspace(tenant, lost.rfq.id))).rejects.toMatchObject({
      code: "QUOTE_NOT_REVISABLE",
    });
  });

  it("stops a tab that still shows the superseded version", async () => {
    const tenant = await sandboxTenant();
    const revised = await revise(tenant, await sent(tenant));
    const id = revised.rfq.id;
    await approve(tenant, revised);
    const stale = await sendRoute(request("POST", { expected_revision: 1 }), params(id));
    expect(stale.status).toBe(409);
    expect(await stale.text()).toContain("QUOTE_SUPERSEDED");
    await expect(markQuoteWon(tenant, id, key(), 1)).rejects.toMatchObject({ code: "QUOTE_SUPERSEDED" });
    await expect(renderApprovedQuotePdf(tenant, id, key(), 1)).rejects.toMatchObject({ code: "QUOTE_SUPERSEDED" });
    expect((await sendRoute(request("POST", { expected_revision: "1" }), params(id))).status).toBe(400);
    expect((await sendRoute(request("POST", { expected_revision: 2 }), params(id))).status).toBe(200);
  });

  it("is idempotent, rejects a stale version and stays inside the tenant", async () => {
    const tenant = await sandboxTenant();
    const original = await sent(tenant);
    const body = { expected_quote_version: original.quote.version };
    const first = await reviseRoute(request("POST", body, "revise-once"), params(original.rfq.id));
    const second = await reviseRoute(request("POST", body, "revise-once"), params(original.rfq.id));
    expect([first.status, second.status]).toEqual([201, 201]);
    expect((await getWorkspace(tenant, original.rfq.id)).revisions).toHaveLength(1);
    await expect(revise(tenant, original)).rejects.toMatchObject({ status: 409, code: "STALE_QUOTE_VERSION" });
    await expect(revise(tenantB(), original)).rejects.toMatchObject({ status: 404 });
    await expect(getQuoteRevision(tenantB(), original.rfq.id, 1)).rejects.toMatchObject({ status: 404 });
    const read = (revision: string) =>
      revisionRoute(new Request("http://voltquote.local/x"), {
        params: Promise.resolve({ id: original.rfq.id, revision }),
      });
    expect((await read("1")).status).toBe(200);
    expect((await read("2")).status).toBe(404);
    expect((await read("abc")).status).toBe(400);
    expect((await reviseRoute(request("POST", {}), params(original.rfq.id))).status).toBe(400);
  });

  it("changes nothing in memory when the write fails", async () => {
    const tenant = await sandboxTenant();
    const original = await sent(tenant);
    const store = getStore(tenant.distributor_id);
    const before = structuredClone({
      rfq: store.rfqs.get(original.rfq.id),
      audit: store.audit,
      keys: [...store.idempotency.keys()],
      revision: store.revision,
    });
    const commit = vi
      .spyOn(storeModule, "commitStoreWith")
      .mockRejectedValue(Object.assign(new Error("db down"), { status: 503 }));
    await expect(revise(tenant, original)).rejects.toMatchObject({ status: 503 });
    expect(commit).toHaveBeenCalledOnce();
    const after = getStore(tenant.distributor_id);
    expect({
      rfq: after.rfqs.get(original.rfq.id),
      audit: after.audit,
      keys: [...after.idempotency.keys()],
      revision: after.revision,
    }).toEqual(before);
  });

  it("loads quotes stored before revisions existed", async () => {
    const tenant = await sandboxTenant();
    const original = await sent(tenant);
    const stored = getStore(tenant.distributor_id).rfqs.get(original.rfq.id)!;
    expect(stored).not.toHaveProperty("revision");
    delete stored.sent_at;
    delete stored.credit_hold_ack;
    await persistStore(tenant.distributor_id);
    const loaded = await getWorkspace(tenant, original.rfq.id);
    expect(loaded).toMatchObject({ revision: 1, revisions: [] });
    await revise(tenant, loaded);
    expect(await getQuoteRevision(tenant, original.rfq.id, 1)).toMatchObject({ sent_at: null });
  });
});

describe("a revised quote counts once", () => {
  it("in the inbox, follow-up and analytics", async () => {
    const tenant = await sandboxTenant();
    const original = await sent(tenant);
    const id = original.rfq.id;
    const query = { range: "all" } as unknown as Parameters<typeof loadOwnerDashboard>[1];
    const before = (await loadOwnerDashboard(tenant, query)).report;
    const listed = async () => (await listRfqs(tenant, {})).filter((item) => item.rfq.id === id);
    const waiting = async () => (await loadFollowUp(tenant)).waiting.filter((item) => item.rfq_id === id);
    expect(await waiting()).toHaveLength(1);

    const revised = await revise(tenant, original);
    expect((await listed()).map((item) => [item.folio, item.quote_status])).toEqual([
      [`${original.quote.folio} R2`, "DRAFT"],
    ]);
    expect(await waiting()).toEqual([]);
    const open = (await loadOwnerDashboard(tenant, query)).report;
    expect(open.rfq_count).toBe(before.rfq_count);
    expect(open.quoted).toEqual(before.quoted);
    expect(open.speed).toEqual(before.speed);
    expect(open.by_status.find((row) => row.status === "SENT")!.quote_count).toBe(
      before.by_status.find((row) => row.status === "SENT")!.quote_count - 1,
    );

    await approve(tenant, revised);
    await markQuoteSent(tenant, id, key(), 2);
    expect((await waiting()).map((item) => item.folio)).toEqual([`${original.quote.folio} R2`]);
    expect((await loadOwnerDashboard(tenant, query)).report.by_status).toEqual(before.by_status);
  });

  it("in lost sales, whether the lost item is quoted again, lost again or left out", async () => {
    const tenant = await sandboxTenant();
    const original = await sent(tenant);
    const id = original.rfq.id;
    const lose = async () => {
      const line = (await getWorkspace(tenant, id)).quote_lines[0]!;
      return recordLostSale(tenant, id, { scope: "LINE", line_id: line.id, reason: "PRECIO" }, key());
    };
    const total = async () => (await getLostSalesSummary(tenant)).total_lost_centavos;
    const { event } = await lose();
    expect(await total()).toBe(event.lost_amount_centavos);

    const revised = await revise(tenant, original);
    expect(await total()).toBe(0);
    await approve(tenant, revised);
    await markQuoteSent(tenant, id, key());
    await lose();
    expect(await total()).toBe(event.lost_amount_centavos);

    const third = await revise(tenant, await getWorkspace(tenant, id));
    await patchQuoteLine(tenant, id, third.quote_lines[0]!.id, {
      expected_quote_version: third.quote.version,
      discard_line: true,
    });
    expect(await total()).toBe(event.lost_amount_centavos);
    const query = { range: "all" } as unknown as Parameters<typeof loadOwnerDashboard>[1];
    expect((await loadOwnerDashboard(tenant, query)).report.lost).toMatchObject({
      total_centavos: event.lost_amount_centavos,
      event_count: 1,
    });
  });
});

describe("the automatic reopen for stale copper", () => {
  it("is a revision too, and a failed write leaves the approval in place", async () => {
    const tenant = await sandboxTenant();
    const approved = await approve(tenant, await draft(tenant, "100 metros del cable 12 negro THW Condumex rollo 100m", "cust-CLI-0101"));
    const id = approved.rfq.id;
    const copper = approved.quote_lines.find((line) => line.is_copper_indexed)!;
    const price = (await loadSandboxCatalog()).priceBySku.get(copper.matched_sku_id!)!;
    const updatedAt = price.price_updated_at;
    price.price_updated_at = "2026-01-01T00:00:00.000Z";
    try {
      for (const line of getStore(tenant.distributor_id).rfqs.get(id)!.quote_lines) line.copper_price_confirmed_at = null;
      await persistStore(tenant.distributor_id);
      const before = structuredClone(getStore(tenant.distributor_id).rfqs.get(id));
      const commit = vi.spyOn(storeModule, "commitStoreWith").mockRejectedValueOnce(new Error("db down"));
      await expect(markQuoteSent(tenant, id, key())).rejects.toThrow("db down");
      expect(getStore(tenant.distributor_id).rfqs.get(id)).toEqual(before);
      commit.mockRestore();

      await expect(markQuoteSent(tenant, id, key())).rejects.toMatchObject({
        code: "EXPIRED_COPPER_TTL",
        message: expect.stringContaining(`${approved.quote.folio} R2`),
      });
      const reopened = await getWorkspace(tenant, id);
      expect(reopened).toMatchObject({ revision: 2, quote: { status: "DRAFT", approved_at: null } });
      expect((await getQuoteRevision(tenant, id, 1)).quote).toMatchObject({
        status: "APPROVED",
        grand_total: approved.quote.grand_total,
      });
      expect(getAuditTrail(tenant.distributor_id).at(-1)).toMatchObject({
        action: "REOPEN_QUOTE",
        payload: { reason: "EXPIRED_COPPER_TTL", line_ids: [copper.id] },
      });
    } finally {
      price.price_updated_at = updatedAt;
    }
  });
});
