import { expect, test } from "@playwright/test";
import { apiJson, createTextRfq } from "./helpers";

test.describe("Quote workbench redesign", () => {
  test("renders the industrial BOM review header, table, and server totals", async ({ page }) => {
    await createTextRfq(page, "3 pastillas QO de 20\n100 metros del cable 12 negro THW Condumex rollo 100m");
    await expect(page.getByTestId("quote-workbench")).toBeVisible();
    await expect(page.getByTestId("workbench-header")).toBeVisible();
    await expect(page.getByRole("link", { name: "Bandeja" }).first()).toBeVisible();
    await expect(page.getByText("COT-2026-")).toBeVisible();
    await expect(page.getByText(/Rev\./)).toBeVisible();
    await expect(page.getByTestId("bom-review-table")).toBeVisible();
    await expect(page.getByRole("columnheader", { name: "UoM" })).toBeVisible();
    await expect(page.getByRole("columnheader", { name: "Margen" })).toBeVisible();
    await expect(page.getByTestId("quote-totals-card")).toBeVisible();
    await expect(page.getByTestId("quote-totals-card").getByText("Subtotal")).toBeVisible();
    await expect(page.getByTestId("quote-totals-card").getByText("IVA (16%)")).toBeVisible();
    await expect(page.locator(".money-cell").first()).toBeVisible();
    await expect(page.getByRole("button", { name: "Copiar para WhatsApp" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Descargar PDF" })).toBeVisible();
  });

  test("opens substitute review with NOM-001-SEDE and mount safety cues", async ({ page }) => {
    await createTextRfq(page, "3 pastillas QO de 20");
    await page.getByRole("button", { name: /QO|Sin match|·/ }).first().click();
    await expect(page.getByRole("heading", { name: "Equivalentes y Stock" })).toBeVisible();
    await expect(page.getByText(/no garantiza NOM-001-SEDE/)).toBeVisible();
    await expect(page.getByText(/Serie \/ montaje/).first()).toBeVisible();
  });

  test("shows an actionable Spanish error when the workbench fails to load", async ({ page, request }) => {
    const created = await apiJson<{ rfq: { id: string } }>(request, "/api/rfqs", {
      method: "POST",
      headers: { "Idempotency-Key": `e2e-workbench-error-${Date.now()}`, "content-type": "application/json" },
      data: { pasted_text: "3 pastillas QO 1P 20A", customer_erp_id: "CLI-0482" },
    });
    expect(created.status).toBe(201);

    await page.route(`**/api/rfqs/${created.body.rfq.id}`, async (route) => {
      if (route.request().method() === "GET") {
        await route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({
            error: { message: "No se pudo cargar la cotización. Reintenta en unos segundos." },
          }),
        });
        return;
      }
      await route.continue();
    });

    const response = await page.goto(`/rfqs/${created.body.rfq.id}`);
    expect(response?.status()).toBe(200);
    await expect(page.getByTestId("quote-workbench-error")).toBeVisible();
    await expect(page.getByTestId("quote-workbench-error").getByRole("alert")).toContainText(
      "No se pudo cargar la cotización",
    );
    await expect(page.getByRole("button", { name: "Reintentar" })).toBeVisible();
  });
});
