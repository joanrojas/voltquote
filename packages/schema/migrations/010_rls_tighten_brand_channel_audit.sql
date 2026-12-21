-- Tighten tenant isolation on curated equivalents, inbound channel routes, and
-- the audit log. Forward-only: replace broad ALL policies with command-specific
-- USING / WITH CHECK rules and make audit_event append-only for voltquote_app.

-- brand_equivalent: every tenant may read the curated global seed
-- (distributor_id IS NULL) plus its own overrides. Writes must target the
-- current tenant; NULL/global rows stay read-only for voltquote_app.
DROP POLICY IF EXISTS brand_equivalent_tenant ON brand_equivalent;
DROP POLICY IF EXISTS brand_equivalent_select ON brand_equivalent;
DROP POLICY IF EXISTS brand_equivalent_insert ON brand_equivalent;
DROP POLICY IF EXISTS brand_equivalent_update ON brand_equivalent;
DROP POLICY IF EXISTS brand_equivalent_delete ON brand_equivalent;

CREATE POLICY brand_equivalent_select ON brand_equivalent
  FOR SELECT
  USING (
    distributor_id IS NULL
    OR distributor_id = app_current_distributor_id()
  );

CREATE POLICY brand_equivalent_insert ON brand_equivalent
  FOR INSERT
  WITH CHECK (distributor_id = app_current_distributor_id());

CREATE POLICY brand_equivalent_update ON brand_equivalent
  FOR UPDATE
  USING (distributor_id = app_current_distributor_id())
  WITH CHECK (distributor_id = app_current_distributor_id());

CREATE POLICY brand_equivalent_delete ON brand_equivalent
  FOR DELETE
  USING (distributor_id = app_current_distributor_id());

-- channel_routes: fail closed without app.distributor_id and keep writes on
-- the current tenant. Cross-tenant reassignment stays blocked by WITH CHECK.
DROP POLICY IF EXISTS channel_routes_tenant ON channel_routes;
DROP POLICY IF EXISTS channel_routes_select ON channel_routes;
DROP POLICY IF EXISTS channel_routes_insert ON channel_routes;
DROP POLICY IF EXISTS channel_routes_update ON channel_routes;
DROP POLICY IF EXISTS channel_routes_delete ON channel_routes;

CREATE POLICY channel_routes_select ON channel_routes
  FOR SELECT
  USING (distributor_id = app_current_distributor_id());

CREATE POLICY channel_routes_insert ON channel_routes
  FOR INSERT
  WITH CHECK (distributor_id = app_current_distributor_id());

CREATE POLICY channel_routes_update ON channel_routes
  FOR UPDATE
  USING (distributor_id = app_current_distributor_id())
  WITH CHECK (distributor_id = app_current_distributor_id());

CREATE POLICY channel_routes_delete ON channel_routes
  FOR DELETE
  USING (distributor_id = app_current_distributor_id());

-- audit_event: tenants may read and append their own events. History is
-- immutable for the application role.
DROP POLICY IF EXISTS audit_event_tenant ON audit_event;
DROP POLICY IF EXISTS audit_event_select ON audit_event;
DROP POLICY IF EXISTS audit_event_insert ON audit_event;

CREATE POLICY audit_event_select ON audit_event
  FOR SELECT
  USING (distributor_id = app_current_distributor_id());

CREATE POLICY audit_event_insert ON audit_event
  FOR INSERT
  WITH CHECK (distributor_id = app_current_distributor_id());

REVOKE UPDATE, DELETE ON audit_event FROM voltquote_app;
GRANT SELECT, INSERT ON audit_event TO voltquote_app;
