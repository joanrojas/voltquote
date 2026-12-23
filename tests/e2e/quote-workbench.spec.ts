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
    await expect(page.getByRole("columnheader", { name: "Unidad" })).toBeVisible();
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
    await page.getByRole("button", { name: /QO|Sin SKU identificado|·/ }).first().click();
    await expect(page.getByRole("heading", { name: "Equivalentes y existencia" })).toBeVisible();
    await expect(page.getByText(/no garantiza NOM-001-SEDE/)).toBeVisible();
    await expect(page.getByText(/Serie \/ montaje/).first()).toBeVisible();
  });

  test("blocks a doubtful line until one click confirms it, and restores a discarded line", async ({ page }) => {
    await createTextRfq(page, "500 pastillas QO 1P 20A");
    const reasons = page.getByTestId("line-reasons-1");
    const approve = page.getByRole("button", { name: "Aprobar y Generar Cotización" });
    await expect(reasons).toContainText("La existencia no cubre la cantidad cotizada.");
    await expect(page.getByTestId("bom-review-table").getByText("Revisar", { exact: true })).toBeVisible();
    await expect(page.getByText(/Máximo permitido: \d/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Aprobar Verdes (Ctrl+Enter)" })).toBeVisible();
    await expect(approve).toBeDisabled();

    await page.getByRole("button", { name: "Descartar línea" }).click();
    await page.getByRole("button", { name: "Descartadas (1)" }).click();
    await page.getByRole("button", { name: "Restaurar línea" }).click();
    await page.getByRole("button", { name: "Todas (1)" }).click();
    await expect(approve).toBeDisabled();

    await reasons.getByRole("button", { name: /^Confirmar línea/ }).click();
    await expect(page.getByText("Línea revisada y confirmada")).toBeVisible();
    await expect(approve).toBeEnabled();
    await approve.click();
    await page.waitForURL(/\/preview$/);
    await expect(page.getByRole("heading", { name: /· Aprobada$/ })).toBeVisible();
  });

  test("quotes an out-of-stock line once the rep states the delivery time", async ({ page }) => {
    await createTextRfq(page, "5 pastillas Eaton BR120");
    const approve = page.getByRole("button", { name: "Aprobar y Generar Cotización" });
    const delivery = page.getByTestId("delivery-time-1");
    await expect(page.getByTestId("line-reasons-1")).toContainText("Escribe el tiempo de entrega");
    await expect(delivery.getByLabel("Tiempo de entrega línea 1")).toHaveValue("");
    await expect(approve).toBeDisabled();

    await delivery.getByRole("button", { name: "Sobre pedido, 3 a 5 días hábiles" }).click();
    await expect(approve).toBeDisabled();
    await delivery.getByRole("button", { name: "Guardar entrega" }).click();
    await expect(delivery).toContainText("Entrega: Sobre pedido, 3 a 5 días hábiles");
    await expect(approve).toBeEnabled();
    await approve.click();
    await page.waitForURL(/\/preview$/);
    await expect(page.getByRole("cell", { name: /Entrega: Sobre pedido, 3 a 5 días hábiles/ })).toBeVisible();
    await expect(page.getByLabel("Mensaje de WhatsApp para el comprador")).toHaveValue(
      /Entrega: Sobre pedido, 3 a 5 días hábiles/,
    );
  });

  test("requires acknowledging a credit hold before approving", async ({ page, request }) => {
    const customer = await apiJson<{ id: string }>(request, "/api/customers", {
      method: "POST",
      data: {
        commercial_name: `Comprador en revisión ${Date.now()}`,
        commercial_terms: "EN_REVISION",
        default_discount_pct: 0,
      },
    });
    expect(customer.status).toBe(201);
    const created = await apiJson<{ rfq: { id: string } }>(request, "/api/rfqs", {
      method: "POST",
      headers: { "Idempotency-Key": `e2e-credit-${Date.now()}` },
      data: {
        pasted_text: "3 pastillas QO 1P 20A",
        customer_id: customer.body.id,
      },
    });
    expect(created.status).toBe(201);
    const notice = page.getByTestId("credit-hold-notice");
    await page.goto(`/rfqs/${created.body.rfq.id}/preview`);
    await expect(notice).toContainText("Crédito en revisión");
    await page.goto(`/rfqs/${created.body.rfq.id}`);
    await expect(notice).toContainText("Crédito en revisión");
    const approve = page.getByRole("button", { name: "Aprobar y Generar Cotización" });
    await expect(approve).toBeDisabled();
    await notice.getByRole("checkbox").check();
    await approve.click();
    await page.waitForURL(/\/preview$/);
    await expect(notice).toContainText("se reconoció");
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
