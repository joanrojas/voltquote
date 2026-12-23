import { beforeEach, describe, expect, it } from "vitest";
import { commitCatalogUpload } from "../src/lib/catalog-import";
import { createRfq, patchQuoteLine } from "../src/lib/quote-service";
import { loadSandboxCatalog } from "../src/lib/sandbox-data";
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
    expect(line.traffic_light).toBe("RED");

    const patched = await patchQuoteLine(tenant, rfq.rfq.id, line.id, {
      expected_quote_version: rfq.quote.version,
      pack_size: 100,
    });
    expect(patched.updated_line.quoted_qty).toBe(100);
    expect(patched.updated_line.pack_display).toBe("1 caja (100 pzas)");
    expect(patched.updated_line.uom_error).toBeFalsy();
    expect(patched.updated_line.line_total).toBeGreaterThan(0);
  });
});
