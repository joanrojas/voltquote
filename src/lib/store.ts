import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { AsyncLocalStorage } from "node:async_hooks";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { AuditEvent, LostSaleEvent } from "@voltquote/schema";
import { SANDBOX_DISTRIBUTOR_ID } from "@voltquote/schema";
import { ApiError } from "./errors";
import { SUPABASE_ROOT_2021_CA } from "./supabase-ca";
import { MAX_STORED_AUDIT_EVENTS, MAX_STORED_IDEMPOTENCY_KEYS } from "./upload-limits";
import type { IdempotencyRecord, RfqSourceFile, StoredCustomer, StoredRfq } from "./types";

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
  // A catalog import is tenant data, not part of the Golden RFQ inbox seed.
  if (store.audit.some((event) => event.action === "SYNC_CATALOG")) return;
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
    throw new ApiError(500, "STORE_READ_FAILED", "No se pudo leer la información guardada de tu distribuidora");
  }
}

function writeFileStore(distributorId: string, store: MemoryStore): void {
  const dir = sandboxStoreDir();
  mkdirSync(dir, { recursive: true });
  const path = storeFilePath(distributorId);
  const current = existsSync(path) ? readFileStore(distributorId) : null;
  if (current && current.revision !== store.revision - 1) {
    throw new ApiError(409, "STALE_STORE_REVISION", "La cotización cambió; recarga la página");
  }
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, JSON.stringify(serialize(store)));
  renameSync(tmp, path);
}

function fileStoreAllowed(): boolean {
  if (process.env.VOLTQUOTE_STORE === "file") return true;
  return process.env.NODE_ENV !== "production" && process.env.VERCEL !== "1";
}

/**
 * True for the Postgres store, false for the file store. Production without
 * DATABASE_URL throws: a per-instance temp file loses quotes across
 * serverless instances.
 */
export function postgresStoreEnabled(): boolean {
  if (process.env.VOLTQUOTE_STORE === "file") return false;
  if (process.env.DATABASE_URL?.trim()) return true;
  if (fileStoreAllowed()) return false;
  throw new ApiError(
    503,
    "STORE_UNAVAILABLE",
    "El almacenamiento no está disponible por un problema de configuración; contacta a soporte",
  );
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

const SUPABASE_HOST = /(^|\.)supabase\.(co|com)\.?$/i;
// URL parameters that make node-postgres replace an explicit `ssl` option.
const URL_SSL_PARAMS = ["sslmode", "ssl", "sslrootcert", "uselibpqcompat"];

type PgSslConfig = { rejectUnauthorized: true; ca?: string };

function urlParams(url: string): URLSearchParams {
  const start = url.indexOf("?");
  return new URLSearchParams(start < 0 ? "" : url.slice(start + 1));
}

function explicitCa(params: URLSearchParams): string | undefined {
  const inline = process.env.DATABASE_CA_CERT?.trim();
  if (inline) return inline.replace(/\\n/g, "\n");
  const path = process.env.PGSSLROOTCERT?.trim() || params.get("sslrootcert");
  if (!path) return undefined;
  try {
    return readFileSync(path, "utf8");
  } catch {
    throw new ApiError(503, "STORE_UNAVAILABLE", STORE_CONNECT_MESSAGE);
  }
}

/** TLS for hosted Postgres always verifies the server certificate. */
export function sslConfigForUrl(url: string): PgSslConfig | undefined {
  const params = urlParams(url);
  let host = params.get("host") ?? "";
  if (!host) {
    try {
      host = new URL(url).hostname;
    } catch {
      // Unparseable URL: decide from sslmode alone.
    }
  }
  const sslmode = (params.get("sslmode") ?? process.env.PGSSLMODE ?? "").toLowerCase();
  const supabase = SUPABASE_HOST.test(host);
  // Supabase is always verified TLS, whatever the URL or PGSSLMODE asks for.
  if (sslmode === "disable" && !supabase) return undefined;
  const hosted =
    supabase ||
    /neon\.tech|amazonaws\.com/i.test(host) ||
    ["require", "verify-ca", "verify-full", "prefer"].includes(sslmode);
  if (!hosted) return undefined;
  // Node's default trust store does not include Supabase's private root.
  const ca = explicitCa(params) ?? (supabase ? SUPABASE_ROOT_2021_CA : undefined);
  return ca ? { rejectUnauthorized: true, ca } : { rejectUnauthorized: true };
}

/**
 * node-postgres lets `sslmode` in the connection string overwrite `ssl`, which
 * would drop our CA. Strip the SSL parameters whenever we set `ssl` ourselves.
 */
export function poolConfigForUrl(url: string): { connectionString: string; ssl?: PgSslConfig } {
  const ssl = sslConfigForUrl(url);
  if (!ssl) return { connectionString: url };
  const params = urlParams(url);
  for (const name of URL_SSL_PARAMS) params.delete(name);
  const base = url.split("?")[0]!;
  const query = params.toString();
  return { connectionString: query ? `${base}?${query}` : base, ssl };
}

async function getPool(): Promise<PgPool> {
  const url = process.env.DATABASE_URL?.trim();
  if (!url) throw new ApiError(503, "STORE_UNAVAILABLE", STORE_CONNECT_MESSAGE);
  const { default: pg } = await import("pg");
  // No await from here until the new pool is stored: concurrent first calls
  // would each create a pool and exceed the connection limit.
  const current = globalPg.__voltquotePgPool;
  if (current && globalPg.__voltquotePgPoolUrl === url) return current;
  const pool = new pg.Pool({
    ...poolConfigForUrl(url),
    max: 2,
    connectionTimeoutMillis: 8_000,
    idleTimeoutMillis: 10_000,
  });
  pool.on("error", () => {
    // Idle client errors must not crash the process or leak connection details.
  });
  globalPg.__voltquotePgPool = pool;
  globalPg.__voltquotePgPoolUrl = url;
  if (current) await current.end().catch(() => undefined);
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
  if (!process.env.DATABASE_URL?.trim()) return fileStoreAllowed();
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

const clientAls = new AsyncLocalStorage<{ distributorId: string; client: PgPoolClient }>();

/** True inside a transaction already open for this tenant. */
export function hasAmbientClient(distributorId: string): boolean {
  return clientAls.getStore()?.distributorId === distributorId;
}

/**
 * Reuses the tenant transaction already open in this async context. A second
 * connection taken while holding the first can exhaust the two-client pool.
 */
export async function withAmbientClient<T>(
  distributorId: string,
  fn: (client: PgPoolClient) => Promise<T>,
): Promise<T> {
  const open = clientAls.getStore();
  if (open?.distributorId === distributorId) return fn(open.client);
  return withAppClient(distributorId, fn);
}

export async function withAppClient<T>(
  distributorId: string,
  fn: (client: PgPoolClient) => Promise<T>,
): Promise<T> {
  const pool = await getPool();
  let client: PgPoolClient | undefined;
  try {
    const opened = await pool.connect();
    client = opened;
    await client.query("BEGIN");
    await client.query("SET LOCAL ROLE voltquote_app");
    await client.query("SET LOCAL statement_timeout = '15000'");
    await client.query("SELECT set_config('app.distributor_id', $1, true)", [distributorId]);
    const result = await clientAls.run({ distributorId, client: opened }, () => fn(opened));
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
    throw new ApiError(409, "STALE_STORE_REVISION", "La cotización cambió; recarga la página");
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

async function writePostgresStore(
  distributorId: string,
  store: MemoryStore,
  sourceFile?: RfqSourceFile,
): Promise<void> {
  if (!postgresEnabled()) return;
  await withAppClient(distributorId, async (client) => {
    await writeWorkspaceSnapshot(client, distributorId, store);
    if (!sourceFile) return;
    await client.query(
      `INSERT INTO rfq_source_file (distributor_id, rfq_id, file_name, mime, content)
       VALUES ($1, $2, $3, $4, $5)`,
      [distributorId, sourceFile.rfq_id, sourceFile.file_name, sourceFile.mime, sourceFile.content],
    );
  });
}

/** File-store twin of rfq_source_file. `rfqId` is always a UUID, never user text. */
function sourceFilePath(distributorId: string, rfqId: string): string {
  return join(sandboxStoreDir(), "sources", distributorId, `${rfqId}.json`);
}

function writeLocalSourceFile(distributorId: string, file: RfqSourceFile): void {
  const path = sourceFilePath(distributorId, file.rfq_id);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify({ ...file, content: file.content.toString("base64") }));
}

export async function readRfqSourceFile(distributorId: string, rfqId: string): Promise<RfqSourceFile | null> {
  if (postgresEnabled()) {
    return withAppClient(distributorId, async (client) => {
      const result = await client.query<RfqSourceFile>(
        "SELECT rfq_id, file_name, mime, content FROM rfq_source_file WHERE distributor_id = $1 AND rfq_id = $2",
        [distributorId, rfqId],
      );
      return result.rows[0] ?? null;
    });
  }
  const path = sourceFilePath(distributorId, rfqId);
  if (!existsSync(path)) return null;
  const stored = JSON.parse(readFileSync(path, "utf8")) as Omit<RfqSourceFile, "content"> & { content: string };
  return { ...stored, content: Buffer.from(stored.content, "base64") };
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

/** Commits the snapshot and, for a new photo/PDF RFQ, its original file in one transaction. */
export async function persistStore(distributorId?: string, sourceFile?: RfqSourceFile): Promise<void> {
  const id = activeDistributorId(distributorId);
  const store = getStore(id);
  const next = cloneStore(store);
  next.revision = store.revision + 1;
  if (postgresEnabled()) {
    await writePostgresStore(id, next, sourceFile);
  } else {
    if (sourceFile) writeLocalSourceFile(id, sourceFile);
    try {
      writeFileStore(id, next);
    } catch (error) {
      if (sourceFile) rmSync(sourceFilePath(id, sourceFile.rfq_id), { force: true });
      throw error;
    }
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
        throw new ApiError(409, "STALE_STORE_REVISION", "La cotización cambió; recarga la página");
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

/**
 * Commits `nextStore` (audit, idempotency) with extra tenant rows as one unit.
 * Memory changes only after the commit. `file` returns how to undo its write.
 */
export async function commitStoreWith(
  distributorId: string,
  nextStore: MemoryStore,
  extra: { postgres: (client: PgPoolClient) => Promise<void>; file: () => () => void },
): Promise<void> {
  nextStore.revision += 1;
  if (postgresEnabled()) {
    await withAppClient(distributorId, async (client) => {
      await writeWorkspaceSnapshot(client, distributorId, nextStore);
      await extra.postgres(client);
    });
  } else {
    const undo = extra.file();
    try {
      writeFileStore(distributorId, nextStore);
    } catch (error) {
      undo();
      throw error;
    }
  }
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
