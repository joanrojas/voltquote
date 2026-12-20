-- Durable sandbox / BFF workspace snapshots. Tenant-isolated JSON documents.
-- Used when DATABASE_URL is configured so RFQ mutations survive process restarts.

CREATE TABLE IF NOT EXISTS workspace_snapshot (
  distributor_id UUID NOT NULL,
  snapshot_key TEXT NOT NULL DEFAULT 'default',
  payload JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (distributor_id, snapshot_key)
);

ALTER TABLE workspace_snapshot ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_snapshot FORCE ROW LEVEL SECURITY;

CREATE POLICY workspace_snapshot_tenant ON workspace_snapshot
  USING (distributor_id = app_current_distributor_id())
  WITH CHECK (distributor_id = app_current_distributor_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON workspace_snapshot TO voltquote_app;
