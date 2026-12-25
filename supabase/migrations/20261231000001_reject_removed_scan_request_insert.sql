-- ==============================================================================
-- Migration: 20261231000001_reject_removed_scan_request_insert.sql
-- Description: Reject direct INSERTs of receipts and bank_statements whose
--   request_id is tombstoned. Save RPCs already raise 23505 for tombstones, but
--   authenticated holds table INSERT and RLS does not inspect request_id, so a
--   direct PostgREST insert could recreate a removed scan. ADR-112.
--
-- Tombstone = scan_request_ops row with the same user, kind and request_id
-- whose receipt_id / statement_id is NULL (the parent was deleted).
-- Live rows (FK not null) are left to the receipts/bank_statements unique index.
--
-- Trigger names are prefixed trg_zz_ so they sort after trg_set_user_id_*
-- (BEFORE INSERT triggers fire in name order); NEW.user_id must be filled first.
-- ==============================================================================

CREATE OR REPLACE FUNCTION private.reject_tombstoned_receipt_insert()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NEW.request_id IS NOT NULL AND EXISTS (
    SELECT 1
    FROM public.scan_request_ops o
    WHERE o.user_id = NEW.user_id
      AND o.kind = 'receipt'
      AND o.request_id = NEW.request_id
      AND o.receipt_id IS NULL
  ) THEN
    RAISE EXCEPTION 'request_id was already committed and its receipt was removed'
      USING ERRCODE = '23505';
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION private.reject_tombstoned_statement_insert()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NEW.request_id IS NOT NULL AND EXISTS (
    SELECT 1
    FROM public.scan_request_ops o
    WHERE o.user_id = NEW.user_id
      AND o.kind = 'bank_statement'
      AND o.request_id = NEW.request_id
      AND o.statement_id IS NULL
  ) THEN
    RAISE EXCEPTION 'request_id was already committed and its statement was removed'
      USING ERRCODE = '23505';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION private.reject_tombstoned_receipt_insert()
  FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION private.reject_tombstoned_statement_insert()
  FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_zz_reject_tombstoned_receipt_insert ON public.receipts;
CREATE TRIGGER trg_zz_reject_tombstoned_receipt_insert
  BEFORE INSERT ON public.receipts
  FOR EACH ROW EXECUTE FUNCTION private.reject_tombstoned_receipt_insert();

DROP TRIGGER IF EXISTS trg_zz_reject_tombstoned_statement_insert ON public.bank_statements;
CREATE TRIGGER trg_zz_reject_tombstoned_statement_insert
  BEFORE INSERT ON public.bank_statements
  FOR EACH ROW EXECUTE FUNCTION private.reject_tombstoned_statement_insert();
