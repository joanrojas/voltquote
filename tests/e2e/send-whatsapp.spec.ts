import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { apiJson } from "./helpers";

interface Workspace {
  rfq: { id: string };
  quote: { version: number; folio: string; status: string };
}

function headers(action: string) {
  return {
    "content-type": "application/json",
    "Idempotency-Key": `e2e-send-${action}-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  };
}

/** An approved quote for a new buyer, so the demo customers keep their contacts. */
async function approvedQuote(request: APIRequestContext, buyer: string, phone: string | null) {
  const customer = await apiJson<{ id: string }>(request, "/api/customers", {
    method: "POST",
    headers: headers("customer"),
    data: { commercial_name: buyer, commercial_terms: "CONTADO", default_discount_pct: 0, whatsapp_phone: phone },
  });
  expect(customer.status).toBeLessThan(300);
  const created = await apiJson<Workspace>(request, "/api/rfqs", {
    method: "POST",
    headers: headers("create"),
    data: { pasted_text: "3 pastillas QO 1P 20A", customer_id: customer.body.id },
  });
  expect(created.status).toBeLessThan(300);
  const id = created.body.rfq.id;
  const approved = await apiJson<Workspace>(request, `/api/rfqs/${id}/approve`, {
    method: "POST",
    headers: headers("approve"),
    data: { expected_quote_version: created.body.quote.version },
  });
  expect(approved.status).toBeLessThan(300);
  return { id, folio: created.body.quote.folio };
}

async function quoteStatus(request: APIRequestContext, id: string): Promise<string> {
  return (await apiJson<Workspace>(request, `/api/rfqs/${id}`)).body.quote.status;
}

async function openDialog(page: Page, id: string) {
  await page.goto(`/rfqs/${id}/preview`);
  await page.getByRole("button", { name: "Enviar por WhatsApp" }).click();
  return page.getByRole("dialog", { name: "Enviar por WhatsApp" });
}

test("asks for a missing number, opens the buyer's chat and waits for the rep to confirm", async ({
  page,
  context,
  request,
}) => {
  await context.route("https://wa.me/**", (route) => route.fulfill({ body: "chat" }));
  const buyer = `Eléctrica Peña ${Date.now()}`;
  const { id, folio } = await approvedQuote(request, buyer, null);
  const dialog = await openDialog(page, id);

  const phone = dialog.getByLabel(`WhatsApp de ${buyer}`);
  await phone.fill("123");
  await dialog.getByRole("button", { name: "Guardar y continuar" }).click();
  await expect(dialog.getByText("El teléfono de WhatsApp no es válido.")).toBeVisible();
  await phone.fill("81 1234 0001");
  await dialog.getByRole("button", { name: "Guardar y continuar" }).click();
  await expect(dialog.getByText("+528112340001")).toBeVisible();

  const [popup, download] = await Promise.all([
    context.waitForEvent("page"),
    page.waitForEvent("download"),
    dialog.getByRole("link", { name: "Abrir chat" }).click(),
  ]);
  const chat = new URL(popup.url());
  expect(`${chat.origin}${chat.pathname}`).toBe("https://wa.me/528112340001");
  expect(chat.searchParams.get("text")).toContain(folio);
  expect(chat.searchParams.get("text")).toContain("Adjuntamos PDF");
  expect(download.suggestedFilename()).toBe(`${folio}.pdf`);
  expect(await quoteStatus(request, id)).toBe("APPROVED");

  await dialog.getByRole("button", { name: "Sí, marcar como enviada" }).click();
  await expect(page.getByRole("heading", { name: `${folio} · Enviada` })).toBeVisible();
  await expect(page.getByRole("button", { name: "Enviar por WhatsApp" })).toHaveCount(0);
  expect(await quoteStatus(request, id)).toBe("SENT");
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("shares the PDF with the message, and a cancelled share changes nothing", async ({ page, request }) => {
    await page.addInitScript(() => {
      const shared: Array<{ name: string; type: string; size: number; text: string }> = [];
      Object.assign(window, { shared, cancelShare: true });
      Object.defineProperty(navigator, "canShare", { value: () => true });
      Object.defineProperty(navigator, "share", {
        value: async (data: { files: File[]; text: string }) => {
          if ((window as unknown as { cancelShare: boolean }).cancelShare) throw new DOMException("cancel", "AbortError");
          const file = data.files[0]!;
          shared.push({ name: file.name, type: file.type, size: file.size, text: data.text });
        },
      });
    });
    const { id, folio } = await approvedQuote(request, `Obra Celular ${Date.now()}`, "8112340002");
    const dialog = await openDialog(page, id);
    const share = dialog.getByRole("button", { name: "Compartir PDF y mensaje" });

    await share.click();
    await expect(dialog.getByRole("button", { name: "Sí, marcar como enviada" })).toHaveCount(0);
    await expect(dialog.getByRole("alert")).toHaveCount(0);

    await page.evaluate(() => Object.assign(window, { cancelShare: false }));
    await share.click();
    await expect(dialog.getByRole("button", { name: "Sí, marcar como enviada" })).toBeInViewport();
    const [sent] = await page.evaluate(
      () => (window as unknown as { shared: Array<{ name: string; type: string; size: number; text: string }> }).shared,
    );
    expect(sent).toMatchObject({ name: `${folio}.pdf`, type: "application/pdf" });
    expect(sent!.size).toBeGreaterThan(100);
    expect(sent!.text).toContain(folio);
    expect(await quoteStatus(request, id)).toBe("APPROVED");
  });
});

test("a draft cannot open the send action", async ({ page, request }) => {
  const created = await apiJson<Workspace>(request, "/api/rfqs", {
    method: "POST",
    headers: headers("draft"),
    data: { pasted_text: "3 pastillas QO 1P 20A", customer_unassigned: true },
  });
  for (const path of ["", "/preview"]) {
    await page.goto(`/rfqs/${created.body.rfq.id}${path}`);
    await expect(page.locator('main [data-variant="primary"]').first()).toBeVisible();
    await expect(page.getByRole("button", { name: "Enviar por WhatsApp" })).toHaveCount(0);
  }
});
