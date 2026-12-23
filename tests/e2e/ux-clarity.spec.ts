import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { apiJson } from "./helpers";

const PHONE = { width: 390, height: 844 };
const PENDING_LINE = "500 pastillas QO 1P 20A";

interface Workspace {
  rfq: { id: string };
  quote: { version: number };
  quote_lines: Array<{ id: string }>;
}

function headers(action: string) {
  return {
    "content-type": "application/json",
    "Idempotency-Key": `e2e-ux-${action}-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  };
}

async function createQuote(request: APIRequestContext, data: Record<string, unknown>) {
  const created = await apiJson<Workspace>(request, "/api/rfqs", { method: "POST", headers: headers("create"), data });
  expect(created.status).toBeLessThan(300);
  return created.body;
}

/** The one highlighted action of the page. Dialogs are closed when this runs. */
async function expectPrimary(page: Page, label: string) {
  const primary = page.locator('main [data-variant="primary"]');
  await expect(primary).toHaveText(label);
  await expect(primary).toBeVisible();
}

async function expectNoPageScroll(page: Page) {
  const { content, viewport } = await page.evaluate(() => ({
    content: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth),
    viewport: document.documentElement.clientWidth,
  }));
  expect(content).toBeLessThanOrEqual(viewport);
}

test.describe("Phone layout at 390 px", () => {
  test.use({ viewport: PHONE });

  test("reads and edits a line as a card", async ({ page, request }) => {
    const quote = await createQuote(request, {
      pasted_text: `${PENDING_LINE}\n3 pastillas QO 1P 20A`,
      customer_id: "cust-CLI-0482",
    });
    await page.goto(`/rfqs/${quote.rfq.id}`);

    const card = page.getByTestId("line-card-1");
    await expect(card).toBeVisible();
    await expect(page.getByTestId("bom-review-table")).toHaveCount(0);
    await expect(card).toContainText(PENDING_LINE);
    for (const label of ["Cantidad", "Unidad", "Precio", "Total", "Existencia y entrega"]) {
      await expect(card.getByText(label, { exact: true })).toBeVisible();
    }
    await expect(card.getByTestId("line-reasons-1")).toContainText("La existencia no cubre la cantidad cotizada.");
    await expect(card.getByRole("button", { name: /^Confirmar línea/ })).toBeVisible();
    await expectPrimary(page, "Revisar 1 línea pendiente");
    await expectNoPageScroll(page);

    const amounts = card.locator(".money-cell");
    const totalBefore = await amounts.first().innerText();
    await card.getByLabel("Unidad línea 1").focus();
    await card.getByLabel("Cantidad línea 1").fill("400");
    await card.getByLabel("Cantidad línea 1").blur();
    await expect(card).toContainText("Cotizado: 400");
    await expect(amounts.first()).not.toHaveText(totalBefore);

    await card.getByRole("button", { name: "Agregar tiempo de entrega" }).click();
    await card.getByLabel("Tiempo de entrega línea 1").fill("Resto en 5 días hábiles");
    await card.getByRole("button", { name: "Guardar entrega" }).click();
    await expect(card).toContainText("Entrega: Resto en 5 días hábiles");
    await expectNoPageScroll(page);
  });

  test("discards and restores a line, then leads to the approval", async ({ page, request }) => {
    const quote = await createQuote(request, { pasted_text: PENDING_LINE, customer_id: "cust-CLI-0482" });
    await page.goto(`/rfqs/${quote.rfq.id}`);
    await page.getByTestId("line-card-1").getByRole("button", { name: "Descartar línea" }).click();
    await expectPrimary(page, "Agregar partidas");
    await page.getByRole("button", { name: "Descartadas (1)" }).click();
    await page.getByTestId("line-card-1").getByRole("button", { name: "Restaurar línea" }).click();

    await page.getByRole("button", { name: "Verdes (0)" }).click();
    await expect(page.getByTestId("line-card-1")).toHaveCount(0);
    await page.getByRole("button", { name: "Revisar 1 línea pendiente" }).click();
    await expect(page.getByTestId("line-card-1")).toBeInViewport();

    await page.getByRole("button", { name: /^Confirmar línea/ }).click();
    await expectPrimary(page, "Aprobar y Generar Cotización");
    await page.getByRole("button", { name: "Aprobar y Generar Cotización" }).click();
    await page.waitForURL(/\/preview$/);
    await expectPrimary(page, "Marcar como enviada");
    await expectNoPageScroll(page);
  });

  test("daily screens never scroll sideways", async ({ page }) => {
    for (const path of ["/", "/clientes", "/clientes/cust-CLI-0482", "/perdidas", "/tablero"]) {
      await page.goto(path);
      await expect(page.locator("main")).toBeVisible();
      await page.waitForLoadState("networkidle");
      await expectNoPageScroll(page);
    }
  });
});

test("every quote state highlights one next action on both screens", async ({ page, request }) => {
  const quote = await createQuote(request, { pasted_text: PENDING_LINE, customer_unassigned: true });
  const id = quote.rfq.id;
  const expectState = async (workbench: string, preview: string) => {
    await page.goto(`/rfqs/${id}`);
    await expectPrimary(page, workbench);
    await page.goto(`/rfqs/${id}/preview`);
    await expectPrimary(page, preview);
  };
  const call = async (path: string, method: string, data: Record<string, unknown>) => {
    const response = await apiJson<unknown>(request, `/api/rfqs/${id}${path}`, { method, headers: headers(path), data });
    expect(response.status, path).toBeLessThan(300);
  };
  const version = async () => (await apiJson<Workspace>(request, `/api/rfqs/${id}`)).body.quote.version;

  await expectState("Asignar cliente", "Ir a asignar cliente");
  await call("/customer", "POST", { expected_quote_version: await version(), customer_id: "cust-CLI-0482" });
  await expectState("Revisar 1 línea pendiente", "Ir a revisar 1 línea");
  await call(`/lines/${quote.quote_lines[0]!.id}`, "PATCH", {
    expected_quote_version: await version(),
    confirm_review: true,
  });
  await expectState("Aprobar y Generar Cotización", "Ir a aprobar la cotización");
  await call("/approve", "POST", { expected_quote_version: await version() });
  await expectState("Marcar como enviada", "Marcar como enviada");
  await call("/send", "POST", {});
  await expectState("Ganada", "Ganada");
  await call("/lost", "POST", { scope: "QUOTE", reason: "PRECIO" });
  await expectState("Volver a la bandeja", "Volver a la bandeja");
});
