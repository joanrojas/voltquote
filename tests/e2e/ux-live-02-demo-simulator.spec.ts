import { expect, test } from "@playwright/test";
import { waitForInbox } from "./helpers";

test.describe("UX-LIVE-02 demo inbound simulator", () => {
  test("fires signed email and WhatsApp voice/photo fixtures into the live inbox", async ({ page }) => {
    await page.goto("/demo/simulador");
    await expect(page.getByRole("heading", { name: "Simulador de solicitudes" })).toBeVisible();

    await page.getByTestId("simulate-email").click();
    await expect(page.getByTestId("simulator-success")).toContainText("Llegó una solicitud por correo", {
      timeout: 30_000,
    });
    const emailHref = await page.getByTestId("simulator-rfq-link").getAttribute("href");
    expect(emailHref).toMatch(/^\/rfqs\/[0-9a-f-]+/i);
    await page.getByTestId("simulator-rfq-link").click();
    await expect(page.getByTestId("quote-workbench")).toBeVisible();
    await expect(page.getByTestId("bom-review-table")).toBeVisible();

    await page.goto("/demo/simulador");
    await page.getByTestId("simulate-whatsapp_voice").click();
    await expect(page.getByTestId("simulator-success")).toContainText("Llegó una solicitud por WhatsApp", {
      timeout: 30_000,
    });
    await page.getByTestId("simulator-rfq-link").click();
    await expect(page.getByTestId("quote-workbench")).toBeVisible();

    await page.goto("/demo/simulador");
    await page.getByTestId("simulate-whatsapp_photo").click();
    await expect(page.getByTestId("simulator-success")).toContainText("Llegó una solicitud por WhatsApp", {
      timeout: 30_000,
    });
    await page.getByTestId("simulator-rfq-link").click();
    await expect(page.getByTestId("quote-workbench")).toBeVisible();
    await expect(page.getByTestId("source-beside-lines")).toBeVisible();
    await expect(page.getByRole("img", { name: /Lista original/ })).toBeVisible();
    await expect(page.getByText("3 pastillas QO de 20").first()).toBeVisible();

    await waitForInbox(page);
    await page.getByRole("button", { name: "Todos", exact: true }).click();
    await expect(page.getByTestId("quote-queue-table")).toBeVisible();
    await expect(page.locator("table tbody tr").first()).toBeVisible();
  });
});
