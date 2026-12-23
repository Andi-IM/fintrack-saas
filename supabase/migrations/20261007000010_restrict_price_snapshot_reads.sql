-- ==============================================================================
-- Migration: 20261007000010_restrict_price_snapshot_reads.sql
-- Finding: db-anon-read-price-snapshots
--   investment_price_snapshots can hold per-user portfolio amounts (historic
--   Bibit rows are quarantined, but the table is still not public price data).
--   Remove anon/PUBLIC table access and scope the permissive read policy to
--   authenticated callers; the restrictive "Vault members only" policy and the
--   service_role management policy remain in force.
-- ==============================================================================

ALTER POLICY "Anyone can view price snapshots" ON public.investment_price_snapshots
  TO authenticated;

ALTER POLICY "Anyone can view price snapshots" ON public.investment_price_snapshots
  RENAME TO "Vault members can view price snapshots";

REVOKE ALL ON TABLE public.investment_price_snapshots FROM anon, PUBLIC;
