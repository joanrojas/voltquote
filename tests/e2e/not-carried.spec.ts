import { expect, test } from "@playwright/test";
import { createTextRfq } from "./helpers";

const NOT_SOLD = "1 transformador seco 15 kva 440 a 220";

for (const viewport of [
  { width: 1280, height: 800 },
  { width: 390, height: 844 },
]) {
  test(`one tap tells the buyer a product is not sold, at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await createTextRfq(page, `3 pastillas QO 1P 20A\n${NOT_SOLD}\n4 xyzzy plugh`);
    const approve = page.getByRole("button", { name: "Aprobar y Generar Cotización" });
    const missing = page.getByTestId("line-reasons-2");
    await expect(missing).toContainText("No está en tu catálogo.");
    await expect(page.getByTestId("line-reasons-3")).toContainText("No entendí esta línea.");
    await expect(approve).toBeDisabled();

    await missing.getByRole("button", { name: "No lo manejamos" }).click();
    await expect(page.getByText("El mensaje al cliente lo dirá.")).toBeVisible();
    await expect(missing).toHaveCount(0);
    await page.getByRole("button", { name: "Descartar línea" }).click();
    await expect(approve).toBeEnabled();

    await page.getByRole("button", { name: "No manejamos (1)" }).click();
    await expect(page.getByRole("button", { name: "Restaurar línea" })).toBeVisible();
    await approve.click();
    await page.waitForURL(/\/preview$/);
    await expect(page.getByLabel("Mensaje de WhatsApp para el comprador")).toHaveValue(
      new RegExp(`No lo manejamos:\n• ${NOT_SOLD}`),
    );
    await expect(page.getByRole("cell", { name: `${NOT_SOLD} · No lo manejamos` })).toBeVisible();

    await page.goto("/tablero");
    await expect(page.getByTestId("tablero-no-manejamos")).toContainText("Transformador");
  });
}
