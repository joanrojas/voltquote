import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  SANDBOX_DISTRIBUTOR_ID,
  SANDBOX_LEGAL_NAME,
  SANDBOX_SLUG,
} from "@voltquote/schema";
import { generateCatalog } from "./catalog.js";
import { generateCustomers } from "./customers.js";
import { generateBrandEquivalents } from "./equivalents.js";
import { writeCatalogExcel } from "./excel.js";
import { generateGoldenRfqs } from "./golden.js";
import { generateWa04GoldenRfqs } from "./golden-wa04.js";
import { demoChannelRoutes } from "./channel-routes.js";
import { Rng, SANDBOX_SEED } from "./rng.js";

export interface GenerateOptions {
  outDir: string;
  skuCount?: number;
}

export async function generateSandbox(options: GenerateOptions) {
  const outDir = options.outDir;
  mkdirSync(outDir, { recursive: true });
  mkdirSync(join(outDir, "erp_exports"), { recursive: true });
  mkdirSync(join(outDir, "golden_rfqs"), { recursive: true });

  const rng = new Rng(SANDBOX_SEED);
  const catalog = generateCatalog(rng, options.skuCount ?? 2500);
  forceEvalStock(catalog.stock, catalog.skus.map((s) => s.erp_sku_id));
  const staleTrap = catalog.prices.find((p) => p.erp_sku_id === "IUSA-THW10-AZ-RLL100");
  if (staleTrap) staleTrap.price_updated_at = "2026-12-14T09:00:00-06:00";
  const customers = generateCustomers();
  const equivalents = generateBrandEquivalents(catalog.skus);
  if (equivalents.length < 400 || equivalents.length > 550) {
    throw new Error(`BrandEquivalent seed must be 400–550 rows, got ${equivalents.length}`);
  }

  const goldenInput = {
    outDir,
    skus: catalog.skus,
    prices: catalog.prices,
    stock: catalog.stock,
    customers,
  };
  const golden = await generateGoldenRfqs(goldenInput);
  const wa04Golden = await generateWa04GoldenRfqs(goldenInput);

  writeJsonl(join(outDir, "skus.jsonl"), catalog.skus);
  writeJsonl(join(outDir, "prices.jsonl"), catalog.prices);
  writeJsonl(join(outDir, "stock.jsonl"), catalog.stock);
  writeJsonl(join(outDir, "customers.jsonl"), customers);
  writeFileSync(join(outDir, "brand_equivalents.json"), JSON.stringify(equivalents, null, 2));
  writeFileSync(join(outDir, "golden_rfqs.json"), JSON.stringify(golden, null, 2));
  writeFileSync(join(outDir, "golden_rfqs_wa04.json"), JSON.stringify(wa04Golden, null, 2));
  writeFileSync(join(outDir, "channel_routes.json"), JSON.stringify(demoChannelRoutes(), null, 2));
  writeFileSync(
    join(outDir, "manifest.json"),
    JSON.stringify(
      {
        distributor_id: SANDBOX_DISTRIBUTOR_ID,
        slug: SANDBOX_SLUG,
        legal_name: SANDBOX_LEGAL_NAME,
        seed: SANDBOX_SEED,
        sku_count: catalog.skus.length,
        duplicate_sku_count: catalog.duplicateSkuIds.length,
        copper_sku_count: catalog.skus.filter((s) => s.is_copper_indexed).length,
        stale_copper_count: catalog.prices.filter((p) => p.price_updated_at.startsWith("2026-12-14")).length,
        customer_count: customers.length,
        brand_equivalent_count: equivalents.length,
        golden_rfq_count: golden.length,
        golden_rfq_wa04_count: wa04Golden.length,
        branches: ["CEDIS_MTY", "SUC_CDMX_VALLEJO", "SUC_GDL"],
        generated_at: "2026-12-20T12:00:00-06:00",
      },
      null,
      2,
    ),
  );

  writeCsv(
    join(outDir, "erp_exports", "sandbox_catalog.csv"),
    catalog.skus.map((s) => ({
      erp_sku_id: s.erp_sku_id,
      erp_code: s.erp_code,
      manufacturer_part_number: s.manufacturer_part_number,
      raw_description: s.raw_description,
      brand_raw: s.brand_raw,
      category_raw: s.category_raw,
      selling_uom: s.selling_uom,
      base_uom: s.base_uom,
      pack_conversion_factor: s.pack_conversion_factor,
      is_copper_indexed: s.is_copper_indexed,
      is_active: s.is_active,
      sat_clave_prod_serv: s.sat_clave_prod_serv,
      updated_at: s.updated_at,
    })),
  );
  writeCsv(join(outDir, "erp_exports", "sandbox_prices.csv"), catalog.prices);
  writeCsv(join(outDir, "erp_exports", "sandbox_stock.csv"), catalog.stock);
  writeCsv(
    join(outDir, "erp_exports", "sandbox_customers.csv"),
    customers.map((c) => ({
      ...c,
      brand_discounts: JSON.stringify(c.brand_discounts),
    })),
  );

  await writeCatalogExcel(
    join(outDir, "erp_exports", "sandbox_catalog.xlsx"),
    catalog.skus.map((s) => ({
      Clave: s.erp_sku_id,
      Codigo: s.erp_code,
      MPN: s.manufacturer_part_number,
      Descripcion: s.raw_description,
      Marca: s.brand_raw,
      Categoria: s.category_raw,
      UDM: s.selling_uom,
      UDM_BASE: s.base_uom,
      Factor: s.pack_conversion_factor,
      Cobre: s.is_copper_indexed ? "SI" : "NO",
      Activo: s.is_active ? "SI" : "NO",
      SAT: s.sat_clave_prod_serv,
      Actualizado: s.updated_at,
    })),
  );
  await writeCatalogExcel(
    join(outDir, "erp_exports", "sandbox_prices.xlsx"),
    catalog.prices.map((p) => ({
      Clave: p.erp_sku_id,
      Lista: p.price_list_code,
      Moneda: p.currency,
      Precio: p.list_price,
      Costo: p.unit_cost,
      MargenMin: p.min_margin_pct,
      FechaPrecio: p.price_updated_at,
    })),
  );

  return {
    sku_count: catalog.skus.length,
    golden_rfq_count: golden.length,
    brand_equivalent_count: equivalents.length,
    outDir,
  };
}

function forceEvalStock(
  stock: Array<{ erp_sku_id: string; qty_available: number; qty_on_hand: number; qty_committed: number }>,
  skuIds: string[],
) {
  // Keep a deterministic OOS breaker for trap RFQs, and ensure hero SKUs used
  // by Golden RFQs have sellable stock so matching evals are not dominated by ZERO_STOCK.
  const oosId = skuIds.find((id) => id === "BR120") ?? skuIds.find((id) => id.startsWith("BR1")) ?? skuIds[0]!;
  const hero = new Set([
    "QO120",
    "QO230",
    "Q120",
    "QOD6EMP",
    "POL-NJA-34",
    "LEV-DUP-COM-BLA",
    "LEV-CAN-25X16-BLA",
    "SQD-HDL3100",
    "SIE-3VA100",
    "ABB-TMAX100",
    "LC1D18-220",
    "3RT18-220",
    "BUS-FRS-R-30",
    "MER-TRS-R-30",
    "GAB-NEMA1-303020",
    "LED-T8-18W",
  ]);
  for (const row of stock) {
    if (row.erp_sku_id === oosId) {
      row.qty_on_hand = 0;
      row.qty_committed = 0;
      row.qty_available = 0;
      continue;
    }
    const isHero =
      hero.has(row.erp_sku_id) ||
      row.erp_sku_id.includes("THW") ||
      row.erp_sku_id.startsWith("QO") ||
      row.erp_sku_id.startsWith("QOB") ||
      row.erp_sku_id.startsWith("POL-") ||
      row.erp_sku_id.startsWith("PDG-") ||
      row.erp_sku_id.startsWith("LEV-") ||
      row.erp_sku_id.startsWith("LC1D") ||
      row.erp_sku_id.startsWith("BUS-") ||
      row.erp_sku_id.startsWith("GAB-") ||
      row.erp_sku_id.startsWith("LED-");
    if (isHero && row.qty_available < 25) {
      row.qty_on_hand = 40;
      row.qty_committed = 2;
      row.qty_available = 38;
    }
  }
}

function writeJsonl(path: string, rows: unknown[]) {
  writeFileSync(path, rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
}

function writeCsv(path: string, rows: Array<Record<string, unknown> | object>) {
  if (rows.length === 0) {
    writeFileSync(path, "");
    return;
  }
  const headers = Object.keys(rows[0] as object);
  const escape = (v: unknown) => {
    const s = v === null || v === undefined ? "" : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const body = [
    headers.join(","),
    ...rows.map((row) => headers.map((h) => escape((row as Record<string, unknown>)[h])).join(",")),
  ].join("\n");
  writeFileSync(path, body + "\n");
}
