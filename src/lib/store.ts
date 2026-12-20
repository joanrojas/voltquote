import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { AsyncLocalStorage } from "node:async_hooks";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { AuditEvent, LostSaleEvent } from "@voltquote/schema";
import { SANDBOX_DISTRIBUTOR_ID } from "@voltquote/schema";
import { ApiError } from "./errors";
import {
  MAX_STORED_AUDIT_EVENTS,
  MAX_STORED_IDEMPOTENCY_KEYS,
  MAX_STORED_SANDBOX_RFQS,
} from "./upload-limits";
import type { IdempotencyRecord, StoredCustomer, StoredRfq } from "./types";

export interface MemoryStore {
  rfqs: Map<string, StoredRfq>;
  customers: Map<string, StoredCustomer>;
  goldenIndex: Map<string, string>;
  audit: AuditEvent[];
  idempotency: Map<string, IdempotencyRecord>;
  lostSaleEvents: LostSaleEvent[];
  folioSeq: number;
  seeded: boolean;
  customersSeeded: boolean;
  revision: number;
}

interface SerializedStore {
  rfqs: Array<[string, StoredRfq]>;
  customers?: Array<[string, StoredCustomer]>;
  goldenIndex: Array<[string, string]>;
  audit: AuditEvent[];
  idempotency: Array<[string, IdempotencyRecord]>;
  lostSaleEvents: LostSaleEvent[];
  folioSeq: number;
  seeded: boolean;
  customersSeeded?: boolean;
  revision: number;
}

const distributorAls = new AsyncLocalStorage<string>();

const globalStores = globalThis as typeof globalThis & {
  __voltquoteStores?: Map<string, MemoryStore>;
};

function stores(): Map<string, MemoryStore> {
  if (!globalStores.__voltquoteStores) globalStores.__voltquoteStores = new Map();
  return globalStores.__voltquoteStores;
}

function activeDistributorId(explicit?: string): string {
  return explicit ?? distributorAls.getStore() ?? SANDBOX_DISTRIBUTOR_ID;
}

export function withDistributorStore<T>(distributorId: string, fn: () => T): T {
  return distributorAls.run(distributorId, fn);
}

function emptyStore(): MemoryStore {
  return {
    rfqs: new Map(),
    customers: new Map(),
    goldenIndex: new Map(),
    audit: [],
    idempotency: new Map(),
    lostSaleEvents: [],
    folioSeq: 1,
    seeded: false,
    customersSeeded: false,
    revision: 0,
  };
}

export function sandboxStoreDir(): string {
  if (process.env.VOLTQUOTE_STORE_DIR) return process.env.VOLTQUOTE_STORE_DIR;
  return join(tmpdir(), "voltquote-sandbox-store");
}

function storeFilePath(distributorId: string): string {
  return join(sandboxStoreDir(), `${distributorId}.json`);
}

function serialize(store: MemoryStore): SerializedStore {
  return {
    rfqs: [...store.rfqs.entries()],
    customers: [...store.customers.entries()],
    goldenIndex: [...store.goldenIndex.entries()],
    audit: store.audit,
    idempotency: [...store.idempotency.entries()],
    lostSaleEvents: store.lostSaleEvents,
    folioSeq: store.folioSeq,
    seeded: store.seeded,
    customersSeeded: store.customersSeeded,
    revision: store.revision,
  };
}

function deserialize(raw: SerializedStore): MemoryStore {
  return {
    rfqs: new Map(raw.rfqs ?? []),
    customers: new Map(raw.customers ?? []),
    goldenIndex: new Map(raw.goldenIndex ?? []),
    audit: raw.audit ?? [],
    idempotency: new Map(raw.idempotency ?? []),
    lostSaleEvents: raw.lostSaleEvents ?? [],
    folioSeq: raw.folioSeq ?? 1,
    seeded: Boolean(raw.seeded),
    customersSeeded: Boolean(raw.customersSeeded),
    revision: raw.revision ?? 0,
  };
}

function readFileStore(distributorId: string): MemoryStore | null {
  const path = storeFilePath(distributorId);
  if (!existsSync(path)) return null;
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as SerializedStore;
    return deserialize(parsed);
  } catch {
    throw new ApiError(500, "STORE_READ_FAILED", "No se pudo leer el estado persistido del tenant");
  }
}

function writeFileStore(distributorId: string, store: MemoryStore): void {
  const dir = sandboxStoreDir();
  mkdirSync(dir, { recursive: true });
  const path = storeFilePath(distributorId);
  const current = existsSync(path) ? readFileStore(distributorId) : null;
  if (current && current.revision !== store.revision - 1) {
    throw new ApiError(409, "STALE_STORE_REVISION", "El workspace cambió en otra solicitud; recarga");
  }
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, JSON.stringify(serialize(store)));
  renameSync(tmp, path);
}

export function postgresStoreEnabled(): boolean {
  return Boolean(process.env.DATABASE_URL?.trim()) && process.env.VOLTQUOTE_STORE !== "file";
}

function postgresEnabled(): boolean {
  return postgresStoreEnabled();
}

export async function withAppClient<T>(
  distributorId: string,
  fn: (client: import("pg").PoolClient) => Promise<T>,
): Promise<T> {
  const url = process.env.DATABASE_URL?.trim();
  if (!url) throw new ApiError(500, "STORE_UNAVAILABLE", "DATABASE_URL no está configurado");
  const { default: pg } = await import("pg");
  const pool = new pg.Pool({ connectionString: url, max: 4 });
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL ROLE voltquote_app");
    await client.query("SELECT set_config('app.distributor_id', $1, true)", [distributorId]);
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // ignore rollback failure after the original error
    }
    if (error instanceof ApiError) throw error;
    throw new ApiError(
      500,
      "STORE_PG_FAILED",
      error instanceof Error ? error.message : "Fallo de persistencia Postgres",
    );
  } finally {
    client.release();
    await pool.end();
  }
}

async function readPostgresStore(distributorId: string): Promise<MemoryStore | null> {
  if (!postgresEnabled()) return null;
  return withAppClient(distributorId, async (client) => {
    const result = await client.query<{ payload: SerializedStore }>(
      "SELECT payload FROM workspace_snapshot WHERE distributor_id = $1 AND snapshot_key = 'default' FOR UPDATE",
      [distributorId],
    );
    const payload = result.rows[0]?.payload;
    return payload ? deserialize(payload) : emptyStore();
  });
}

async function writePostgresStore(distributorId: string, store: MemoryStore): Promise<void> {
  if (!postgresEnabled()) return;
  await withAppClient(distributorId, async (client) => {
    const current = await client.query<{ payload: SerializedStore }>(
      "SELECT payload FROM workspace_snapshot WHERE distributor_id = $1 AND snapshot_key = 'default' FOR UPDATE",
      [distributorId],
    );
    const existing = current.rows[0]?.payload;
    if (existing && (existing.revision ?? 0) !== store.revision - 1) {
      throw new ApiError(409, "STALE_STORE_REVISION", "El workspace cambió en otra solicitud; recarga");
    }
    await client.query(
      `INSERT INTO workspace_snapshot (distributor_id, snapshot_key, payload, updated_at)
       VALUES ($1, 'default', $2::jsonb, NOW())
       ON CONFLICT (distributor_id, snapshot_key)
       DO UPDATE SET payload = EXCLUDED.payload, updated_at = NOW()`,
      [distributorId, JSON.stringify(serialize(store))],
    );
  });
}

export function getStore(distributorId?: string): MemoryStore {
  const id = activeDistributorId(distributorId);
  const map = stores();
  if (!map.has(id)) map.set(id, emptyStore());
  return map.get(id)!;
}

export async function hydrateStore(distributorId?: string): Promise<MemoryStore> {
  const id = activeDistributorId(distributorId);
  if (postgresEnabled()) {
    const fromPg = await readPostgresStore(id);
    stores().set(id, fromPg ?? emptyStore());
    return getStore(id);
  }
  const fromFile = readFileStore(id);
  if (fromFile) {
    stores().set(id, fromFile);
    return fromFile;
  }
  if (!stores().has(id)) stores().set(id, emptyStore());
  return getStore(id);
}

export async function persistStore(distributorId?: string): Promise<void> {
  const id = activeDistributorId(distributorId);
  const store = getStore(id);
  store.revision += 1;
  if (postgresEnabled()) {
    await writePostgresStore(id, store);
    return;
  }
  writeFileStore(id, store);
}

export function resetStore(distributorId?: string) {
  const id = activeDistributorId(distributorId);
  stores().set(id, emptyStore());
  try {
    const path = storeFilePath(id);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(serialize(emptyStore())));
  } catch {
    // tests may run on a read-only fallback path
  }
}

export function nextFolio(): string {
  const store = getStore();
  const n = store.folioSeq++;
  return `COT-2026-${String(n).padStart(4, "0")}`;
}

export function appendAudit(event: AuditEvent) {
  const store = getStore(event.distributor_id);
  store.audit.push(Object.freeze({ ...event, payload: { ...event.payload } }));
  if (store.audit.length > MAX_STORED_AUDIT_EVENTS) {
    store.audit.splice(0, store.audit.length - MAX_STORED_AUDIT_EVENTS);
  }
}

export function boundStoredQuotes(distributorId?: string): void {
  const store = getStore(distributorId);
  if (store.rfqs.size <= MAX_STORED_SANDBOX_RFQS) return;
  const extras = [...store.rfqs.values()]
    .filter((stored) => !stored.golden_rfq_id)
    .sort((a, b) => a.rfq.received_at.localeCompare(b.rfq.received_at));
  while (store.rfqs.size > MAX_STORED_SANDBOX_RFQS && extras.length > 0) {
    const victim = extras.shift()!;
    store.rfqs.delete(victim.rfq.id);
  }
}

export function listAudit(distributorId = SANDBOX_DISTRIBUTOR_ID): AuditEvent[] {
  return getStore(distributorId).audit.filter((event) => event.distributor_id === distributorId);
}

export function idempotencyKey(distributorId: string, route: string, key: string): string {
  return `${distributorId}::${route}::${key}`;
}

export function boundIdempotencyRecords(now = Date.now()): void {
  const store = getStore();
  for (const [key, record] of store.idempotency) {
    if (now - record.created_at > 24 * 3_600_000) {
      store.idempotency.delete(key);
    }
  }
  if (store.idempotency.size <= MAX_STORED_IDEMPOTENCY_KEYS) return;
  const extras = [...store.idempotency.entries()].sort((a, b) => a[1].created_at - b[1].created_at);
  while (store.idempotency.size > MAX_STORED_IDEMPOTENCY_KEYS && extras.length > 0) {
    const victim = extras.shift()!;
    store.idempotency.delete(victim[0]);
  }
}
