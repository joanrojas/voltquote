-- Repeat catalog loads: per-tenant email address, approved senders, pending
-- confirmation, and a record of rejected files. Catalog rows stay in
-- catalog_import_sku. No FK to distributor: workspace_snapshot also omits it
-- because db:migrate + seed never insert SANDBOX_DISTRIBUTOR_ID into Postgres.
-- RLS isolates tenants. price_updated_at stays on the SKU price JSON.

ALTER TABLE catalog_import_state
  ADD COLUMN IF NOT EXISTS email_loading_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS approved_senders JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS catalog_inbound_email TEXT;

CREATE TABLE catalog_refresh_pending (
  distributor_id UUID PRIMARY KEY,
  filename TEXT NOT NULL CHECK (char_length(filename) BETWEEN 1 AND 120),
  content BYTEA NOT NULL CHECK (octet_length(content) BETWEEN 1 AND 5242880),
  mapping JSONB,
  comparison JSONB NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('UPLOAD', 'EMAIL')),
  sender TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE catalog_refresh_event (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  distributor_id UUID NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('REJECTED_SENDER', 'REJECTED_DISABLED', 'PENDING', 'APPLIED', 'EMAIL_ACCEPTED')),
  sender TEXT,
  filename TEXT,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX catalog_refresh_event_tenant_idx
  ON catalog_refresh_event (distributor_id, created_at DESC);

ALTER TABLE catalog_refresh_pending ENABLE ROW LEVEL SECURITY;
ALTER TABLE catalog_refresh_pending FORCE ROW LEVEL SECURITY;
ALTER TABLE catalog_refresh_event ENABLE ROW LEVEL SECURITY;
ALTER TABLE catalog_refresh_event FORCE ROW LEVEL SECURITY;

CREATE POLICY catalog_refresh_pending_tenant ON catalog_refresh_pending
  USING (distributor_id = app_current_distributor_id())
  WITH CHECK (distributor_id = app_current_distributor_id());

CREATE POLICY catalog_refresh_event_tenant ON catalog_refresh_event
  USING (distributor_id = app_current_distributor_id())
  WITH CHECK (distributor_id = app_current_distributor_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON catalog_refresh_pending TO voltquote_app;
GRANT SELECT, INSERT ON catalog_refresh_event TO voltquote_app;
REVOKE UPDATE, DELETE ON catalog_refresh_event FROM voltquote_app;
