import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { generateSandbox } from "@voltquote/sandbox";
import {
  MemoryMappingStore,
  SANDBOX_CSV_PROFILE,
  SANDBOX_XLSX_PROFILE,
  Tier1FileConnector,
} from "../src/index.js";

describe("Tier 1 CSV/Excel connector", () => {
  it("maps sandbox CSV and Excel exports through saved column profiles", async () => {
    const outDir = mkdtempSync(join(tmpdir(), "vq-erp-"));
    await generateSandbox({ outDir });

    const store = new MemoryMappingStore();
    store.save(SANDBOX_CSV_PROFILE);
    store.save({ ...SANDBOX_XLSX_PROFILE, price_columns: SANDBOX_CSV_PROFILE.price_columns });

    const csv = new Tier1FileConnector(SANDBOX_CSV_PROFILE.distributor_id, store.get(SANDBOX_CSV_PROFILE.distributor_id, SANDBOX_CSV_PROFILE.name)!, {
      skuPath: join(outDir, "erp_exports", "sandbox_catalog.csv"),
      pricePath: join(outDir, "erp_exports", "sandbox_prices.csv"),
      stockPath: join(outDir, "erp_exports", "sandbox_stock.csv"),
      customerPath: join(outDir, "erp_exports", "sandbox_customers.csv"),
    });
    const csvSnap = await csv.ingestAll();
    expect(csvSnap.skus).toHaveLength(2500);
    expect(csvSnap.prices).toHaveLength(2500);
    expect(csvSnap.stock.length).toBe(7500);
    expect(csvSnap.customers.length).toBeGreaterThanOrEqual(5);
    expect(csvSnap.skus[0]?.raw_description).toBeTruthy();

    const xlsxProfile = {
      ...SANDBOX_XLSX_PROFILE,
      price_columns: {
        erp_sku_id: "Clave",
        price_list_code: "Lista",
        currency: "Moneda",
        list_price: "Precio",
        unit_cost: "Costo",
        min_margin_pct: "MargenMin",
        price_updated_at: "FechaPrecio",
      },
    };
    store.save(xlsxProfile);
    const xlsx = new Tier1FileConnector(xlsxProfile.distributor_id, xlsxProfile, {
      skuPath: join(outDir, "erp_exports", "sandbox_catalog.xlsx"),
      pricePath: join(outDir, "erp_exports", "sandbox_prices.xlsx"),
    });
    const xlsxSkus = await xlsx.ingestSkus();
    const xlsxPrices = await xlsx.ingestPrices();
    expect(xlsxSkus).toHaveLength(2500);
    expect(xlsxPrices).toHaveLength(2500);
    expect(xlsxSkus.find((s) => s.erp_sku_id === "QO120")?.selling_uom).toBe("PZA");
  });
});
