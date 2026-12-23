import { beforeEach, describe, expect, it } from "vitest";
import { commitCatalogUpload } from "../src/lib/catalog-import";
import { approveQuote, createRfq, patchQuoteLine } from "../src/lib/quote-service";
import { loadSandboxCatalog } from "../src/lib/sandbox-data";
import { getStore } from "../src/lib/store";
import { resetAll, sandboxTenant } from "./helpers";

describe("PACK-UNITS quote conversion", () => {
  beforeEach(() => {
    resetAll();
  });

  it("prices a stored box of 100 and shows the box contents", async () => {
    const tenant = await sandboxTenant();
    const csv = [
      "Clave,Descripcion,Unidad,PrecioLista,Moneda,PiezasPorCaja",
      "VQSCREW100,TORNILLO AUTORROSCANTE PACK 8X1,PZA,1.20,MXN,100",
    ].join("\n");
    await commitCatalogUpload(
      tenant,
      { name: "tornillos.csv", bytes: Buffer.from(csv, "utf8") },
      "commit-screw-pack",
    );
    const catalog = await loadSandboxCatalog();
    expect(catalog.skuById.get("VQSCREW100")?.pack_size).toBe(100);

    const rfq = await createRfq(
      tenant,
      { pasted_text: "1 caja VQSCREW100", customer_erp_id: "CLI-0482" },
      "rfq-screw-pack",
    );
    const line = rfq.quote_lines[0]!;
    expect(line.matched_sku_id).toBe("VQSCREW100");
    expect(line.quoted_qty).toBe(100);
    expect(line.quoted_uom).toBe("PZA");
    expect(line.pack_display).toBe("1 caja (100 pzas)");
    expect(line.uom_error).toBeFalsy();
    expect(line.line_total).toBeGreaterThan(0);
  });

  it("asks for the box size and does not price the line when the catalog has none", async () => {
    const tenant = await sandboxTenant();
    const rfq = await createRfq(
      tenant,
      { pasted_text: "1 caja tornillos autorroscantes 8x1", customer_erp_id: "CLI-0482" },
      "rfq-screw-missing-pack",
    );
    const line = rfq.quote_lines.find((entry) => entry.matched_sku_id) ?? rfq.quote_lines[0]!;
    expect(line.matched_sku_id).toBeTruthy();
    expect(line.uom_error).toMatch(/Cuántas piezas trae la caja/);
    expect(line.line_total).toBe(0);
    expect(line.quoted_qty).toBe(0);
    expect(line.traffic_light).toBe("YELLOW");

    await expect(
      approveQuote(tenant, rfq.rfq.id, rfq.quote.version, "approve-missing-pack"),
    ).rejects.toMatchObject({ status: 422, code: "APPROVAL_GATE_BLOCKED" });

    const patched = await patchQuoteLine(tenant, rfq.rfq.id, line.id, {
      expected_quote_version: rfq.quote.version,
      pack_size: 100,
    });
    expect(patched.updated_line.quoted_qty).toBe(100);
    expect(patched.updated_line.pack_display).toBe("1 caja (100 pzas)");
    expect(patched.updated_line.uom_error).toBeFalsy();
    expect(patched.updated_line.line_total).toBeGreaterThan(0);
  });

  it("prices 50 pieces of a box-sold SKU as one box after the seller types the pack size", async () => {
    const tenant = await sandboxTenant();
    const csv = [
      "Clave,Descripcion,Unidad,PrecioLista,Moneda",
      "VQBOX,TORNILLO CAJA SIN TAMANO,CAJA,120.00,MXN",
    ].join("\n");
    await commitCatalogUpload(
      tenant,
      { name: "caja.csv", bytes: Buffer.from(csv, "utf8") },
      "commit-box-sku",
    );
    const rfq = await createRfq(
      tenant,
      { pasted_text: "50 pzas TORNILLO CAJA SIN TAMANO VQBOX", customer_erp_id: "CLI-0482" },
      "rfq-box-pieces",
    );
    const line = rfq.quote_lines[0]!;
    const assigned =
      line.matched_sku_id === "VQBOX"
        ? { quote_version: rfq.quote.version, updated_line: line }
        : await patchQuoteLine(tenant, rfq.rfq.id, line.id, {
            expected_quote_version: rfq.quote.version,
            matched_sku_id: "VQBOX",
            requested_qty: 50,
            requested_uom: "PZA",
          });
    expect(assigned.updated_line.matched_sku_id).toBe("VQBOX");
    expect(assigned.updated_line.line_total).toBe(0);

    const patched = await patchQuoteLine(tenant, rfq.rfq.id, line.id, {
      expected_quote_version: assigned.quote_version,
      requested_qty: 50,
      requested_uom: "PZA",
      pack_size: 100,
    });
    expect(patched.updated_line.quoted_qty).toBe(1);
    expect(patched.updated_line.quoted_uom).toBe("CJA10");
    expect(patched.updated_line.pack_display).toBe("1 caja (100 pzas)");
    expect(patched.updated_line.line_total).toBeGreaterThan(0);
    expect(patched.updated_line.line_total).toBeLessThan(1000);
  });

  it("does not keep a pack size in memory when a later patch validation fails", async () => {
    const tenant = await sandboxTenant();
    const rfq = await createRfq(
      tenant,
      { pasted_text: "1 caja tornillos autorroscantes 8x1", customer_erp_id: "CLI-0482" },
      "rfq-pack-rollback",
    );
    const line = rfq.quote_lines.find((entry) => entry.matched_sku_id)!;
    await expect(
      patchQuoteLine(tenant, rfq.rfq.id, line.id, {
        expected_quote_version: rfq.quote.version,
        pack_size: 100,
        discount_pct: 99,
      }),
    ).rejects.toBeTruthy();
    const stored = getStore(tenant.distributor_id).rfqs.get(rfq.rfq.id)!;
    expect(stored.quote_lines.find((entry) => entry.id === line.id)?.pack_size_override ?? null).toBeNull();
  });

  it("clears unit and delivery confirmations when the pack size changes", async () => {
    const tenant = await sandboxTenant();
    const csv = [
      "Clave,Descripcion,Unidad,PrecioLista,Moneda",
      "VQBOX2,TORNILLO CAJA CONFIRMAR,CAJA,120.00,MXN",
    ].join("\n");
    await commitCatalogUpload(
      tenant,
      { name: "caja2.csv", bytes: Buffer.from(csv, "utf8") },
      "commit-box-sku-2",
    );
    const rfq = await createRfq(
      tenant,
      { pasted_text: "50 pzas VQBOX2", customer_erp_id: "CLI-0482" },
      "rfq-box-confirm",
    );
    const line = rfq.quote_lines[0]!;
    const sized = await patchQuoteLine(tenant, rfq.rfq.id, line.id, {
      expected_quote_version: rfq.quote.version,
      pack_size: 50,
    });
    const confirmed = await patchQuoteLine(tenant, rfq.rfq.id, line.id, {
      expected_quote_version: sized.quote_version,
      confirm_uom: true,
      delivery_time: "Mañana",
    });
    expect(confirmed.updated_line.uom_confirmed_by_user_id).toBeTruthy();
    expect(confirmed.updated_line.delivery_time?.confirmation).toBeTruthy();

    const resized = await patchQuoteLine(tenant, rfq.rfq.id, line.id, {
      expected_quote_version: confirmed.quote_version,
      pack_size: 100,
    });
    expect(resized.updated_line.quoted_qty).toBe(1);
    expect(resized.updated_line.uom_confirmed_by_user_id).toBeNull();
    expect(resized.updated_line.delivery_time?.confirmation ?? null).toBeNull();
  });
});
