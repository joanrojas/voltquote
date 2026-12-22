import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  CanonicalPriceRecordSchema,
  CanonicalSkuRecordSchema,
  CanonicalStockRecordSchema,
  type CanonicalPriceRecord,
  type CanonicalStockRecord,
} from "@voltquote/schema";
import type { CatalogSku } from "@voltquote/sandbox";
import { z } from "zod";
import { SavedCatalogMappingSchema, type SavedCatalogMapping } from "./catalog-mapping";
import { ApiError } from "./errors";
import {
  commitStoreWith,
  postgresStoreEnabled,
  sandboxStoreDir,
  withAmbientClient,
  type MemoryStore,
} from "./store";

export interface CatalogImportEntry {
  erp_sku_id: string;
  sku: CatalogSku;
  price: CanonicalPriceRecord | null;
  stock: CanonicalStockRecord[];
}

interface KnownVersion {
  revision: number;
  token: string;
}

export interface CatalogChanges extends KnownVersion {
  /** True when `entries` is the whole catalog instead of the rows added since. */
  full: boolean;
  column_mapping: SavedCatalogMapping | null;
  entries: CatalogImportEntry[];
}

const READ_PAGE_ROWS = 5_000;
const WRITE_BATCH_ROWS = 2_000;
const FILE_SUFFIX = ".catalog.json";

const EntrySchema = z.object({
  erp_sku_id: z.string().min(1),
  sku: CanonicalSkuRecordSchema.extend({
    category: z.string().min(1),
    canonical_brand: z.string().min(1),
    structured_specs: z.record(z.unknown()),
  }),
  price: CanonicalPriceRecordSchema.nullable(),
  stock: z.array(CanonicalStockRecordSchema),
});

const FileSchema = z.object({
  revision: z.number().int().nonnegative(),
  column_mapping: SavedCatalogMappingSchema.nullable(),
  entries: z.array(EntrySchema),
});

type CatalogFile = z.infer<typeof FileSchema>;

function unreadable(): ApiError {
  return new ApiError(
    503,
    "CATALOG_UNAVAILABLE",
    "No pudimos leer tu catálogo. Reintenta en unos segundos; no cotizamos con precios que no están al día.",
  );
}

function stale(): ApiError {
  return new ApiError(
    409,
    "STALE_STORE_REVISION",
    "Alguien más actualizó el catálogo al mismo tiempo. Vuelve a intentar la importación.",
  );
}

function catalogFilePath(distributorId: string): string {
  return join(sandboxStoreDir(), `${distributorId}${FILE_SUFFIX}`);
}

function fileToken(path: string): string {
  const stat = statSync(path, { bigint: true, throwIfNoEntry: false });
  return stat ? `file:${stat.ino}:${stat.mtimeNs}:${stat.size}` : "file:none";
}

function readCatalogFile(distributorId: string): CatalogFile | null {
  const path = catalogFilePath(distributorId);
  if (!existsSync(path)) return null;
  return FileSchema.parse(JSON.parse(readFileSync(path, "utf8")));
}

/** Rows this instance has not seen. Any failed or invalid read throws. */
export async function readCatalogChanges(
  distributorId: string,
  known: KnownVersion | null,
): Promise<CatalogChanges> {
  const postgres = postgresStoreEnabled();
  try {
    return postgres
      ? await readPostgresChanges(distributorId, known)
      : readFileChanges(distributorId, known);
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw unreadable();
  }
}

function unchanged(known: KnownVersion): CatalogChanges {
  return { revision: known.revision, token: known.token, full: false, column_mapping: null, entries: [] };
}

function readFileChanges(distributorId: string, known: KnownVersion | null): CatalogChanges {
  const token = fileToken(catalogFilePath(distributorId));
  if (known?.token === token) return unchanged(known);
  const file = readCatalogFile(distributorId);
  return {
    revision: file?.revision ?? 0,
    token,
    full: true,
    column_mapping: file?.column_mapping ?? null,
    entries: (file?.entries ?? []) as CatalogImportEntry[],
  };
}

async function readPostgresChanges(distributorId: string, known: KnownVersion | null): Promise<CatalogChanges> {
  return withAmbientClient(distributorId, async (client) => {
    const state = await client.query<{ revision: string; column_mapping: unknown }>(
      "SELECT revision, column_mapping FROM catalog_import_state WHERE distributor_id = $1",
      [distributorId],
    );
    const revision = Number(state.rows[0]?.revision ?? 0);
    const token = `pg:${revision}`;
    if (known?.token === token) return unchanged(known);
    const since = known?.token.startsWith("pg:") && known.revision < revision ? known.revision : 0;
    const entries: CatalogImportEntry[] = [];
    let after = "";
    for (;;) {
      const page = await client.query(
        `SELECT erp_sku_id, sku, price, stock
           FROM catalog_import_sku
          WHERE distributor_id = $1 AND revision > $2 AND erp_sku_id > $3
          ORDER BY erp_sku_id
          LIMIT ${READ_PAGE_ROWS}`,
        [distributorId, since, after],
      );
      for (const row of page.rows) entries.push(EntrySchema.parse(row) as CatalogImportEntry);
      if (page.rows.length < READ_PAGE_ROWS) break;
      after = entries[entries.length - 1]!.erp_sku_id;
    }
    const mapping = state.rows[0]?.column_mapping ?? null;
    return {
      revision,
      token,
      full: since === 0,
      column_mapping: mapping === null ? null : SavedCatalogMappingSchema.parse(mapping),
      entries,
    };
  });
}

export interface CatalogCommit {
  /** Revision of the catalog this import was compared against. */
  expectedRevision: number;
  entries: CatalogImportEntry[];
  /** Undefined keeps the saved mapping. */
  column_mapping?: SavedCatalogMapping;
}

/** Saves the imported SKUs in the same transaction as the audit event in `nextStore`. */
export async function commitCatalogEntries(
  distributorId: string,
  nextStore: MemoryStore,
  change: CatalogCommit,
): Promise<void> {
  const revision = change.expectedRevision + 1;
  await commitStoreWith(distributorId, nextStore, {
    postgres: async (client) => {
      await client.query(
        "INSERT INTO catalog_import_state (distributor_id) VALUES ($1) ON CONFLICT (distributor_id) DO NOTHING",
        [distributorId],
      );
      const current = await client.query<{ revision: string }>(
        "SELECT revision FROM catalog_import_state WHERE distributor_id = $1 FOR UPDATE",
        [distributorId],
      );
      if (Number(current.rows[0]?.revision) !== change.expectedRevision) throw stale();
      for (let start = 0; start < change.entries.length; start += WRITE_BATCH_ROWS) {
        const batch = change.entries.slice(start, start + WRITE_BATCH_ROWS);
        await client.query(
          `INSERT INTO catalog_import_sku (distributor_id, erp_sku_id, revision, sku, price, stock)
           SELECT $1::uuid, r.erp_sku_id, $2::bigint, r.sku, NULLIF(r.price, 'null'::jsonb), r.stock
             FROM jsonb_to_recordset($3::jsonb) AS r(erp_sku_id TEXT, sku JSONB, price JSONB, stock JSONB)
           ON CONFLICT (distributor_id, erp_sku_id)
           DO UPDATE SET revision = EXCLUDED.revision, sku = EXCLUDED.sku, price = EXCLUDED.price,
                         stock = EXCLUDED.stock, synced_at = NOW()`,
          [distributorId, revision, JSON.stringify(batch)],
        );
      }
      await client.query(
        `UPDATE catalog_import_state
            SET revision = $2, column_mapping = COALESCE($3::jsonb, column_mapping), updated_at = NOW()
          WHERE distributor_id = $1`,
        [distributorId, revision, change.column_mapping ? JSON.stringify(change.column_mapping) : null],
      );
    },
    file: () => writeCatalogFile(distributorId, revision, change),
  });
}

function writeCatalogFile(distributorId: string, revision: number, change: CatalogCommit): () => void {
  const path = catalogFilePath(distributorId);
  const previous = existsSync(path) ? readFileSync(path) : null;
  let current: CatalogFile | null;
  try {
    current = readCatalogFile(distributorId);
  } catch {
    throw unreadable();
  }
  if ((current?.revision ?? 0) !== change.expectedRevision) throw stale();
  const merged = new Map<string, unknown>((current?.entries ?? []).map((entry) => [entry.erp_sku_id, entry]));
  for (const entry of change.entries) merged.set(entry.erp_sku_id, entry);
  const column_mapping = change.column_mapping ?? current?.column_mapping ?? null;
  writeAtomically(path, JSON.stringify({ revision, column_mapping, entries: [...merged.values()] }));
  return () => {
    if (previous) writeAtomically(path, previous);
    else rmSync(path, { force: true });
  };
}

function writeAtomically(path: string, content: string | Buffer): void {
  mkdirSync(sandboxStoreDir(), { recursive: true });
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, content);
  renameSync(tmp, path);
}

/** Test helper: removes file-store catalogs. Never touches Postgres. */
export function removeCatalogFiles(): void {
  const dir = sandboxStoreDir();
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir)) {
    if (name.endsWith(FILE_SUFFIX)) rmSync(join(dir, name), { force: true });
  }
}
