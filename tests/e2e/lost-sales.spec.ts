import { expect, test } from "@playwright/test";
import { apiJson } from "./helpers";

async function approvePricedQuote(
  request: Parameters<typeof apiJson>[0],
  text = "3 pastillas QO 1P 20A",
) {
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
    totals: { grand_total: number; grand_total_centavos: number };
  }>(request, "/api/rfqs", {
    method: "POST",
    headers: { "Idempotency-Key": `e2e-lost-${Date.now()}`, "content-type": "application/json" },
    data: { pasted_text: text, customer_erp_id: "CLI-0482" },
  });
  expect(created.status).toBe(201);

  let version = created.body.quote.version;
  const rfqId = created.body.rfq.id;
  const patchLine = async (lineId: string, data: Record<string, unknown>) => {
    const patched = await apiJson<{ quote_version: number }>(request, `/api/rfqs/${rfqId}/lines/${lineId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      data: { expected_quote_version: version, ...data },
    });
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

  const ready = await apiJson<{ quote: { version: number }; approval_gates: Array<{ blocked: boolean }> }>(
    request,
    `/api/rfqs/${rfqId}`,
  );
  expect(ready.body.approval_gates.filter((gate) => gate.blocked)).toEqual([]);
  const approved = await apiJson<{
    quote: { status: string; folio: string | null };
    totals: { grand_total: number; grand_total_centavos: number };
    quote_lines: Array<{ id: string; line_total: number; sku: { erp_code: string } | null }>;
  }>(request, `/api/rfqs/${rfqId}/approve`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "Idempotency-Key": `e2e-lost-approve-${Date.now()}`,
    },
    data: { expected_quote_version: ready.body.quote.version },
  });
  expect(approved.status).toBe(200);
  expect(approved.body.quote.status).toBe("APPROVED");
  return { rfqId, approved: approved.body };
}

test.describe("Lost-sale tracking", () => {
  test("marks a sent quote lost and shows the exact pricing snapshot on /perdidas", async ({
    page,
    request,
  }) => {
    const { rfqId, approved } = await approvePricedQuote(request);
    const expectedCentavos = approved.totals.grand_total_centavos;
    const formatMxn = (amount: number) =>
      new Intl.NumberFormat("es-MX", {
        style: "currency",
        currency: "MXN",
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      }).format(amount);
    const formatCentavos = (centavos: number) => {
      const pesos = Math.trunc(centavos / 100);
      const cents = String(Math.abs(centavos % 100)).padStart(2, "0");
      return formatMxn(Number(`${pesos}.${cents}`));
    };
    const before = await apiJson<{ total_lost_centavos: number }>(request, "/api/lost-sales/summary");
    expect(before.status).toBe(200);

    await page.goto(`/rfqs/${rfqId}/preview`);
    await expect(page.getByRole("heading", { name: `${approved.quote.folio} · Aprobada` })).toBeVisible();
    await page.getByRole("button", { name: "Marcar como enviada" }).click();
    await expect(page.getByRole("heading", { name: `${approved.quote.folio} · Enviada` })).toBeVisible();
    await expect(page.getByRole("button", { name: "Ganada", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Marcar como enviada" })).toHaveCount(0);
    await expect(page.getByRole("combobox", { name: "Formato ERP" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Exportar pedido a ERP" })).toHaveCount(0);

    await page.goto("/");
    await page.getByRole("button", { name: "Por dar seguimiento" }).click();
    await page.getByTestId("follow-up-list").getByRole("link", { name: approved.quote.folio! }).click();
    await expect(page.getByRole("heading", { name: `${approved.quote.folio} · Enviada` })).toBeVisible();

    await page.getByRole("button", { name: "Perdida", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Marcar como perdida" })).toBeVisible();
    await page.getByRole("radio", { name: "Precio", exact: true }).check();
    await page.getByRole("button", { name: "Registrar pérdida" }).click();
    await expect(page.getByText("Cotización marcada como perdida.")).toBeVisible();
    await expect(page.getByRole("heading", { name: `${approved.quote.folio} · Perdida` })).toBeVisible();
    await expect(page.getByRole("button", { name: "Ganada", exact: true })).toHaveCount(0);
    await expect(page.getByRole("combobox", { name: "Formato ERP" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Exportar pedido a ERP" })).toHaveCount(0);

    const summary = await apiJson<{
      total_lost_centavos: number;
      by_reason: Array<{ reason: string; lost_amount_centavos: number }>;
    }>(request, "/api/lost-sales/summary");
    expect(summary.status).toBe(200);
    expect(summary.body.total_lost_centavos - before.body.total_lost_centavos).toBe(expectedCentavos);
    expect(summary.body.by_reason.find((row) => row.reason === "PRECIO")?.lost_amount_centavos).toBeGreaterThanOrEqual(
      expectedCentavos,
    );

    await page.goto("/perdidas");
    await expect(page.getByRole("heading", { name: "Ventas perdidas" })).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Principal" }).getByRole("link", { name: "Resultados" })).toBeVisible();
    const tabs = page.getByRole("navigation", { name: "Resultados" });
    await expect(tabs.getByRole("link", { name: "Pérdidas" })).toHaveAttribute("aria-current", "page");
    await expect(tabs.getByRole("link", { name: "Indicadores" })).toHaveAttribute("href", "/tablero");
    await expect(
      page.getByText(`Total perdido: ${formatCentavos(summary.body.total_lost_centavos)}`),
    ).toBeVisible();
    await expect(page.getByRole("heading", { name: "MXN perdido por motivo" })).toBeVisible();
    const precioCentavos =
      summary.body.by_reason.find((row) => row.reason === "PRECIO")?.lost_amount_centavos ?? 0;
    expect(precioCentavos).toBeGreaterThanOrEqual(expectedCentavos);
    const reasonTable = page.getByRole("table").filter({ has: page.getByRole("columnheader", { name: "Motivo" }) });
    await expect(reasonTable.getByRole("row").filter({ hasText: "Precio" }).getByText(formatCentavos(precioCentavos))).toBeVisible();
  });

  test("records a line-level loss on a won quote", async ({ page, request }) => {
    const { rfqId, approved } = await approvePricedQuote(request, "3 pastillas QO 1P 20A");
    const line = approved.quote_lines.find((entry) => entry.line_total > 0);
    expect(line).toBeTruthy();
    const sku = line!.sku?.erp_code ?? "";
    expect(sku).toBeTruthy();
    const before = await apiJson<{
      top_sin_stock_skus: Array<{ sku_code: string; lost_amount_centavos: number }>;
    }>(request, "/api/lost-sales/summary");
    expect(before.status).toBe(200);
    const beforeSku =
      before.body.top_sin_stock_skus.find((row) => row.sku_code === sku)?.lost_amount_centavos ?? 0;

    await page.goto(`/rfqs/${rfqId}/preview`);
    await page.getByRole("button", { name: "Marcar como enviada" }).click();
    await expect(page.getByRole("heading", { name: `${approved.quote.folio} · Enviada` })).toBeVisible();
    await page.getByRole("button", { name: "Ganada", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "¿El comprador confirmó el pedido?" });
    await dialog.getByRole("button", { name: "Sí, confirmar pedido" }).click();
    await expect(page.getByText("Esta cotización ya está marcada como Ganada.")).toBeVisible();
    await page.getByRole("button", { name: "Línea perdida" }).first().click();
    await expect(page.getByRole("heading", { name: "Línea perdida" })).toBeVisible();
    await page.getByRole("radio", { name: "Sin existencia", exact: true }).check();
    await page.getByRole("button", { name: "Registrar pérdida" }).click();
    await expect(page.getByText("Línea registrada como perdida.")).toBeVisible();

    const workspace = await apiJson<{ quote: { status: string } }>(request, `/api/rfqs/${rfqId}`);
    expect(workspace.body.quote.status).toBe("WON");

    const summary = await apiJson<{
      top_sin_stock_skus: Array<{ sku_code: string; lost_amount_centavos: number }>;
    }>(request, "/api/lost-sales/summary");
    const afterSku =
      summary.body.top_sin_stock_skus.find((row) => row.sku_code === sku)?.lost_amount_centavos ?? 0;
    expect(afterSku).toBeGreaterThan(beforeSku);

    await page.goto("/perdidas");
    await expect(page.getByRole("heading", { name: "SKUs que más se pierden por falta de existencia" })).toBeVisible();
    await expect(page.getByText(sku).first()).toBeVisible();
  });
});
