-- Lost-sale tracking for distributor owners. ERP systems (Microsip/CONTPAQi/Aspel SAE)
-- never capture structured loss reasons. Amounts are immutable centavos snapshots
-- taken from packages/pricing; sku_code is TEXT so leading zeros survive.

CREATE TABLE lost_sale_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  -- No FK to distributor: workspace_snapshot also omits it because db:migrate + seed
  -- never insert SANDBOX_DISTRIBUTOR_ID into Postgres. RLS still isolates tenants.
  distributor_id UUID NOT NULL,
  rfq_id UUID NOT NULL,
  quote_id UUID NOT NULL,
  line_id UUID,
  sku_code TEXT NOT NULL,
  reason TEXT NOT NULL CHECK (reason IN (
    'PRECIO',
    'SIN_STOCK',
    'TIEMPO_RESPUESTA',
    'MARCA_ESPECIFICACION',
    'CREDITO_CONDICIONES',
    'PROYECTO_CANCELADO',
    'OTRO'
  )),
  competitor_price_centavos BIGINT CHECK (competitor_price_centavos IS NULL OR competitor_price_centavos >= 0),
  note TEXT CHECK (note IS NULL OR char_length(note) <= 280),
  lost_amount_centavos BIGINT NOT NULL CHECK (lost_amount_centavos >= 0),
  actor_id TEXT NOT NULL,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  scope TEXT NOT NULL CHECK (scope IN ('QUOTE', 'LINE')),
  brand TEXT,
  family TEXT,
  buyer_key TEXT NOT NULL,
  buyer_name TEXT NOT NULL,
  CHECK (
    (scope = 'QUOTE' AND line_id IS NULL)
    OR (scope = 'LINE' AND line_id IS NOT NULL)
  )
);

CREATE UNIQUE INDEX lost_sale_events_quote_once
  ON lost_sale_events (distributor_id, rfq_id)
  WHERE scope = 'QUOTE';

CREATE UNIQUE INDEX lost_sale_events_line_once
  ON lost_sale_events (distributor_id, rfq_id, line_id)
  WHERE scope = 'LINE';

CREATE INDEX lost_sale_events_tenant_reason_idx
  ON lost_sale_events (distributor_id, reason, recorded_at DESC);

ALTER TABLE lost_sale_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE lost_sale_events FORCE ROW LEVEL SECURITY;

CREATE POLICY lost_sale_events_tenant ON lost_sale_events
  USING (distributor_id = app_current_distributor_id())
  WITH CHECK (distributor_id = app_current_distributor_id());

-- Inserts are immutable: the application role may read and append, never rewrite amounts.
GRANT SELECT, INSERT ON lost_sale_events TO voltquote_app;
REVOKE UPDATE, DELETE ON lost_sale_events FROM voltquote_app;
