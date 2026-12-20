import { beforeEach, describe, expect, it } from "vitest";
import { POST as wonRoute } from "../../../app/api/rfqs/[id]/won/route";
import { POST as exportRoute } from "../../../app/api/rfqs/[id]/export/erp/route";
import { approveQuote, createRfq, getWorkspace, patchQuoteLine } from "../src/lib/quote-service";
import { exportTrafficLight, exportWonOrder, markQuoteWon } from "../src/lib/erp-order-export";
import { getAuditTrail } from "../src/lib/quote-service";
import { TENANT_B_ID } from "../src/lib/types";
import { resetAll, sandboxTenant } from "./helpers";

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
    status_override?: "POR_COTIZAR";
    margin_override?: { reason_code: "STRATEGIC_ACCOUNT"; supervisor_pin: string };
  } = { expected_quote_version: version };
  if (line.flags.includes("UOM_CONVERTED")) patch.confirm_uom = true;
  if (line.match_type === "EQUIVALENT") patch.confirm_equivalent_nom_disclaimer = true;
  if (line.flags.includes("STALE_COPPER")) patch.confirm_stale_copper = true;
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
    patch.status_override ||
    patch.margin_override
  ) {
    const updated = await patchQuoteLine(tenant, rfqId, line.id, patch);
    return updated.quote_version;
  }
  return version;
}

async function approvedPricedQuote(text = "3 pastillas QO de 20") {
  process.env.VOLTQUOTE_SUPERVISOR_PIN = TEST_SUPERVISOR_PIN;
  const tenant = await sandboxTenant();
  const created = await createRfq(tenant, { pasted_text: text }, `idem-${crypto.randomUUID()}`);
  let version = created.quote.version;
  for (const line of created.quote_lines) {
    version = await clearLineGates(tenant, created.rfq.id, line, version);
  }
  const approved = await approveQuote(tenant, created.rfq.id, version, `approve-${crypto.randomUUID()}`);
  return { tenant, approved };
}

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
      { pasted_text: "3 pastillas QO de 20\n1 pieza especial sin catalogo XYZ-NO-EXISTE" },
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
    const created = await createRfq(tenant, { pasted_text: "3 pastillas QO de 20" }, "idem-zero-1");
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
