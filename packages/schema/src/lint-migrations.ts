import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const dir = join(dirname(fileURLToPath(import.meta.url)), "..", "migrations");
const files = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
if (files.length === 0) {
  throw new Error("No SQL migrations found");
}

const required = [
  "CREATE EXTENSION IF NOT EXISTS vector",
  "CREATE EXTENSION IF NOT EXISTS pg_trgm",
  "ENABLE ROW LEVEL SECURITY",
  "distributor_id",
  "sku",
];

const blob = files.map((f) => readFileSync(join(dir, f), "utf8")).join("\n");
for (const token of required) {
  if (!blob.toLowerCase().includes(token.toLowerCase()) && !blob.includes(token)) {
    throw new Error(`Migrations missing required token: ${token}`);
  }
}

const rlsTables = [
  "distributor",
  "app_user",
  "customer",
  "sku",
  "brand_equivalent",
  "price_list_snapshot",
  "stock_snapshot",
  "rfq",
  "rfq_line",
  "quote",
  "quote_line",
  "audit_event",
  "mapping_template",
  "erp_sync_run",
  "erp_column_mapping_profile",
  "erp_connection",
  "ingest_stage_sku",
  "ingest_stage_price",
  "ingest_stage_stock",
  "ingest_stage_customer",
  "ingest_chunk_receipt",
  "workspace_snapshot",
  "lost_sale_events",
  "channel_routes",
  "inbound_events",
  "rfq_source_file",
  "catalog_import_state",
  "catalog_import_sku",
  "catalog_refresh_pending",
  "catalog_refresh_event",
  "workspace_customer",
  "workspace_quote",
  "workspace_quote_line",
  "workspace_audit_event",
  "workspace_state",
  "workspace_lost_sale",
];

for (const table of rlsTables) {
  const enable = new RegExp(`ALTER TABLE\\s+${table}\\s+ENABLE ROW LEVEL SECURITY`, "i");
  if (!enable.test(blob)) {
    throw new Error(`RLS not enabled on ${table}`);
  }
}

console.log(`Migration lint OK (${files.length} files, RLS on ${rlsTables.length} tables).`);
