-- VoltQuote MX — canonical multi-tenant schema (PostgreSQL 16 + pgvector)
-- Tenant isolation is enforced with Row-Level Security on distributor_id.

CREATE TABLE distributor (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug TEXT UNIQUE NOT NULL,
  legal_name TEXT NOT NULL,
  rfc TEXT NOT NULL,
  erp_type TEXT NOT NULL CHECK (erp_type IN ('MICROSIP','CONTPAQI','ASPEL_SAE','SAP_B1','ODOO','SANDBOX')),
  fx_usd_mxn NUMERIC(10,4) NOT NULL,
  copper_ttl_hours INT NOT NULL DEFAULT 48,
  whatsapp_phone_id TEXT,
  inbound_email TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE app_user (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  distributor_id UUID NOT NULL REFERENCES distributor(id),
  email TEXT NOT NULL,
  full_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('OWNER','SUPERVISOR','REP','ADMIN')),
  max_discount_override_pct NUMERIC(5,2) NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  UNIQUE (distributor_id, email)
);

CREATE TABLE customer (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  distributor_id UUID NOT NULL REFERENCES distributor(id),
  erp_customer_id TEXT NOT NULL,
  rfc TEXT NOT NULL,
  legal_name TEXT NOT NULL,
  segment TEXT NOT NULL,
  whatsapp_phone TEXT,
  price_list_code TEXT NOT NULL,
  default_discount_pct NUMERIC(5,2) NOT NULL,
  brand_discounts JSONB NOT NULL DEFAULT '{}'::jsonb,
  credit_status TEXT NOT NULL,
  payment_terms_days INT NOT NULL DEFAULT 0,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (distributor_id, erp_customer_id)
);

-- One-hop enrichment: each distributor's own ERP SKU is enriched in place.
-- There is intentionally NO global scraped master SKU table.
CREATE TABLE sku (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  distributor_id UUID NOT NULL REFERENCES distributor(id),
  erp_sku_id TEXT NOT NULL,
  erp_code TEXT NOT NULL,
  mpn TEXT NOT NULL,
  raw_description TEXT NOT NULL,
  brand_raw TEXT,
  category_raw TEXT,
  canonical_brand TEXT,
  category TEXT,
  structured_specs JSONB NOT NULL DEFAULT '{}'::jsonb,
  selling_uom TEXT NOT NULL,
  base_uom TEXT NOT NULL,
  pack_conversion_factor NUMERIC(10,4) NOT NULL,
  is_copper_indexed BOOLEAN NOT NULL DEFAULT FALSE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  sat_clave_prod_serv TEXT,
  search_tsv TSVECTOR,
  embedding VECTOR(1536),
  synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (distributor_id, erp_sku_id)
);

CREATE TABLE brand_equivalent (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  distributor_id UUID REFERENCES distributor(id), -- NULL = global curated seed
  source_brand TEXT NOT NULL,
  source_mpn TEXT NOT NULL,
  target_brand TEXT NOT NULL,
  target_mpn TEXT NOT NULL,
  equivalence_type TEXT NOT NULL CHECK (equivalence_type IN ('DROP_IN','FUNCTIONAL_CHECK_MOUNT','CABLE_NORM_PARITY')),
  compatibility_notes TEXT,
  is_verified BOOLEAN NOT NULL DEFAULT FALSE,
  mount_compatible BOOLEAN NOT NULL DEFAULT FALSE,
  source_mount TEXT,
  target_mount TEXT,
  source_busbar_family TEXT,
  target_busbar_family TEXT
);

CREATE TABLE price_list_snapshot (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  distributor_id UUID NOT NULL REFERENCES distributor(id),
  sku_id UUID NOT NULL REFERENCES sku(id),
  erp_sku_id TEXT NOT NULL,
  price_list_code TEXT NOT NULL,
  currency TEXT NOT NULL CHECK (currency IN ('MXN','USD')),
  list_price NUMERIC(14,4) NOT NULL,
  unit_cost NUMERIC(14,4) NOT NULL,
  min_margin_pct NUMERIC(5,2) NOT NULL,
  price_updated_at TIMESTAMPTZ NOT NULL,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE stock_snapshot (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  distributor_id UUID NOT NULL REFERENCES distributor(id),
  sku_id UUID NOT NULL REFERENCES sku(id),
  erp_sku_id TEXT NOT NULL,
  branch_code TEXT NOT NULL,
  branch_name TEXT NOT NULL,
  qty_on_hand NUMERIC(14,4) NOT NULL,
  qty_committed NUMERIC(14,4) NOT NULL,
  qty_available NUMERIC(14,4) NOT NULL,
  snapshot_at TIMESTAMPTZ NOT NULL,
  UNIQUE (distributor_id, sku_id, branch_code)
);

CREATE TABLE rfq (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  distributor_id UUID NOT NULL REFERENCES distributor(id),
  customer_id UUID REFERENCES customer(id),
  assigned_user_id UUID REFERENCES app_user(id),
  channel TEXT NOT NULL CHECK (channel IN ('WEB','EMAIL','WHATSAPP')),
  status TEXT NOT NULL CHECK (status IN ('NEW','PARSING','IN_REVIEW','QUOTED','WON','LOST')),
  source_files JSONB NOT NULL DEFAULT '[]'::jsonb,
  raw_message TEXT,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE rfq_line (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  distributor_id UUID NOT NULL REFERENCES distributor(id),
  rfq_id UUID NOT NULL REFERENCES rfq(id),
  line_number INT NOT NULL,
  raw_text TEXT NOT NULL,
  source_ref JSONB NOT NULL DEFAULT '{}'::jsonb,
  parsed_qty NUMERIC(12,4),
  parsed_uom TEXT,
  parsed_specs JSONB NOT NULL DEFAULT '{}'::jsonb,
  extraction_confidence NUMERIC(4,3),
  UNIQUE (rfq_id, line_number)
);

CREATE TABLE quote (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  distributor_id UUID NOT NULL REFERENCES distributor(id),
  rfq_id UUID NOT NULL REFERENCES rfq(id),
  folio TEXT NOT NULL,
  version INT NOT NULL DEFAULT 1,
  currency TEXT NOT NULL CHECK (currency IN ('MXN','USD')),
  fx_rate_applied NUMERIC(10,4) NOT NULL,
  subtotal NUMERIC(14,2) NOT NULL,
  iva_amount NUMERIC(14,2) NOT NULL,
  grand_total NUMERIC(14,2) NOT NULL,
  overall_margin_pct NUMERIC(5,2) NOT NULL,
  valid_until DATE NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('DRAFT','APPROVED','SENT','WON','LOST')),
  approved_by_user_id UUID REFERENCES app_user(id),
  approved_at TIMESTAMPTZ,
  pdf_url TEXT,
  erp_export_url TEXT,
  loss_reason TEXT,
  UNIQUE (distributor_id, folio, version)
);

CREATE TABLE quote_line (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  distributor_id UUID NOT NULL REFERENCES distributor(id),
  quote_id UUID NOT NULL REFERENCES quote(id),
  rfq_line_id UUID NOT NULL REFERENCES rfq_line(id),
  matched_sku_id UUID REFERENCES sku(id),
  match_type TEXT NOT NULL CHECK (match_type IN ('EXACT','EQUIVALENT','MANUAL','UNMATCHED')),
  traffic_light TEXT NOT NULL CHECK (traffic_light IN ('GREEN','YELLOW','RED')),
  flags JSONB NOT NULL DEFAULT '[]'::jsonb,
  quoted_qty NUMERIC(12,4) NOT NULL,
  quoted_uom TEXT NOT NULL,
  conversion_formula TEXT,
  unit_list_price NUMERIC(14,4) NOT NULL,
  discount_pct NUMERIC(5,2) NOT NULL,
  unit_net_price NUMERIC(14,4) NOT NULL,
  unit_cost NUMERIC(14,4) NOT NULL,
  line_total NUMERIC(14,2) NOT NULL,
  line_margin_pct NUMERIC(5,2) NOT NULL,
  match_confidence NUMERIC(4,3) NOT NULL,
  candidate_alternatives JSONB NOT NULL DEFAULT '[]'::jsonb
);

CREATE TABLE audit_event (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  distributor_id UUID NOT NULL REFERENCES distributor(id),
  user_id UUID REFERENCES app_user(id),
  entity_type TEXT NOT NULL,
  entity_id UUID NOT NULL,
  action TEXT NOT NULL,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE mapping_template (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  distributor_id UUID NOT NULL REFERENCES distributor(id),
  name TEXT NOT NULL,
  source_kind TEXT NOT NULL CHECK (source_kind IN ('CSV','XLSX','TXT')),
  delimiter TEXT,
  encoding TEXT,
  header_row INT NOT NULL DEFAULT 1,
  column_map JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (distributor_id, name)
);

CREATE INDEX sku_distributor_mpn_idx ON sku (distributor_id, mpn);
CREATE INDEX sku_search_tsv_idx ON sku USING GIN (search_tsv);
CREATE INDEX sku_raw_description_trgm_idx ON sku USING GIN (raw_description gin_trgm_ops);
CREATE INDEX sku_embedding_idx ON sku USING ivfflat (embedding vector_cosine_ops) WITH (lists = 100);
CREATE INDEX price_sku_idx ON price_list_snapshot (distributor_id, sku_id, price_list_code);
CREATE INDEX stock_sku_idx ON stock_snapshot (distributor_id, erp_sku_id);
CREATE INDEX rfq_distributor_status_idx ON rfq (distributor_id, status, received_at DESC);
CREATE INDEX brand_eq_source_idx ON brand_equivalent (source_brand, source_mpn);
