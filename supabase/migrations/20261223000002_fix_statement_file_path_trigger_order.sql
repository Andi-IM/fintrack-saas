-- =============================================================================
-- Migration: 20261223000002_fix_statement_file_path_trigger_order.sql
-- Description: BEFORE INSERT triggers fire in alphabetical name order, so
--   trg_enforce_bank_statement_file_path ran before
--   trg_set_user_id_bank_statements filled NEW.user_id from auth.uid().
--   Inserts that relied on auto-fill (the app's statement save) therefore
--   failed the file_path ownership guard with 42501 even for a canonical
--   owner-folder key. Rename the guard trigger so it sorts after the
--   auto-fill trigger. The guard function and its rules are unchanged.
-- =============================================================================

DROP TRIGGER IF EXISTS trg_enforce_bank_statement_file_path ON public.bank_statements;

CREATE TRIGGER trg_zz_enforce_bank_statement_file_path
  BEFORE INSERT OR UPDATE ON public.bank_statements
  FOR EACH ROW EXECUTE FUNCTION private.enforce_bank_statement_file_path_ownership();
