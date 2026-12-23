import { expect, test } from "@playwright/test";
import { collectUnauthorizedApiCalls, waitForInbox } from "./helpers";

test.describe("Inbox experience", () => {
  test("signed-out entry renders without authenticated 401 noise", async ({ page }) => {
    const unauthorized = collectUnauthorizedApiCalls(page);
    await page.goto("/entrar");
    await expect(page.getByRole("heading", { name: "Entrar a la demo" })).toBeVisible();
    await page.waitForTimeout(500);
    expect(unauthorized, "entrar must not call authenticated APIs").toEqual([]);

    await page.goto("/");
    const signedOut = page.getByTestId("inbox-signed-out");
    if (await signedOut.count()) {
      await expect(page.getByText("Sin sesión")).toBeVisible();
      await expect(page.getByRole("link", { name: "Entrar a la demo" }).first()).toBeVisible();
      await page.waitForTimeout(750);
      expect(unauthorized, "signed-out home must not call authenticated APIs").toEqual([]);
      return;
    }

    await expect(page.getByRole("heading", { name: "Bandeja de solicitudes" })).toBeVisible();
  });

  test("renders a prioritized 6-column quote queue with 3-minute SLA indicators", async ({ page }) => {
    await waitForInbox(page);
    const headers = page.getByTestId("quote-queue-table").locator("thead th");
    await expect(headers).toHaveCount(6);
    await expect(headers.nth(0)).toHaveText("Folio");
    await expect(headers.nth(1)).toHaveText("Comprador");
    await expect(headers.nth(2)).toHaveText("Obra");
    await expect(headers.nth(3)).toHaveText("Total MXN");
    await expect(headers.nth(4)).toHaveText("Semáforo");
    await expect(headers.nth(5)).toHaveText("Estado");
    await expect(page.locator("table tbody .traffic-red").first()).toBeVisible();
    await expect(page.getByText(/Responder en|Respuesta atrasada/).first()).toBeVisible();
    await expect(page.locator(".money-cell").first()).toBeVisible();
  });

  test("mobile inbox keeps page width within the viewport", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await waitForInbox(page);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(1);
    await expect(page.getByTestId("intake-panel")).toBeVisible();
    await expect(page.getByTestId("quote-queue-table")).toBeVisible();
  });

  test("Probar un ejemplo loads a pasted Mexican RFQ without removing existing inbox rows", async ({
    page,
  }) => {
    await waitForInbox(page);
    await page.getByRole("button", { name: "Todos", exact: true }).click();
    await expect(page.locator("table tbody tr").first()).toBeVisible();
    const beforeFolios = await page.locator("table tbody tr a").allTextContents();
    expect(beforeFolios.length).toBeGreaterThan(0);
    const preserved = beforeFolios[0];

    await page.getByTestId("probar-un-ejemplo").click();
    await expect(page.getByRole("dialog", { name: "Probar un ejemplo" })).toBeVisible();
    await page.getByTestId("example-mostrador-qo").click();
    await page.waitForURL(/\/rfqs\/[0-9a-f-]+/i, { timeout: 60_000 });
    await expect(page.getByText("COT-2026-")).toBeVisible();

    await waitForInbox(page);
    await page.getByRole("button", { name: "Todos", exact: true }).click();
    await expect(page.locator("table tbody").getByText(preserved, { exact: true })).toBeVisible();
    const afterFolios = await page.locator("table tbody tr a").allTextContents();
    expect(afterFolios.length).toBeGreaterThanOrEqual(beforeFolios.length);
    expect(afterFolios).toEqual(expect.arrayContaining(beforeFolios.slice(0, 5)));
  });
});
