-- Strict tenant isolation: every operational table is filtered by distributor_id.
-- Application connections MUST SET app.distributor_id before querying.

CREATE OR REPLACE FUNCTION app_current_distributor_id() RETURNS UUID AS $$
  SELECT NULLIF(current_setting('app.distributor_id', true), '')::uuid;
$$ LANGUAGE sql STABLE;

ALTER TABLE distributor ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_user ENABLE ROW LEVEL SECURITY;
ALTER TABLE customer ENABLE ROW LEVEL SECURITY;
ALTER TABLE sku ENABLE ROW LEVEL SECURITY;
ALTER TABLE brand_equivalent ENABLE ROW LEVEL SECURITY;
ALTER TABLE price_list_snapshot ENABLE ROW LEVEL SECURITY;
ALTER TABLE stock_snapshot ENABLE ROW LEVEL SECURITY;
ALTER TABLE rfq ENABLE ROW LEVEL SECURITY;
ALTER TABLE rfq_line ENABLE ROW LEVEL SECURITY;
ALTER TABLE quote ENABLE ROW LEVEL SECURITY;
ALTER TABLE quote_line ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_event ENABLE ROW LEVEL SECURITY;
ALTER TABLE mapping_template ENABLE ROW LEVEL SECURITY;

CREATE POLICY distributor_self ON distributor
  USING (id = app_current_distributor_id());

CREATE POLICY app_user_tenant ON app_user
  USING (distributor_id = app_current_distributor_id());

CREATE POLICY customer_tenant ON customer
  USING (distributor_id = app_current_distributor_id());

CREATE POLICY sku_tenant ON sku
  USING (distributor_id = app_current_distributor_id());

-- Global curated seed rows (distributor_id IS NULL) are readable by every tenant;
-- tenant overrides remain isolated.
CREATE POLICY brand_equivalent_tenant ON brand_equivalent
  USING (
    distributor_id IS NULL
    OR distributor_id = app_current_distributor_id()
  );

CREATE POLICY price_list_snapshot_tenant ON price_list_snapshot
  USING (distributor_id = app_current_distributor_id());

CREATE POLICY stock_snapshot_tenant ON stock_snapshot
  USING (distributor_id = app_current_distributor_id());

CREATE POLICY rfq_tenant ON rfq
  USING (distributor_id = app_current_distributor_id());

CREATE POLICY rfq_line_tenant ON rfq_line
  USING (distributor_id = app_current_distributor_id());

CREATE POLICY quote_tenant ON quote
  USING (distributor_id = app_current_distributor_id());

CREATE POLICY quote_line_tenant ON quote_line
  USING (distributor_id = app_current_distributor_id());

CREATE POLICY audit_event_tenant ON audit_event
  USING (distributor_id = app_current_distributor_id());

CREATE POLICY mapping_template_tenant ON mapping_template
  USING (distributor_id = app_current_distributor_id());

-- Force RLS even for table owners (defense in depth).
ALTER TABLE distributor FORCE ROW LEVEL SECURITY;
ALTER TABLE app_user FORCE ROW LEVEL SECURITY;
ALTER TABLE customer FORCE ROW LEVEL SECURITY;
ALTER TABLE sku FORCE ROW LEVEL SECURITY;
ALTER TABLE brand_equivalent FORCE ROW LEVEL SECURITY;
ALTER TABLE price_list_snapshot FORCE ROW LEVEL SECURITY;
ALTER TABLE stock_snapshot FORCE ROW LEVEL SECURITY;
ALTER TABLE rfq FORCE ROW LEVEL SECURITY;
ALTER TABLE rfq_line FORCE ROW LEVEL SECURITY;
ALTER TABLE quote FORCE ROW LEVEL SECURITY;
ALTER TABLE quote_line FORCE ROW LEVEL SECURITY;
ALTER TABLE audit_event FORCE ROW LEVEL SECURITY;
ALTER TABLE mapping_template FORCE ROW LEVEL SECURITY;
