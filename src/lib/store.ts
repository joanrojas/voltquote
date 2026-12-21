import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { AsyncLocalStorage } from "node:async_hooks";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { AuditEvent, LostSaleEvent } from "@voltquote/schema";
import { SANDBOX_DISTRIBUTOR_ID } from "@voltquote/schema";
import { ApiError } from "./errors";
import { MAX_STORED_AUDIT_EVENTS, MAX_STORED_IDEMPOTENCY_KEYS } from "./upload-limits";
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

export function emptyStore(): MemoryStore {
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

const SANDBOX_INBOX_SEED_SNAPSHOT = "__sandbox_inbox_seed.json";

function sandboxInboxSeedSnapshotPath(): string {
  return join(sandboxStoreDir(), SANDBOX_INBOX_SEED_SNAPSHOT);
}

/** File-store snapshot of the seeded Golden RFQ inbox so tests and cold starts skip rematching. */
export function readSandboxInboxSeedSnapshot(): MemoryStore | null {
  const path = sandboxInboxSeedSnapshotPath();
  if (!existsSync(path)) return null;
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as SerializedStore;
    const store = deserialize(parsed);
    if (!store.seeded || store.rfqs.size === 0 || !store.customersSeeded) return null;
    return store;
  } catch {
    return null;
  }
}

export function writeSandboxInboxSeedSnapshot(store: MemoryStore): void {
  if (!store.seeded || store.rfqs.size === 0 || !store.customersSeeded) return;
  const dir = sandboxStoreDir();
  mkdirSync(dir, { recursive: true });
  const path = sandboxInboxSeedSnapshotPath();
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, JSON.stringify(serialize(cloneStore(store))));
  renameSync(tmp, path);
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

const STORE_CONNECT_MESSAGE =
  "No pudimos conectar con la base de datos; reintenta en unos segundos";

type PgPool = import("pg").Pool;
type PgPoolClient = import("pg").PoolClient;

const globalPg = globalThis as typeof globalThis & {
  __voltquotePgPool?: PgPool;
  __voltquotePgPoolUrl?: string;
};

export function sslConfigForUrl(url: string): { rejectUnauthorized: boolean } | undefined {
  try {
    const parsed = new URL(url);
    const sslmode = (parsed.searchParams.get("sslmode") ?? process.env.PGSSLMODE ?? "").toLowerCase();
    if (sslmode === "disable") return undefined;
    const hosted =
      /supabase\.co|neon\.tech|amazonaws\.com|pooler\.supabase\.com/i.test(parsed.hostname) ||
      sslmode === "require" ||
      sslmode === "verify-ca" ||
      sslmode === "verify-full" ||
      sslmode === "prefer";
    if (!hosted) return undefined;
    // Production TLS must verify the server certificate. sslmode=require used to
    // disable verification, which allowed MITM on hosted Postgres.
    return { rejectUnauthorized: true };
  } catch {
    const sslmode = (process.env.PGSSLMODE ?? "").toLowerCase();
    if (sslmode === "require" || sslmode === "verify-ca" || sslmode === "verify-full" || sslmode === "prefer") {
      return { rejectUnauthorized: true };
    }
    return undefined;
  }
}

async function getPool(): Promise<PgPool> {
  const url = process.env.DATABASE_URL?.trim();
  if (!url) throw new ApiError(503, "STORE_UNAVAILABLE", STORE_CONNECT_MESSAGE);
  if (globalPg.__voltquotePgPool && globalPg.__voltquotePgPoolUrl === url) {
    return globalPg.__voltquotePgPool;
  }
  if (globalPg.__voltquotePgPool) {
    await globalPg.__voltquotePgPool.end().catch(() => undefined);
    globalPg.__voltquotePgPool = undefined;
    globalPg.__voltquotePgPoolUrl = undefined;
  }
  const { default: pg } = await import("pg");
  const pool = new pg.Pool({
    connectionString: url,
    max: 2,
    connectionTimeoutMillis: 8_000,
    idleTimeoutMillis: 10_000,
    ssl: sslConfigForUrl(url),
  });
  pool.on("error", () => {
    // Idle client errors must not crash the process or leak connection details.
  });
  globalPg.__voltquotePgPool = pool;
  globalPg.__voltquotePgPoolUrl = url;
  return pool;
}

export async function resetPostgresPool(): Promise<void> {
  const pool = globalPg.__voltquotePgPool;
  globalPg.__voltquotePgPool = undefined;
  globalPg.__voltquotePgPoolUrl = undefined;
  if (pool) await pool.end().catch(() => undefined);
}

/** Lightweight connectivity probe for `/api/health`. Never returns connection strings or errors. */
export async function pingPostgres(): Promise<boolean> {
  if (!process.env.DATABASE_URL?.trim()) return true;
  try {
    const pool = await getPool();
    await pool.query("SELECT 1");
    return true;
  } catch {
    return false;
  }
}

function translateStoreError(error: unknown): never {
  if (error instanceof ApiError) throw error;
  throw new ApiError(503, "STORE_UNAVAILABLE", STORE_CONNECT_MESSAGE);
}

export async function withAppClient<T>(
  distributorId: string,
  fn: (client: PgPoolClient) => Promise<T>,
): Promise<T> {
  const pool = await getPool();
  let client: PgPoolClient | undefined;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    await client.query("SET LOCAL ROLE voltquote_app");
    await client.query("SET LOCAL statement_timeout = '15000'");
    await client.query("SELECT set_config('app.distributor_id', $1, true)", [distributorId]);
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    if (client) {
      try {
        await client.query("ROLLBACK");
      } catch {
        // ignore rollback failure after the original error
      }
    }
    translateStoreError(error);
  } finally {
    client?.release();
  }
  throw new ApiError(503, "STORE_UNAVAILABLE", STORE_CONNECT_MESSAGE);
}

export async function withSeedLock<T>(
  distributorId: string,
  fn: (client: PgPoolClient) => Promise<T>,
): Promise<T> {
  return withAppClient(distributorId, async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`voltquote-seed:${distributorId}`]);
    return fn(client);
  });
}

export async function readWorkspaceSnapshot(
  client: PgPoolClient,
  distributorId: string,
): Promise<MemoryStore | null> {
  const result = await client.query<{ payload: SerializedStore }>(
    "SELECT payload FROM workspace_snapshot WHERE distributor_id = $1 AND snapshot_key = 'default' FOR UPDATE",
    [distributorId],
  );
  const payload = result.rows[0]?.payload;
  return payload ? deserialize(payload) : null;
}

export async function writeWorkspaceSnapshot(
  client: PgPoolClient,
  distributorId: string,
  store: MemoryStore,
): Promise<void> {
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
}

async function readPostgresStore(distributorId: string): Promise<MemoryStore | null> {
  if (!postgresEnabled()) return null;
  return withAppClient(distributorId, async (client) => {
    const snapshot = await readWorkspaceSnapshot(client, distributorId);
    return snapshot ?? emptyStore();
  });
}

async function writePostgresStore(distributorId: string, store: MemoryStore): Promise<void> {
  if (!postgresEnabled()) return;
  await withAppClient(distributorId, async (client) => {
    await writeWorkspaceSnapshot(client, distributorId, store);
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
    const store = fromPg ?? emptyStore();
    store.lostSaleEvents = await readLostSaleEvents(id);
    stores().set(id, store);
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
  const next = cloneStore(store);
  next.revision = store.revision + 1;
  if (postgresEnabled()) {
    await writePostgresStore(id, next);
  } else {
    writeFileStore(id, next);
  }
  store.revision = next.revision;
}

export function cloneStore(store: MemoryStore): MemoryStore {
  return deserialize(serialize(store));
}

export function replaceStore(distributorId: string, store: MemoryStore): void {
  stores().set(distributorId, store);
}

function asSafeCentavos(value: unknown, field: string): number {
  const numeric = typeof value === "bigint" ? Number(value) : Number(value);
  if (!Number.isSafeInteger(numeric) || numeric < 0) {
    throw new ApiError(500, "STORE_PG_FAILED", `Valor de ${field} fuera de rango seguro`);
  }
  return numeric;
}

function rowToLostSaleEvent(row: Record<string, unknown>): LostSaleEvent {
  return {
    id: String(row.id),
    distributor_id: String(row.distributor_id),
    rfq_id: String(row.rfq_id),
    quote_id: String(row.quote_id),
    line_id: row.line_id == null ? null : String(row.line_id),
    sku_code: String(row.sku_code ?? ""),
    reason: row.reason as LostSaleEvent["reason"],
    competitor_price_centavos:
      row.competitor_price_centavos == null
        ? null
        : asSafeCentavos(row.competitor_price_centavos, "competitor_price_centavos"),
    note: row.note == null ? null : String(row.note),
    lost_amount_centavos: asSafeCentavos(row.lost_amount_centavos, "lost_amount_centavos"),
    actor_id: String(row.actor_id),
    recorded_at: new Date(String(row.recorded_at)).toISOString(),
    scope: row.scope as LostSaleEvent["scope"],
    brand: row.brand == null ? null : String(row.brand),
    family: row.family == null ? null : String(row.family),
    buyer_key: String(row.buyer_key),
    buyer_name: String(row.buyer_name),
  };
}

export async function readLostSaleEvents(distributorId: string): Promise<LostSaleEvent[]> {
  if (!postgresEnabled()) return getStore(distributorId).lostSaleEvents;
  return withAppClient(distributorId, async (client) => {
    const result = await client.query(
      `SELECT id, distributor_id, rfq_id, quote_id, line_id, sku_code, reason,
              competitor_price_centavos, note, lost_amount_centavos, actor_id, recorded_at,
              scope, brand, family, buyer_key, buyer_name
         FROM lost_sale_events
        WHERE distributor_id = $1
        ORDER BY recorded_at ASC, id ASC`,
      [distributorId],
    );
    return result.rows.map((row) => rowToLostSaleEvent(row as Record<string, unknown>));
  });
}

async function insertLostSaleEvent(
  client: import("pg").PoolClient,
  event: LostSaleEvent,
): Promise<void> {
  await client.query(
    `INSERT INTO lost_sale_events (
       id, distributor_id, rfq_id, quote_id, line_id, sku_code, reason,
       competitor_price_centavos, note, lost_amount_centavos, actor_id, recorded_at,
       scope, brand, family, buyer_key, buyer_name
     ) VALUES (
       $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17
     )`,
    [
      event.id,
      event.distributor_id,
      event.rfq_id,
      event.quote_id,
      event.line_id,
      event.sku_code,
      event.reason,
      event.competitor_price_centavos,
      event.note,
      event.lost_amount_centavos,
      event.actor_id,
      event.recorded_at,
      event.scope,
      event.brand,
      event.family,
      event.buyer_key,
      event.buyer_name,
    ],
  );
}

/** Persist a lost-sale event and the workspace snapshot in one transaction. */
export async function commitLostSaleStore(
  distributorId: string,
  nextStore: MemoryStore,
  event: LostSaleEvent,
): Promise<void> {
  nextStore.revision += 1;
  if (postgresEnabled()) {
    await withAppClient(distributorId, async (client) => {
      const current = await client.query<{ payload: SerializedStore }>(
        "SELECT payload FROM workspace_snapshot WHERE distributor_id = $1 AND snapshot_key = 'default' FOR UPDATE",
        [distributorId],
      );
      const existing = current.rows[0]?.payload;
      if (existing && (existing.revision ?? 0) !== nextStore.revision - 1) {
        throw new ApiError(409, "STALE_STORE_REVISION", "El workspace cambió en otra solicitud; recarga");
      }
      await insertLostSaleEvent(client, event);
      await client.query(
        `INSERT INTO workspace_snapshot (distributor_id, snapshot_key, payload, updated_at)
         VALUES ($1, 'default', $2::jsonb, NOW())
         ON CONFLICT (distributor_id, snapshot_key)
         DO UPDATE SET payload = EXCLUDED.payload, updated_at = NOW()`,
        [distributorId, JSON.stringify(serialize(nextStore))],
      );
    });
    replaceStore(distributorId, nextStore);
    return;
  }
  writeFileStore(distributorId, nextStore);
  replaceStore(distributorId, nextStore);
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

export function mexicoCityYear(now = new Date()): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Mexico_City",
    year: "numeric",
  }).format(now);
}

export function formatQuoteFolio(n: number, now = new Date()): string {
  return `COT-${mexicoCityYear(now)}-${String(n).padStart(4, "0")}`;
}

export function nextFolio(now = new Date()): string {
  const store = getStore();
  const n = store.folioSeq++;
  return formatQuoteFolio(n, now);
}

export function appendAudit(event: AuditEvent) {
  const store = getStore(event.distributor_id);
  store.audit.push(Object.freeze({ ...event, payload: { ...event.payload } }));
  if (store.audit.length > MAX_STORED_AUDIT_EVENTS) {
    store.audit.splice(0, store.audit.length - MAX_STORED_AUDIT_EVENTS);
  }
}

/** Quotes are retained for the tenant. Silent eviction past 120 records is disabled. */
export function boundStoredQuotes(distributorId?: string): void {
  void getStore(distributorId);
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
