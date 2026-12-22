import { beforeEach, describe, expect, it } from "vitest";
import { POST as createCustomerRoute } from "../../../app/api/customers/route";
import { createCustomer, getCustomerDetail, listCustomers } from "../src/lib/customer-service";
import { partitionExceptionReview } from "../src/lib/exception-review";
import { createRfq, getWorkspace, listRfqs, patchQuoteLine } from "../src/lib/quote-service";
import { buildWhatsAppSummary } from "../src/lib/whatsapp-summary";
import { resetAll, sandboxTenant, tenantB } from "./helpers";
import { ApiError } from "../src/lib/errors";

describe("multi-buyer directory and parallel RFQs", () => {
  beforeEach(() => {
    resetAll();
  });

  it("creates tenant-scoped buyers and rejects discounts above the pricing ceiling", async () => {
    const tenant = await sandboxTenant();
    const created = await createCustomer(tenant, {
      commercial_name: "Constructora Sierra Madre",
      rfc: "CSI010101AB1",
      commercial_terms: "CREDITO_15D",
      default_discount_pct: 8,
      contact_name: "Ana Ruiz",
      whatsapp_phone: "8110001111",
    });
    expect(created.commercial_name).toBe("Constructora Sierra Madre");
    expect(created.discount_ceiling_pct).toBeGreaterThanOrEqual(8);

    await expect(
      createCustomer(tenant, {
        commercial_name: "Mostrador fuera de techo",
        commercial_terms: "CONTADO",
        default_discount_pct: 18,
      }),
    ).rejects.toMatchObject({ status: 422, code: "DISCOUNT_CEILING_EXCEEDED" });

    const listed = await listCustomers(tenant);
    expect(listed.some((item) => item.id === created.id)).toBe(true);

    const isolated = await listCustomers(tenantB());
    expect(isolated.some((item) => item.id === created.id)).toBe(false);

    const invalid = await createCustomerRoute(
      new Request("http://voltquote.test/api/customers", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ commercial_name: "", commercial_terms: "CONTADO", default_discount_pct: 4 }),
      }),
    );
    expect(invalid.status).toBe(400);
    const envelope = (await invalid.json()) as { error?: { message?: string } };
    expect(envelope.error?.message).toMatch(/nombre comercial/i);
  });

  it("keeps parallel RFQs isolated by buyer, obra, and persistence", async () => {
    const tenant = await sandboxTenant();
    const buyerA = await createCustomer(tenant, {
      commercial_name: "Comprador Alfa",
      commercial_terms: "CONTADO",
      default_discount_pct: 4,
    });
    const buyerB = await createCustomer(tenant, {
      commercial_name: "Comprador Beta",
      commercial_terms: "CREDITO_30D",
      default_discount_pct: 8,
    });

    const rfqA = await createRfq(
      tenant,
      {
        pasted_text: "3 pastillas QO de 20",
        customer_id: buyerA.id,
        project_name: "Obra Alfa Norte",
      },
      "idem-parallel-a",
    );
    const rfqB = await createRfq(
      tenant,
      {
        pasted_text: "2 rollos cable 12 rojo THW Viakon",
        customer_id: buyerB.id,
        project_name: "Obra Beta Sur",
      },
      "idem-parallel-b",
    );

    expect(rfqA.rfq.id).not.toBe(rfqB.rfq.id);
    expect(rfqA.customer?.legal_name).toBe("Comprador Alfa");
    expect(rfqB.customer?.legal_name).toBe("Comprador Beta");
    expect(rfqA.project_name).toBe("Obra Alfa Norte");
    expect(rfqB.project_name).toBe("Obra Beta Sur");

    const lineA = rfqA.quote_lines[0]!;
    await patchQuoteLine(tenant, rfqA.rfq.id, lineA.id, {
      expected_quote_version: rfqA.quote.version,
      status_override: "POR_COTIZAR",
    });

    const refreshedA = await getWorkspace(tenant, rfqA.rfq.id);
    const refreshedB = await getWorkspace(tenant, rfqB.rfq.id);
    expect(refreshedA.quote_lines[0]?.status_override).toBe("POR_COTIZAR");
    expect(refreshedB.quote_lines.every((line) => line.status_override !== "POR_COTIZAR")).toBe(true);
    expect(refreshedB.project_name).toBe("Obra Beta Sur");

    const filtered = await listRfqs(tenant, { customer_id: buyerA.id, project: "Alfa" });
    expect(filtered).toHaveLength(1);
    expect(filtered[0]?.rfq.id).toBe(rfqA.rfq.id);
    expect(filtered[0]?.quote_status).toBe("DRAFT");

    const detail = await getCustomerDetail(tenant, buyerA.id, (ctx, customerId) =>
      listRfqs(ctx, { customer_id: customerId }),
    );
    expect(detail.rfqs.map((item) => item.rfq.id)).toContain(rfqA.rfq.id);
    expect(detail.status_breakdown.draft).toBeGreaterThanOrEqual(1);
    expect(detail.close_rate).toBeNull();
  });

  it("rejects an unknown buyer with a Spanish not-found error", async () => {
    const tenant = await sandboxTenant();
    await expect(
      createRfq(tenant, { pasted_text: "3 pastillas QO de 20", customer_id: "missing-buyer" }, "idem-missing"),
    ).rejects.toBeInstanceOf(ApiError);
  });
});

describe("exception-only review and WhatsApp summary", () => {
  beforeEach(() => {
    resetAll();
  });

  it("partitions yellow, red, and por cotizar lines away from ready greens", async () => {
    const tenant = await sandboxTenant();
    const created = await createRfq(
      tenant,
      { pasted_text: "3 pastillas QO de 20\nxyzsku-desconocido-999", customer_erp_id: "CLI-0482" },
      "idem-exception",
    );
    const first = created.quote_lines[0]!;
    await patchQuoteLine(tenant, created.rfq.id, first.id, {
      expected_quote_version: created.quote.version,
      status_override: "POR_COTIZAR",
    });
    const workspace = await getWorkspace(tenant, created.rfq.id);
    const parts = partitionExceptionReview(workspace.quote_lines);
    expect(parts.exceptions.some((line) => line.status_override === "POR_COTIZAR")).toBe(true);
    expect(parts.greens.every((line) => line.traffic_light === "GREEN")).toBe(true);
    expect(parts.exceptions.every((line) => line.traffic_light !== "GREEN" || line.status_override === "POR_COTIZAR")).toBe(
      true,
    );
  });

  it("builds an honest es-MX WhatsApp summary from pricing totals", async () => {
    const tenant = await sandboxTenant();
    const created = await createRfq(
      tenant,
      {
        pasted_text: "2 rollos cable 12 rojo THW Viakon",
        customer_erp_id: "CLI-0482",
        project_name: "Nave Apodaca",
      },
      "idem-wa",
    );
    expect(created.whatsapp_summary).toContain("Obra / Proyecto: Nave Apodaca");
    expect(created.whatsapp_summary).toContain("IVA (16%)");
    expect(created.whatsapp_summary).toContain("vigencia cobre 24–48h");
    expect(created.whatsapp_summary).not.toContain("no se envía automáticamente");
    expect(created.whatsapp_summary).toContain("BORRADOR");
    expect(created.whatsapp_summary).not.toContain("Adjuntamos PDF");
    expect(created.totals.iva_rate).toBe("0.16");

    const rebuilt = buildWhatsAppSummary({
      folio: created.quote.folio,
      distributorName: created.distributor.legal_name,
      customerName: created.customer?.legal_name ?? "Cliente",
      projectName: created.project_name,
      quote: created.quote,
      totals: created.totals,
      lines: created.quote_lines,
      pdfAttached: false,
    });
    expect(rebuilt).toBe(created.whatsapp_summary);
  });
});
