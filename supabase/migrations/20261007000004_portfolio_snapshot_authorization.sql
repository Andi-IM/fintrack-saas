-- ==============================================================================
-- Migration: 20261007000004_portfolio_snapshot_authorization.sql
-- Description (findings: portfolio-snapshot-authorization,
--   holding-recalculation-authorization; also carries the SQL side of
--   bibit-global-valuation):
--   1. private.refresh_portfolio_snapshot_internal(uuid): trusted implementation
--      used by SQL cron and the public wrapper. Bibit synthetic holdings
--      (symbol BIBIT-*) are valued ONLY from their own owner-scoped
--      investment_holdings.metadata.market_value when it is a nonnegative
--      number; otherwise from cost. Shared investment_price_snapshots rows are
--      used only for non-Bibit assets. RDN (BIBIT-RDN) falls back to cost =
--      quantity * 1.
--   2. public.refresh_portfolio_snapshot(uuid): rejects NULL; authenticated
--      callers may refresh only themselves (auth.uid()) and must be vault
--      members; service_role may refresh an explicit owner.
--   3. public.recalculate_holding_avg_price(uuid): resolves the holding owner
--      under FOR UPDATE, rejects missing/unowned holdings, aggregates only
--      holding_id + user_id rows and updates only the matching owner.
--   4. public.refresh_all_portfolio_snapshots(): locked-down SQL cron entry
--      point (no PUBLIC/anon/authenticated) calling the internal function
--      directly, so it does not depend on a JWT role in raw pg_cron context.
--   5. Unschedules the redundant HTTP cron job that called the
--      refresh-portfolio-snapshots Edge Function with the service role key.
--   Signatures and return types are unchanged.
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. Internal refresh implementation (trusted SQL cron + wrapper only)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.refresh_portfolio_snapshot_internal(p_user_id UUID)
RETURNS public.portfolio_snapshots
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_snapshot public.portfolio_snapshots;
  v_total_value NUMERIC(24, 2);
  v_total_cost NUMERIC(24, 2);
  v_day_change NUMERIC(24, 2);
  v_prev_snapshot public.portfolio_snapshots;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'p_user_id is required' USING ERRCODE = '22004';
  END IF;

  SELECT
    COALESCE(SUM(
      CASE
        WHEN h.symbol LIKE 'BIBIT-%' THEN
          CASE
            WHEN jsonb_typeof(h.metadata -> 'market_value') = 'number'
                 AND (h.metadata ->> 'market_value')::NUMERIC >= 0
            THEN (h.metadata ->> 'market_value')::NUMERIC
            ELSE h.quantity * COALESCE(h.avg_buy_price, 0)
          END
        ELSE h.quantity * COALESCE(latest_price.price, h.avg_buy_price, 0)
      END
    ), 0)::NUMERIC(24, 2),
    COALESCE(SUM(h.quantity * COALESCE(h.avg_buy_price, 0)), 0)::NUMERIC(24, 2)
  INTO v_total_value, v_total_cost
  FROM public.investment_holdings h
  LEFT JOIN LATERAL (
    SELECT ps.price
    FROM public.investment_price_snapshots ps
    WHERE ps.symbol = h.symbol
      AND ps.asset_class = h.asset_class
      AND lower(ps.source) <> 'bibit'
    ORDER BY ps.timestamp DESC
    LIMIT 1
  ) latest_price ON h.symbol NOT LIKE 'BIBIT-%'
  WHERE h.user_id = p_user_id;

  SELECT * INTO v_prev_snapshot
  FROM public.portfolio_snapshots
  WHERE user_id = p_user_id
    AND snapshot_date = CURRENT_DATE - 1
  ORDER BY created_at DESC
  LIMIT 1;

  v_day_change := CASE
    WHEN v_prev_snapshot.total_value IS NOT NULL AND v_prev_snapshot.total_value > 0
    THEN v_total_value - v_prev_snapshot.total_value
    ELSE 0
  END;

  INSERT INTO public.portfolio_snapshots (user_id, total_value, total_cost, day_change, snapshot_date)
  VALUES (p_user_id, v_total_value, v_total_cost, v_day_change, CURRENT_DATE)
  ON CONFLICT (user_id, snapshot_date) DO UPDATE SET
    total_value = EXCLUDED.total_value,
    total_cost = EXCLUDED.total_cost,
    day_change = EXCLUDED.day_change,
    created_at = now()
  RETURNING * INTO v_snapshot;

  RETURN v_snapshot;
END;
$$;

REVOKE EXECUTE ON FUNCTION private.refresh_portfolio_snapshot_internal(UUID) FROM PUBLIC, anon, authenticated, service_role;

-- ------------------------------------------------------------------------------
-- 2. Public refresh RPC
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.refresh_portfolio_snapshot(p_user_id UUID)
RETURNS public.portfolio_snapshots
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_is_service_role BOOLEAN;
  v_caller_uid UUID;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'p_user_id is required' USING ERRCODE = '22004';
  END IF;

  SELECT (auth.role() = 'service_role'), auth.uid()
    INTO v_is_service_role, v_caller_uid;

  IF NOT COALESCE(v_is_service_role, false) THEN
    IF v_caller_uid IS NULL OR v_caller_uid IS DISTINCT FROM p_user_id THEN
      RAISE EXCEPTION 'Access denied: cannot refresh portfolio snapshot for another user' USING ERRCODE = '42501';
    END IF;
    IF NOT private.is_vault_member() THEN
      RAISE EXCEPTION 'Access denied: not a FinTrack vault member' USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN private.refresh_portfolio_snapshot_internal(p_user_id);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.refresh_portfolio_snapshot(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.refresh_portfolio_snapshot(UUID) TO authenticated, service_role;

-- ------------------------------------------------------------------------------
-- 3. Holding average price recalculation RPC
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.recalculate_holding_avg_price(p_holding_id UUID)
RETURNS NUMERIC(24, 8)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_is_service_role BOOLEAN;
  v_caller_uid UUID;
  v_owner_id UUID;
  v_avg_price NUMERIC(24, 8);
BEGIN
  IF p_holding_id IS NULL THEN
    RAISE EXCEPTION 'p_holding_id is required' USING ERRCODE = '22004';
  END IF;

  SELECT (auth.role() = 'service_role'), auth.uid()
    INTO v_is_service_role, v_caller_uid;

  SELECT h.user_id
    INTO v_owner_id
  FROM public.investment_holdings h
  WHERE h.id = p_holding_id
  FOR UPDATE;

  IF v_owner_id IS NULL THEN
    RAISE EXCEPTION 'Holding not found' USING ERRCODE = 'P0002';
  END IF;

  IF NOT COALESCE(v_is_service_role, false) THEN
    IF v_caller_uid IS NULL OR v_caller_uid IS DISTINCT FROM v_owner_id THEN
      RAISE EXCEPTION 'Access denied: cannot recalculate another user''s holding' USING ERRCODE = '42501';
    END IF;
    IF NOT private.is_vault_member() THEN
      RAISE EXCEPTION 'Access denied: not a FinTrack vault member' USING ERRCODE = '42501';
    END IF;
  END IF;

  SELECT SUM(t.quantity * t.price) / NULLIF(SUM(t.quantity), 0)
    INTO v_avg_price
  FROM public.investment_transactions t
  WHERE t.holding_id = p_holding_id
    AND t.user_id = v_owner_id
    AND t.type IN ('buy', 'transfer_in')
    AND t.quantity > 0;

  UPDATE public.investment_holdings h
  SET avg_buy_price = v_avg_price,
      updated_at = now()
  WHERE h.id = p_holding_id
    AND h.user_id = v_owner_id;

  RETURN v_avg_price;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.recalculate_holding_avg_price(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.recalculate_holding_avg_price(UUID) TO authenticated, service_role;

-- ------------------------------------------------------------------------------
-- 4. Locked-down SQL cron entry point
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.refresh_all_portfolio_snapshots()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT DISTINCT h.user_id
    FROM public.investment_holdings h
    JOIN private.vault_members m ON m.user_id = h.user_id
  LOOP
    PERFORM private.refresh_portfolio_snapshot_internal(r.user_id);
  END LOOP;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.refresh_all_portfolio_snapshots() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.refresh_all_portfolio_snapshots() TO service_role;

-- ------------------------------------------------------------------------------
-- 5. Drop the redundant HTTP refresh cron (SQL cron is the trusted path)
-- ------------------------------------------------------------------------------
DO $$
BEGIN
  IF to_regclass('cron.job') IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'refresh-portfolio-snapshots-daily') THEN
      PERFORM cron.unschedule('refresh-portfolio-snapshots-daily');
    END IF;
  END IF;
END;
$$;
