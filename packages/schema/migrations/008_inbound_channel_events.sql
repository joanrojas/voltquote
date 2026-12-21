-- IN-02: inbound channel routing and webhook event log.
-- Maps email aliases / WhatsApp phone-number IDs to a tenant, and stores
-- normalized inbound payloads for Message-ID / wamid idempotency.
-- No FK to distributor: workspace_snapshot and lost_sale_events omit it because
-- db:migrate + seed never insert SANDBOX_DISTRIBUTOR_ID into Postgres.
-- RLS still isolates tenants. Application connections use voltquote_app and
-- SET app.distributor_id.

CREATE TABLE channel_routes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  distributor_id UUID NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('email', 'whatsapp')),
  -- Canonical form: trimmed + lowercased so email aliases and WhatsApp
  -- phone_number_ids cannot collide across tenants via case or whitespace.
  address_or_phone_id TEXT NOT NULL CHECK (
    address_or_phone_id = lower(btrim(address_or_phone_id))
    AND char_length(address_or_phone_id) > 0
  ),
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX channel_routes_channel_address_uidx
  ON channel_routes (channel, lower(btrim(address_or_phone_id)));

CREATE INDEX channel_routes_tenant_active_idx
  ON channel_routes (distributor_id, channel, active);

CREATE TABLE inbound_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  distributor_id UUID NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('email', 'whatsapp')),
  -- Message-ID (email) or WhatsApp wamid. BACKLOG names this provider_message_id.
  -- Trimmed, but case-sensitive so WhatsApp wamids stay intact.
  external_message_id TEXT NOT NULL CHECK (
    external_message_id = btrim(external_message_id)
    AND char_length(external_message_id) > 0
  ),
  sender_handle TEXT,
  subject TEXT,
  payload_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb,
  status TEXT NOT NULL DEFAULT 'RECEIVED' CHECK (status IN (
    'RECEIVED',
    'PROCESSING',
    'PROCESSED',
    'FAILED',
    'IGNORED'
  )),
  rfq_id UUID,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  processed_at TIMESTAMPTZ,
  error_message TEXT
);

CREATE UNIQUE INDEX inbound_events_external_message_uidx
  ON inbound_events (distributor_id, channel, external_message_id);

CREATE INDEX inbound_events_tenant_received_idx
  ON inbound_events (distributor_id, received_at DESC);

ALTER TABLE channel_routes ENABLE ROW LEVEL SECURITY;
ALTER TABLE channel_routes FORCE ROW LEVEL SECURITY;
ALTER TABLE inbound_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE inbound_events FORCE ROW LEVEL SECURITY;

CREATE POLICY channel_routes_tenant ON channel_routes
  USING (distributor_id = app_current_distributor_id())
  WITH CHECK (distributor_id = app_current_distributor_id());

CREATE POLICY inbound_events_tenant ON inbound_events
  USING (distributor_id = app_current_distributor_id())
  WITH CHECK (distributor_id = app_current_distributor_id());

-- Routes are mutable tenant config. Events are an append/update audit log;
-- the application role may process status but never delete history.
GRANT SELECT, INSERT, UPDATE, DELETE ON channel_routes TO voltquote_app;
GRANT SELECT, INSERT, UPDATE ON inbound_events TO voltquote_app;
REVOKE DELETE ON inbound_events FROM voltquote_app;
