-- ==============================================================================
-- Migration: 20261007000006_bibit_valuation_quarantine.sql
-- Description (finding: bibit-global-valuation, SQL side):
--   1. Quarantines the shared investment_price_snapshots rows written with
--      source = 'bibit' (per-user portfolio amounts leaked into a shared quote
--      table). The rows are copied to an operator-only private table, then
--      removed from the shared table.
--   2. Blocks new shared price records with source = 'bibit'.
--   3. Quarantines the pre-fix portfolio_snapshots history of every user that
--      holds a Bibit synthetic position (symbol BIBIT-*). Those daily totals
--      were computed from contaminated shared prices and cannot be
--      reconstructed reliably, so they are moved to an operator-only table
--      rather than displayed as genuine.
--   4. Recomputes today's snapshot for affected users through the private
--      valuation function (owner-scoped metadata.market_value for Bibit). With
--      no uncontaminated predecessor, day_change resets to 0.
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- Operator-only quarantine tables (private schema, no API role grants)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS private.quarantined_bibit_price_snapshots (
  id UUID,
  symbol TEXT,
  asset_class TEXT,
  price NUMERIC(24, 8),
  currency TEXT,
  source TEXT,
  "timestamp" TIMESTAMPTZ,
  quarantined_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS private.quarantined_portfolio_snapshots (
  id UUID,
  user_id UUID,
  total_value NUMERIC(24, 2),
  total_cost NUMERIC(24, 2),
  total_gain_loss NUMERIC(24, 2),
  total_gain_loss_pct NUMERIC(10, 4),
  day_change NUMERIC(24, 2),
  day_change_pct NUMERIC(10, 4),
  snapshot_date DATE,
  created_at TIMESTAMPTZ,
  quarantined_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE private.quarantined_bibit_price_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.quarantined_portfolio_snapshots ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.quarantined_bibit_price_snapshots FROM PUBLIC, anon, authenticated;
REVOKE ALL ON private.quarantined_portfolio_snapshots FROM PUBLIC, anon, authenticated;

-- ------------------------------------------------------------------------------
-- 1. Quarantine shared Bibit price rows
-- ------------------------------------------------------------------------------
INSERT INTO private.quarantined_bibit_price_snapshots (id, symbol, asset_class, price, currency, source, "timestamp")
SELECT id, symbol, asset_class, price, currency, source, "timestamp"
FROM public.investment_price_snapshots
WHERE lower(source) = 'bibit';

DELETE FROM public.investment_price_snapshots
WHERE lower(source) = 'bibit';

-- ------------------------------------------------------------------------------
-- 2. Prevent new shared records with source = 'bibit'
-- ------------------------------------------------------------------------------
ALTER TABLE public.investment_price_snapshots
  DROP CONSTRAINT IF EXISTS investment_price_snapshots_no_bibit_source;
ALTER TABLE public.investment_price_snapshots
  ADD CONSTRAINT investment_price_snapshots_no_bibit_source
  CHECK (lower(source) <> 'bibit');

-- ------------------------------------------------------------------------------
-- 3. Quarantine contaminated portfolio snapshot history for Bibit holders
-- ------------------------------------------------------------------------------
INSERT INTO private.quarantined_portfolio_snapshots (
  id, user_id, total_value, total_cost, total_gain_loss, total_gain_loss_pct,
  day_change, day_change_pct, snapshot_date, created_at
)
SELECT ps.id, ps.user_id, ps.total_value, ps.total_cost, ps.total_gain_loss, ps.total_gain_loss_pct,
       ps.day_change, ps.day_change_pct, ps.snapshot_date, ps.created_at
FROM public.portfolio_snapshots ps
WHERE EXISTS (
  SELECT 1 FROM public.investment_holdings h
  WHERE h.user_id = ps.user_id
    AND h.symbol LIKE 'BIBIT-%'
);

DELETE FROM public.portfolio_snapshots ps
WHERE EXISTS (
  SELECT 1 FROM public.investment_holdings h
  WHERE h.user_id = ps.user_id
    AND h.symbol LIKE 'BIBIT-%'
);

-- ------------------------------------------------------------------------------
-- 4. Recompute today's snapshot for affected users
-- ------------------------------------------------------------------------------
DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT DISTINCT h.user_id
    FROM public.investment_holdings h
    WHERE h.symbol LIKE 'BIBIT-%'
  LOOP
    PERFORM private.refresh_portfolio_snapshot_internal(r.user_id);
  END LOOP;
END;
$$;
