-- ==============================================================================
-- Migration: 20261225000002_investment_rpcs_and_rate_limit.sql
-- Description (ADR-100, issue #92):
--   1. public.import_investment_data(jsonb): authenticated, vault-member-only
--      restore of a version 1 investment export into an EMPTY portfolio. All
--      rows are created in one transaction with fresh UUIDs and ownership
--      forced to auth.uid(). Existing rows are never merged or overwritten.
--   2. public.delete_investment_data(): authenticated, vault-member-only
--      deletion of the caller's investment accounts (cascading holdings and
--      transactions) and portfolio snapshots. Shared price history, cash-flow
--      accounts, extension keys and other tenants are untouched.
--   3. private.price_refresh_buckets + public.consume_price_refresh_attempt():
--      service-role-only durable 5 minute window for the price refresh job.
--   Additive only; no existing objects are dropped.
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. Import investment export into an empty portfolio
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.import_investment_data(p_payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID;
  v_accounts JSONB := '{}'::JSONB;
  v_holdings JSONB := '{}'::JSONB;
  v_accounts_count INTEGER := 0;
  v_holdings_count INTEGER := 0;
  v_transactions_count INTEGER := 0;
  v_snapshots_count INTEGER := 0;
  v_new_id UUID;
  v_parent_id UUID;
  r RECORD;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
  END IF;
  IF NOT private.is_vault_member() THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501';
  END IF;

  IF p_payload IS NULL OR jsonb_typeof(p_payload) <> 'object' THEN
    RAISE EXCEPTION 'invalid_investment_import_payload' USING ERRCODE = '22023';
  END IF;
  IF (p_payload ->> 'version') IS DISTINCT FROM '1' THEN
    RAISE EXCEPTION 'invalid_investment_import_payload' USING ERRCODE = '22023';
  END IF;
  IF COALESCE(jsonb_typeof(p_payload -> 'accounts'), 'missing') <> 'array'
     OR COALESCE(jsonb_typeof(p_payload -> 'holdings'), 'missing') <> 'array'
     OR COALESCE(jsonb_typeof(p_payload -> 'transactions'), 'missing') <> 'array'
     OR COALESCE(jsonb_typeof(p_payload -> 'portfolioSnapshots'), 'missing') <> 'array' THEN
    RAISE EXCEPTION 'invalid_investment_import_payload' USING ERRCODE = '22023';
  END IF;

  -- Serialize imports per owner, then refuse a non-empty portfolio.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('fintrack_investment_import:' || v_uid::TEXT, 0)
  );

  IF EXISTS (SELECT 1 FROM public.investment_accounts WHERE user_id = v_uid)
     OR EXISTS (SELECT 1 FROM public.portfolio_snapshots WHERE user_id = v_uid) THEN
    RAISE EXCEPTION 'investment_portfolio_not_empty' USING ERRCODE = 'P0001';
  END IF;

  -- Accounts: old export id -> fresh id for this owner.
  FOR r IN
    SELECT *
    FROM jsonb_to_recordset(p_payload -> 'accounts') AS x(
      id UUID,
      name TEXT,
      type TEXT,
      broker TEXT,
      currency TEXT,
      created_at TIMESTAMPTZ,
      updated_at TIMESTAMPTZ
    )
  LOOP
    IF r.id IS NULL OR r.name IS NULL OR r.type IS NULL THEN
      RAISE EXCEPTION 'invalid_investment_import_payload' USING ERRCODE = '22023';
    END IF;
    v_new_id := gen_random_uuid();
    INSERT INTO public.investment_accounts (
      id, user_id, name, type, broker, currency, created_at, updated_at
    ) VALUES (
      v_new_id, v_uid, r.name, r.type, r.broker, COALESCE(r.currency, 'IDR'),
      COALESCE(r.created_at, now()), COALESCE(r.updated_at, now())
    );
    v_accounts := v_accounts || jsonb_build_object(r.id::TEXT, v_new_id::TEXT);
    v_accounts_count := v_accounts_count + 1;
  END LOOP;

  -- Holdings: remap account_id to the new account id.
  FOR r IN
    SELECT *
    FROM jsonb_to_recordset(p_payload -> 'holdings') AS x(
      id UUID,
      account_id UUID,
      symbol TEXT,
      name TEXT,
      asset_class TEXT,
      quantity NUMERIC(24, 8),
      avg_buy_price NUMERIC(24, 8),
      currency TEXT,
      metadata JSONB,
      created_at TIMESTAMPTZ,
      updated_at TIMESTAMPTZ
    )
  LOOP
    IF r.id IS NULL OR r.account_id IS NULL OR r.symbol IS NULL
       OR r.name IS NULL OR r.asset_class IS NULL OR r.quantity IS NULL THEN
      RAISE EXCEPTION 'invalid_investment_import_payload' USING ERRCODE = '22023';
    END IF;
    IF NOT (v_accounts ? r.account_id::TEXT) THEN
      RAISE EXCEPTION 'invalid_investment_import_payload' USING ERRCODE = '22023';
    END IF;
    v_parent_id := (v_accounts ->> r.account_id::TEXT)::UUID;
    v_new_id := gen_random_uuid();
    INSERT INTO public.investment_holdings (
      id, account_id, user_id, symbol, name, asset_class, quantity,
      avg_buy_price, currency, metadata, created_at, updated_at
    ) VALUES (
      v_new_id, v_parent_id, v_uid, r.symbol, r.name, r.asset_class, r.quantity,
      r.avg_buy_price, COALESCE(r.currency, 'IDR'), COALESCE(r.metadata, '{}'::JSONB),
      COALESCE(r.created_at, now()), COALESCE(r.updated_at, now())
    );
    v_holdings := v_holdings || jsonb_build_object(r.id::TEXT, v_new_id::TEXT);
    v_holdings_count := v_holdings_count + 1;
  END LOOP;

  -- Transactions: remap holding_id; total_amount is generated by the table.
  FOR r IN
    SELECT *
    FROM jsonb_to_recordset(p_payload -> 'transactions') AS x(
      id UUID,
      holding_id UUID,
      type TEXT,
      quantity NUMERIC(24, 8),
      price NUMERIC(24, 8),
      fees NUMERIC(24, 8),
      taxes NUMERIC(24, 8),
      transaction_date TIMESTAMPTZ,
      settlement_date TIMESTAMPTZ,
      notes TEXT,
      external_id TEXT,
      created_at TIMESTAMPTZ,
      updated_at TIMESTAMPTZ
    )
  LOOP
    IF r.id IS NULL OR r.holding_id IS NULL OR r.type IS NULL
       OR r.quantity IS NULL OR r.price IS NULL OR r.transaction_date IS NULL THEN
      RAISE EXCEPTION 'invalid_investment_import_payload' USING ERRCODE = '22023';
    END IF;
    IF NOT (v_holdings ? r.holding_id::TEXT) THEN
      RAISE EXCEPTION 'invalid_investment_import_payload' USING ERRCODE = '22023';
    END IF;
    v_parent_id := (v_holdings ->> r.holding_id::TEXT)::UUID;
    INSERT INTO public.investment_transactions (
      id, holding_id, user_id, type, quantity, price, fees, taxes,
      transaction_date, settlement_date, notes, external_id, created_at, updated_at
    ) VALUES (
      gen_random_uuid(), v_parent_id, v_uid, r.type, r.quantity, r.price,
      COALESCE(r.fees, 0), COALESCE(r.taxes, 0), r.transaction_date,
      r.settlement_date, r.notes, r.external_id,
      COALESCE(r.created_at, now()), COALESCE(r.updated_at, now())
    );
    v_transactions_count := v_transactions_count + 1;
  END LOOP;

  -- Portfolio snapshots: owner-scoped history only.
  FOR r IN
    SELECT *
    FROM jsonb_to_recordset(p_payload -> 'portfolioSnapshots') AS x(
      snapshot_date DATE,
      total_value NUMERIC(24, 2),
      total_cost NUMERIC(24, 2),
      day_change NUMERIC(24, 2),
      day_change_pct NUMERIC(10, 4),
      created_at TIMESTAMPTZ
    )
  LOOP
    IF r.snapshot_date IS NULL OR r.total_value IS NULL OR r.total_cost IS NULL THEN
      RAISE EXCEPTION 'invalid_investment_import_payload' USING ERRCODE = '22023';
    END IF;
    INSERT INTO public.portfolio_snapshots (
      id, user_id, snapshot_date, total_value, total_cost,
      day_change, day_change_pct, created_at
    ) VALUES (
      gen_random_uuid(), v_uid, r.snapshot_date, r.total_value, r.total_cost,
      r.day_change, r.day_change_pct, COALESCE(r.created_at, now())
    );
    v_snapshots_count := v_snapshots_count + 1;
  END LOOP;

  RETURN jsonb_build_object(
    'accounts', v_accounts_count,
    'holdings', v_holdings_count,
    'transactions', v_transactions_count,
    'portfolioSnapshots', v_snapshots_count
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.import_investment_data(JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.import_investment_data(JSONB) TO authenticated;

-- ------------------------------------------------------------------------------
-- 2. Delete all owner investment data (accounts cascade holdings/transactions)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.delete_investment_data()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID;
  v_accounts INTEGER := 0;
  v_snapshots INTEGER := 0;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
  END IF;
  IF NOT private.is_vault_member() THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('fintrack_investment_delete:' || v_uid::TEXT, 0)
  );

  DELETE FROM public.portfolio_snapshots WHERE user_id = v_uid;
  GET DIAGNOSTICS v_snapshots = ROW_COUNT;

  DELETE FROM public.investment_accounts WHERE user_id = v_uid;
  GET DIAGNOSTICS v_accounts = ROW_COUNT;

  RETURN jsonb_build_object(
    'accounts', v_accounts,
    'portfolioSnapshots', v_snapshots
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.delete_investment_data() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.delete_investment_data() TO authenticated;

-- ------------------------------------------------------------------------------
-- 3. Durable price-refresh job rate limit (one run per 5 minute window)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS private.price_refresh_buckets (
  scope TEXT NOT NULL,
  window_start TIMESTAMPTZ NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (scope, window_start)
);

ALTER TABLE private.price_refresh_buckets ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.price_refresh_buckets FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.consume_price_refresh_attempt(p_scope TEXT)
RETURNS TABLE (allowed BOOLEAN, retry_after_seconds INTEGER)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_window TIMESTAMPTZ := to_timestamp((floor(extract(epoch FROM now()) / 300) * 300)::DOUBLE PRECISION);
  v_attempts INTEGER;
BEGIN
  IF p_scope IS NULL OR length(btrim(p_scope)) = 0 OR length(p_scope) > 128 THEN
    RETURN QUERY SELECT false, 300;
    RETURN;
  END IF;

  INSERT INTO private.price_refresh_buckets AS b (scope, window_start, attempts, updated_at)
  VALUES (p_scope, v_window, 1, now())
  ON CONFLICT (scope, window_start) DO UPDATE
    SET attempts = b.attempts + 1,
        updated_at = now()
  RETURNING b.attempts INTO v_attempts;

  IF v_attempts > 1 THEN
    RETURN QUERY SELECT false,
      GREATEST(1, CEIL(EXTRACT(EPOCH FROM (v_window + INTERVAL '5 minutes' - now())))::INTEGER);
    RETURN;
  END IF;

  DELETE FROM private.price_refresh_buckets b
  WHERE b.window_start < now() - INTERVAL '1 day';

  RETURN QUERY SELECT true, 0;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.consume_price_refresh_attempt(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_price_refresh_attempt(TEXT) TO service_role;
