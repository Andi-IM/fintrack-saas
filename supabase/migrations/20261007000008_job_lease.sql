-- ==============================================================================
-- Migration: 20261007000008_job_lease.sql
-- Description (finding: edge-job-authorization, DB side):
--   Cross-instance per-job lease for privileged Edge Function jobs.
--   Service-role-only atomic acquire/release:
--     * lease keyed by the fixed job name
--     * 10 minute expiry (clamped to 1 hour max)
--     * random run id supplied by the caller
--     * release only succeeds for the matching run id
--   acquire returns false when the lease is held by another run (route returns 409).
-- ==============================================================================

CREATE TABLE IF NOT EXISTS private.job_leases (
  job_name TEXT PRIMARY KEY,
  run_id UUID NOT NULL,
  acquired_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL
);

ALTER TABLE private.job_leases ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.job_leases FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.acquire_job_lease(
  p_job_name TEXT,
  p_run_id UUID,
  p_ttl_seconds INTEGER DEFAULT 600
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ttl INTEGER;
  v_acquired BOOLEAN;
BEGIN
  IF p_job_name IS NULL OR length(btrim(p_job_name)) = 0 OR p_run_id IS NULL THEN
    RAISE EXCEPTION 'job name and run id are required' USING ERRCODE = '22004';
  END IF;

  v_ttl := COALESCE(p_ttl_seconds, 600);
  IF v_ttl <= 0 OR v_ttl > 3600 THEN
    v_ttl := 600;
  END IF;

  INSERT INTO private.job_leases AS l (job_name, run_id, acquired_at, expires_at)
  VALUES (p_job_name, p_run_id, now(), now() + make_interval(secs => v_ttl))
  ON CONFLICT (job_name) DO UPDATE
    SET run_id = EXCLUDED.run_id,
        acquired_at = EXCLUDED.acquired_at,
        expires_at = EXCLUDED.expires_at
    WHERE l.expires_at <= now()
  RETURNING true INTO v_acquired;

  RETURN COALESCE(v_acquired, false);
END;
$$;

CREATE OR REPLACE FUNCTION public.release_job_lease(p_job_name TEXT, p_run_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_deleted INTEGER;
BEGIN
  DELETE FROM private.job_leases l
  WHERE l.job_name = p_job_name
    AND l.run_id = p_run_id;
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted > 0;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.acquire_job_lease(TEXT, UUID, INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.release_job_lease(TEXT, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.acquire_job_lease(TEXT, UUID, INTEGER) TO service_role;
GRANT EXECUTE ON FUNCTION public.release_job_lease(TEXT, UUID) TO service_role;
