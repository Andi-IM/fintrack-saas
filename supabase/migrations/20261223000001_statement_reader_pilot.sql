-- ==============================================================================
-- Migration: 20261223000001_statement_reader_pilot.sql
-- Description (ADR-094): Pull-based statement-reader pilot (single account).
--   * public.statement_reader_jobs: async job rows created by the owner,
--     claimed/completed by the Muse VM worker via service-role-only RPCs.
--   * private storage bucket 'statement-reader-jobs' for transient job files
--     under canonical '<user_id>/<job_id>.<ext>' keys.
--   * RLS: authenticated users may INSERT (pending, own, no result) and SELECT
--     only their own jobs, and only as vault members. No authenticated
--     UPDATE/DELETE. anon/PUBLIC get nothing.
--   * The server-side allowlist (STATEMENT_READER_PILOT_USER_IDS) is enforced
--     in the frontend server action; this migration does not enable the pilot
--     for anyone by itself.
-- ==============================================================================

CREATE TABLE IF NOT EXISTS public.statement_reader_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'processing', 'done', 'failed')),
  file_path TEXT NOT NULL,
  filename TEXT NOT NULL,
  mime_type TEXT NOT NULL
    CHECK (mime_type IN ('application/pdf', 'image/jpeg', 'image/png', 'image/webp')),
  file_size INTEGER NOT NULL CHECK (file_size > 0 AND file_size <= 4194304),
  timezone_offset TEXT,
  result JSONB,
  error_code TEXT,
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  lease_owner UUID,
  lease_expires_at TIMESTAMPTZ,
  claimed_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT statement_reader_jobs_file_path_owner
    CHECK (file_path LIKE user_id::text || '/%'),
  CONSTRAINT statement_reader_jobs_done_has_result
    CHECK (status <> 'done' OR result IS NOT NULL),
  CONSTRAINT statement_reader_jobs_failed_has_error
    CHECK (status <> 'failed' OR error_code IS NOT NULL),
  CONSTRAINT statement_reader_jobs_processing_has_lease
    CHECK (status <> 'processing' OR (lease_owner IS NOT NULL AND lease_expires_at IS NOT NULL))
);

COMMENT ON TABLE public.statement_reader_jobs IS
  'ADR-094 statement-reader pilot jobs. Created by the allowlisted owner via the frontend server action; claimed/completed only by the Muse VM worker through service-role RPCs. Result JSON stays for owner review; job files are deleted on terminal states.';

-- At most one active (pending/processing) job per user during the pilot.
CREATE UNIQUE INDEX IF NOT EXISTS idx_statement_reader_jobs_one_active_per_user
  ON public.statement_reader_jobs (user_id)
  WHERE status IN ('pending', 'processing');

CREATE INDEX IF NOT EXISTS idx_statement_reader_jobs_claimable
  ON public.statement_reader_jobs (created_at)
  WHERE status IN ('pending', 'processing');

DROP TRIGGER IF EXISTS trg_statement_reader_jobs_updated_at ON public.statement_reader_jobs;
CREATE TRIGGER trg_statement_reader_jobs_updated_at
  BEFORE UPDATE ON public.statement_reader_jobs
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

ALTER TABLE public.statement_reader_jobs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.statement_reader_jobs FROM PUBLIC, anon;
GRANT SELECT, INSERT ON public.statement_reader_jobs TO authenticated;
GRANT ALL ON public.statement_reader_jobs TO service_role;

DROP POLICY IF EXISTS "Users can view own statement reader jobs" ON public.statement_reader_jobs;
CREATE POLICY "Users can view own statement reader jobs"
  ON public.statement_reader_jobs
  FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS "Users can create own pending statement reader jobs" ON public.statement_reader_jobs;
CREATE POLICY "Users can create own pending statement reader jobs"
  ON public.statement_reader_jobs
  FOR INSERT TO authenticated
  WITH CHECK (
    user_id = (SELECT auth.uid())
    AND status = 'pending'
    AND result IS NULL
    AND error_code IS NULL
    AND attempts = 0
    AND lease_owner IS NULL
    AND lease_expires_at IS NULL
    AND claimed_at IS NULL
    AND completed_at IS NULL
  );

DROP POLICY IF EXISTS "Vault members only" ON public.statement_reader_jobs;
CREATE POLICY "Vault members only" ON public.statement_reader_jobs
  AS RESTRICTIVE FOR ALL TO authenticated
  USING (public.is_fintrack_vault_member())
  WITH CHECK (public.is_fintrack_vault_member());

-- ------------------------------------------------------------------------------
-- Private bucket for transient job files (deleted on terminal states)
-- ------------------------------------------------------------------------------
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'statement-reader-jobs',
  'statement-reader-jobs',
  false,
  4194304,
  ARRAY['application/pdf', 'image/jpeg', 'image/png', 'image/webp']
)
ON CONFLICT (id) DO UPDATE
  SET public = false,
      file_size_limit = 4194304,
      allowed_mime_types = ARRAY['application/pdf', 'image/jpeg', 'image/png', 'image/webp'];

DROP POLICY IF EXISTS "Users can upload own statement reader job files" ON storage.objects;
CREATE POLICY "Users can upload own statement reader job files"
  ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'statement-reader-jobs'
    AND (storage.foldername(name))[1] = (SELECT auth.uid())::text
  );

DROP POLICY IF EXISTS "Users can view own statement reader job files" ON storage.objects;
CREATE POLICY "Users can view own statement reader job files"
  ON storage.objects
  FOR SELECT TO authenticated
  USING (
    bucket_id = 'statement-reader-jobs'
    AND (storage.foldername(name))[1] = (SELECT auth.uid())::text
  );

DROP POLICY IF EXISTS "Users can delete own statement reader job files" ON storage.objects;
CREATE POLICY "Users can delete own statement reader job files"
  ON storage.objects
  FOR DELETE TO authenticated
  USING (
    bucket_id = 'statement-reader-jobs'
    AND (storage.foldername(name))[1] = (SELECT auth.uid())::text
  );

DROP POLICY IF EXISTS "Vault members only for statement reader jobs bucket" ON storage.objects;
CREATE POLICY "Vault members only for statement reader jobs bucket" ON storage.objects
  AS RESTRICTIVE FOR ALL TO authenticated
  USING (bucket_id <> 'statement-reader-jobs' OR public.is_fintrack_vault_member())
  WITH CHECK (bucket_id <> 'statement-reader-jobs' OR public.is_fintrack_vault_member());

-- ------------------------------------------------------------------------------
-- Worker RPCs (service_role only). Claim is atomic with a lease; complete/fail
-- require the matching lease owner so a stale worker cannot overwrite a job
-- that was re-claimed after lease expiry.
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.claim_statement_reader_job(
  p_worker_id UUID,
  p_lease_seconds INTEGER DEFAULT 1800,
  p_max_attempts INTEGER DEFAULT 3
)
RETURNS SETOF public.statement_reader_jobs
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_lease_seconds INTEGER;
  v_max_attempts INTEGER;
BEGIN
  IF p_worker_id IS NULL THEN
    RAISE EXCEPTION 'worker id is required' USING ERRCODE = '22004';
  END IF;

  v_lease_seconds := COALESCE(p_lease_seconds, 1800);
  IF v_lease_seconds < 60 OR v_lease_seconds > 7200 THEN
    v_lease_seconds := 1800;
  END IF;

  v_max_attempts := COALESCE(p_max_attempts, 3);
  IF v_max_attempts < 1 OR v_max_attempts > 10 THEN
    v_max_attempts := 3;
  END IF;

  RETURN QUERY
  UPDATE public.statement_reader_jobs AS j
  SET status = 'processing',
      attempts = j.attempts + 1,
      lease_owner = p_worker_id,
      lease_expires_at = now() + make_interval(secs => v_lease_seconds),
      claimed_at = now()
  WHERE j.id = (
    SELECT c.id
    FROM public.statement_reader_jobs AS c
    WHERE c.attempts < v_max_attempts
      AND (
        c.status = 'pending'
        OR (c.status = 'processing' AND c.lease_expires_at <= now())
      )
    ORDER BY c.created_at ASC
    FOR UPDATE SKIP LOCKED
    LIMIT 1
  )
  RETURNING j.*;
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_statement_reader_job(
  p_job_id UUID,
  p_worker_id UUID,
  p_result JSONB
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_updated INTEGER;
BEGIN
  IF p_job_id IS NULL OR p_worker_id IS NULL OR p_result IS NULL THEN
    RAISE EXCEPTION 'job id, worker id and result are required' USING ERRCODE = '22004';
  END IF;

  UPDATE public.statement_reader_jobs AS j
  SET status = 'done',
      result = p_result,
      error_code = NULL,
      lease_owner = NULL,
      lease_expires_at = NULL,
      completed_at = now()
  WHERE j.id = p_job_id
    AND j.status = 'processing'
    AND j.lease_owner = p_worker_id;

  GET DIAGNOSTICS v_updated = ROW_COUNT;
  RETURN v_updated > 0;
END;
$$;

CREATE OR REPLACE FUNCTION public.fail_statement_reader_job(
  p_job_id UUID,
  p_worker_id UUID,
  p_error_code TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_updated INTEGER;
  v_error_code TEXT;
BEGIN
  IF p_job_id IS NULL OR p_worker_id IS NULL THEN
    RAISE EXCEPTION 'job id and worker id are required' USING ERRCODE = '22004';
  END IF;

  -- Error codes are short machine-readable tokens, never statement content.
  v_error_code := left(regexp_replace(COALESCE(p_error_code, 'unknown'), '[^a-z0-9_]', '_', 'g'), 64);
  IF length(v_error_code) = 0 THEN
    v_error_code := 'unknown';
  END IF;

  UPDATE public.statement_reader_jobs AS j
  SET status = 'failed',
      error_code = v_error_code,
      lease_owner = NULL,
      lease_expires_at = NULL,
      completed_at = now()
  WHERE j.id = p_job_id
    AND j.status = 'processing'
    AND j.lease_owner = p_worker_id;

  GET DIAGNOSTICS v_updated = ROW_COUNT;
  RETURN v_updated > 0;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.claim_statement_reader_job(UUID, INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.complete_statement_reader_job(UUID, UUID, JSONB) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.fail_statement_reader_job(UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_statement_reader_job(UUID, INTEGER, INTEGER) TO service_role;
GRANT EXECUTE ON FUNCTION public.complete_statement_reader_job(UUID, UUID, JSONB) TO service_role;
GRANT EXECUTE ON FUNCTION public.fail_statement_reader_job(UUID, UUID, TEXT) TO service_role;
