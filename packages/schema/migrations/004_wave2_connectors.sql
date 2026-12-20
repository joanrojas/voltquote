-- VoltQuote MX Wave 2 — ERP connectors, canonical ingest staging, SAT pass-through.
-- Read-only ingestion only. CFDI 4.0 fields are metadata; timbrado stays in the ERP.

ALTER TABLE distributor DROP CONSTRAINT IF EXISTS distributor_erp_type_check;
ALTER TABLE distributor
  ADD CONSTRAINT distributor_erp_type_check
  CHECK (erp_type IN ('MICROSIP','CONTPAQI','ASPEL_SAE','SAP_B1','ODOO','SANDBOX','GENERIC'));

ALTER TABLE sku ADD COLUMN IF NOT EXISTS sat_clave_unidad TEXT;
ALTER TABLE sku ADD COLUMN IF NOT EXISTS uom_mismatch_suspected BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE customer ADD COLUMN IF NOT EXISTS uso_cfdi TEXT;
ALTER TABLE customer ADD COLUMN IF NOT EXISTS regimen_fiscal TEXT;

-- Wave 1 compatibility: pricing/UI still read stock_by_branch JSONB on the price snapshot.
ALTER TABLE price_list_snapshot
  ADD COLUMN IF NOT EXISTS stock_by_branch JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE price_list_snapshot
  ADD COLUMN IF NOT EXISTS last_price_value_changed_at TIMESTAMPTZ;
ALTER TABLE price_list_snapshot
  ADD COLUMN IF NOT EXISTS source_file_date TIMESTAMPTZ;

-- SkuStockSnapshot is the Wave 2 name for the existing per-branch stock table.
CREATE OR REPLACE VIEW sku_stock_snapshot AS
  SELECT distributor_id, sku_id, erp_sku_id, branch_code, branch_name,
         qty_on_hand, qty_committed, qty_available, snapshot_at
    FROM stock_snapshot;

CREATE TABLE erp_sync_run (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  distributor_id UUID NOT NULL REFERENCES distributor(id),
  tier SMALLINT NOT NULL CHECK (tier IN (1, 2, 3)),
  erp_type TEXT NOT NULL,
  sync_mode TEXT NOT NULL CHECK (sync_mode IN ('DELTA', 'FULL')),
  entity_types TEXT[] NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('OPEN', 'STAGING', 'COMMITTED', 'FAILED', 'ABORTED')),
  source_metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  inserted INT NOT NULL DEFAULT 0,
  updated INT NOT NULL DEFAULT 0,
  unchanged INT NOT NULL DEFAULT 0,
  deactivated INT NOT NULL DEFAULT 0,
  rejected INT NOT NULL DEFAULT 0,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  committed_at TIMESTAMPTZ
);

CREATE TABLE ingest_chunk_receipt (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  distributor_id UUID NOT NULL REFERENCES distributor(id),
  sync_run_id UUID NOT NULL REFERENCES erp_sync_run(id),
  entity_type TEXT NOT NULL CHECK (entity_type IN ('SKU', 'PRICE', 'STOCK', 'CUSTOMER')),
  chunk_seq INT NOT NULL CHECK (chunk_seq >= 1),
  idempotency_key TEXT NOT NULL,
  accepted INT NOT NULL DEFAULT 0,
  rejected INT NOT NULL DEFAULT 0,
  payload_sha256 TEXT NOT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (distributor_id, idempotency_key)
);

CREATE TABLE ingest_stage_sku (
  distributor_id UUID NOT NULL REFERENCES distributor(id),
  sync_run_id UUID NOT NULL REFERENCES erp_sync_run(id),
  erp_sku_id TEXT NOT NULL,
  payload JSONB NOT NULL,
  warnings JSONB NOT NULL DEFAULT '[]'::jsonb,
  PRIMARY KEY (sync_run_id, erp_sku_id)
);

CREATE TABLE ingest_stage_price (
  distributor_id UUID NOT NULL REFERENCES distributor(id),
  sync_run_id UUID NOT NULL REFERENCES erp_sync_run(id),
  erp_sku_id TEXT NOT NULL,
  price_list_code TEXT NOT NULL,
  payload JSONB NOT NULL,
  warnings JSONB NOT NULL DEFAULT '[]'::jsonb,
  PRIMARY KEY (sync_run_id, erp_sku_id, price_list_code)
);

CREATE TABLE ingest_stage_stock (
  distributor_id UUID NOT NULL REFERENCES distributor(id),
  sync_run_id UUID NOT NULL REFERENCES erp_sync_run(id),
  erp_sku_id TEXT NOT NULL,
  branch_code TEXT NOT NULL,
  payload JSONB NOT NULL,
  warnings JSONB NOT NULL DEFAULT '[]'::jsonb,
  PRIMARY KEY (sync_run_id, erp_sku_id, branch_code)
);

CREATE TABLE ingest_stage_customer (
  distributor_id UUID NOT NULL REFERENCES distributor(id),
  sync_run_id UUID NOT NULL REFERENCES erp_sync_run(id),
  erp_customer_id TEXT NOT NULL,
  payload JSONB NOT NULL,
  warnings JSONB NOT NULL DEFAULT '[]'::jsonb,
  PRIMARY KEY (sync_run_id, erp_customer_id)
);

CREATE TABLE erp_column_mapping_profile (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  distributor_id UUID NOT NULL REFERENCES distributor(id),
  name TEXT NOT NULL,
  erp_type TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  version INT NOT NULL DEFAULT 1,
  is_default BOOLEAN NOT NULL DEFAULT FALSE,
  config JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (distributor_id, name, version)
);

CREATE TABLE erp_connection (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  distributor_id UUID NOT NULL REFERENCES distributor(id),
  erp_type TEXT NOT NULL,
  base_url TEXT,
  encrypted_credentials BYTEA,
  key_version INT NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'ACTIVE',
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX erp_sync_run_distributor_idx ON erp_sync_run (distributor_id, started_at DESC);
CREATE INDEX ingest_chunk_run_idx ON ingest_chunk_receipt (distributor_id, sync_run_id);
CREATE INDEX price_stock_by_branch_idx ON price_list_snapshot USING GIN (stock_by_branch);

-- Read-time copper TTL predicate. Never cache is_stale_copper as a stored boolean.
CREATE OR REPLACE VIEW price_copper_freshness AS
  SELECT
    p.distributor_id,
    p.sku_id,
    p.erp_sku_id,
    p.price_list_code,
    p.price_updated_at,
    p.synced_at,
    s.is_copper_indexed,
    d.copper_ttl_hours,
    (
      s.is_copper_indexed
      AND (NOW() - p.price_updated_at) > make_interval(hours => d.copper_ttl_hours)
    ) AS is_stale_copper
  FROM price_list_snapshot p
  JOIN sku s ON s.id = p.sku_id
  JOIN distributor d ON d.id = p.distributor_id;

ALTER TABLE erp_sync_run ENABLE ROW LEVEL SECURITY;
ALTER TABLE ingest_chunk_receipt ENABLE ROW LEVEL SECURITY;
ALTER TABLE ingest_stage_sku ENABLE ROW LEVEL SECURITY;
ALTER TABLE ingest_stage_price ENABLE ROW LEVEL SECURITY;
ALTER TABLE ingest_stage_stock ENABLE ROW LEVEL SECURITY;
ALTER TABLE ingest_stage_customer ENABLE ROW LEVEL SECURITY;
ALTER TABLE erp_column_mapping_profile ENABLE ROW LEVEL SECURITY;
ALTER TABLE erp_connection ENABLE ROW LEVEL SECURITY;

CREATE POLICY erp_sync_run_tenant ON erp_sync_run
  USING (distributor_id = app_current_distributor_id())
  WITH CHECK (distributor_id = app_current_distributor_id());
CREATE POLICY ingest_chunk_receipt_tenant ON ingest_chunk_receipt
  USING (distributor_id = app_current_distributor_id())
  WITH CHECK (distributor_id = app_current_distributor_id());
CREATE POLICY ingest_stage_sku_tenant ON ingest_stage_sku
  USING (distributor_id = app_current_distributor_id())
  WITH CHECK (distributor_id = app_current_distributor_id());
CREATE POLICY ingest_stage_price_tenant ON ingest_stage_price
  USING (distributor_id = app_current_distributor_id())
  WITH CHECK (distributor_id = app_current_distributor_id());
CREATE POLICY ingest_stage_stock_tenant ON ingest_stage_stock
  USING (distributor_id = app_current_distributor_id())
  WITH CHECK (distributor_id = app_current_distributor_id());
CREATE POLICY ingest_stage_customer_tenant ON ingest_stage_customer
  USING (distributor_id = app_current_distributor_id())
  WITH CHECK (distributor_id = app_current_distributor_id());
CREATE POLICY erp_column_mapping_profile_tenant ON erp_column_mapping_profile
  USING (distributor_id = app_current_distributor_id())
  WITH CHECK (distributor_id = app_current_distributor_id());
CREATE POLICY erp_connection_tenant ON erp_connection
  USING (distributor_id = app_current_distributor_id())
  WITH CHECK (distributor_id = app_current_distributor_id());

ALTER TABLE erp_sync_run FORCE ROW LEVEL SECURITY;
ALTER TABLE ingest_chunk_receipt FORCE ROW LEVEL SECURITY;
ALTER TABLE ingest_stage_sku FORCE ROW LEVEL SECURITY;
ALTER TABLE ingest_stage_price FORCE ROW LEVEL SECURITY;
ALTER TABLE ingest_stage_stock FORCE ROW LEVEL SECURITY;
ALTER TABLE ingest_stage_customer FORCE ROW LEVEL SECURITY;
ALTER TABLE erp_column_mapping_profile FORCE ROW LEVEL SECURITY;
ALTER TABLE erp_connection FORCE ROW LEVEL SECURITY;

-- Application role used by ingest workers. Superusers bypass RLS; this role does not.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'voltquote_app') THEN
    CREATE ROLE voltquote_app NOINHERIT LOGIN PASSWORD 'voltquote_app';
  END IF;
END
$$;

GRANT USAGE ON SCHEMA public TO voltquote_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO voltquote_app;
GRANT SELECT ON sku_stock_snapshot, price_copper_freshness TO voltquote_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO voltquote_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO voltquote_app;
