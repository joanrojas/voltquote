import { expect, test } from "@playwright/test";
import { apiJson, waitForInbox } from "./helpers";

test.describe("Live inbox", () => {
  test("shows a newly created request without a manual reload and toasts the channel", async ({
    page,
    request,
  }) => {
    await waitForInbox(page);
    await page.getByRole("button", { name: "Todos", exact: true }).click();
    const marker = `UX-LIVE-${Date.now()}`;
    const created = await apiJson<{ rfq: { id: string }; quote: { folio: string } }>(request, "/api/rfqs", {
      method: "POST",
      headers: { "Idempotency-Key": `e2e-live-${Date.now()}`, "content-type": "application/json" },
      data: {
        pasted_text: `3 pastillas QO 1P 20A ${marker}`,
        customer_unassigned: true,
        project_name: marker,
      },
    });
    expect(created.status).toBe(201);

    await expect(page.getByTestId("inbox-arrival-toast")).toContainText("Nueva solicitud desde la web", {
      timeout: 8_000,
    });
    await expect(page.getByRole("link", { name: created.body.quote.folio })).toBeVisible();
  });

  test("opens the original email text beside the traffic-light lines", async ({ page, request }) => {
    const created = await apiJson<{ rfq: { id: string } }>(request, "/api/rfqs", {
      method: "POST",
      headers: { "Idempotency-Key": `e2e-live-source-${Date.now()}`, "content-type": "application/json" },
      data: { pasted_text: "3 pastillas QO de 20", customer_unassigned: true },
    });
    expect(created.status).toBe(201);
    await page.goto(`/rfqs/${created.body.rfq.id}`);
    await expect(page.getByRole("button", { name: "Ver lista original" })).toBeVisible();
    await page.getByRole("button", { name: "Ver lista original" }).click();
    await expect(page.getByTestId("source-beside-lines")).toBeVisible();
    await expect(page.getByTestId("source-beside-lines")).toContainText("3 pastillas QO de 20");
    await expect(page.getByTestId("bom-review-table")).toBeVisible();
  });

  test("shows a Spanish error when the inbox refresh fails", async ({ page }) => {
    await waitForInbox(page);
    await page.route("**/api/rfqs?*", async (route) => {
      await route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({
          error: { message: "No se pudo actualizar la bandeja. Revisa tu conexión e inténtalo de nuevo." },
        }),
      });
    });
    await page.route("**/api/rfqs", async (route) => {
      if (route.request().method() === "GET") {
        await route.fulfill({
          status: 503,
          contentType: "application/json",
          body: JSON.stringify({
            error: { message: "No se pudo actualizar la bandeja. Revisa tu conexión e inténtalo de nuevo." },
          }),
        });
        return;
      }
      await route.continue();
    });
    await expect(page.getByTestId("inbox-refresh-error")).toContainText("No se pudo actualizar la bandeja", {
      timeout: 8_000,
    });
  });

  test("shows a Spanish error when the original photo or PDF cannot load", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("heading", { name: "Bandeja de solicitudes" }).waitFor();
    const pdf = [
      "%PDF-1.4",
      "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj",
      "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj",
      "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj",
      "4 0 obj << /Length 44 >> stream",
      "BT /F1 12 Tf 72 720 Td (3 pastillas QO de 20) Tj ET",
      "endstream",
      "endobj",
      "5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj",
      "trailer << /Root 1 0 R >>",
      "%%EOF",
    ].join("\n");
    await page.getByLabel("Comprador de la nueva solicitud").selectOption("cust-CLI-0482");
    await page.locator('input[type="file"]').setInputFiles({
      name: "lista.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from(pdf, "latin1"),
    });
    await page.waitForURL(/\/rfqs\//);
    await page.route("**/api/rfqs/*/source", async (route) => {
      await route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ error: { message: "No se pudo cargar el archivo original." } }),
      });
    });
    await page.reload();
    await expect(page.getByTestId("document-source").getByRole("alert")).toContainText(
      "No se pudo cargar el archivo original",
    );
  });
});
