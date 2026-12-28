import { expect, test } from "@playwright/test";

test.describe("Personal sign-in on a phone", () => {
  test.skip(process.env.VOLTQUOTE_HOSTED_E2E !== "1", "hosted parity only");
  test.use({ viewport: { width: 390, height: 844 } });

  test("seller signs in at 390 px with email and a one-time code", async ({ page, context, request }) => {
    const home = await page.goto("/");
    expect(home?.status()).toBe(200);
    await expect(page.getByTestId("inbox-signed-out")).toBeVisible();

    await page.goto("/entrar");
    await expect(page.getByTestId("entrar-page")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Entrar", exact: true })).toBeVisible();
    await page.getByLabel("Correo").fill("ventas@norte.demo");
    await page.getByRole("button", { name: "Enviar código" }).click();
    await expect(page.getByTestId("otp-verify-form")).toBeVisible();
    await expect(page.locator("p[role='status']")).toContainText("te enviamos un código");

    const stub = await request.get("/api/auth/otp/stub?email=ventas%40norte.demo");
    expect(stub.status()).toBe(200);
    const body = (await stub.json()) as { token?: string };
    expect(body.token).toMatch(/^\d{6}$/);

    await page.getByLabel("Código de un solo uso").fill(body.token!);
    await page.getByRole("button", { name: "Entrar", exact: true }).click();
    await page.waitForURL("/");
    await expect(page.getByRole("heading", { name: "Bandeja de solicitudes" })).toBeVisible();
    await expect(page.getByTestId("actor-identity")).toContainText("Mariana Ventas Internas");
    await expect(page.getByRole("button", { name: "Salir" })).toBeVisible();

    const cookies = await context.cookies();
    const session = cookies.find((cookie) => cookie.name === "vq_session");
    expect(session).toBeTruthy();
    expect(session?.httpOnly).toBe(true);
    expect(session?.sameSite).toBe("Lax");

    await page.setViewportSize({ width: 390, height: 844 });
    const entrarBox = await page.getByTestId("actor-identity").boundingBox();
    expect(entrarBox?.width ?? 0).toBeLessThanOrEqual(390);
  });
});
