import { expect, test } from "@playwright/test";
import { apiJson } from "./helpers";

test("imports a catalog whose column names VoltQuote does not know", async ({ page, request }) => {
  const sku = `E2E-${Date.now()}`;
  const file = {
    name: "lista-mostrador.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(
      [
        "Cod Int,Que es,P Mostrador,Proveedor",
        `${sku},GABINETE DE PRUEBA E2E,"1,250.50",ACME`,
        `${sku}-MAL,GABINETE SIN PRECIO,por definir,ACME`,
      ].join("\n"),
      "utf8",
    ),
  };
  await page.goto("/catalog/import");
  await page.locator('input[type="file"]').setInputFiles(file);

  await expect(page.getByTestId("mapping-status")).toContainText("No reconocimos todas las columnas");
  await expect(page.getByRole("cell", { name: "GABINETE DE PRUEBA E2E" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Importar al catálogo" })).toHaveCount(0);
  const review = page.getByRole("button", { name: "Revisar con estas columnas" });
  await expect(review).toBeDisabled();

  await page.getByTestId("map-erp_sku_id").selectOption({ label: "Cod Int" });
  await page.getByTestId("map-raw_description").selectOption({ label: "Que es" });
  await page.getByTestId("map-list_price").selectOption({ label: "P Mostrador" });
  await page.getByTestId("map-brand_raw").selectOption({ label: "Proveedor" });
  await page.getByTestId("map-currency").selectOption({ label: "Todo el archivo está en pesos (MXN)" });
  await page.getByTestId("map-selling_uom").selectOption({ label: "Todo se vende por pieza" });
  await review.click();

  await expect(page.getByRole("cell", { name: "1,250.5 MXN" })).toBeVisible();
  await expect(page.getByText(`Fila 3, SKU ${sku}-MAL: "por definir" no es un número válido.`)).toBeVisible();
  await expect(page.locator("main")).not.toContainText(/price_updated_at|synced_at|erp_sku_id|list_price/);
  await page.getByRole("button", { name: "Importar al catálogo" }).click();
  await expect(page.getByRole("status")).toContainText("Productos nuevos: 1");

  const found = await apiJson<{ items: Array<{ erp_sku_id: string; list_price: number }> }>(
    request,
    `/api/catalog/search?q=${sku}`,
  );
  expect(found.body.items).toEqual([expect.objectContaining({ erp_sku_id: sku, list_price: 1250.5 })]);
});
