import type { APIRequestContext, Page } from "@playwright/test";

export async function waitForInbox(page: Page) {
  await page.goto("/");
  await page.getByRole("heading", { name: "Bandeja de solicitudes" }).waitFor();
  await page.getByText("Cargando…").waitFor({ state: "hidden", timeout: 60_000 }).catch(() => undefined);
  await page.getByTestId("quote-queue-table").waitFor({ timeout: 60_000 });
  await page.locator("table tbody tr").first().waitFor({ timeout: 60_000 });
}

/** The intake never defaults the buyer, so every UI upload chooses one first. */
export async function chooseDemoCustomer(page: Page) {
  await page.getByLabel("Comprador de la nueva solicitud").selectOption("cust-CLI-0482");
}

export async function createTextRfq(page: Page, text: string) {
  await page.goto("/");
  await chooseDemoCustomer(page);
  await page.getByPlaceholder("Pega aquí la lista de material o el mensaje del cliente…").fill(text);
  await page.getByRole("button", { name: "Crear desde texto" }).click();
  await page.waitForURL(/\/rfqs\/[0-9a-f-]+/i, { timeout: 60_000 });
}

export async function apiJson<T>(
  request: APIRequestContext,
  path: string,
  init?: { method?: string; data?: unknown; headers?: Record<string, string> },
): Promise<{ status: number; body: T; headers: Record<string, string> }> {
  const response = await request.fetch(path, {
    method: init?.method ?? "GET",
    data: init?.data,
    headers: init?.headers,
  });
  const headers: Record<string, string> = {};
  for (const [key, value] of Object.entries(response.headers())) headers[key] = value;
  const contentType = response.headers()["content-type"] ?? "";
  const body = contentType.includes("application/json")
    ? ((await response.json()) as T)
    : ((await response.text()) as T);
  return { status: response.status(), body, headers };
}

export function collectUnauthorizedApiCalls(page: Page): string[] {
  const unauthorized: string[] = [];
  page.on("response", (response) => {
    if (response.status() === 401 && /\/api\//.test(response.url())) {
      unauthorized.push(`${response.request().method()} ${response.url()}`);
    }
  });
  return unauthorized;
}
