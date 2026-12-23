import { expect, test } from "@playwright/test";
import { collectUnauthorizedApiCalls } from "./helpers";

test.describe("Public privacy pages", () => {
  test("serves /privacy and /data-deletion without signing in", async ({ page, request }) => {
    const unauthorized = collectUnauthorizedApiCalls(page);

    const privacy = await request.get("/privacy");
    expect(privacy.status()).toBe(200);
    const deletion = await request.get("/data-deletion");
    expect(deletion.status()).toBe(200);

    await page.goto("/privacy");
    await expect(page.getByTestId("privacy-page")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Aviso de privacidad" })).toBeVisible();
    await page.getByRole("link", { name: "Eliminación de datos" }).click();
    await expect(page.getByTestId("data-deletion-page")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Eliminación de datos personales" })).toBeVisible();
    await page.getByRole("link", { name: "Aviso de privacidad" }).click();
    await expect(page.getByTestId("privacy-page")).toBeVisible();

    await page.waitForTimeout(500);
    expect(unauthorized, "public legal pages must not call authenticated APIs").toEqual([]);
  });
});
