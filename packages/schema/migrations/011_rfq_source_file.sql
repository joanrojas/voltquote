-- Original photo or 1-page PDF of an RFQ, so the counter rep can compare each
-- doubtful line with the customer's list. The bytes stay out of
-- workspace_snapshot because every edit rewrites that document.
-- No FK to distributor: workspace_snapshot and lost_sale_events omit it because
-- db:migrate + seed never insert SANDBOX_DISTRIBUTOR_ID into Postgres.
-- RLS still isolates tenants.

CREATE TABLE rfq_source_file (
  distributor_id UUID NOT NULL,
  rfq_id UUID NOT NULL,
  file_name TEXT NOT NULL CHECK (char_length(file_name) BETWEEN 1 AND 120),
  mime TEXT NOT NULL CHECK (mime IN ('image/jpeg', 'image/png', 'image/webp', 'application/pdf')),
  content BYTEA NOT NULL CHECK (octet_length(content) BETWEEN 1 AND 5242880),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (distributor_id, rfq_id)
);

ALTER TABLE rfq_source_file ENABLE ROW LEVEL SECURITY;
ALTER TABLE rfq_source_file FORCE ROW LEVEL SECURITY;

CREATE POLICY rfq_source_file_select ON rfq_source_file
  FOR SELECT
  USING (distributor_id = app_current_distributor_id());

CREATE POLICY rfq_source_file_insert ON rfq_source_file
  FOR INSERT
  WITH CHECK (distributor_id = app_current_distributor_id());

-- The original is evidence: the application role may add and read it, never change it.
GRANT SELECT, INSERT ON rfq_source_file TO voltquote_app;
REVOKE UPDATE, DELETE ON rfq_source_file FROM voltquote_app;
