import { beforeEach, describe, expect, it } from "vitest";
import { extractWhatsAppLines } from "@voltquote/ai-matching";
import {
  approveQuote,
  createRfq,
  detectMountWarning,
  getWorkspace,
  listRfqs,
  patchQuoteLine,
  searchCatalog,
} from "../src/lib/quote-service";
import { renderApprovedQuotePdf } from "../src/lib/pdf/render-quote-pdf";
import { goldenRfqId } from "../src/lib/ids";
import { getStore, hydrateStore, resetStore } from "../src/lib/store";
import { resetAll, sandboxTenant } from "./helpers";
import { ApiError } from "../src/lib/errors";

async function clearReadyLines(
  tenant: Awaited<ReturnType<typeof sandboxTenant>>,
  rfqId: string,
) {
  let workspace = await getWorkspace(tenant, rfqId);
  for (const line of workspace.quote_lines) {
    if (line.status_override !== "ACTIVE") continue;
    if (line.flags.includes("UOM_CONVERTED") && !line.uom_confirmed_by_user_id) {
      const patched = await patchQuoteLine(tenant, rfqId, line.id, {
        expected_quote_version: workspace.quote.version,
        confirm_uom: true,
      });
      workspace = await getWorkspace(tenant, rfqId);
      void patched;
    }
    workspace = await getWorkspace(tenant, rfqId);
    const current = workspace.quote_lines.find((l) => l.id === line.id)!;
    if (current.flags.includes("STALE_COPPER") && !current.copper_price_confirmed_at) {
      await patchQuoteLine(tenant, rfqId, current.id, {
        expected_quote_version: workspace.quote.version,
        confirm_stale_copper: true,
      });
    }
    workspace = await getWorkspace(tenant, rfqId);
    const again = workspace.quote_lines.find((l) => l.id === line.id)!;
    if (again.match_type === "EQUIVALENT" && !again.equivalent_confirmed_by_user_id) {
      await patchQuoteLine(tenant, rfqId, again.id, {
        expected_quote_version: workspace.quote.version,
        confirm_equivalent_nom_disclaimer: true,
      });
    }
    workspace = await getWorkspace(tenant, rfqId);
    const latest = workspace.quote_lines.find((l) => l.id === line.id)!;
    if (latest.traffic_light === "RED") {
      await patchQuoteLine(tenant, rfqId, latest.id, {
        expected_quote_version: workspace.quote.version,
        status_override: "POR_COTIZAR",
      });
    }
    workspace = await getWorkspace(tenant, rfqId);
  }
  return getWorkspace(tenant, rfqId);
}

describe("Tier 1/2 E2E defect coverage", () => {
  beforeEach(() => {
    resetAll();
  });

  it("persists deterministic Golden RFQ IDs across reload and deep links", async () => {
    const tenant = await sandboxTenant();
    const inbox = await listRfqs(tenant, {});
    expect(inbox.length).toBeGreaterThanOrEqual(55);
    const first = inbox.find((item) => item.golden_rfq_id === "GOLD-WA-01");
    expect(first?.rfq.id).toBe(goldenRfqId("GOLD-WA-01"));

    const deep = await getWorkspace(tenant, goldenRfqId("GOLD-TRAP-01"));
    expect(deep.golden_rfq_id).toBe("GOLD-TRAP-01");

    resetStore();
    getStore().rfqs.clear();
    await hydrateStore();

    const reloaded = await getWorkspace(tenant, goldenRfqId("GOLD-WA-01"));
    expect(reloaded.rfq.id).toBe(goldenRfqId("GOLD-WA-01"));
    expect(reloaded.quote.folio).toBe("COT-2026-0001");
  });

  it("rejects non-positive quantities and negative discounts", async () => {
    const tenant = await sandboxTenant();
    const created = await createRfq(tenant, { pasted_text: "3 pastillas QO 1P 20A", customer_erp_id: "CLI-0482" }, "idem-bounds");
    const line = created.quote_lines[0]!;
    await expect(
      patchQuoteLine(tenant, created.rfq.id, line.id, {
        expected_quote_version: created.quote.version,
        requested_qty: -1,
      }),
    ).rejects.toMatchObject({ status: 400, code: "VALIDATION_ERROR" });
    await expect(
      patchQuoteLine(tenant, created.rfq.id, line.id, {
        expected_quote_version: created.quote.version,
        discount_pct: -20,
      }),
    ).rejects.toMatchObject({ status: 400, code: "VALIDATION_ERROR" });
  });

  it("parses inline WhatsApp prose and strips chat filler", () => {
    const lines = extractWhatsAppLines(
      "Hola inge, me cotizas urgente para obra: 3 rollos cable thw cal 12 rojo condumex, 4 pastillas qod 20a 1 polo square d, 10 tubos conduit pared delgada 3/4 y 2 contactos duplex leviton blanco. Gracias!",
    );
    expect(lines.length).toBeGreaterThanOrEqual(4);
    expect(lines.some((l) => /hola|gracias|échame|echame/i.test(l.raw_text))).toBe(false);
    expect(lines[0]?.raw_text.toLowerCase()).toContain("cable");

    const trap = extractWhatsAppLines("échame:\n3 pastillitas QO de 20\n50m de poliducto 3/4\ncable 12 rojo THW");
    expect(trap.map((l) => l.raw_text)).toEqual([
      "3 pastillitas QO de 20",
      "50m de poliducto 3/4",
      "cable 12 rojo THW",
    ]);
  });

  it("does not turn échame into a workspace line", async () => {
    const tenant = await sandboxTenant();
    const created = await createRfq(
      tenant,
      { pasted_text: "échame:\n3 pastillitas QO de 20\n5m de poliducto 3/4\ncable 12 rojo THW", customer_erp_id: "CLI-0482" },
      "idem-echame",
    );
    expect(created.quote_lines.some((l) => /échame|echame/i.test(l.raw_text))).toBe(false);
    expect(created.quote_lines.length).toBe(3);
  });

  it("marks Por Cotizar with dashes, undo, header counts, and blocks $0 approval", async () => {
    const tenant = await sandboxTenant();
    const created = await createRfq(tenant, { pasted_text: "3 pastillas QO 1P 20A", customer_erp_id: "CLI-0482" }, "idem-pc-1");
    const line = created.quote_lines[0]!;
    const pending = await patchQuoteLine(tenant, created.rfq.id, line.id, {
      expected_quote_version: created.quote.version,
      status_override: "POR_COTIZAR",
    });
    expect(pending.updated_line.status_override).toBe("POR_COTIZAR");
    const workspace = await getWorkspace(tenant, created.rfq.id);
    expect(workspace.totals.grand_total).toBe(0);
    expect(workspace.approval_gates.find((g) => g.code === "NO_PRICED_LINES")?.blocked).toBe(true);
    await expect(
      approveQuote(tenant, created.rfq.id, workspace.quote.version, "idem-pc-approve"),
    ).rejects.toMatchObject({ status: 422 } satisfies Partial<ApiError>);

    const restored = await patchQuoteLine(tenant, created.rfq.id, line.id, {
      expected_quote_version: workspace.quote.version,
      status_override: "ACTIVE",
    });
    expect(restored.updated_line.status_override).toBe("ACTIVE");
    const after = await getWorkspace(tenant, created.rfq.id);
    expect(after.totals.grand_total).toBeGreaterThan(0);
  });

  it("recalculates qty, UoM, and discount through packages/pricing and clears margin floor", async () => {
    const tenant = await sandboxTenant();
    const created = await createRfq(tenant, { golden_rfq_id: "GOLD-TRAP-16" }, "idem-inline-1");
    const line = created.quote_lines[0]!;
    expect(line.flags).toContain("BELOW_MARGIN_FLOOR");

    const lowered = await patchQuoteLine(tenant, created.rfq.id, line.id, {
      expected_quote_version: created.quote.version,
      discount_pct: 8,
    });
    expect(lowered.updated_line.discount_pct).toBe(8);
    expect(lowered.updated_line.flags).not.toContain("BELOW_MARGIN_FLOOR");
    expect(lowered.updated_line.line_margin_pct).toBeGreaterThanOrEqual(lowered.updated_line.min_margin_pct);

    await expect(
      patchQuoteLine(tenant, created.rfq.id, line.id, {
        expected_quote_version: lowered.quote_version,
        discount_pct: 50,
      }),
    ).rejects.toMatchObject({ code: "DISCOUNT_CEILING_EXCEEDED" });

    const qty = await patchQuoteLine(tenant, created.rfq.id, line.id, {
      expected_quote_version: lowered.quote_version,
      requested_qty: 6,
      requested_uom: "PZA",
    });
    expect(qty.updated_line.requested_qty).toBe(6);
    expect(qty.updated_line.quoted_qty).toBe(6);
  });

  it("finds multi-word catalog queries and returns commercial fields", async () => {
    const tenant = await sandboxTenant();
    const hits = await searchCatalog(tenant, "cable thw");
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0]?.raw_description).toBeTruthy();
    expect(hits[0]?.canonical_brand).toBeTruthy();
    expect(hits[0]?.list_price).toBeGreaterThan(0);

    const color = await searchCatalog(tenant, "THW 12 ROJ");
    expect(color.length).toBeGreaterThan(0);
    expect(color.some((h) => /12/.test(h.raw_description) && /THW/i.test(h.raw_description))).toBe(true);
  });

  it("keeps 1P 20A QO alternatives on 1-pole SKUs and warns on QO vs QP", async () => {
    const tenant = await sandboxTenant();
    const created = await createRfq(tenant, { pasted_text: "pastilla Square D QO 1P 20A", customer_erp_id: "CLI-0482" }, "idem-poles");
    const line = created.quote_lines[0]!;
    expect(line.matched_sku_id).toBe("QO120");
    for (const alt of line.candidate_alternatives.slice(0, 3)) {
      expect(alt.erp_sku_id).not.toMatch(/QO[23]/);
      expect(alt.unit_net_price).toBeGreaterThan(0);
    }

    const trap = await createRfq(tenant, { golden_rfq_id: "GOLD-TRAP-04" }, "idem-mount");
    expect(trap.quote_lines[0]?.mount_warning).toBe("Incompatibilidad de montaje: QO ≠ QP");
    expect(detectMountWarning("si no hay QO 20A ponle una Siemens QP de 20")).toBe(
      "Incompatibilidad de montaje: QO ≠ QP",
    );
  });

  it("flags zero-stock SKUs", async () => {
    const tenant = await sandboxTenant();
    const created = await createRfq(tenant, { golden_rfq_id: "GOLD-TRAP-05" }, "idem-oos");
    const line = created.quote_lines[0]!;
    expect(line.flags.includes("ZERO_STOCK") || line.qty_available_total <= 0).toBe(true);
    expect(line.traffic_light).toBe("RED");
  });

  it("calibrates inbox traffic so Green, Yellow, and Red all appear", async () => {
    const tenant = await sandboxTenant();
    const inbox = await listRfqs(tenant, {});
    const totals = inbox.reduce(
      (acc, item) => ({
        red: acc.red + item.traffic.red,
        yellow: acc.yellow + item.traffic.yellow,
        green: acc.green + item.traffic.green,
      }),
      { red: 0, yellow: 0, green: 0 },
    );
    expect(totals.green).toBeGreaterThan(0);
    expect(totals.yellow).toBeGreaterThan(0);
    expect(totals.red).toBeGreaterThan(0);
    expect(totals.red).toBeLessThan(totals.green + totals.yellow + totals.red);
  });

  it("exports a non-empty PDF and keeps WhatsApp vigencia/PDF wording honest", async () => {
    const tenant = await sandboxTenant();
    const created = await createRfq(
      tenant,
      { pasted_text: "2 rollos cable 12 rojo THW Viakon", customer_erp_id: "CLI-0482" },
      "idem-pdf-copper",
    );
    const ready = await clearReadyLines(tenant, created.rfq.id);
    const approved = await approveQuote(tenant, created.rfq.id, ready.quote.version, "idem-pdf-copper-ok");
    expect(approved.quote.grand_total).toBeGreaterThan(0);
    expect(approved.whatsapp_summary).toContain("vigencia cobre 24–48h");
    expect(approved.whatsapp_summary).not.toContain("Adjuntamos PDF");

    const pdf = await renderApprovedQuotePdf(tenant, created.rfq.id, "idem-pdf-bytes");
    expect(pdf.buffer.subarray(0, 4).toString()).toBe("%PDF");
    expect(pdf.buffer.byteLength).toBeGreaterThan(200);
    expect(pdf.whatsapp_summary).toContain("Adjuntamos PDF");

    const exportEvent = getStore(tenant.distributor_id).audit.find((event) => event.action === "EXPORT_PDF");
    expect(exportEvent?.actor_id).toBe(tenant.actor_id);
    expect(exportEvent?.payload.actor_id).toBe(tenant.actor_id);
    expect(exportEvent?.user_id).toBe(tenant.user.id);
  });
});
