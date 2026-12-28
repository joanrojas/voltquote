import { expect, test } from "@playwright/test";
import { collectUnauthorizedApiCalls } from "./helpers";

const accessCode = process.env.VOLTQUOTE_DEMO_ACCESS_CODE?.trim() || "hosted-e2e-access-code";

test.describe("Hosted Vercel demo entry", () => {
  test.skip(process.env.VOLTQUOTE_HOSTED_E2E !== "1", "hosted parity only");

  test("unauthenticated home renders the demo login CTA and APIs stay fail-closed", async ({
    page,
    request,
  }) => {
    const unauthorized = collectUnauthorizedApiCalls(page);
    const home = await page.goto("/");
    expect(home?.status()).toBe(200);
    await expect(page.getByText("Sin sesión")).toBeVisible();
    await expect(page.getByRole("link", { name: "Entrar a la demo" }).first()).toBeVisible();
    await expect(page.getByTestId("inbox-signed-out")).toBeVisible();
    await page.waitForTimeout(750);
    expect(unauthorized, "signed-out home must not call authenticated APIs").toEqual([]);

    const rfqs = await request.get("/api/rfqs");
    expect(rfqs.status()).toBe(401);
    const body = (await rfqs.json()) as { error?: { message?: string } };
    expect(body.error?.message).toMatch(/Inicia sesión/);
  });

  test("invalid access code shows an actionable Spanish error", async ({ page }) => {
    await page.goto("/entrar");
    await expect(page.getByRole("heading", { name: "Entrar a la demo" })).toBeVisible();
    await page.getByLabel("Código de acceso").fill("codigo-incorrecto");
    await page.getByRole("button", { name: "Entrar a la demo" }).click();
    await expect(page.locator("p[role='alert']")).toContainText("Código de acceso incorrecto");
  });

  test("login sets an HttpOnly cookie and loads the inbox", async ({ page, context }) => {
    await page.goto("/entrar");
    await page.getByLabel("Código de acceso").fill(accessCode);
    await page.getByRole("button", { name: "Entrar a la demo" }).click();
    await page.waitForURL("/");
    await expect(page.getByRole("heading", { name: "Bandeja de solicitudes" })).toBeVisible();
    await expect(page.getByText("Demo VoltQuote")).toBeVisible();
    await expect(page.getByRole("button", { name: "Salir" })).toBeVisible();
    await expect(page.getByTestId("demo-badge")).toBeVisible();
    await expect(page.getByTestId("probar-un-ejemplo")).toBeVisible();
    await expect(page.getByRole("button", { name: "Cargar ejemplo", exact: true })).toBeVisible();
    await page.getByText("Cargando…").waitFor({ state: "hidden", timeout: 60_000 }).catch(() => undefined);
    await expect(page.locator("table tbody tr").first()).toBeVisible({ timeout: 60_000 });

    const cookies = await context.cookies();
    const session = cookies.find((cookie) => cookie.name === "vq_demo_session");
    expect(session).toBeTruthy();
    expect(session?.httpOnly).toBe(true);
    expect(session?.sameSite).toBe("Lax");
  });
});
