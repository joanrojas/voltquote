import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import type { RfqWorkspaceResponse } from "../../src/lib/types";
import { apiJson } from "./helpers";

test("requires buyer confirmation before downloading any ERP order", async ({ page, request }) => {
  const headers = () => ({ "Idempotency-Key": crypto.randomUUID() });
  const created = await apiJson<RfqWorkspaceResponse>(request, "/api/rfqs", {
    method: "POST",
    headers: headers(),
    data: { pasted_text: "3 pastillas QO 1P 20A", customer_erp_id: "CLI-0482" },
  });
  expect(created.status).toBe(201);
  const { id } = created.body.rfq;
  const path = `/api/rfqs/${id}`;
  const preview = `/rfqs/${id}/preview`;
  const open = page.getByRole("button", { name: "Confirmar pedido", exact: true });
  const format = page.getByRole("combobox", { name: "Formato ERP" });
  const exportOrder = page.getByRole("button", { name: "Exportar pedido a ERP" });
  await page.goto(preview);
  await expect(page.getByRole("heading", { name: /· Borrador$/ })).toBeVisible();
  await expect(open).toHaveCount(0);
  await expect(format).toHaveCount(0);
  await expect(exportOrder).toHaveCount(0);

  const approved = await apiJson<RfqWorkspaceResponse>(request, `${path}/approve`, {
    method: "POST",
    headers: headers(),
    data: { expected_quote_version: created.body.quote.version },
  });
  expect(approved.status).toBe(200);
  const { quote, totals, customer } = approved.body;
  await page.reload();
  await expect(page.getByRole("heading", { name: `${quote.folio} · Aprobada` })).toBeVisible();
  await expect(open).toBeVisible();
  await expect(format).toHaveCount(0);
  await expect(exportOrder).toHaveCount(0);
  const premature = await request.post(`${path}/export/erp`, {
    headers: headers(),
    data: { format: "MICROSIP" },
  });
  expect(premature.status()).toBe(422);
  expect(await premature.json()).toEqual({
    error: { code: "QUOTE_NOT_WON", message: "Confirma el pedido del comprador antes de exportarlo al ERP." },
  });

  const pdfDownload = page.waitForEvent("download");
  await page.getByRole("button", { name: "Descargar PDF" }).click();
  const pdf = await pdfDownload;
  expect(pdf.suggestedFilename()).toBe(`${quote.folio}.pdf`);
  expect((await readFile(await pdf.path())).subarray(0, 4).toString()).toBe("%PDF");
  await expect(page.getByRole("button", { name: "Descargar PDF" })).toBeEnabled();

  const dialog = page.getByRole("dialog", { name: "¿El comprador confirmó el pedido?" });
  const confirm = dialog.getByRole("button", { name: "Sí, confirmar pedido" });
  const wonRequests: string[] = [];
  page.on("request", (req) => {
    if (req.url().endsWith(`${path}/won`) && req.method() === "POST") wonRequests.push(req.url());
  });
  await open.click();
  await expect(dialog).toContainText(customer!.legal_name);
  await expect(dialog).toContainText(quote.folio);
  await expect(dialog.locator('dt:has-text("Partidas incluidas") + dd')).toHaveText("1");
  await expect(dialog).toContainText(
    new Intl.NumberFormat("es-MX", { style: "currency", currency: totals.currency }).format(totals.grand_total),
  );
  await expect(dialog).toContainText("Las partidas pendientes y descartadas quedarán fuera del pedido.");
  await dialog.getByRole("button", { name: "Cancelar" }).click();
  await expect(dialog).toBeHidden();
  await open.click();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  expect(wonRequests).toHaveLength(0);
  const unchanged = await apiJson<RfqWorkspaceResponse>(request, path);
  expect(unchanged.body.quote.status).toBe("APPROVED");
  expect(unchanged.body.quote.version).toBe(quote.version);
  expect(unchanged.body.quote.erp_export_url).toBeNull();

  await page.route(`**${path}/won`, (route) => route.fulfill({
    status: 409,
    json: { error: { message: "La cotización cambió. Recarga la página." } },
  }), { times: 1 });
  await open.click();
  await confirm.click();
  await expect(dialog.getByRole("alert")).toContainText("La cotización cambió");
  await expect(confirm).toBeEnabled();
  await expect(format).toHaveCount(0);

  // Hold the real POST open so the second click cannot race a fast response.
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  await page.route(`**${path}/won`, async (route) => {
    await pending;
    await route.continue();
  });
  const refreshed = page.waitForResponse((response) =>
    response.url().endsWith(path) && response.request().method() === "GET",
  );
  try {
    await confirm.dblclick();
    await expect(dialog.getByRole("button", { name: "Confirmando…" })).toBeDisabled();
    await expect.poll(() => wonRequests.length).toBe(2); // One failed attempt and one retry.
  } finally {
    release();
  }
  expect((await (await refreshed).json()).quote.status).toBe("WON");
  await expect(dialog).toBeHidden();
  await expect(open).toHaveCount(0);
  await expect(format).toBeVisible();
  expect(wonRequests).toHaveLength(2);

  for (const [value, suffix, header] of [
    ["MICROSIP", "microsip.txt", "CLAVE_CLIENTE"],
    ["CONTPAQI", "contpaqi.txt", "CCODIGOPRODUCTO"],
    ["ASPEL_SAE", "aspel.csv", "CVE_DOC,CVE_CLPV"],
  ] as const) {
    await format.selectOption(value);
    const download = page.waitForEvent("download");
    await exportOrder.click();
    const file = await download;
    expect(file.suggestedFilename()).toBe(`pedido-${quote.folio}-${suffix}`);
    const contents = await readFile(await file.path(), "utf8");
    expect(contents).toContain(header);
    expect(contents).toContain(customer!.erp_customer_id);
    expect(contents).toContain(quote.folio);
  }
});
