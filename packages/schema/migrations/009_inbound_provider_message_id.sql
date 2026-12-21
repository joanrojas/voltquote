-- IN-02 follow-up: name the webhook retry guard provider_message_id.
-- src/lib/inbound/idempotency.ts keys deliveries by
-- (distributor_id, channel, provider_message_id). Migration 008 stored that
-- value as external_message_id; this rename makes the Postgres unique index
-- match the application idempotency record.
--
-- Uniqueness stays tenant- and channel-scoped. Unique indexes bypass RLS, so a
-- global provider_message_id constraint would leak cross-tenant collisions.
-- A retried webhook for the same tenant + channel still leaves one row.
-- No FK to distributor: same 006/007/008 tenant-keying invariant.

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'inbound_events'
      AND column_name = 'external_message_id'
  ) AND NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'inbound_events'
      AND column_name = 'provider_message_id'
  ) THEN
    ALTER TABLE inbound_events RENAME COLUMN external_message_id TO provider_message_id;
  END IF;
END
$$;

ALTER INDEX IF EXISTS inbound_events_external_message_uidx
  RENAME TO inbound_events_provider_message_uidx;

CREATE UNIQUE INDEX IF NOT EXISTS inbound_events_provider_message_uidx
  ON inbound_events (distributor_id, channel, provider_message_id);

CREATE INDEX IF NOT EXISTS inbound_events_provider_lookup_idx
  ON inbound_events (channel, provider_message_id);
