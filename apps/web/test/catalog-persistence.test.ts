import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import ExcelJS from "exceljs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SANDBOX_DISTRIBUTOR_ID } from "@voltquote/schema";
import { GET as searchRoute } from "../../../app/api/catalog/search/route";
import { POST as commitRoute } from "../../../app/api/catalog/import/commit/route";
import { POST as previewRoute } from "../../../app/api/catalog/import/preview/route";
import { CATALOG_FIELDS, type CatalogImportPreview, type CatalogMapping } from "../src/lib/catalog-fields";
import { commitCatalogUpload, livePriceSnapshot, previewCatalogUpload } from "../src/lib/catalog-import";
import { dropCatalogOverlayCache, refreshCatalogOverlay } from "../src/lib/catalog-overlay";
import { commitCatalogEntries } from "../src/lib/catalog-store";
import { MAX_CATALOG_ROWS } from "../src/lib/catalog-table";
import { getAuditTrail, searchCatalog } from "../src/lib/quote-service";
import { loadSandboxCatalog, resetSandboxCatalogCache } from "../src/lib/sandbox-data";
import { cloneStore, getStore, hydrateStore, sandboxStoreDir } from "../src/lib/store";
import { TENANT_B_ID } from "../src/lib/types";
import { resetAll, sandboxTenant, tenantB } from "./helpers";

const HEADER =
  "Clave,CodigoFabricante,Descripcion,Marca,Unidad,PrecioLista,Moneda,Costo,Existencia,Sucursal,FechaPrecio";
const ROW = "VQKEEP1,VQKEEP1,GABINETE PERSISTENTE,GENERICO,PZA,199.90,MXN,140.00,18,CEDIS_MTY,14/12/2026";

const OWN_HEADERS = [
  "Lista de precios mostrador,,,,,",
  "Código,Producto,P. Mostrador,Divisa,U. Med,Proveedor",
  "PROPIO-1,GABINETE PROPIO UNO,\"1,250.50\",MXN,PZA,ACME",
  "PROPIO-2,GABINETE PROPIO DOS,88.10,USD,PIEZAS,ACME",
].join("\n");
const OWN_MAPPING: CatalogMapping = {
  columns: {
    erp_sku_id: "Código",
    raw_description: "Producto",
    list_price: "P. Mostrador",
    currency: "Divisa",
    selling_uom: "U. Med",
    brand_raw: "Proveedor",
  },
};

const csv = (text: string, name = "catalogo.csv") => ({ name, bytes: Buffer.from(text, "utf8") });
const catalogPath = () => join(sandboxStoreDir(), `${SANDBOX_DISTRIBUTOR_ID}.catalog.json`);

function restart(): void {
  dropCatalogOverlayCache();
  resetSandboxCatalogCache();
}

function upload(route: "preview" | "commit", text: string, mapping?: string): Request {
  const form = new FormData();
  form.append("file", new File([text], "catalogo.csv"));
  if (mapping !== undefined) form.append("mapping", mapping);
  return new Request(`http://voltquote.test/api/catalog/import/${route}`, {
    method: "POST",
    headers: { "Idempotency-Key": crypto.randomUUID() },
    body: form,
  });
}

describe("saved catalog imports (file store)", () => {
  beforeEach(() => resetAll());
  afterEach(() => vi.unstubAllGlobals());

  it("keeps an import after a restart, with its audit event and price date", async () => {
    const tenant = await sandboxTenant();
    await commitCatalogUpload(tenant, csv([HEADER, ROW].join("\n")), "keep-1");
    restart();
    await hydrateStore(SANDBOX_DISTRIBUTOR_ID);
    expect((await searchCatalog(tenant, "VQKEEP1"))[0]?.list_price).toBe(199.9);
    expect((await livePriceSnapshot(tenant, "VQKEEP1"))?.price_updated_at).toBe("2026-12-14T00:00:00-06:00");
    expect(getAuditTrail(SANDBOX_DISTRIBUTOR_ID).filter((event) => event.action === "SYNC_CATALOG")).toHaveLength(1);
    // The catalog itself stays out of the workspace document.
    const workspace = readFileSync(join(sandboxStoreDir(), `${SANDBOX_DISTRIBUTOR_ID}.json`), "utf8");
    expect(workspace).not.toContain("GABINETE PERSISTENTE");
  });

  it("sees an import written by another instance without a restart", async () => {
    const tenant = await sandboxTenant();
    await commitCatalogUpload(tenant, csv([HEADER, ROW].join("\n")), "other-1");
    expect((await loadSandboxCatalog()).priceBySku.get("VQKEEP1")?.list_price).toBe(199.9);
    const stored = JSON.parse(readFileSync(catalogPath(), "utf8"));
    stored.revision += 1;
    stored.entries[0].price.list_price = 205.55;
    writeFileSync(catalogPath(), JSON.stringify(stored));
    expect((await loadSandboxCatalog()).priceBySku.get("VQKEEP1")?.list_price).toBe(205.55);
  });

  it("fails closed in Spanish when the saved catalog cannot be read", async () => {
    const tenant = await sandboxTenant();
    await commitCatalogUpload(tenant, csv([HEADER, ROW].join("\n")), "broken-1");
    await loadSandboxCatalog();
    writeFileSync(catalogPath(), "{ roto");
    const response = await searchRoute(new Request("http://voltquote.test/api/catalog/search?q=VQKEEP1"));
    expect(response.status).toBe(503);
    const body = (await response.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe("CATALOG_UNAVAILABLE");
    expect(body.error.message).toContain("No pudimos leer tu catálogo");
  });

  it("changes nothing when the workspace or the catalog moved on", async () => {
    const tenant = await sandboxTenant();
    await commitCatalogUpload(tenant, csv([HEADER, ROW].join("\n")), "stale-1");
    const overlay = await refreshCatalogOverlay(SANDBOX_DISTRIBUTOR_ID);
    const entry = {
      erp_sku_id: "VQKEEP1",
      sku: overlay.skus.get("VQKEEP1")!,
      price: { ...overlay.prices.get("VQKEEP1")!, list_price: 1 },
      stock: [],
    };
    const before = readFileSync(catalogPath(), "utf8");
    const store = getStore(SANDBOX_DISTRIBUTOR_ID);

    const staleWorkspace = cloneStore(store);
    staleWorkspace.revision -= 1;
    await expect(
      commitCatalogEntries(SANDBOX_DISTRIBUTOR_ID, staleWorkspace, {
        expectedRevision: overlay.revision,
        entries: [entry],
      }),
    ).rejects.toMatchObject({ status: 409, code: "STALE_STORE_REVISION" });
    await expect(
      commitCatalogEntries(SANDBOX_DISTRIBUTOR_ID, cloneStore(store), {
        expectedRevision: overlay.revision - 1,
        entries: [entry],
      }),
    ).rejects.toMatchObject({ status: 409, code: "STALE_STORE_REVISION" });

    expect(readFileSync(catalogPath(), "utf8")).toBe(before);
    expect(getStore(SANDBOX_DISTRIBUTOR_ID)).toBe(store);
    expect((await livePriceSnapshot(tenant, "VQKEEP1"))?.list_price).toBe(199.9);
  });

  it("keeps each tenant's import separate", async () => {
    await commitCatalogUpload(tenantB(), csv([HEADER, ROW].join("\n")), "tenant-b-1");
    expect((await refreshCatalogOverlay(TENANT_B_ID)).skus.has("VQKEEP1")).toBe(true);
    expect((await loadSandboxCatalog()).skuById.has("VQKEEP1")).toBe(false);
  });

  it("keeps cost and margin floor when a later file has no cost column", async () => {
    const tenant = await sandboxTenant();
    await commitCatalogUpload(tenant, csv([HEADER, ROW].join("\n")), "cost-1");
    await commitCatalogUpload(
      tenant,
      csv("Clave,Descripcion,Unidad,PrecioLista,Moneda\nVQKEEP1,GABINETE PERSISTENTE,PZA,199.90,MXN"),
      "cost-2",
    );
    const price = await livePriceSnapshot(tenant, "VQKEEP1");
    expect(price?.unit_cost).toBe(140);
    expect(price?.price_updated_at).toBe("2026-12-14T00:00:00-06:00");
    expect((await loadSandboxCatalog()).skuById.get("VQKEEP1")?.brand_raw).toBe("GENERICO");
  });

  it("does not keep the mount of a SKU whose description changed", async () => {
    const tenant = await sandboxTenant();
    const rowFor = (mpn: string, text: string, brand: string) =>
      `${HEADER}\nVQMOUNT,${mpn},${text},${brand},PZA,100.00,MXN,70.00,1,CEDIS_MTY,14/12/2026`;
    await commitCatalogUpload(tenant, csv(rowFor("QO120", "PASTILLA QO 20A 1P", "SQUARE D")), "mount-1");
    expect((await loadSandboxCatalog()).skuById.get("VQMOUNT")?.structured_specs.busbar_family).toBe("QO");
    await commitCatalogUpload(tenant, csv(rowFor("Q120", "PASTILLA QP 20A 1P", "SIEMENS")), "mount-2");
    expect((await loadSandboxCatalog()).enrichedById.get("VQMOUNT")?.structured_specs.busbar_family).toBe("QP");
  });
});

describe("column mapping for files with their own headers", () => {
  beforeEach(() => resetAll());
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("asks for the columns, imports with the choice and remembers it", async () => {
    const first = await previewRoute(upload("preview", OWN_HEADERS));
    expect(first.status).toBe(200);
    const asked = (await first.json()) as CatalogImportPreview;
    expect(asked.needs_mapping).toBe(true);
    expect(asked.missing_fields).toEqual(["list_price", "selling_uom"]);
    expect(asked.mapping.columns).toMatchObject({ erp_sku_id: "Código", raw_description: "Producto", currency: "Divisa" });
    expect(asked.sample_rows[0]?.["P. Mostrador"]).toBe("1,250.50");

    const unmapped = await commitRoute(upload("commit", OWN_HEADERS));
    expect(unmapped.status).toBe(422);
    expect(((await unmapped.json()) as { error: { message: string } }).error.message).toContain("Precio de lista");

    const reviewed = (await (
      await previewRoute(upload("preview", OWN_HEADERS, JSON.stringify(OWN_MAPPING)))
    ).json()) as CatalogImportPreview;
    expect(reviewed).toMatchObject({ needs_mapping: false, valid_rows: 2, error_rows: 0, mapping_source: "MANUAL" });
    expect(reviewed.interpreted_rows[0]).toMatchObject({ list_price: 1250.5, currency: "MXN", brand_raw: "ACME" });

    const saved = await commitRoute(upload("commit", OWN_HEADERS, JSON.stringify(OWN_MAPPING)));
    expect(saved.status).toBe(200);
    restart();
    const catalog = await loadSandboxCatalog();
    expect(catalog.priceBySku.get("PROPIO-1")?.list_price).toBe(1250.5);
    expect(catalog.priceBySku.get("PROPIO-2")).toMatchObject({ list_price: 88.1, currency: "USD" });

    const again = (await (await previewRoute(upload("preview", OWN_HEADERS))).json()) as CatalogImportPreview;
    expect(again).toMatchObject({ needs_mapping: false, mapping_source: "SAVED", valid_rows: 2 });
    const otherFormat = OWN_HEADERS.replace("P. Mostrador", "P. Mayoreo");
    const other = (await (await previewRoute(upload("preview", otherFormat))).json()) as CatalogImportPreview;
    expect(other.needs_mapping).toBe(true);
  });

  it("maps the same headers in an Excel file with a title row", async () => {
    const wb = new ExcelJS.Workbook();
    const sheet = wb.addWorksheet("Lista");
    sheet.addRow(["Lista de precios"]);
    sheet.addRow(["Código", null, "Producto", "P. Mostrador", "Divisa", "U. Med", "Proveedor"]);
    sheet.addRow(["XL-1", null, "GABINETE EXCEL", 75.25, "MXN", "PZA", "ACME"]);
    const bytes = Buffer.from(await wb.xlsx.writeBuffer());
    const preview = await previewCatalogUpload(await sandboxTenant(), { name: "lista.xlsx", bytes }, OWN_MAPPING);
    expect(preview.sample_rows[0]?.Producto).toBe("GABINETE EXCEL");
    expect(preview.interpreted_rows[0]).toMatchObject({ erp_sku_id: "XL-1", list_price: 75.25, brand_raw: "ACME" });
  });

  it("asks for the currency instead of assuming pesos", async () => {
    const tenant = await sandboxTenant();
    const file = csv("Clave,Descripcion,Unidad,PrecioLista\nUSD-1,GABINETE IMPORTADO,PZA,10.00");
    const asked = await previewCatalogUpload(tenant, file);
    expect(asked).toMatchObject({ needs_mapping: true, missing_fields: ["currency"] });
    const usd = await previewCatalogUpload(tenant, file, { ...asked.mapping, currency: "USD" });
    expect(usd.interpreted_rows[0]).toMatchObject({ list_price: 10, currency: "USD" });
  });

  it.each([
    ["not json", "{"],
    ["unknown field", JSON.stringify({ columns: { price_updated_at: "Código", otro: "x" } })],
    ["unknown currency", JSON.stringify({ columns: {}, currency: "EUR" })],
    ["column not in the file", JSON.stringify({ columns: { ...OWN_MAPPING.columns, brand_raw: "No existe" } })],
    ["price used as cost", JSON.stringify({ columns: { ...OWN_MAPPING.columns, unit_cost: "P. Mostrador" } })],
  ])("rejects an invalid mapping: %s", async (_name, mapping) => {
    const response = await previewRoute(upload("preview", OWN_HEADERS, mapping));
    expect(response.status).toBe(400);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe("VALIDATION_ERROR");
  });

  it("says in plain Spanish why each row was rejected and does not import it", async () => {
    const tenant = await sandboxTenant();
    const file = csv(
      [
        "Clave,Descripcion,Unidad,PrecioLista,Moneda,FechaPrecio",
        "OK-1,GABINETE BUENO,PZA,10.00,MXN,14/12/2026",
        "BAD-UOM,GABINETE,TARIMA,10.00,MXN,14/12/2026",
        "BAD-CUR,GABINETE,PZA,10.00,EUR,14/12/2026",
        "NO-CUR,GABINETE,PZA,10.00,,14/12/2026",
        "BAD-PRICE,GABINETE,PZA,por definir,MXN,14/12/2026",
        "NO-PRICE,GABINETE,PZA,,MXN,14/12/2026",
        "ZERO,GABINETE,PZA,0,MXN,14/12/2026",
        'COMMA,GABINETE,PZA,"12,50",MXN,14/12/2026',
        "CONFLICT,GABINETE,PZA,USD 10.00,MXN,14/12/2026",
        "BAD-DATE,GABINETE,PZA,10.00,MXN,ayer",
        "NO-DESC,,PZA,10.00,MXN,14/12/2026",
      ].join("\n"),
    );
    const preview = await previewCatalogUpload(tenant, file);
    const reasons = Object.fromEntries(preview.errors.map((issue) => [issue.erp_sku_id, issue]));
    expect(preview.valid_rows).toBe(1);
    expect(reasons["BAD-UOM"]).toMatchObject({ row_number: 3 });
    expect(reasons["BAD-UOM"]?.message).toContain('No reconocemos la unidad "TARIMA"');
    expect(reasons["BAD-CUR"]?.message).toContain('No reconocemos la moneda "EUR"');
    expect(reasons["NO-CUR"]?.message).toBe("Falta la moneda.");
    expect(reasons["BAD-PRICE"]?.message).toContain("no es un número válido");
    expect(reasons["NO-PRICE"]?.message).toContain("Precio de lista");
    expect(reasons.ZERO?.message).toContain("mayor que cero");
    expect(reasons.COMMA?.message).toContain("decimales con punto");
    expect(reasons.CONFLICT?.message).toContain("dice USD");
    expect(reasons["BAD-DATE"]?.message).toContain("día/mes/año");
    expect(reasons["NO-DESC"]?.message).toBe("Falta el dato: Descripción.");
    const text = JSON.stringify([preview.errors.map((issue) => issue.message), preview.notices]);
    for (const field of CATALOG_FIELDS) expect(text).not.toContain(field.key);

    const summary = await commitCatalogUpload(tenant, file, "rejected-1");
    expect(summary).toMatchObject({ skus_created: 1, errors_omitted: 10 });
    const catalog = await loadSandboxCatalog();
    expect(catalog.skuById.has("OK-1")).toBe(true);
    expect(catalog.skuById.has("BAD-PRICE")).toBe(false);
  });

  it("caps the number of rows", async () => {
    const rows = Array.from({ length: MAX_CATALOG_ROWS + 1 }, (_, idx) => `S${idx},G,PZA,1,MXN`);
    await expect(
      previewCatalogUpload(await sandboxTenant(), csv(["Clave,Descripcion,Unidad,PrecioLista,Moneda", ...rows].join("\n"))),
    ).rejects.toMatchObject({ status: 413 });
  });

  it("does not import a file the antivirus rejects", async () => {
    vi.stubEnv("MALWARE_SCAN_URL", "https://scan.voltquote.test/");
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ clean: false })));
    await expect(
      commitCatalogUpload(await sandboxTenant(), csv([HEADER, ROW].join("\n")), "virus-1"),
    ).rejects.toMatchObject({ status: 422, code: "FILE_REJECTED" });
    expect((await loadSandboxCatalog()).skuById.has("VQKEEP1")).toBe(false);
  });

  it("shows no internal field names on the import page", () => {
    const page = readFileSync(join(__dirname, "../../../app/catalog/import/page.tsx"), "utf8");
    expect(page).not.toMatch(/price_updated_at|synced_at|tenant|Preset/);
  });
});

describe("catalog search with counter slang", () => {
  beforeEach(() => resetAll());

  it('finds 20 A breakers for "pastilla 20"', async () => {
    const hits = await searchCatalog(await sandboxTenant(), "pastilla 20");
    expect(hits.length).toBeGreaterThan(0);
    const catalog = await loadSandboxCatalog();
    for (const hit of hits) {
      const sku = catalog.skuById.get(hit.erp_sku_id)!;
      expect(sku.category).toBe("breaker");
      expect(sku.structured_specs.amps).toBe(20);
    }
  });

  it("never lists another mount when the rep names the series", async () => {
    const tenant = await sandboxTenant();
    const hits = await searchCatalog(tenant, "pastilla QO 20");
    expect(hits.length).toBeGreaterThan(0);
    for (const hit of hits) expect(hit.busbar_family).toBe("QO");
  });

  it("does not ignore a word it does not understand", async () => {
    expect(await searchCatalog(await sandboxTenant(), "pastilla 20 zzunicornio")).toEqual([]);
  });

  it("still finds literal codes and lists everything for an empty search", async () => {
    const tenant = await sandboxTenant();
    const sku = (await loadSandboxCatalog()).skus[0]!;
    expect((await searchCatalog(tenant, sku.erp_sku_id))[0]?.erp_sku_id).toBe(sku.erp_sku_id);
    expect(await searchCatalog(tenant, "")).toHaveLength(20);
  });
});
