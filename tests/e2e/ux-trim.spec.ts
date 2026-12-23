import { expect, test } from "@playwright/test";
import { apiJson, createTextRfq, waitForInbox } from "./helpers";

interface Workspace {
  rfq: { id: string };
  quote: { status: string };
  quote_lines: Array<{ traffic_light: string; green_confirmed_by_user_id: string | null }>;
}

for (const viewport of [
  { width: 1280, height: 800 },
  { width: 390, height: 844 },
]) {
  test(`keeps catalog import and results in the owner menu at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await waitForInbox(page);
    const nav = page.getByRole("navigation", { name: "Principal" });
    const owner = nav.getByRole("button", { name: "Dueño" });
    const results = nav.getByRole("link", { name: "Resultados" });
    await expect(nav.getByRole("link", { name: "Bandeja" })).toBeVisible();
    await expect(results).toBeHidden();
    await expect(nav.getByRole("link", { name: "Cargar catálogo" })).toBeHidden();

    await owner.click();
    await expect(owner).toHaveAttribute("aria-expanded", "true");
    await expect(results).toBeInViewport({ ratio: 1 });
    await page.keyboard.press("Escape");
    await expect(results).toBeHidden();

    await owner.click();
    await nav.getByRole("link", { name: "Cargar catálogo" }).click();
    await page.waitForURL(/\/catalog\/import$/);
    await expect(results).toBeHidden();
    await owner.click();
    await results.click();
    await page.waitForURL(/\/tablero$/);
  });
}

test("approving a quote accepts its green lines, without a separate step", async ({ page, request }) => {
  await createTextRfq(page, "3 pastillas QO 1P 20A");
  const approve = page.getByRole("button", { name: "Aprobar y Generar Cotización" });
  await expect(approve).toBeEnabled();
  await expect(page.getByRole("button", { name: /Verdes/ })).toHaveCount(1); // the filter
  await expect(page.locator("main")).not.toContainText(/Ctrl|Cmd|\d+%\s*·/);
  await page.getByRole("button", { name: "Todas (1)" }).click();
  const id = page.url().split("/").pop()!;
  const before = (await apiJson<Workspace>(request, `/api/rfqs/${id}`)).body;
  expect(before.quote_lines.map((line) => [line.traffic_light, line.green_confirmed_by_user_id])).toEqual([["GREEN", null]]);

  await approve.click();
  await page.waitForURL(/\/preview$/);
  const after = (await apiJson<Workspace>(request, `/api/rfqs/${id}`)).body;
  expect(after.quote.status).toBe("APPROVED");
  expect(after.quote_lines[0]!.green_confirmed_by_user_id).toBeTruthy();
});

test.describe("in a browser set to English", () => {
  test.use({ locale: "en-US" });

  test("dashboard dates read and accept dd/mm/aaaa", async ({ page }) => {
    await page.goto("/tablero");
    await page.getByLabel("Desde").fill("01/12/2026");
    await page.getByLabel("Hasta").fill("31/12/2026");
    await page.getByRole("button", { name: "Aplicar fechas" }).click();
    await page.waitForURL(/from=01%2F12%2F2026/);
    await expect(page.getByTestId("tablero")).toBeVisible();
    await expect(page.getByLabel("Desde")).toHaveValue("01/12/2026");
    await expect(page.getByLabel("Hasta")).toHaveValue("31/12/2026");
  });
});
