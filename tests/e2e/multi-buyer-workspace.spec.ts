import { expect, test } from "@playwright/test";
import { apiJson, waitForInbox } from "./helpers";

test.describe("Multi-buyer parallel RFQ workspace", () => {
  test("creates buyers, parallel RFQs with obra, and filters the inbox", async ({ page, request }) => {
    const buyerA = await apiJson<{ id: string; commercial_name: string }>(request, "/api/customers", {
      method: "POST",
      headers: { "content-type": "application/json" },
      data: {
        commercial_name: `E2E Alfa ${Date.now()}`,
        commercial_terms: "CONTADO",
        default_discount_pct: 4,
      },
    });
    expect(buyerA.status).toBe(201);

    const buyerB = await apiJson<{ id: string; commercial_name: string }>(request, "/api/customers", {
      method: "POST",
      headers: { "content-type": "application/json" },
      data: {
        commercial_name: `E2E Beta ${Date.now()}`,
        commercial_terms: "CREDITO_30D",
        default_discount_pct: 8,
      },
    });
    expect(buyerB.status).toBe(201);

    const rfqA = await apiJson<{ rfq: { id: string }; quote: { folio: string } }>(request, "/api/rfqs", {
      method: "POST",
      headers: { "Idempotency-Key": `e2e-buyer-a-${Date.now()}`, "content-type": "application/json" },
      data: {
        pasted_text: "3 pastillas QO de 20",
        customer_id: buyerA.body.id,
        project_name: "Obra E2E Alfa",
      },
    });
    expect(rfqA.status).toBe(201);

    const rfqB = await apiJson<{ rfq: { id: string } }>(request, "/api/rfqs", {
      method: "POST",
      headers: { "Idempotency-Key": `e2e-buyer-b-${Date.now()}`, "content-type": "application/json" },
      data: {
        pasted_text: "2 rollos cable 12 rojo THW Viakon",
        customer_id: buyerB.body.id,
        project_name: "Obra E2E Beta",
      },
    });
    expect(rfqB.status).toBe(201);
    expect(rfqA.body.rfq.id).not.toBe(rfqB.body.rfq.id);

    await waitForInbox(page);
    await page.getByRole("button", { name: "Todos", exact: true }).click();
    await page.getByTestId("quote-queue").getByLabel("Comprador", { exact: true }).selectOption(buyerA.body.id);
    await expect(page.getByRole("cell", { name: "Obra E2E Alfa", exact: true })).toBeVisible();
    await expect(page.getByRole("cell", { name: "Obra E2E Beta", exact: true })).toHaveCount(0);

    await page.getByPlaceholder("Buscar Obra / Proyecto").fill("Obra E2E Alfa");
    await expect(page.locator("table tbody").getByText(buyerA.body.commercial_name)).toBeVisible();

    await page.getByRole("button", { name: "Borrador" }).click();
    await expect(page.getByRole("cell", { name: "Obra E2E Alfa", exact: true })).toBeVisible();

    await page.goto(`/clientes/${buyerA.body.id}`);
    await expect(page.getByRole("heading", { name: buyerA.body.commercial_name })).toBeVisible();
    await expect(page.getByRole("cell", { name: "Obra E2E Alfa", exact: true })).toBeVisible();
    await expect(page.getByText(/RFQs:/)).toBeVisible();
  });

  test("defaults to exception-only review and copies an honest WhatsApp summary", async ({ page, request }) => {
    const created = await apiJson<{
      rfq: { id: string };
      quote: { version: number };
      quote_lines: Array<{ id: string; traffic_light: string; status_override: string }>;
      whatsapp_summary: string | null;
      totals: { subtotal: number; iva_amount: number; grand_total: number };
    }>(request, "/api/rfqs", {
      method: "POST",
      headers: { "Idempotency-Key": `e2e-exception-${Date.now()}`, "content-type": "application/json" },
      data: {
        pasted_text: "3 pastillas QO de 20\nxyzsku-desconocido-999\n100 metros del cable 12 negro THW Condumex rollo 100m",
        customer_erp_id: "CLI-0482",
        project_name: "Obra Exception E2E",
      },
    });
    expect(created.status).toBe(201);
    expect(created.body.whatsapp_summary).toBeTruthy();

    await page.goto(`/rfqs/${created.body.rfq.id}`);
    await expect(page.getByRole("button", { name: /^Excepciones \(/ })).toBeVisible();
    await expect(page.getByText("Obra: Obra Exception E2E")).toBeVisible();

    const greenToggle = page.getByRole("button", { name: /Ver \d+ líneas? verdes? listas?/ });
    if (await greenToggle.count()) {
      await expect(greenToggle).toBeVisible();
      const greenSku = page.locator("table tbody tr").filter({ hasText: "Desc." });
      const before = await greenSku.count();
      await greenToggle.click();
      await expect(page.getByRole("button", { name: "Ocultar líneas verdes listas" })).toBeVisible();
      expect(await greenSku.count()).toBeGreaterThanOrEqual(before);
    }

    await page.getByRole("button", { name: "Copiar para WhatsApp" }).click();
    await expect(page.getByRole("button", { name: "Copiado" })).toBeVisible();
    const clipboard = await page.evaluate(() => navigator.clipboard.readText());
    expect(clipboard).toContain("Obra / Proyecto: Obra Exception E2E");
    expect(clipboard).toContain("IVA (16%)");
    expect(clipboard).toContain("Total:");
    expect(clipboard).toContain("no se envía automáticamente");
    expect(clipboard).not.toMatch(/Cloud API/i);
  });
});
