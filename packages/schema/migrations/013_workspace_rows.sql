-- Quote, line, customer, audit, and workspace-level rows copied from
-- workspace_snapshot. The app keeps reading and writing workspace_snapshot
-- in this change. No FK to distributor: workspace_snapshot also omits it
-- because db:migrate + seed never insert SANDBOX_DISTRIBUTOR_ID into Postgres.
-- RLS isolates tenants. One current quote version per RFQ. Archived revisions
-- stay on that quote row.

CREATE TABLE workspace_customer (
  distributor_id UUID NOT NULL,
  -- App customer ids are opaque keys such as cust-CLI-0482, not always UUIDs.
  id TEXT NOT NULL,
  erp_customer_id TEXT NOT NULL,
  commercial_name TEXT NOT NULL,
  rfc TEXT,
  commercial_terms TEXT NOT NULL,
  default_discount_pct NUMERIC(8, 4) NOT NULL,
  contact_name TEXT,
  whatsapp_phone TEXT,
  email TEXT,
  segment TEXT NOT NULL,
  price_list_code TEXT NOT NULL,
  brand_discounts JSONB NOT NULL DEFAULT '{}'::jsonb,
  credit_status TEXT NOT NULL,
  payment_terms_days INT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('SANDBOX', 'MANUAL')),
  -- Full StoredCustomer so a later switch can round-trip every field.
  payload JSONB NOT NULL,
  PRIMARY KEY (distributor_id, id),
  UNIQUE (distributor_id, erp_customer_id)
);

-- One row per StoredRfq. quote_id and folio identify the current version only.
CREATE TABLE workspace_quote (
  distributor_id UUID NOT NULL,
  rfq_id UUID NOT NULL,
  quote_id UUID NOT NULL,
  customer_id TEXT,
  assigned_user_id UUID,
  channel TEXT NOT NULL,
  rfq_status TEXT NOT NULL,
  source_files JSONB NOT NULL DEFAULT '[]'::jsonb,
  raw_message TEXT,
  received_at TIMESTAMPTZ NOT NULL,
  folio TEXT NOT NULL,
  -- Edit counter on the current quote. Distinct from `revision`.
  version INT NOT NULL,
  -- Customer-facing revision. 1 when the quote has never been reopened.
  revision INT NOT NULL DEFAULT 1 CHECK (revision >= 1),
  currency TEXT NOT NULL CHECK (currency IN ('MXN', 'USD')),
  fx_rate_applied NUMERIC(10, 4) NOT NULL,
  subtotal NUMERIC(14, 2) NOT NULL,
  iva_amount NUMERIC(14, 2) NOT NULL,
  grand_total NUMERIC(14, 2) NOT NULL,
  overall_margin_pct NUMERIC(8, 4) NOT NULL,
  valid_until DATE NOT NULL,
  quote_status TEXT NOT NULL,
  approved_by_user_id UUID,
  approved_at TIMESTAMPTZ,
  pdf_url TEXT,
  erp_export_url TEXT,
  loss_reason TEXT,
  title TEXT,
  project_name TEXT,
  golden_rfq_id TEXT,
  source_preview JSONB NOT NULL DEFAULT '{}'::jsonb,
  credit_hold_ack JSONB,
  sent_at TIMESTAMPTZ,
  rfq_lines JSONB NOT NULL DEFAULT '[]'::jsonb,
  -- Superseded approved versions, oldest first. Never counted as extra quotes.
  revisions JSONB NOT NULL DEFAULT '[]'::jsonb,
  line_count INT NOT NULL CHECK (line_count >= 0),
  -- Full StoredRfq, including nested quote and quote_lines.
  payload JSONB NOT NULL,
  PRIMARY KEY (distributor_id, rfq_id),
  UNIQUE (distributor_id, quote_id),
  UNIQUE (distributor_id, folio)
);

CREATE TABLE workspace_quote_line (
  distributor_id UUID NOT NULL,
  id UUID NOT NULL,
  rfq_id UUID NOT NULL,
  quote_id UUID NOT NULL,
  rfq_line_id UUID NOT NULL,
  line_number INT NOT NULL,
  matched_sku_id TEXT,
  match_type TEXT NOT NULL,
  traffic_light TEXT NOT NULL,
  flags JSONB NOT NULL DEFAULT '[]'::jsonb,
  quoted_qty NUMERIC(12, 4) NOT NULL,
  quoted_uom TEXT NOT NULL,
  unit_list_price NUMERIC(14, 4) NOT NULL,
  discount_pct NUMERIC(8, 4) NOT NULL,
  unit_net_price NUMERIC(14, 4) NOT NULL,
  unit_cost NUMERIC(14, 4) NOT NULL,
  line_total NUMERIC(14, 2) NOT NULL,
  line_margin_pct NUMERIC(8, 4) NOT NULL,
  status_override TEXT NOT NULL,
  raw_text TEXT NOT NULL,
  requested_qty NUMERIC(12, 4) NOT NULL,
  requested_uom TEXT NOT NULL,
  -- Full WorkspaceQuoteLine, including confirmations and delivery_time.
  payload JSONB NOT NULL,
  PRIMARY KEY (distributor_id, id),
  UNIQUE (distributor_id, rfq_id, line_number),
  FOREIGN KEY (distributor_id, rfq_id)
    REFERENCES workspace_quote (distributor_id, rfq_id)
    ON DELETE CASCADE
);

CREATE TABLE workspace_audit_event (
  distributor_id UUID NOT NULL,
  id UUID NOT NULL,
  user_id UUID,
  actor_id TEXT,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  action TEXT NOT NULL,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL,
  -- Full AuditEvent as stored in workspace_snapshot.
  event JSONB NOT NULL,
  PRIMARY KEY (distributor_id, id)
);

-- Workspace-level snapshot fields that are not quotes, lines, customers, or audit.
-- goldenIndex, idempotency, folioSeq, seeded, customersSeeded, and the
-- workspace revision live on one row per tenant. lostSaleEvents are the
-- owner's count of products not sold.
CREATE TABLE workspace_state (
  distributor_id UUID PRIMARY KEY,
  folio_seq INT NOT NULL,
  seeded BOOLEAN NOT NULL,
  customers_seeded BOOLEAN NOT NULL,
  revision BIGINT NOT NULL CHECK (revision >= 0),
  golden_index JSONB NOT NULL DEFAULT '[]'::jsonb,
  idempotency JSONB NOT NULL DEFAULT '[]'::jsonb,
  payload JSONB NOT NULL
);

CREATE TABLE workspace_lost_sale (
  distributor_id UUID NOT NULL,
  id UUID NOT NULL,
  rfq_id UUID NOT NULL,
  quote_id UUID NOT NULL,
  line_id UUID,
  sku_code TEXT NOT NULL,
  reason TEXT NOT NULL,
  competitor_price_centavos BIGINT,
  note TEXT,
  lost_amount_centavos BIGINT NOT NULL,
  actor_id TEXT NOT NULL,
  recorded_at TIMESTAMPTZ NOT NULL,
  scope TEXT NOT NULL,
  brand TEXT,
  family TEXT,
  buyer_key TEXT NOT NULL,
  buyer_name TEXT NOT NULL,
  payload JSONB NOT NULL,
  PRIMARY KEY (distributor_id, id)
);

CREATE INDEX workspace_quote_tenant_status_idx
  ON workspace_quote (distributor_id, quote_status, received_at DESC);
CREATE INDEX workspace_quote_line_quote_idx
  ON workspace_quote_line (distributor_id, quote_id, line_number);
CREATE INDEX workspace_audit_event_tenant_created_idx
  ON workspace_audit_event (distributor_id, created_at DESC);
CREATE INDEX workspace_lost_sale_tenant_recorded_idx
  ON workspace_lost_sale (distributor_id, recorded_at DESC);

ALTER TABLE workspace_customer ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_customer FORCE ROW LEVEL SECURITY;
ALTER TABLE workspace_quote ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_quote FORCE ROW LEVEL SECURITY;
ALTER TABLE workspace_quote_line ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_quote_line FORCE ROW LEVEL SECURITY;
ALTER TABLE workspace_audit_event ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_audit_event FORCE ROW LEVEL SECURITY;
ALTER TABLE workspace_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_state FORCE ROW LEVEL SECURITY;
ALTER TABLE workspace_lost_sale ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_lost_sale FORCE ROW LEVEL SECURITY;

CREATE POLICY workspace_customer_tenant ON workspace_customer
  USING (distributor_id = app_current_distributor_id())
  WITH CHECK (distributor_id = app_current_distributor_id());

CREATE POLICY workspace_quote_tenant ON workspace_quote
  USING (distributor_id = app_current_distributor_id())
  WITH CHECK (distributor_id = app_current_distributor_id());

CREATE POLICY workspace_quote_line_tenant ON workspace_quote_line
  USING (distributor_id = app_current_distributor_id())
  WITH CHECK (distributor_id = app_current_distributor_id());

CREATE POLICY workspace_audit_event_select ON workspace_audit_event
  FOR SELECT
  USING (distributor_id = app_current_distributor_id());

CREATE POLICY workspace_audit_event_insert ON workspace_audit_event
  FOR INSERT
  WITH CHECK (distributor_id = app_current_distributor_id());

CREATE POLICY workspace_state_tenant ON workspace_state
  USING (distributor_id = app_current_distributor_id())
  WITH CHECK (distributor_id = app_current_distributor_id());

CREATE POLICY workspace_lost_sale_tenant ON workspace_lost_sale
  USING (distributor_id = app_current_distributor_id())
  WITH CHECK (distributor_id = app_current_distributor_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON workspace_customer TO voltquote_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON workspace_quote TO voltquote_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON workspace_quote_line TO voltquote_app;
GRANT SELECT, INSERT ON workspace_audit_event TO voltquote_app;
REVOKE UPDATE, DELETE ON workspace_audit_event FROM voltquote_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON workspace_state TO voltquote_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON workspace_lost_sale TO voltquote_app;
