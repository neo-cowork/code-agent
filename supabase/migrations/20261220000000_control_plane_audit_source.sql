-- Apply before deploying the new writer. Historical rows retain unknown source and key count.
ALTER TABLE public.control_plane_audit_events
  ADD COLUMN IF NOT EXISTS source_ip inet,
  ADD COLUMN IF NOT EXISTS source_country text CHECK (source_country ~ '^[A-Z]{2}$'),
  ADD COLUMN IF NOT EXISTS shared_key_count integer CHECK (shared_key_count >= 0);

COMMENT ON COLUMN public.control_plane_audit_events.shared_key_count IS
  'Non-empty shared API key entries in the served response body. NULL means unknown or error.';
