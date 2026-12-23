-- Migration: Backfill user_id for existing rows (explicit legacy owner).
--
-- SECURITY: this migration never infers an owner. Earlier revisions assigned
-- every legacy row to the oldest auth.users row, which silently handed one
-- user's financial data to another. The legacy single-owner id must now be
-- supplied explicitly as the transaction-local setting `fintrack.legacy_owner_id`
-- and must reference an existing auth.users row:
--
--   BEGIN;
--   SET LOCAL fintrack.legacy_owner_id = '<verified legacy owner uuid>';
--   -- apply this migration
--   COMMIT;
--
-- Behaviour:
--   * No NULL owner rows (fresh/empty database or already-backfilled upgrade):
--     no owner is required and the migration succeeds without writing data.
--   * NULL owner rows exist and the setting is missing/invalid/unknown:
--     abort before any financial row is touched, reporting per-table counts.
--   * NULL owner rows exist and the setting is a valid existing user:
--     the single documented legacy owner is assigned to those rows.
--
-- If legacy rows belong to more than one owner, stop: reconcile row by row
-- from a verified backup/export first (see supabase/audits/legacy-owner-audit.sql).
-- There is no automatic per-row guessing or deletion of financial data.

DO $$
DECLARE
  v_owner_setting TEXT;
  v_user_id UUID;
  v_cash_flow_nulls INTEGER;
  v_statements_nulls INTEGER;
  v_receipts_nulls INTEGER;
  v_cash_flow_count INTEGER;
  v_statements_count INTEGER;
  v_receipts_count INTEGER;
BEGIN
  IF to_regclass('public.cash_flow') IS NULL
     OR to_regclass('public.bank_statements') IS NULL
     OR to_regclass('public.receipts') IS NULL THEN
    RAISE EXCEPTION 'Backfill aborted: expected public.cash_flow, public.bank_statements and public.receipts to exist';
  END IF;

  SELECT
    (SELECT count(*) FROM public.cash_flow WHERE user_id IS NULL),
    (SELECT count(*) FROM public.bank_statements WHERE user_id IS NULL),
    (SELECT count(*) FROM public.receipts WHERE user_id IS NULL)
  INTO v_cash_flow_nulls, v_statements_nulls, v_receipts_nulls;

  IF v_cash_flow_nulls + v_statements_nulls + v_receipts_nulls = 0 THEN
    RAISE NOTICE 'Legacy owner backfill skipped: no rows with NULL user_id (cash_flow=%, bank_statements=%, receipts=%)',
      v_cash_flow_nulls, v_statements_nulls, v_receipts_nulls;
  ELSE
    v_owner_setting := NULLIF(btrim(COALESCE(current_setting('fintrack.legacy_owner_id', true), '')), '');

    IF v_owner_setting IS NULL THEN
      RAISE EXCEPTION 'Backfill aborted: % legacy rows have NULL user_id (cash_flow=%, bank_statements=%, receipts=%) and fintrack.legacy_owner_id is not set. Reconcile ownership from a verified backup/export, then re-run with SET LOCAL fintrack.legacy_owner_id = ''<uuid>''.',
        v_cash_flow_nulls + v_statements_nulls + v_receipts_nulls,
        v_cash_flow_nulls, v_statements_nulls, v_receipts_nulls;
    END IF;

    IF v_owner_setting !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      RAISE EXCEPTION 'Backfill aborted: fintrack.legacy_owner_id is not a UUID. Nothing was written.';
    END IF;

    v_user_id := v_owner_setting::UUID;

    IF NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = v_user_id) THEN
      RAISE EXCEPTION 'Backfill aborted: fintrack.legacy_owner_id % does not reference an existing auth.users row. Nothing was written.', v_user_id;
    END IF;

    RAISE NOTICE 'Backfilling legacy rows with explicitly supplied owner: %', v_user_id;

    UPDATE public.cash_flow
    SET user_id = v_user_id
    WHERE user_id IS NULL;
    GET DIAGNOSTICS v_cash_flow_count = ROW_COUNT;

    UPDATE public.bank_statements
    SET user_id = v_user_id
    WHERE user_id IS NULL;
    GET DIAGNOSTICS v_statements_count = ROW_COUNT;

    UPDATE public.receipts
    SET user_id = v_user_id
    WHERE user_id IS NULL;
    GET DIAGNOSTICS v_receipts_count = ROW_COUNT;

    RAISE NOTICE 'Backfill complete: cash_flow=%, bank_statements=%, receipts=%',
      v_cash_flow_count, v_statements_count, v_receipts_count;
  END IF;
END;
$$;

-- After backfill, enforce NOT NULL to prevent future orphaned rows
ALTER TABLE public.cash_flow ALTER COLUMN user_id SET NOT NULL;
ALTER TABLE public.bank_statements ALTER COLUMN user_id SET NOT NULL;
ALTER TABLE public.receipts ALTER COLUMN user_id SET NOT NULL;
