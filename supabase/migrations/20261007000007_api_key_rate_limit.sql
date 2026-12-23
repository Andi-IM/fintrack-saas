-- ==============================================================================
-- Migration: 20261007000007_api_key_rate_limit.sql
-- Description (finding: pre-auth-synchronous-work, DB side):
--   1. Indexed key_prefix lookup for active keys.
--   2. Shared, service-role-only DB rate limit for KNOWN key prefixes:
--      one atomic bucket per (key_prefix, minute window), 30 attempts/minute.
--      Buckets older than one day are pruned opportunistically. Unknown or
--      malformed prefixes never create buckets.
-- ==============================================================================

CREATE INDEX IF NOT EXISTS idx_api_keys_prefix_active
  ON public.api_keys (key_prefix)
  WHERE is_active = true;

CREATE TABLE IF NOT EXISTS private.api_key_attempt_buckets (
  key_prefix TEXT NOT NULL,
  window_start TIMESTAMPTZ NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (key_prefix, window_start)
);

ALTER TABLE private.api_key_attempt_buckets ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.api_key_attempt_buckets FROM PUBLIC, anon, authenticated;

-- Consume one verification attempt for a known key prefix.
-- Returns allowed = true when the attempt may proceed, otherwise the number of
-- seconds until the next window opens.
CREATE OR REPLACE FUNCTION public.consume_api_key_attempt(p_key_prefix TEXT)
RETURNS TABLE (allowed BOOLEAN, retry_after_seconds INTEGER)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_window TIMESTAMPTZ := date_trunc('minute', now());
  v_attempts INTEGER;
BEGIN
  IF p_key_prefix IS NULL OR p_key_prefix !~ '^ft_sync_[0-9a-f]{8}$' THEN
    RETURN QUERY SELECT false, 60;
    RETURN;
  END IF;

  INSERT INTO private.api_key_attempt_buckets AS b (key_prefix, window_start, attempts, updated_at)
  VALUES (p_key_prefix, v_window, 1, now())
  ON CONFLICT (key_prefix, window_start) DO UPDATE
    SET attempts = b.attempts + 1,
        updated_at = now()
  RETURNING b.attempts INTO v_attempts;

  IF v_attempts = 1 THEN
    DELETE FROM private.api_key_attempt_buckets b
    WHERE b.window_start < now() - INTERVAL '1 day';
  END IF;

  IF v_attempts > 30 THEN
    RETURN QUERY SELECT false, GREATEST(1, CEIL(EXTRACT(EPOCH FROM (v_window + INTERVAL '1 minute' - now())))::INTEGER);
    RETURN;
  END IF;

  RETURN QUERY SELECT true, 0;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.consume_api_key_attempt(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_api_key_attempt(TEXT) TO service_role;
