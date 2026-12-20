-- Viewer identity attribution for hosted Grok Build sessions.
-- actor_id is TEXT because identity.sub is an opaque stable key (e.g. user:123),
-- not an app_user UUID. user_id remains the optional UUID FK for ERP users.

ALTER TABLE audit_event
  ADD COLUMN IF NOT EXISTS actor_id TEXT;
