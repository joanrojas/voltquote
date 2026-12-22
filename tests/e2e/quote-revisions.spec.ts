import { expect, test, type APIRequestContext } from "@playwright/test";
import { apiJson, createTextRfq } from "./helpers";

type Workspace = {
  rfq: { id: string };
  quote: { version: number; folio: string };
  quote_lines: Array<{ id: string; flags: string[]; match_type: string }>;
};

async function approvedQuote(request: APIRequestContext) {
  const headers = { "content-type": "application/json" };
  const created = await apiJson<Workspace>(request, "/api/rfqs", {
    method: "POST",
    headers: { ...headers, "Idempotency-Key": `e2e-rev-${Date.now()}` },
    data: { pasted_text: "3 pastillas QO 1P 20A", customer_id: "cust-CLI-0482" },
  });
  expect(created.status).toBeLessThan(300);
  const id = created.body.rfq.id;
  let version = created.body.quote.version;
  for (const line of created.body.quote_lines) {
    const patch = {
      ...(line.flags.includes("UOM_CONVERTED") ? { confirm_uom: true } : {}),
      ...(line.flags.includes("STALE_COPPER") ? { confirm_stale_copper: true } : {}),
      ...(line.match_type === "EQUIVALENT" ? { confirm_equivalent_nom_disclaimer: true } : {}),
    };
    if (Object.keys(patch).length === 0) continue;
    const updated = await apiJson<{ quote_version: number }>(request, `/api/rfqs/${id}/lines/${line.id}`, {
      method: "PATCH",
      headers,
      data: { expected_quote_version: version, ...patch },
    });
    expect(updated.status).toBe(200);
    version = updated.body.quote_version;
  }
  const approved = await apiJson<Workspace>(request, `/api/rfqs/${id}/approve`, {
    method: "POST",
    headers: { ...headers, "Idempotency-Key": `e2e-rev-approve-${Date.now()}` },
    data: { expected_quote_version: version },
  });
  expect(approved.status).toBe(200);
  return { id, folio: approved.body.quote.folio };
}

test.describe("Edit and revise a quote", () => {
  test("adds a typed line to a draft", async ({ page }) => {
    await createTextRfq(page, "3 pastillas QO 1P 20A");
    await page.getByRole("button", { name: "Agregar partidas", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Partidas, una por renglón").fill("2 contactos duplex Leviton");
    await dialog.getByRole("button", { name: "Agregar a la cotización" }).click();
    await expect(page.getByText(/Partidas agregadas/)).toBeVisible();
    await expect(page.getByRole("row").filter({ hasText: "Agregada por ventas" })).toContainText(/duplex Leviton/i);
  });

  test("revises an approved quote and keeps the approved version for consultation", async ({ page, request }) => {
    const { id, folio } = await approvedQuote(request);
    await page.goto(`/rfqs/${id}/preview`);
    await expect(page.getByRole("heading", { name: `${folio} · Aprobada` })).toBeVisible();
    await page.getByRole("button", { name: "Revisar cotización" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText(`Abrir ${folio} R2`);
    await dialog.getByRole("button", { name: "Abrir nueva versión" }).click();

    await expect(page).toHaveURL(new RegExp(`/rfqs/${id}$`));
    await expect(page.getByText(`${folio} R2`, { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Agregar partidas", exact: true })).toBeVisible();

    await page.getByRole("link", { name: `Ver ${folio}` }).click();
    await expect(page.getByTestId("quote-revision-page")).toContainText("Versión reemplazada");
    await expect(page.getByRole("heading", { name: `${folio} · Aprobada` })).toBeVisible();
  });
});
