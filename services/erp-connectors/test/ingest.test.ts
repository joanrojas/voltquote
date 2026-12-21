import { createServer } from "node:http";
import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { IngestService } from "../src/ingest/service.js";
import { createConnectorServer } from "../src/http/server.js";
import { TENANT_A, TENANT_B } from "./helpers.js";

function sku(id: string, extras: Record<string, unknown> = {}) {
  return {
    erp_sku_id: id,
    erp_code: id,
    manufacturer_part_number: id,
    raw_description: `SKU ${id}`,
    brand_raw: "VIAKON",
    category_raw: "CABLES",
    selling_uom: "RLL100",
    base_uom: "M",
    pack_conversion_factor: 100,
    is_copper_indexed: true,
    is_active: true,
    sat_clave_prod_serv: "26121636",
    sat_clave_unidad: "MTR",
    updated_at: "2026-12-20T08:00:00-06:00",
    ...extras,
  };
}

function price(id: string, extras: Record<string, unknown> = {}) {
  return {
    erp_sku_id: id,
    price_list_code: "LISTA_BASE",
    currency: "MXN",
    list_price: 8025,
    unit_cost: 6420,
    min_margin_pct: 12,
    price_updated_at: "2026-12-14T09:00:00-06:00",
    ...extras,
  };
}

describe("canonical ingest API", () => {
  it("stages chunks idempotently and refreshes stock_by_branch on commit", async () => {
    const service = new IngestService();
    service.registerToken({ token: "tok-a", distributor_id: TENANT_A, scopes: ["ingest"] });
    const principal = service.authenticate("Bearer tok-a");
    const run = service.openRun(principal, {
      tier: 1,
      erp_type: "MICROSIP",
      sync_mode: "FULL",
      entity_types: ["SKU", "PRICE", "STOCK"],
    });

    const first = service.stageChunk(principal, {
      sync_run_id: run.id,
      chunk_seq: 1,
      entity_type: "SKU",
      idempotency_key: `${run.id}:SKU:1`,
      records: [sku("SLX597")],
    });
    const replay = service.stageChunk(principal, {
      sync_run_id: run.id,
      chunk_seq: 1,
      entity_type: "SKU",
      idempotency_key: `${run.id}:SKU:1`,
      records: [sku("SLX597", { raw_description: "SHOULD NOT APPLY" })],
    });
    expect(replay).toEqual(first);

    service.stageChunk(principal, {
      sync_run_id: run.id,
      chunk_seq: 1,
      entity_type: "PRICE",
      idempotency_key: `${run.id}:PRICE:1`,
      records: [price("SLX597")],
    });
    service.stageChunk(principal, {
      sync_run_id: run.id,
      chunk_seq: 1,
      entity_type: "STOCK",
      idempotency_key: `${run.id}:STOCK:1`,
      records: [
        {
          erp_sku_id: "SLX597",
          branch_code: "CEDIS_MTY",
          branch_name: "CEDIS Monterrey",
          qty_on_hand: 18,
          qty_committed: 3,
          snapshot_at: "2026-12-20T08:00:00-06:00",
        },
      ],
    });

    expect(service.liveCatalog(principal).skus.size).toBe(0);
    const committed = service.commit(principal, run.id);
    expect(committed.run.status).toBe("COMMITTED");
    expect(service.liveCatalog(principal).skus.get("SLX597")?.raw_description).toBe("SKU SLX597");
    expect(service.liveCatalog(principal).stock_by_branch.get("SLX597")).toEqual({ CEDIS_MTY: 15 });
    expect(service.auditEvents(principal).some((e) => e.action === "SYNC_CATALOG")).toBe(true);

    const livePrice = [...service.liveCatalog(principal).prices.values()][0]!;
    expect(livePrice.price_updated_at).toBe("2026-12-14T09:00:00-06:00");
    expect(livePrice.synced_at).not.toBe(livePrice.price_updated_at);
    const freshness = service.copperFreshness(principal, new Date("2026-12-20T12:00:00-06:00"));
    expect(freshness[0]?.is_stale_copper).toBe(true);
  });

  it("preserves price_updated_at when a DELTA reimport does not change the price", () => {
    const service = new IngestService();
    service.registerToken({ token: "tok-a", distributor_id: TENANT_A, scopes: ["ingest"] });
    const principal = service.authenticate("Bearer tok-a");

    const first = service.openRun(principal, {
      tier: 1,
      erp_type: "GENERIC",
      sync_mode: "DELTA",
      entity_types: ["SKU", "PRICE"],
    });
    service.stageChunk(principal, {
      sync_run_id: first.id,
      chunk_seq: 1,
      entity_type: "SKU",
      idempotency_key: `${first.id}:SKU:1`,
      records: [sku("SLX597")],
    });
    service.stageChunk(principal, {
      sync_run_id: first.id,
      chunk_seq: 1,
      entity_type: "PRICE",
      idempotency_key: `${first.id}:PRICE:1`,
      records: [price("SLX597")],
    });
    service.commit(principal, first.id);

    const second = service.openRun(principal, {
      tier: 1,
      erp_type: "GENERIC",
      sync_mode: "DELTA",
      entity_types: ["SKU", "PRICE"],
    });
    service.stageChunk(principal, {
      sync_run_id: second.id,
      chunk_seq: 1,
      entity_type: "SKU",
      idempotency_key: `${second.id}:SKU:1`,
      records: [sku("SLX597")],
    });
    service.stageChunk(principal, {
      sync_run_id: second.id,
      chunk_seq: 1,
      entity_type: "PRICE",
      idempotency_key: `${second.id}:PRICE:1`,
      records: [price("SLX597", { price_updated_at: "2026-12-20T08:00:00-06:00" })],
    });
    service.commit(principal, second.id);

    const liveSku = service.liveCatalog(principal).skus.get("SLX597");
    const livePrice = [...service.liveCatalog(principal).prices.values()][0]!;
    expect(liveSku?.raw_description).toBe("SKU SLX597");
    expect(livePrice.price_updated_at).toBe("2026-12-14T09:00:00-06:00");
    expect(livePrice.synced_at).not.toBe(livePrice.price_updated_at);
  });

  it("refreshes price_updated_at when only currency changes", () => {
    const service = new IngestService();
    service.registerToken({ token: "tok-a", distributor_id: TENANT_A, scopes: ["ingest"] });
    const principal = service.authenticate("Bearer tok-a");

    const first = service.openRun(principal, {
      tier: 1,
      erp_type: "GENERIC",
      sync_mode: "DELTA",
      entity_types: ["SKU", "PRICE"],
    });
    service.stageChunk(principal, {
      sync_run_id: first.id,
      chunk_seq: 1,
      entity_type: "SKU",
      idempotency_key: `${first.id}:SKU:1`,
      records: [sku("SLX597")],
    });
    service.stageChunk(principal, {
      sync_run_id: first.id,
      chunk_seq: 1,
      entity_type: "PRICE",
      idempotency_key: `${first.id}:PRICE:1`,
      records: [price("SLX597")],
    });
    service.commit(principal, first.id);

    const second = service.openRun(principal, {
      tier: 1,
      erp_type: "GENERIC",
      sync_mode: "DELTA",
      entity_types: ["PRICE"],
    });
    service.stageChunk(principal, {
      sync_run_id: second.id,
      chunk_seq: 1,
      entity_type: "PRICE",
      idempotency_key: `${second.id}:PRICE:1`,
      records: [price("SLX597", { currency: "USD", price_updated_at: "2026-12-20T08:00:00-06:00" })],
    });
    service.commit(principal, second.id);

    const livePrice = [...service.liveCatalog(principal).prices.values()][0]!;
    expect(livePrice.currency).toBe("USD");
    expect(livePrice.list_price).toBe(8025);
    expect(livePrice.price_updated_at).toBe("2026-12-20T08:00:00-06:00");
  });

  it("preserves price_updated_at independently for each price list of the same SKU", () => {
    const service = new IngestService();
    service.registerToken({ token: "tok-a", distributor_id: TENANT_A, scopes: ["ingest"] });
    const principal = service.authenticate("Bearer tok-a");

    const first = service.openRun(principal, {
      tier: 1,
      erp_type: "GENERIC",
      sync_mode: "DELTA",
      entity_types: ["SKU", "PRICE"],
    });
    service.stageChunk(principal, {
      sync_run_id: first.id,
      chunk_seq: 1,
      entity_type: "SKU",
      idempotency_key: `${first.id}:SKU:1`,
      records: [sku("SLX597")],
    });
    service.stageChunk(principal, {
      sync_run_id: first.id,
      chunk_seq: 1,
      entity_type: "PRICE",
      idempotency_key: `${first.id}:PRICE:1`,
      records: [
        price("SLX597", { price_list_code: "LISTA_BASE", price_updated_at: "2026-12-14T09:00:00-06:00" }),
        price("SLX597", {
          price_list_code: "LISTA_MAYOREO",
          list_price: 7500,
          unit_cost: 6000,
          price_updated_at: "2026-12-15T09:00:00-06:00",
        }),
      ],
    });
    service.commit(principal, first.id);

    const second = service.openRun(principal, {
      tier: 1,
      erp_type: "GENERIC",
      sync_mode: "DELTA",
      entity_types: ["PRICE"],
    });
    service.stageChunk(principal, {
      sync_run_id: second.id,
      chunk_seq: 1,
      entity_type: "PRICE",
      idempotency_key: `${second.id}:PRICE:1`,
      records: [
        price("SLX597", { price_list_code: "LISTA_BASE", price_updated_at: "2026-12-20T08:00:00-06:00" }),
        price("SLX597", {
          price_list_code: "LISTA_MAYOREO",
          list_price: 7400,
          unit_cost: 5900,
          price_updated_at: "2026-12-21T08:00:00-06:00",
        }),
      ],
    });
    service.commit(principal, second.id);

    const live = service.liveCatalog(principal).prices;
    expect(live.get("SLX597::LISTA_BASE")?.price_updated_at).toBe("2026-12-14T09:00:00-06:00");
    expect(live.get("SLX597::LISTA_MAYOREO")?.list_price).toBe(7400);
    expect(live.get("SLX597::LISTA_MAYOREO")?.price_updated_at).toBe("2026-12-21T08:00:00-06:00");
  });

  it("isolates tenants so A cannot read or commit B runs", () => {
    const service = new IngestService();
    service.registerToken({ token: "tok-a", distributor_id: TENANT_A, scopes: ["ingest"] });
    service.registerToken({ token: "tok-b", distributor_id: TENANT_B, scopes: ["ingest"] });
    const a = service.authenticate("Bearer tok-a");
    const b = service.authenticate("Bearer tok-b");
    const runB = service.openRun(b, {
      tier: 2,
      erp_type: "CONTPAQI",
      sync_mode: "DELTA",
      entity_types: ["SKU"],
    });
    expect(() => service.getRun(a, runB.id)).toThrow(/not found/i);
    expect(() =>
      service.stageChunk(a, {
        sync_run_id: runB.id,
        chunk_seq: 1,
        entity_type: "SKU",
        idempotency_key: `${runB.id}:SKU:1`,
        records: [sku("HACK")],
      }),
    ).toThrow(/not found/i);
    expect(() => service.commit(a, runB.id)).toThrow(/not found/i);
    expect(service.liveCatalog(a).skus.size).toBe(0);
  });

  it("normalizes MN/DLLS currencies and flags 100x cable UoM anomalies", () => {
    const service = new IngestService();
    service.registerToken({ token: "tok-a", distributor_id: TENANT_A, scopes: ["ingest"] });
    const principal = service.authenticate("Bearer tok-a");
    const run = service.openRun(principal, {
      tier: 1,
      erp_type: "GENERIC",
      sync_mode: "DELTA",
      entity_types: ["SKU", "PRICE"],
    });
    service.stageChunk(principal, {
      sync_run_id: run.id,
      chunk_seq: 1,
      entity_type: "SKU",
      idempotency_key: `${run.id}:SKU:1`,
      records: [
        sku("BADCABLE", {
          raw_description: "CAB CU THW CAL 12 R/100M",
          selling_uom: "M",
          pack_conversion_factor: 1,
        }),
      ],
    });
    service.stageChunk(principal, {
      sync_run_id: run.id,
      chunk_seq: 1,
      entity_type: "PRICE",
      idempotency_key: `${run.id}:PRICE:1`,
      records: [price("BADCABLE", { currency: "DLLS", list_price: 12.5 })],
    });
    service.commit(principal, run.id);
    const liveSku = service.liveCatalog(principal).skus.get("BADCABLE") as { warnings?: string[] };
    expect(liveSku.warnings).toContain("UOM_MISMATCH_SUSPECTED");
    expect([...service.liveCatalog(principal).prices.values()][0]?.currency).toBe("USD");
  });

  it("accepts gzip JSONL over HTTP and rejects cross-tenant tokens", async () => {
    const service = new IngestService();
    service.registerToken({ token: "tok-a", distributor_id: TENANT_A, scopes: ["ingest"] });
    service.registerToken({ token: "tok-b", distributor_id: TENANT_B, scopes: ["ingest"] });
    const server = createConnectorServer(service);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("no port");
    const base = `http://127.0.0.1:${address.port}`;

    const open = await fetch(`${base}/v1/ingest/runs`, {
      method: "POST",
      headers: { authorization: "Bearer tok-a", "content-type": "application/json" },
      body: JSON.stringify({ tier: 2, erp_type: "MICROSIP", sync_mode: "DELTA", entity_types: ["SKU"] }),
    });
    const run = (await open.json()) as { id: string };
    const jsonl = `${JSON.stringify(sku("HTTP1"))}\n`;
    const snap = await fetch(`${base}/v1/ingest/snapshots`, {
      method: "POST",
      headers: {
        authorization: "Bearer tok-a",
        "content-encoding": "gzip",
        "x-sync-run-id": run.id,
        "x-chunk-seq": "1",
        "x-entity-type": "SKU",
        "idempotency-key": `${run.id}:SKU:1`,
      },
      body: gzipSync(jsonl),
    });
    expect(snap.status).toBe(200);

    const stolen = await fetch(`${base}/v1/ingest/runs/${run.id}`, {
      headers: { authorization: "Bearer tok-b" },
    });
    expect(stolen.status).toBe(404);

    const commit = await fetch(`${base}/v1/ingest/runs/${run.id}/commit`, {
      method: "POST",
      headers: { authorization: "Bearer tok-a" },
    });
    expect(commit.status).toBe(200);
    server.close();
  });
});
