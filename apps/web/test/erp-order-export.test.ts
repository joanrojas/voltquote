import { pendingReviewFlags } from "../src/lib/exception-review";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as wonRoute } from "../../../app/api/rfqs/[id]/won/route";
import { POST as exportRoute } from "../../../app/api/rfqs/[id]/export/erp/route";
import { approveQuote, createRfq, getWorkspace, patchQuoteLine } from "../src/lib/quote-service";
import { exportTrafficLight, exportWonOrder, markQuoteWon } from "../src/lib/erp-order-export";
import { getAuditTrail } from "../src/lib/quote-service";
import { createCustomer } from "../src/lib/customer-service";
import { getStore, idempotencyKey, persistStore, resetStore } from "../src/lib/store";
import { TENANT_B_ID, type StoredRfq } from "../src/lib/types";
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
  opts: { markUnmatchedPorCotizar?: boolean } = {},
) {
  const patch: {
    expected_quote_version: number;
    confirm_uom?: boolean;
    confirm_equivalent_nom_disclaimer?: boolean;
    confirm_stale_copper?: boolean;
    confirm_review?: boolean;
    status_override?: "POR_COTIZAR";
    margin_override?: { reason_code: "STRATEGIC_ACCOUNT"; supervisor_pin: string };
  } = { expected_quote_version: version };
  if (line.flags.includes("UOM_CONVERTED")) patch.confirm_uom = true;
  if (line.match_type === "EQUIVALENT") patch.confirm_equivalent_nom_disclaimer = true;
  if (line.flags.includes("STALE_COPPER")) patch.confirm_stale_copper = true;
  if (pendingReviewFlags(line).length > 0) patch.confirm_review = true;
  if (opts.markUnmatchedPorCotizar && (!line.matched_sku_id || line.traffic_light === "RED") && !line.flags.includes("BELOW_MARGIN_FLOOR")) {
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

async function approvedPricedQuote(text = "3 pastillas QO de 20", customer_id = "cust-CLI-0482") {
  process.env.VOLTQUOTE_SUPERVISOR_PIN = TEST_SUPERVISOR_PIN;
  const tenant = await sandboxTenant();
  const created = await createRfq(tenant, { pasted_text: text, customer_id }, `idem-${crypto.randomUUID()}`);
  let version = created.quote.version;
  for (const line of created.quote_lines) {
    version = await clearLineGates(tenant, created.rfq.id, line, version);
  }
  const approved = await approveQuote(tenant, created.rfq.id, version, `approve-${crypto.randomUUID()}`);
  return { tenant, approved };
}

describe("ERP export safeguards", () => {
  let tenant: Awaited<ReturnType<typeof sandboxTenant>>;
  let fixture: StoredRfq;
  let stored: StoredRfq;
  let rfqId: string;
  const key = "guard-test";

  beforeAll(async () => {
    resetAll();
    tenant = await sandboxTenant();
    const { approved } = await approvedPricedQuote();
    rfqId = approved.rfq.id;
    await markQuoteWon(tenant, rfqId, "won-guard");
    fixture = getStore(tenant.distributor_id).rfqs.get(rfqId)!;
  });

  beforeEach(() => {
    resetStore(tenant.distributor_id);
    resetStore(TENANT_B_ID);
    stored = structuredClone(fixture);
    getStore(tenant.distributor_id).rfqs.set(rfqId, stored);
  });

  function postExport(body: string, idempotency = key) {
    return exportRoute(new Request(`http://voltquote.test/api/rfqs/${rfqId}/export/erp`, {
      method: "POST",
      headers: { "content-type": "application/json", "Idempotency-Key": idempotency },
      body,
    }), { params: Promise.resolve({ id: rfqId }) });
  }

  function exportState(distributorId: string) {
    const store = getStore(distributorId);
    return structuredClone({
      audit: store.audit,
      url: store.rfqs.get(rfqId)?.quote.erp_export_url,
      cache: [...store.idempotency],
      revision: store.revision,
    });
  }

  async function expectBlocked(code: string, status = 422) {
    await persistStore(tenant.distributor_id);
    const before = exportState(tenant.distributor_id);
    const response = await postExport(JSON.stringify({ format: "MICROSIP" }));
    expect(response.status).toBe(status);
    expect(response.headers.has("content-disposition")).toBe(false);
    expect(await response.json()).toMatchObject({ error: { code } });
    expect(exportState(tenant.distributor_id)).toEqual(before);
  }

  it.each(["DRAFT", "APPROVED", "SENT", "LOST"] as const)("rejects %s without writing an export", async (status) => {
    stored.quote.status = status;
    await expectBlocked("QUOTE_NOT_WON");
  });

  it("does not replay a previously cached success for an unconfirmed quote", async () => {
    stored.quote.status = "APPROVED";
    const route = `POST /api/rfqs/${rfqId}/export/erp:MICROSIP`;
    const distributor_id = tenant.distributor_id;
    getStore(distributor_id).idempotency.set(idempotencyKey(distributor_id, route, key), {
      key, route, distributor_id, status: 200, created_at: Date.now(),
      body: { bytes_base64: Buffer.from("stale").toString("base64") },
    });
    await expectBlocked("QUOTE_NOT_WON");
  });

  it("requires the approval identity even after confirmation", async () => {
    stored.quote.approved_by_user_id = null;
    await expectBlocked("APPROVAL_GATE_BLOCKED");
  });

  it("rejects unknown buyers instead of exporting the first catalog customer", async () => {
    stored.rfq.customer_id = "missing-buyer";
    await expectBlocked("CUSTOMER_NOT_RESOLVED");
  });

  it("does not resolve another tenant's RFQ or borrow the demo tenant's buyer", async () => {
    const other = tenantB();
    await persistStore(tenant.distributor_id);
    const attempt = () => exportWonOrder(other, rfqId, "MICROSIP", key);
    await expect(attempt()).rejects.toMatchObject({ status: 404, code: "NOT_FOUND" });
    stored.rfq.distributor_id = TENANT_B_ID;
    stored.quote.distributor_id = TENANT_B_ID;
    getStore(TENANT_B_ID).rfqs.set(rfqId, stored);
    await persistStore(TENANT_B_ID);
    const before = exportState(TENANT_B_ID);
    await expect(attempt()).rejects.toMatchObject({ status: 422, code: "CUSTOMER_NOT_RESOLVED" });
    expect(exportState(TENANT_B_ID)).toEqual(before);
  });

  it("rejects a quote whose distributor differs from its RFQ", async () => {
    stored.quote.distributor_id = TENANT_B_ID;
    await expectBlocked("NOT_FOUND", 404);
  });

  it.each([
    { status_override: "DISCARDED" },
    { status_override: "POR_COTIZAR" },
    { matched_sku_id: null },
    { unit_net_price: 0 },
    { line_total: 0 },
    { sku: null },
  ])("requires an active matched and priced line (%j)", async (patch) => {
    Object.assign(stored.quote_lines[0]!, patch);
    await expectBlocked("NO_PRICED_LINES");
  });

  it("excludes priced discarded and pending lines, and replays a valid export only once", async () => {
    for (const status_override of ["DISCARDED", "POR_COTIZAR"] as const) {
      const line = structuredClone(stored.quote_lines[0]!);
      line.status_override = status_override;
      line.sku!.erp_code = status_override;
      stored.quote_lines.push(line);
    }
    await persistStore(tenant.distributor_id);
    const download = () => exportWonOrder(tenant, rfqId, "MICROSIP", key);
    const artifact = await download();
    const txt = new TextDecoder("windows-1252").decode(artifact.bytes);
    expect(txt).not.toMatch(/DISCARDED|POR_COTIZAR/);
    expect(txt.trim().split("\r\n")).toHaveLength(2);
    const before = exportState(tenant.distributor_id);
    expect(before.audit).toHaveLength(1);
    expect(await download()).toEqual(artifact);
    expect(exportState(tenant.distributor_id)).toEqual(before);
  });

  it("leaves no writes when the connector rejects inconsistent totals", async () => {
    stored.quote.grand_total = 0;
    await expectBlocked("EXPORT_BLOCKED", 409);
  });

  it("validates the JSON shape, format and required idempotency header", async () => {
    for (const body of ["{", "null", "{}", '{"format":["MICROSIP"]}', '{"format":"unsupported"}']) {
      const response = await postExport(body);
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: { code: "VALIDATION_ERROR" } });
    }
    expect((await postExport('{"format":"MICROSIP"}', "")).status).toBe(400);
  });

  it("rejects an unauthenticated hosted viewer before resolving the quote", async () => {
    vi.stubEnv("VERCEL", "1");
    try {
      const response = await postExport('{"format":"MICROSIP"}');
      expect(response.status).toBe(401);
      expect(await response.json()).toMatchObject({ error: { code: "UNAUTHENTICATED" } });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it.each([
    ["microsip-txt", "microsip.txt"],
    ["CONTPAQI_TXT", "contpaqi.txt"],
    ["CONTPAQi Comercial", "contpaqi.txt"],
    ["ASPEL", "aspel.csv"],
    ["ASPEL_SAE_CSV", "aspel.csv"],
  ])("keeps the %s alias", async (format, filename) => {
    await persistStore(tenant.distributor_id);
    const response = await postExport(JSON.stringify({ format }));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-disposition")).toContain(filename);
  });
});

describe("Won quotes and ERP Pedido export", () => {
  beforeEach(() => {
    resetAll();
    process.env.VOLTQUOTE_SUPERVISOR_PIN = TEST_SUPERVISOR_PIN;
  });

  it("downgrades RED to YELLOW only when approved margin is the sole RED cause", () => {
    const base = {
      traffic_light: "RED" as const,
      flags: ["BELOW_MARGIN_FLOOR"] as Array<"BELOW_MARGIN_FLOOR" | "ZERO_STOCK">,
      match_type: "EXACT" as const,
      margin_approved_by_user_id: "sup-1",
    };
    expect(exportTrafficLight(base as never)).toBe("YELLOW");
    expect(
      exportTrafficLight({
        ...base,
        flags: ["BELOW_MARGIN_FLOOR", "ZERO_STOCK"],
      } as never),
    ).toBe("RED");
  });

  it("exports the actual manual buyer's ERP code", async () => {
    const tenant = await sandboxTenant();
    const buyer = await createCustomer(tenant, {
      commercial_name: "Comprador manual",
      commercial_terms: "CONTADO",
      default_discount_pct: 0,
    });
    const { approved } = await approvedPricedQuote("3 pastillas QO de 20", buyer.id);
    await markQuoteWon(tenant, approved.rfq.id, "won-manual");
    const artifact = await exportWonOrder(tenant, approved.rfq.id, "MICROSIP", "exp-manual");
    const row = new TextDecoder("windows-1252").decode(artifact.bytes).split("\r\n")[1]!;
    expect(row.split("\t")[2]).toBe(buyer.erp_customer_id);
  });

  it("marks an approved quote WON and records viewer identity on the AuditEvent", async () => {
    const { tenant, approved } = await approvedPricedQuote();
    const won = await markQuoteWon(tenant, approved.rfq.id, "won-1");
    expect(won).toMatchObject({ status: "WON", rfq_status: "WON" });
    const workspace = await getWorkspace(tenant, approved.rfq.id);
    expect(workspace.quote.status).toBe("WON");
    const event = getAuditTrail(tenant.distributor_id).find((row) => row.action === "MARK_WON");
    expect(event?.user_id).toBe(tenant.user.id);
    expect(event?.actor_id).toBe(tenant.actor_id);
    expect(event?.payload.previous_status).toBe("APPROVED");
    expect(event?.payload.viewer_email).toBe(tenant.user.email);
  });

  it("exports Microsip, CONTPAQi, and Aspel Pedido files and skips Por Cotizar lines", async () => {
    const tenant = await sandboxTenant();
    const created = await createRfq(
      tenant,
      { pasted_text: "3 pastillas QO de 20\n1 pieza especial sin catalogo XYZ-NO-EXISTE", customer_erp_id: "CLI-0482" },
      "idem-mixed-1",
    );
    let version = created.quote.version;
    for (const line of created.quote_lines) {
      version = await clearLineGates(tenant, created.rfq.id, line, version, { markUnmatchedPorCotizar: true });
    }
    const approved = await approveQuote(tenant, created.rfq.id, version, "approve-mixed");
    await markQuoteWon(tenant, approved.rfq.id, "won-mixed");

    const microsip = await exportWonOrder(tenant, approved.rfq.id, "MICROSIP", "exp-micro");
    expect(microsip.filename).toBe(`pedido-${approved.quote.folio}-microsip.txt`);
    const microsipText = new TextDecoder("windows-1252").decode(microsip.bytes);
    expect(microsipText).toContain("FOLIO\tFECHA\tCLAVE_CLIENTE");
    expect(microsipText).toContain(approved.quote.folio);
    expect(microsipText).not.toMatch(/XYZ-NO-EXISTE|timbr|PAC UUID/i);

    const contpaqi = await exportWonOrder(tenant, approved.rfq.id, "CONTPAQI", "exp-contpaqi");
    expect(contpaqi.filename).toBe(`pedido-${approved.quote.folio}-contpaqi.txt`);
    expect(contpaqi.bytes.toString("utf8")).toContain("CCODIGOPRODUCTO");

    const aspel = await exportWonOrder(tenant, approved.rfq.id, "ASPEL_SAE", "exp-aspel");
    expect(aspel.filename).toBe(`pedido-${approved.quote.folio}-aspel.csv`);
    expect(aspel.bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf]))).toBe(true);
    expect(aspel.bytes.subarray(3).toString("utf8")).toContain("CVE_DOC,CVE_CLPV,FECHA_DOC");
    expect(aspel.confirmation).toMatch(/CFDI 4\.0/);
  });

  it("blocks ERP export when every line is Por Cotizar", async () => {
    const tenant = await sandboxTenant();
    const created = await createRfq(tenant, { pasted_text: "3 pastillas QO de 20", customer_erp_id: "CLI-0482" }, "idem-zero-1");
    let version = created.quote.version;
    for (const line of created.quote_lines) {
      const patched = await patchQuoteLine(tenant, created.rfq.id, line.id, {
        expected_quote_version: version,
        status_override: "POR_COTIZAR",
      });
      version = patched.quote_version;
    }
    await expect(approveQuote(tenant, created.rfq.id, version, "approve-zero")).rejects.toMatchObject({
      status: 422,
      code: "APPROVAL_GATE_BLOCKED",
    });
    const workspace = await getWorkspace(tenant, created.rfq.id);
    expect(workspace.approval_gates.find((gate) => gate.code === "NO_PRICED_LINES")?.blocked).toBe(true);
    await expect(exportWonOrder(tenant, created.rfq.id, "MICROSIP", "exp-zero")).rejects.toMatchObject({
      status: 422,
    });
  });

  it("serves won + ERP download routes with Content-Disposition and ignores tenant headers", async () => {
    const { approved } = await approvedPricedQuote();
    const won = await wonRoute(
      new Request(`http://voltquote.test/api/rfqs/${approved.rfq.id}/won`, {
        method: "POST",
        headers: {
          "Idempotency-Key": "api-won-1",
          "x-voltquote-distributor-id": TENANT_B_ID,
        },
      }),
      { params: Promise.resolve({ id: approved.rfq.id }) },
    );
    expect(won.status).toBe(200);
    const wonBody = (await won.json()) as { status: string };
    expect(wonBody.status).toBe("WON");

    const exported = await exportRoute(
      new Request(`http://voltquote.test/api/rfqs/${approved.rfq.id}/export/erp`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Idempotency-Key": "api-exp-1",
          "x-voltquote-distributor-id": TENANT_B_ID,
        },
        body: JSON.stringify({ format: "MICROSIP" }),
      }),
      { params: Promise.resolve({ id: approved.rfq.id }) },
    );
    expect(exported.status).toBe(200);
    expect(exported.headers.get("content-disposition")).toContain(`pedido-${approved.quote.folio}-microsip.txt`);
    const bytes = Buffer.from(await exported.arrayBuffer());
    expect(new TextDecoder("windows-1252").decode(bytes)).toContain(approved.quote.folio);
  });
});
