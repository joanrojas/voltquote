-- Imported ERP catalog of each distributor. One row per SKU, outside
-- workspace_snapshot because every quote edit rewrites that document.
-- No FK to distributor: workspace_snapshot also omits it because db:migrate +
-- seed never insert SANDBOX_DISTRIBUTOR_ID into Postgres. RLS isolates tenants.

-- One row per tenant. `revision` is the optimistic lock and tells other
-- instances which SKU rows they have not read yet.
CREATE TABLE catalog_import_state (
  distributor_id UUID PRIMARY KEY,
  revision BIGINT NOT NULL DEFAULT 0 CHECK (revision >= 0),
  -- Columns the distributor chose for a file with its own headers.
  column_mapping JSONB,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE catalog_import_sku (
  distributor_id UUID NOT NULL,
  erp_sku_id TEXT NOT NULL CHECK (char_length(erp_sku_id) BETWEEN 1 AND 200),
  revision BIGINT NOT NULL CHECK (revision > 0),
  sku JSONB NOT NULL,
  -- Carries price_updated_at from the ERP. synced_at below is only the import time.
  price JSONB,
  stock JSONB NOT NULL DEFAULT '[]'::jsonb,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (distributor_id, erp_sku_id)
);

CREATE INDEX catalog_import_sku_revision_idx
  ON catalog_import_sku (distributor_id, revision);

ALTER TABLE catalog_import_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE catalog_import_state FORCE ROW LEVEL SECURITY;
ALTER TABLE catalog_import_sku ENABLE ROW LEVEL SECURITY;
ALTER TABLE catalog_import_sku FORCE ROW LEVEL SECURITY;

CREATE POLICY catalog_import_state_tenant ON catalog_import_state
  USING (distributor_id = app_current_distributor_id())
  WITH CHECK (distributor_id = app_current_distributor_id());

CREATE POLICY catalog_import_sku_tenant ON catalog_import_sku
  USING (distributor_id = app_current_distributor_id())
  WITH CHECK (distributor_id = app_current_distributor_id());

-- Imports add or refresh SKUs. The application role never deletes them.
GRANT SELECT, INSERT, UPDATE ON catalog_import_state TO voltquote_app;
GRANT SELECT, INSERT, UPDATE ON catalog_import_sku TO voltquote_app;
REVOKE DELETE ON catalog_import_state FROM voltquote_app;
REVOKE DELETE ON catalog_import_sku FROM voltquote_app;
