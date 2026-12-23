import { existsSync } from "node:fs";
import { deflateRawSync } from "node:zlib";
import { beforeEach, describe, expect, it } from "vitest";
import { POST as previewRoute } from "../../../app/api/catalog/import/preview/route";
import { POST as commitRoute } from "../../../app/api/catalog/import/commit/route";
import { GET as templateRoute } from "../../../app/api/catalog/import/template/route";
import {
  CATALOG_TEMPLATE_CSV,
  commitCatalogUpload,
  livePriceSnapshot,
  previewCatalogUpload,
} from "../src/lib/catalog-import";
import { createRfq, getAuditTrail, searchCatalog } from "../src/lib/quote-service";
import { loadSandboxCatalog } from "../src/lib/sandbox-data";
import { MAX_CATALOG_UPLOAD_BYTES, withTempDir } from "../src/lib/upload-cap";
import { TENANT_B_ID } from "../src/lib/types";
import { resetAll, sandboxTenant, tenantB } from "./helpers";

const IMPORT_CSV = [
  "Clave,CodigoFabricante,Descripcion,Marca,Unidad,PrecioLista,Moneda,Costo,Existencia,Sucursal,FechaPrecio",
  "VQIMP20,VQIMP20,INTERRUPTOR TERMOMAGNETICO VOLTQUOTE IMPORT 20A 1P,SQUARE D,PZA,199.90,MXN,140.00,18,CEDIS_MTY,14/12/2026",
].join("\n");

function zipBombBuffer(): Buffer {
  const name = Buffer.from("xl/workbook.xml");
  const compressed = deflateRawSync(Buffer.from("tiny"));
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(0, 6);
  local.writeUInt16LE(8, 8);
  local.writeUInt32LE(compressed.length, 18);
  local.writeUInt32LE(50 * 1024 * 1024, 22);
  local.writeUInt16LE(name.length, 26);
  const localFull = Buffer.concat([local, name, compressed]);

  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(8, 10);
  central.writeUInt32LE(compressed.length, 20);
  central.writeUInt32LE(50 * 1024 * 1024, 24);
  central.writeUInt16LE(name.length, 28);
  const centralFull = Buffer.concat([central, name]);

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(centralFull.length, 12);
  eocd.writeUInt32LE(localFull.length, 16);
  return Buffer.concat([localFull, centralFull, eocd]);
}

function multipartRequest(url: string, filename: string, bytes: Buffer, extraHeaders: Record<string, string> = {}) {
  const boundary = "----voltquoteCatalog";
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: application/octet-stream\r\n\r\n`,
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
  const body = Buffer.concat([head, bytes, tail]);
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(body);
      controller.close();
    },
  });
  return new Request(url, {
    method: "POST",
    headers: {
      "content-type": `multipart/form-data; boundary=${boundary}`,
      ...extraHeaders,
    },
    body: stream,
    duplex: "half",
  } as RequestInit);
}

describe("guided catalog import", () => {
  beforeEach(() => {
    resetAll();
  });

  it("cleans temporary upload directories in try/finally", async () => {
    let captured = "";
    await expect(
      withTempDir(async (dir) => {
        captured = dir;
        expect(existsSync(dir)).toBe(true);
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(captured).toBeTruthy();
    expect(existsSync(captured)).toBe(false);
  });

  it("previews column mapping and imports while preserving price_updated_at", async () => {
    const tenant = await sandboxTenant();
    const preview = await previewCatalogUpload(tenant, {
      name: "catalogo.csv",
      bytes: Buffer.from(IMPORT_CSV, "utf8"),
    });
    expect(preview.mapping_source).toBe("RECOGNIZED");
    expect(preview.mapping.columns).toMatchObject({
      erp_sku_id: "Clave",
      raw_description: "Descripcion",
      price_updated_at: "FechaPrecio",
    });
    expect(preview.sample_rows[0]?.Clave).toBe("VQIMP20");
    expect(preview.valid_rows).toBeGreaterThan(0);

    const summary = await commitCatalogUpload(
      tenant,
      { name: "catalogo.csv", bytes: Buffer.from(IMPORT_CSV, "utf8") },
      "commit-unit-1",
    );
    expect(summary.skus_created).toBe(1);
    const live = await livePriceSnapshot(tenant, "VQIMP20");
    expect(live?.price_updated_at.startsWith("2026-12-14")).toBe(true);
    expect(summary.prices_preserved[0]?.price_updated_at).toBe(live?.price_updated_at);
    expect(summary.prices_preserved[0]?.synced_at).not.toBe(live?.price_updated_at);

    const catalog = await loadSandboxCatalog();
    expect(catalog.skuById.get("VQIMP20")?.raw_description).toContain("VOLTQUOTE IMPORT");
    expect(catalog.priceBySku.get("VQIMP20")?.price_updated_at.startsWith("2026-12-14")).toBe(true);

    const hits = await searchCatalog(tenant, "VQIMP20");
    expect(hits.some((hit) => hit.erp_sku_id === "VQIMP20")).toBe(true);

    const rfq = await createRfq(
      tenant,
      { pasted_text: "VQIMP20" },
      "rfq-import-1",
    );
    expect(rfq.quote_lines[0]?.matched_sku_id).toBe("VQIMP20");
  });

  it("rejects catalog uploads over 5 MB even without Content-Length", async () => {
    const oversized = Buffer.alloc(MAX_CATALOG_UPLOAD_BYTES + 64, 65);
    const response = await previewRoute(
      multipartRequest("http://voltquote.test/api/catalog/import/preview", "grande.csv", oversized, {
        "x-voltquote-distributor-id": TENANT_B_ID,
      }),
    );
    expect(response.status).toBe(413);
    const payload = (await response.json()) as { error: { code: string } };
    expect(payload.error.code).toBe("PAYLOAD_TOO_LARGE");
  });

  it("previews and commits through API routes and serves the sample template", async () => {
    const preview = await previewRoute(
      multipartRequest(
        "http://voltquote.test/api/catalog/import/preview",
        "plantilla.csv",
        Buffer.from(CATALOG_TEMPLATE_CSV, "utf8"),
        { "x-voltquote-distributor-id": TENANT_B_ID },
      ),
    );
    expect(preview.status).toBe(200);
    const previewBody = (await preview.json()) as { valid_rows: number; mapping_source: string };
    expect(previewBody.valid_rows).toBeGreaterThan(0);
    expect(previewBody.mapping_source).toBe("RECOGNIZED");

    const commit = await commitRoute(
      multipartRequest(
        "http://voltquote.test/api/catalog/import/commit",
        "plantilla.csv",
        Buffer.from(CATALOG_TEMPLATE_CSV, "utf8"),
        { "Idempotency-Key": "commit-1", "x-voltquote-user-id": "spoofed" },
      ),
    );
    expect(commit.status).toBe(200);
    const summary = (await commit.json()) as { skus_created: number; message: string };
    expect(summary.skus_created).toBeGreaterThan(0);
    expect(summary.message).toMatch(/Productos nuevos: \d+/);

    const replay = await commitRoute(
      multipartRequest(
        "http://voltquote.test/api/catalog/import/commit",
        "plantilla.csv",
        Buffer.from(CATALOG_TEMPLATE_CSV, "utf8"),
        { "Idempotency-Key": "commit-1" },
      ),
    );
    expect(replay.status).toBe(200);
    const replayBody = (await replay.json()) as { skus_created: number };
    expect(replayBody.skus_created).toBe(summary.skus_created);
    const tenant = await sandboxTenant();
    expect(getAuditTrail(tenant.distributor_id).filter((event) => event.action === "SYNC_CATALOG")).toHaveLength(1);

    const template = await templateRoute(new Request("http://voltquote.test/api/catalog/import/template"));
    expect(template.status).toBe(200);
    expect(template.headers.get("content-disposition")).toContain("plantilla-catalogo-voltquote.csv");
  });

  it("parses inch-mark descriptions and keeps price_updated_at when the SKU price is unchanged", async () => {
    const tenant = await sandboxTenant();
    const firstCsv = [
      "Clave,CodigoFabricante,Descripcion,Marca,Unidad,PrecioLista,Moneda,Costo,Existencia,Sucursal,FechaPrecio",
      'VQIMP12,VQIMP12,TUBO PVC 1/2",GENERICO,PZA,12.50,MXN,8.00,4,CEDIS_MTY,14/12/2026',
    ].join("\n");
    const preview = await previewCatalogUpload(tenant, {
      name: "pulgadas.csv",
      bytes: Buffer.from(firstCsv, "utf8"),
    });
    expect(preview.sample_rows[0]?.Descripcion).toContain('1/2"');
    expect(preview.valid_rows).toBeGreaterThan(0);

    await commitCatalogUpload(
      tenant,
      { name: "pulgadas.csv", bytes: Buffer.from(firstCsv, "utf8") },
      "commit-inch-ttl-1",
    );
    const firstLive = await livePriceSnapshot(tenant, "VQIMP12");
    expect(firstLive?.price_updated_at.startsWith("2026-12-14")).toBe(true);

    const secondCsv = [
      "Clave,CodigoFabricante,Descripcion,Marca,Unidad,PrecioLista,Moneda,Costo,Existencia,Sucursal,FechaPrecio",
      'VQIMP12,VQIMP12,TUBO PVC 1/2",GENERICO,PZA,12.50,MXN,8.00,4,CEDIS_MTY,20/12/2026',
    ].join("\n");
    const summary = await commitCatalogUpload(
      tenant,
      { name: "pulgadas.csv", bytes: Buffer.from(secondCsv, "utf8") },
      "commit-inch-ttl-2",
    );
    expect(summary.skus_updated).toBe(1);
    const live = await livePriceSnapshot(tenant, "VQIMP12");
    expect(live?.price_updated_at).toBe(firstLive?.price_updated_at);
    expect(summary.prices_preserved.find((row) => row.erp_sku_id === "VQIMP12")?.price_updated_at).toBe(
      firstLive?.price_updated_at,
    );
  });

  it("refreshes price_updated_at when catalog import changes only currency", async () => {
    const tenant = await sandboxTenant();
    const firstCsv = [
      "Clave,CodigoFabricante,Descripcion,Marca,Unidad,PrecioLista,Moneda,Costo,Existencia,Sucursal,FechaPrecio",
      "VQIMPFX,VQIMPFX,PASTILLA IMPORT FX,GENERICO,PZA,12.50,MXN,8.00,4,CEDIS_MTY,14/12/2026",
    ].join("\n");
    await commitCatalogUpload(
      tenant,
      { name: "fx.csv", bytes: Buffer.from(firstCsv, "utf8") },
      "commit-fx-1",
    );
    const firstLive = await livePriceSnapshot(tenant, "VQIMPFX");
    expect(firstLive?.currency).toBe("MXN");
    expect(firstLive?.price_updated_at.startsWith("2026-12-14")).toBe(true);

    const secondCsv = [
      "Clave,CodigoFabricante,Descripcion,Marca,Unidad,PrecioLista,Moneda,Costo,Existencia,Sucursal,FechaPrecio",
      "VQIMPFX,VQIMPFX,PASTILLA IMPORT FX,GENERICO,PZA,12.50,USD,8.00,4,CEDIS_MTY,20/12/2026",
    ].join("\n");
    await commitCatalogUpload(
      tenant,
      { name: "fx.csv", bytes: Buffer.from(secondCsv, "utf8") },
      "commit-fx-2",
    );
    const live = await livePriceSnapshot(tenant, "VQIMPFX");
    expect(live?.currency).toBe("USD");
    expect(live?.list_price).toBe(12.5);
    expect(live?.price_updated_at.startsWith("2026-12-20")).toBe(true);
  });

  it("rejects a zip-bomb catalog workbook before Excel expansion", async () => {
    const tenant = await sandboxTenant();
    await expect(
      previewCatalogUpload(tenant, { name: "bomba.xlsx", bytes: zipBombBuffer() }),
    ).rejects.toMatchObject({ status: 413, code: "PAYLOAD_TOO_LARGE" });
  });

  it("stores a validated pack size and rejects a box size that is not a positive integer", async () => {
    const tenant = await sandboxTenant();
    const csv = [
      "Clave,Descripcion,Unidad,PrecioLista,Moneda,PiezasPorCaja",
      "VQPACK100,TORNILLO AUTORROSCANTE 8X1,PZA,1.20,MXN,100",
      "VQPACKBAD,TORNILLO SIN TAMAÑO,CAJA,1.20,MXN,diez",
    ].join("\n");
    const preview = await previewCatalogUpload(tenant, {
      name: "empaque.csv",
      bytes: Buffer.from(csv, "utf8"),
    });
    expect(preview.mapping.columns.pack_size).toBe("PiezasPorCaja");
    expect(preview.errors.some((issue) => issue.error_code === "INVALID_PACK_SIZE")).toBe(true);
    expect(preview.valid_rows).toBe(1);

    await commitCatalogUpload(
      tenant,
      { name: "empaque.csv", bytes: Buffer.from(csv, "utf8") },
      "commit-pack-size-1",
    );
    const catalog = await loadSandboxCatalog();
    expect(catalog.skuById.get("VQPACK100")?.pack_size).toBe(100);
    expect(catalog.skuById.get("VQPACKBAD")).toBeUndefined();
  });

  it("rejects compound pack-size text and keeps the last duplicate SKU pack size", async () => {
    const tenant = await sandboxTenant();
    const bad = [
      "Clave,Descripcion,Unidad,PrecioLista,Moneda,PiezasPorCaja",
      "VQPACKX,TORNILLO COMPUESTO,PZA,1.20,MXN,10x2",
      "VQPACKY,TORNILLO FRASE,PZA,1.20,MXN,1 caja = 50",
    ].join("\n");
    const preview = await previewCatalogUpload(tenant, {
      name: "empaque-malo.csv",
      bytes: Buffer.from(bad, "utf8"),
    });
    expect(preview.errors.filter((issue) => issue.error_code === "INVALID_PACK_SIZE")).toHaveLength(2);
    expect(preview.valid_rows).toBe(0);

    const dup = [
      "Clave,Descripcion,Unidad,PrecioLista,Moneda,PiezasPorCaja",
      "VQPACKDUP,TORNILLO DUP,PZA,1.20,MXN,50",
      "VQPACKDUP,TORNILLO DUP,PZA,1.20,MXN,100",
    ].join("\n");
    await commitCatalogUpload(
      tenant,
      { name: "empaque-dup.csv", bytes: Buffer.from(dup, "utf8") },
      "commit-pack-dup-1",
    );
    const catalog = await loadSandboxCatalog();
    expect(catalog.skuById.get("VQPACKDUP")?.pack_size).toBe(100);
  });

  it("does not assume a box holds 10 pieces when the catalog omits pack size", async () => {
    const tenant = await sandboxTenant();
    const csv = [
      "Clave,Descripcion,Unidad,PrecioLista,Moneda",
      "VQPACKNONE,TORNILLO AUTORROSCANTE 8X1,CAJA,1.20,MXN",
    ].join("\n");
    await commitCatalogUpload(
      tenant,
      { name: "caja-sin-tamano.csv", bytes: Buffer.from(csv, "utf8") },
      "commit-pack-none-1",
    );
    const catalog = await loadSandboxCatalog();
    const sku = catalog.skuById.get("VQPACKNONE");
    expect(sku?.pack_size ?? null).toBeNull();
    expect(sku?.pack_conversion_factor).not.toBe(10);
  });

  it("does not use the sandbox catalog to classify another tenant's created vs updated SKUs", async () => {
    const catalog = await loadSandboxCatalog();
    const existing = catalog.skus[0]!;
    const csv = [
      "Clave,CodigoFabricante,Descripcion,Marca,Unidad,PrecioLista,Moneda,Costo,Existencia,Sucursal,FechaPrecio",
      `${existing.erp_sku_id},${existing.manufacturer_part_number},SKU TENANT B ${existing.erp_sku_id},GENERICO,PZA,10.00,MXN,7.00,1,CEDIS_MTY,14/12/2026`,
    ].join("\n");
    const summary = await commitCatalogUpload(
      tenantB(),
      { name: "tenant-b.csv", bytes: Buffer.from(csv, "utf8") },
      "tenant-b-commit",
    );
    expect(summary.skus_created).toBe(1);
    expect(summary.skus_updated).toBe(0);
  });
});
