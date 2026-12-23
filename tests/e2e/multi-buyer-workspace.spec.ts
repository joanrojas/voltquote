import { expect, test } from "@playwright/test";
import { apiJson, waitForInbox } from "./helpers";

test.describe("Multi-buyer parallel RFQ workspace", () => {
  test("creates buyers, parallel RFQs with obra, and filters the inbox", async ({ page, request }) => {
    const buyerA = await apiJson<{ id: string; commercial_name: string }>(request, "/api/customers", {
      method: "POST",
      headers: { "content-type": "application/json" },
      data: {
        commercial_name: `E2E Alfa ${Date.now()}`,
        commercial_terms: "CONTADO",
        default_discount_pct: 4,
      },
    });
    expect(buyerA.status).toBe(201);

    const buyerB = await apiJson<{ id: string; commercial_name: string }>(request, "/api/customers", {
      method: "POST",
      headers: { "content-type": "application/json" },
      data: {
        commercial_name: `E2E Beta ${Date.now()}`,
        commercial_terms: "CREDITO_30D",
        default_discount_pct: 8,
      },
    });
    expect(buyerB.status).toBe(201);

    const rfqA = await apiJson<{ rfq: { id: string }; quote: { folio: string } }>(request, "/api/rfqs", {
      method: "POST",
      headers: { "Idempotency-Key": `e2e-buyer-a-${Date.now()}`, "content-type": "application/json" },
      data: {
        pasted_text: "3 pastillas QO de 20",
        customer_id: buyerA.body.id,
        project_name: "Obra E2E Alfa",
      },
    });
    expect(rfqA.status).toBe(201);

    const rfqB = await apiJson<{ rfq: { id: string } }>(request, "/api/rfqs", {
      method: "POST",
      headers: { "Idempotency-Key": `e2e-buyer-b-${Date.now()}`, "content-type": "application/json" },
      data: {
        pasted_text: "2 rollos cable 12 rojo THW Viakon",
        customer_id: buyerB.body.id,
        project_name: "Obra E2E Beta",
      },
    });
    expect(rfqB.status).toBe(201);
    expect(rfqA.body.rfq.id).not.toBe(rfqB.body.rfq.id);

    await waitForInbox(page);
    await page.getByRole("button", { name: "Todos", exact: true }).click();
    await page.getByTestId("quote-queue").getByLabel("Comprador", { exact: true }).selectOption(buyerA.body.id);
    await expect(page.getByRole("cell", { name: "Obra E2E Alfa", exact: true })).toBeVisible();
    await expect(page.getByRole("cell", { name: "Obra E2E Beta", exact: true })).toHaveCount(0);

    await page.getByPlaceholder("Buscar Obra / Proyecto").fill("Obra E2E Alfa");
    await expect(page.locator("table tbody").getByText(buyerA.body.commercial_name)).toBeVisible();

    await page.getByRole("button", { name: "Borrador" }).click();
    await expect(page.getByRole("cell", { name: "Obra E2E Alfa", exact: true })).toBeVisible();

    await page.goto(`/clientes/${buyerA.body.id}`);
    await expect(page.getByRole("heading", { name: buyerA.body.commercial_name })).toBeVisible();
    await expect(page.getByRole("cell", { name: "Obra E2E Alfa", exact: true })).toBeVisible();
    await expect(page.getByText(/Solicitudes:/)).toBeVisible();
  });

  test("edits the contact of an existing buyer and warns when it is shared", async ({ page, request }) => {
    const stamp = String(Date.now());
    const phone = `81${stamp.slice(-8)}`;
    const email = `compras-${stamp}@obra.mx`;
    const create = (name: string) =>
      apiJson<{ id: string; commercial_name: string }>(request, "/api/customers", {
        method: "POST",
        data: { commercial_name: `${name} ${stamp}`, commercial_terms: "CONTADO", default_discount_pct: 0 },
      });
    const buyer = (await create("E2E Contacto")).body;
    const other = (await create("E2E Compartido")).body;

    await page.goto(`/clientes/${buyer.id}`);
    const contact = page.getByTestId("customer-contact");
    await contact.getByRole("button", { name: "Editar contacto" }).click();
    await contact.getByLabel("Nombre de contacto").fill("Ana Ruiz");
    await contact.getByLabel("WhatsApp", { exact: true }).fill("12345");
    await contact.getByLabel("Correo", { exact: true }).fill(email);
    await contact.getByRole("button", { name: "Guardar contacto" }).click();
    await expect(contact.getByRole("alert")).toContainText("El teléfono de WhatsApp no es válido");

    await contact.getByLabel("WhatsApp", { exact: true }).fill(phone);
    await contact.getByRole("button", { name: "Guardar contacto" }).click();
    await expect(contact.getByRole("status")).toHaveText("Contacto guardado");
    await page.reload();
    await expect(contact).toContainText(`Ana Ruiz · +52${phone} · ${email}`);

    const shared = await apiJson<{ contact_warnings: string[] }>(request, `/api/customers/${other.id}`, {
      method: "PATCH",
      data: { email },
    });
    expect(shared.status).toBe(200);
    await page.reload();
    await expect(contact).toContainText(`Este correo también está registrado en «${other.commercial_name}»`);
  });

  test("defaults to exception-only review and blocks copying a draft WhatsApp summary", async ({ page, request }) => {
    const created = await apiJson<{
      rfq: { id: string };
      quote: { version: number };
      quote_lines: Array<{ id: string; traffic_light: string; status_override: string }>;
      whatsapp_summary: string | null;
      totals: { subtotal: number; iva_amount: number; grand_total: number };
    }>(request, "/api/rfqs", {
      method: "POST",
      headers: { "Idempotency-Key": `e2e-exception-${Date.now()}`, "content-type": "application/json" },
      data: {
        pasted_text: "3 pastillas QO de 20\nxyzsku-desconocido-999\n100 metros del cable 12 negro THW Condumex rollo 100m",
        customer_erp_id: "CLI-0482",
        project_name: "Obra Exception E2E",
      },
    });
    expect(created.status).toBe(201);
    expect(created.body.whatsapp_summary).toBeTruthy();

    await page.goto(`/rfqs/${created.body.rfq.id}`);
    await expect(page.getByRole("button", { name: /^Excepciones \(/ })).toBeVisible();
    await expect(page.getByText("Obra: Obra Exception E2E")).toBeVisible();

    const greenToggle = page.getByRole("button", { name: /Ver \d+ líneas? verdes? listas?/ });
    if (await greenToggle.count()) {
      await expect(greenToggle).toBeVisible();
      const greenSku = page.locator("table tbody tr").filter({ hasText: "Desc." });
      const before = await greenSku.count();
      await greenToggle.click();
      await expect(page.getByRole("button", { name: "Ocultar líneas verdes listas" })).toBeVisible();
      expect(await greenSku.count()).toBeGreaterThanOrEqual(before);
    }

    const summary = created.body.whatsapp_summary ?? "";
    expect(summary).toContain("BORRADOR");
    expect(summary).toContain("Obra / Proyecto: Obra Exception E2E");
    expect(summary).toContain("IVA (16%)");
    expect(summary).toContain("Total:");
    expect(summary).not.toMatch(/Cloud API|VoltQuote|autom[aá]ticamente/i);

    await expect(page.getByRole("button", { name: "Copiar para WhatsApp" })).toBeDisabled();
    await page.goto(`/rfqs/${created.body.rfq.id}/preview`);
    await expect(page.getByRole("button", { name: "Copiar resumen para WhatsApp" })).toBeDisabled();
    await expect(page.getByText(/apruébala para poder copiar el mensaje/)).toBeVisible();
  });
});
