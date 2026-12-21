import { expect, test } from "@playwright/test";
import { apiJson, createTextRfq, waitForInbox } from "./helpers";

test.describe("VoltQuote E2E quote flow", () => {
  test("inbox loads with Golden RFQs", async ({ page }) => {
    await waitForInbox(page);
    await expect(page.getByRole("heading", { name: "Bandeja de RFQs" })).toBeVisible();
    await expect(page.getByText("Dev Viewer (local/dev)")).toBeVisible();
    await expect(page.getByRole("button", { name: "Excepciones" })).toBeVisible();
    await expect(page.getByText(/solo excepciones/)).toBeVisible();
    const exceptionRows = page.locator("table tbody tr");
    await expect(exceptionRows.first()).toBeVisible();
    expect(await exceptionRows.count()).toBeGreaterThan(0);
    await expect(page.locator("table tbody").getByText("Trampa mixta").first()).toBeVisible();
    await expect(page.locator("table tbody .traffic-red").first()).toBeVisible();
    await expect(page.locator("table tbody .traffic-yellow").first()).toBeVisible();

    await page.getByRole("button", { name: "Todos", exact: true }).click();
    const rows = page.locator("table tbody tr");
    await expect(rows.first()).toBeVisible();
    expect(await rows.count()).toBeGreaterThanOrEqual(50);
    await expect(page.getByText(/solicitudes/)).toBeVisible();
<<<<<<< HEAD
    await expect(page.locator("table tbody").getByText("Remodelación eléctrica local Centro Apodaca").first()).toBeVisible();
=======
>>>>>>> bea8dc7 (Harden Postgres persistence, safety locks, and exception-only quoting UX)
  });

  test("creates a text RFQ and opens the workspace", async ({ page }) => {
    await createTextRfq(page, "3 pastillas QO de 20\n100 metros del cable 12 negro THW Condumex rollo 100m");
    await expect(page.getByText("COT-2026-")).toBeVisible();
    await expect(page.getByText("🔴")).toBeVisible();
    await expect(page.getByText("Stock")).toBeVisible();
    await expect(page.getByText(/Desc\./).first()).toBeVisible();
  });

  test("opens a Golden RFQ workspace and inspects traffic lights, pricing, and branch stock", async ({
    page,
  }) => {
    await waitForInbox(page);
    await page.locator("table tbody tr a").first().click();
    await page.waitForURL(/\/rfqs\//);
    await expect(page.getByRole("button", { name: /^Todas \(/ })).toBeVisible();
    await expect(page.getByRole("button", { name: /^Rojas \(/ })).toBeVisible();
    await expect(page.getByRole("button", { name: /^Amarillas \(/ })).toBeVisible();
    await expect(page.getByRole("button", { name: /^Verdes \(/ })).toBeVisible();
    await expect(page.getByText(/IVA/)).toBeVisible();
    await expect(page.getByText(/MTY:/).first()).toBeVisible();
    await expect(page.getByText(/Desc\./).first()).toBeVisible();
  });

  test("searches the catalog from the SKU drawer", async ({ page }) => {
    await createTextRfq(page, "3 pastillas QO de 20");
    await page.getByRole("button", { name: /QO|Sin match|·/ }).first().click();
    await expect(page.getByRole("heading", { name: "Equivalentes y Stock" })).toBeVisible();
    await page.getByRole("button", { name: "Buscar en Catálogo" }).click();
    await page.getByPlaceholder("Buscar SKU, MPN o descripción").fill("QO120");
    await expect(page.getByText("QO120").first()).toBeVisible({ timeout: 20_000 });
  });

  test("rejects an invalid supervisor PIN and rate-limits repeated failures", async ({
    page,
    request,
  }) => {
    const created = await apiJson<{
      rfq: { id: string };
      quote: { version: number };
      quote_lines: Array<{ id: string; flags: string[] }>;
    }>(request, "/api/rfqs", {
      method: "POST",
      headers: { "Idempotency-Key": `e2e-pin-${Date.now()}`, "content-type": "application/json" },
      data: { golden_rfq_id: "GOLD-TRAP-16" },
    });
    expect(created.status).toBe(201);
    const floor = created.body.quote_lines.find((line) => line.flags.includes("BELOW_MARGIN_FLOOR"));
    expect(floor).toBeTruthy();

    await page.goto(`/rfqs/${created.body.rfq.id}`);
    const pin = page.getByPlaceholder("PIN supervisor").first();
    await expect(pin).toBeVisible();
    await pin.fill("0000");
    const [uiReject] = await Promise.all([
      page.waitForResponse(
        (response) =>
          response.url().includes(`/api/rfqs/${created.body.rfq.id}/lines/`) &&
          response.request().method() === "PATCH",
      ),
      page.getByRole("button", { name: "Autorizar margen" }).first().click(),
    ]);
    expect([403, 429]).toContain(uiReject.status());

    let lastStatus = 0;
    let retryAfter: string | undefined;
    for (let attempt = 1; attempt <= 6; attempt += 1) {
      const workspace = await apiJson<{ quote: { version: number } }>(
        request,
        `/api/rfqs/${created.body.rfq.id}`,
      );
      const patched = await request.patch(`/api/rfqs/${created.body.rfq.id}/lines/${floor!.id}`, {
        data: {
          expected_quote_version: workspace.body.quote.version,
          margin_override: { reason_code: "COMPETITOR_MATCH", supervisor_pin: "0000" },
        },
      });
      lastStatus = patched.status();
      retryAfter = patched.headers()["retry-after"];
      if (lastStatus === 429) break;
      expect([403, 429]).toContain(lastStatus);
    }
    expect(lastStatus).toBe(429);
    expect(retryAfter).toBeTruthy();
  });

  test("previews an approved quote, exports a PDF, and copies the WhatsApp summary", async ({
    page,
    request,
  }) => {
    const created = await apiJson<{
      rfq: { id: string };
      quote: { version: number; folio: string | null };
      quote_lines: Array<{
        id: string;
        flags: string[];
        traffic_light: string;
        match_type: string;
        matched_sku_id: string | null;
        line_subtotal: number;
        status_override: string;
        uom_confirmed_by_user_id: string | null;
        equivalent_confirmed_by_user_id: string | null;
        copper_price_confirmed_at: string | null;
      }>;
    }>(request, "/api/rfqs", {
      method: "POST",
      headers: { "Idempotency-Key": `e2e-pdf-${Date.now()}`, "content-type": "application/json" },
      data: { pasted_text: "3 pastillas QO 1P 20A" },
    });
    expect(created.status).toBe(201);

    let version = created.body.quote.version;
    const rfqId = created.body.rfq.id;
    const patchLine = async (lineId: string, data: Record<string, unknown>) => {
      const patched = await apiJson<{ quote_version: number }>(
        request,
        `/api/rfqs/${rfqId}/lines/${lineId}`,
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          data: { expected_quote_version: version, ...data },
        },
      );
      expect(patched.status).toBe(200);
      version = patched.body.quote_version;
    };

    for (const line of created.body.quote_lines) {
      if (line.flags.includes("UOM_CONVERTED") && !line.uom_confirmed_by_user_id) {
        await patchLine(line.id, { confirm_uom: true });
      }
      if (line.flags.includes("STALE_COPPER") && !line.copper_price_confirmed_at) {
        await patchLine(line.id, { confirm_stale_copper: true });
      }
      if (line.match_type === "EQUIVALENT" && !line.equivalent_confirmed_by_user_id) {
        await patchLine(line.id, { confirm_equivalent_nom_disclaimer: true });
      }
    }

    const workspace = await apiJson<{
      quote: { version: number };
      quote_lines: Array<{
        id: string;
        traffic_light: string;
        matched_sku_id: string | null;
        line_subtotal: number;
        status_override: string;
      }>;
    }>(request, `/api/rfqs/${rfqId}`);
    expect(workspace.status).toBe(200);
    version = workspace.body.quote.version;

    const pricedActive = workspace.body.quote_lines.filter(
      (line) =>
        line.status_override !== "POR_COTIZAR" &&
        line.status_override !== "DISCARDED" &&
        Boolean(line.matched_sku_id) &&
        line.line_subtotal > 0,
    );
    expect(pricedActive.length).toBeGreaterThan(0);

    for (const line of workspace.body.quote_lines) {
      if (line.traffic_light !== "RED") continue;
      const remainingPriced = pricedActive.filter((candidate) => candidate.id !== line.id);
      if (remainingPriced.length === 0) continue;
      await patchLine(line.id, { status_override: "POR_COTIZAR" });
    }

    const ready = await apiJson<{
      quote: { version: number };
      approval_gates: Array<{ code: string; blocked: boolean }>;
    }>(request, `/api/rfqs/${rfqId}`);
    expect(ready.status).toBe(200);
    expect(ready.body.approval_gates.filter((gate) => gate.blocked)).toEqual([]);
    version = ready.body.quote.version;

    const approved = await apiJson<{ quote: { status: string; folio: string | null }; whatsapp_summary: string | null }>(
      request,
      `/api/rfqs/${created.body.rfq.id}/approve`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Idempotency-Key": `e2e-approve-${Date.now()}`,
        },
        data: { expected_quote_version: version },
      },
    );
    expect(approved.status).toBe(200);
    expect(approved.body.quote.status).toBe("APPROVED");
    expect(approved.body.whatsapp_summary).toBeTruthy();
    expect(approved.body.whatsapp_summary).toContain("Vigencia:");
    expect(approved.body.whatsapp_summary).toContain("IVA (16%):");
    expect(approved.body.whatsapp_summary).toContain("PDF pendiente");

    await page.goto(`/rfqs/${created.body.rfq.id}/preview`);
    await expect(
      page.getByRole("heading", { name: `${approved.body.quote.folio} · APPROVED` }),
    ).toBeVisible();
    await expect(page.getByRole("heading", { name: "Resumen para WhatsApp" })).toBeVisible();
    await expect(page.getByText(/Vigencia:/).first()).toBeVisible();
    await expect(page.getByText(/IVA \(16%\)/).first()).toBeVisible();
    await expect(page.locator("textarea").filter({ hasText: "IVA (16%):" })).toBeVisible();
    await expect(page.locator("textarea").filter({ hasText: "Vigencia:" })).toBeVisible();
    await expect(page.locator("textarea").filter({ hasText: "PDF pendiente" })).toBeVisible();
    await page.getByRole("button", { name: "Copiar resumen para WhatsApp" }).click();
    await expect(page.getByRole("button", { name: "Copiado" })).toBeVisible();

    const pdf = await request.post(`/api/rfqs/${created.body.rfq.id}/export/pdf`, {
      headers: { "Idempotency-Key": `e2e-pdf-export-${Date.now()}` },
    });
    expect(pdf.status()).toBe(200);
    expect(pdf.headers()["content-type"]).toContain("application/pdf");
    const bytes = await pdf.body();
    expect(bytes.byteLength).toBeGreaterThan(500);
    expect(bytes.subarray(0, 4).toString()).toBe("%PDF");
    const exportedSummary = decodeURIComponent(pdf.headers()["x-whatsapp-summary"] ?? "");
    expect(exportedSummary).toContain("Vigencia:");
    expect(exportedSummary).toContain("IVA (16%):");
    expect(exportedSummary).toContain("Adjuntamos PDF");
  });

  test("rejects PDF uploads with an actionable Spanish 415", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("heading", { name: "Bandeja de RFQs" }).waitFor();
    const chooser = page.locator('input[type="file"]');
    await chooser.setInputFiles({
      name: "lista.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from("%PDF-1.4 fake"),
    });
    await expect(page.locator("p.text-rose-700")).toHaveText(
      "Por ahora aceptamos Excel .xlsx, CSV o texto pegado",
    );
  });
});
