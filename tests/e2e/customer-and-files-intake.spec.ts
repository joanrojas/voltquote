import { expect, test } from "@playwright/test";
import { waitForInbox } from "./helpers";

const csv = (name: string, row: string) => ({
  name,
  mimeType: "text/csv",
  buffer: Buffer.from(`Cantidad,U.M.,Descripción\n${row}\n`),
});

test("combines files and text without a buyer, then assigns one and reprices", async ({ page }) => {
  await waitForInbox(page);
  const intake = page.getByTestId("intake-panel");
  const paste = intake.getByPlaceholder("Pega aquí la lista de material o el mensaje del cliente…");
  const buyer = intake.getByLabel("Comprador de la nueva solicitud");
  await intake
    .locator('input[type="file"]')
    .setInputFiles({ name: "lista.xls", mimeType: "application/vnd.ms-excel", buffer: Buffer.from("x") });
  await expect(intake.getByRole("alert")).toContainText("Elige el cliente");
  await expect(intake.getByText(/^Aceptamos fotos JPG/)).toBeVisible();

  await paste.fill("2 contactos duplex Leviton");

  await intake.getByRole("button", { name: "Crear desde texto" }).click();
  await expect(intake.getByRole("alert")).toContainText("Elige el cliente");
  await expect(page).toHaveURL(/\/$/);

  await buyer.selectOption({ label: "Cliente sin asignar (precio de lista)" });
  await intake
    .locator('input[type="file"]')
    .setInputFiles([
      csv("a.csv", "3,PZA,Pastilla QO 1P 20A"),
      csv("b.csv", "5,PZA,Pastilla QO 1P 20A"),
      { name: "plano.dwg", mimeType: "application/octet-stream", buffer: Buffer.from("x") },
    ]);
  await page.waitForURL(/\/rfqs\/[0-9a-f-]+/i, { timeout: 60_000 });

  const header = page.getByTestId("workbench-header");
  await expect(header.getByRole("heading", { name: "Cliente sin asignar" })).toBeVisible();
  await expect(page.getByTestId("source-warnings")).toContainText("plano.dwg");
  await expect(header.getByRole("button", { name: "Aprobar y Generar Cotización" })).toBeDisabled();
  await expect(header.getByRole("button", { name: "Copiar para WhatsApp" })).toBeDisabled();

  const id = page.url().split("/rfqs/")[1]!;
  const read = async () =>
    (await (await page.request.get(`/api/rfqs/${id}`)).json()) as {
      rfq_lines: Array<{ source_ref: { file?: string } }>;
      quote: { version: number };
      totals: { grand_total: string };
    };
  const before = await read();
  expect(before.rfq_lines.map((line) => line.source_ref.file ?? "texto")).toEqual(["a.csv", "b.csv", "texto"]);
  const blocked = await page.request.post(`/api/rfqs/${id}/approve`, {
    headers: { "Idempotency-Key": `e2e-unassigned-${Date.now()}` },
    data: { expected_quote_version: before.quote.version },
  });
  expect(blocked.status()).toBe(422);
  expect(await blocked.text()).toContain("Asigna un cliente");

  await header.getByRole("button", { name: "Asignar cliente" }).click();
  const dialog = page.getByRole("dialog", { name: "Asignar cliente" });
  await expect(dialog).toContainText("Se recalcularán los precios de todas las líneas");
  await dialog.getByLabel("Cliente", { exact: true }).selectOption("cust-CLI-0482");
  await dialog.getByRole("button", { name: "Asignar cliente y recalcular precios" }).click();
  await expect(dialog).toBeHidden();
  await expect(header.getByRole("button", { name: "Cambiar cliente" })).toBeVisible();
  expect(Number((await read()).totals.grand_total)).toBeLessThan(Number(before.totals.grand_total));
});

test("shows unassigned quotes in the inbox", async ({ page }) => {
  const created = await page.request.post("/api/rfqs", {
    headers: { "Idempotency-Key": `e2e-inbox-unassigned-${Date.now()}` },
    data: { pasted_text: "3 pastillas QO 1P 20A", customer_unassigned: true },
  });
  expect(created.status()).toBe(201);
  const { quote } = (await created.json()) as { quote: { folio: string } };
  await waitForInbox(page);
  await expect(page.getByRole("row").filter({ hasText: quote.folio })).toContainText("Cliente sin asignar");
});
