-- ==============================================================================
-- Migration: 20261007000009_ocr_usage_lease.sql
-- Description (finding: ocr-action-authorization, DB side):
--   Atomic per-user OCR usage quota and concurrency lease, service-role only.
--     * max 20 scan/reparse requests per user per hour
--     * at most one active request per user and four globally
--     * leases expire after 10 minutes; release requires the matching run id
--   acquire_ocr_lease returns 'ok' | 'rate_limited' | 'user_busy' | 'global_busy'.
-- ==============================================================================

CREATE TABLE IF NOT EXISTS private.ocr_usage_buckets (
  user_id UUID NOT NULL,
  window_start TIMESTAMPTZ NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, window_start)
);

CREATE TABLE IF NOT EXISTS private.ocr_leases (
  run_id UUID PRIMARY KEY,
  user_id UUID NOT NULL,
  acquired_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ocr_leases_user ON private.ocr_leases(user_id);

ALTER TABLE private.ocr_usage_buckets ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.ocr_leases ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.ocr_usage_buckets FROM PUBLIC, anon, authenticated;
REVOKE ALL ON private.ocr_leases FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.acquire_ocr_lease(p_user_id UUID, p_run_id UUID)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_window TIMESTAMPTZ := date_trunc('hour', now());
  v_attempts INTEGER;
  v_active INTEGER;
BEGIN
  IF p_user_id IS NULL OR p_run_id IS NULL THEN
    RAISE EXCEPTION 'user id and run id are required' USING ERRCODE = '22004';
  END IF;

  -- Serialize lease accounting (short critical section).
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('fintrack_ocr_lease'));

  DELETE FROM private.ocr_leases l
  WHERE l.expires_at <= now();

  IF EXISTS (SELECT 1 FROM private.ocr_leases l WHERE l.user_id = p_user_id) THEN
    RETURN 'user_busy';
  END IF;

  SELECT count(*) INTO v_active FROM private.ocr_leases;

  INSERT INTO private.ocr_usage_buckets AS b (user_id, window_start, attempts, updated_at)
  VALUES (p_user_id, v_window, 1, now())
  ON CONFLICT (user_id, window_start) DO UPDATE
    SET attempts = b.attempts + 1,
        updated_at = now()
  RETURNING b.attempts INTO v_attempts;

  IF v_attempts = 1 THEN
    DELETE FROM private.ocr_usage_buckets b
    WHERE b.window_start < now() - INTERVAL '1 day';
  END IF;

  IF v_attempts > 20 THEN
    RETURN 'rate_limited';
  END IF;

  IF v_active >= 4 THEN
    RETURN 'global_busy';
  END IF;

  INSERT INTO private.ocr_leases (run_id, user_id, acquired_at, expires_at)
  VALUES (p_run_id, p_user_id, now(), now() + INTERVAL '10 minutes');

  RETURN 'ok';
END;
$$;

CREATE OR REPLACE FUNCTION public.release_ocr_lease(p_run_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_deleted INTEGER;
BEGIN
  DELETE FROM private.ocr_leases l
  WHERE l.run_id = p_run_id;
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted > 0;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.acquire_ocr_lease(UUID, UUID) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.release_ocr_lease(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.acquire_ocr_lease(UUID, UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.release_ocr_lease(UUID) TO service_role;
