-- ==============================================================================
-- Migration: 20261226000001_revoke_anon_table_grants.sql
-- Description (issue #92, security gate):
--   Remove every table privilege from the anon role on the five finance tables.
--   RLS already blocks anon because every policy matches auth.uid(), which is
--   NULL for anon, but the grants themselves are not needed and are removed so
--   that a future permissive policy cannot expose data to anon by accident.
--   authenticated and service_role privileges are not changed.
-- ==============================================================================

REVOKE ALL ON TABLE
  public.accounts,
  public.bank_statement_items,
  public.bank_statements,
  public.cash_flow,
  public.receipts
FROM anon;
