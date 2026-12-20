import type {
  CanonicalCustomerRecord,
  CanonicalPriceRecord,
  CanonicalSkuRecord,
  CanonicalStockRecord,
  ChunkReceipt,
  ErpSyncRun,
  IngestEntityType,
  SyncMode,
} from "@voltquote/schema";

export interface AuthPrincipal {
  token: string;
  distributor_id: string;
  scopes: string[];
}

export interface OpenRunInput {
  tier: 1 | 2 | 3;
  erp_type: string;
  sync_mode: SyncMode;
  entity_types: IngestEntityType[];
  source_metadata?: Record<string, unknown>;
}

export interface StageChunkInput {
  sync_run_id: string;
  chunk_seq: number;
  entity_type: IngestEntityType;
  idempotency_key: string;
  records: unknown[];
}

export interface RowIssue {
  row_number: number;
  column: string;
  raw_value: string;
  error_code: string;
  message: string;
}

export interface CommitResult {
  run: ErpSyncRun;
  stock_by_branch_refreshed: number;
}

export interface LiveCatalog {
  skus: Map<string, CanonicalSkuRecord & { warnings?: string[] }>;
  prices: Map<string, CanonicalPriceRecord & { last_price_value_changed_at: string; synced_at: string }>;
  stock: Map<string, CanonicalStockRecord>;
  customers: Map<string, CanonicalCustomerRecord & { warnings?: string[] }>;
  stock_by_branch: Map<string, Record<string, number>>;
}

export type { ChunkReceipt, ErpSyncRun };
