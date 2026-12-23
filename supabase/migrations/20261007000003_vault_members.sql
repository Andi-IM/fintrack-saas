-- ==============================================================================
-- Migration: 20261007000003_vault_members.sql
-- Description (finding: api-allowlist):
--   1. private.vault_members: administrator-controlled allowlist of Supabase
--      user UUIDs permitted to touch vault data. No automatic membership.
--   2. private.is_vault_member(): no-argument boolean helper for the caller.
--      public.is_fintrack_vault_member(): authenticated wrapper.
--      public.is_fintrack_vault_member_for_user(uuid): service_role wrapper.
--   3. Restrictive RLS policies on financial tables, item tables, api_keys and
--      the statements/receipts storage buckets require membership.
--   4. api_keys: only members may own keys; removing a member deactivates keys.
--      verify_and_use_api_key() additionally requires membership.
--   5. Authentication-granted SECURITY DEFINER RPCs that bypass RLS
--      (get_cash_flow_summary, get_financial_analytics) require membership.
-- ==============================================================================

CREATE SCHEMA IF NOT EXISTS private;

CREATE TABLE IF NOT EXISTS private.vault_members (
  user_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE private.vault_members ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.vault_members FROM PUBLIC, anon, authenticated;
GRANT SELECT ON private.vault_members TO service_role;

COMMENT ON TABLE private.vault_members IS
  'Operator-provisioned FinTrack vault members. Insert the single independently verified UUID matching AUTHORIZED_EMAIL before enabling the UI. Membership is never inferred from sign-up.';

-- ------------------------------------------------------------------------------
-- Membership helpers
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.is_vault_member()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM private.vault_members m WHERE m.user_id = auth.uid()
  );
$$;

REVOKE EXECUTE ON FUNCTION private.is_vault_member() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.is_fintrack_vault_member()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT private.is_vault_member();
$$;

REVOKE EXECUTE ON FUNCTION public.is_fintrack_vault_member() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_fintrack_vault_member() TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.is_fintrack_vault_member_for_user(p_user_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT p_user_id IS NOT NULL
     AND EXISTS (SELECT 1 FROM private.vault_members m WHERE m.user_id = p_user_id);
$$;

REVOKE EXECUTE ON FUNCTION public.is_fintrack_vault_member_for_user(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.is_fintrack_vault_member_for_user(UUID) TO service_role;

-- ------------------------------------------------------------------------------
-- Restrictive membership policies on financial tables
-- ------------------------------------------------------------------------------
DROP POLICY IF EXISTS "Vault members only" ON public.cash_flow;
CREATE POLICY "Vault members only" ON public.cash_flow
  AS RESTRICTIVE FOR ALL TO authenticated
  USING (public.is_fintrack_vault_member())
  WITH CHECK (public.is_fintrack_vault_member());

DROP POLICY IF EXISTS "Vault members only" ON public.bank_statements;
CREATE POLICY "Vault members only" ON public.bank_statements
  AS RESTRICTIVE FOR ALL TO authenticated
  USING (public.is_fintrack_vault_member())
  WITH CHECK (public.is_fintrack_vault_member());

DROP POLICY IF EXISTS "Vault members only" ON public.bank_statement_items;
CREATE POLICY "Vault members only" ON public.bank_statement_items
  AS RESTRICTIVE FOR ALL TO authenticated
  USING (public.is_fintrack_vault_member())
  WITH CHECK (public.is_fintrack_vault_member());

DROP POLICY IF EXISTS "Vault members only" ON public.receipts;
CREATE POLICY "Vault members only" ON public.receipts
  AS RESTRICTIVE FOR ALL TO authenticated
  USING (public.is_fintrack_vault_member())
  WITH CHECK (public.is_fintrack_vault_member());

DROP POLICY IF EXISTS "Vault members only" ON public.receipts_items;
CREATE POLICY "Vault members only" ON public.receipts_items
  AS RESTRICTIVE FOR ALL TO authenticated
  USING (public.is_fintrack_vault_member())
  WITH CHECK (public.is_fintrack_vault_member());

DROP POLICY IF EXISTS "Vault members only" ON public.cash_wallets;
CREATE POLICY "Vault members only" ON public.cash_wallets
  AS RESTRICTIVE FOR ALL TO authenticated
  USING (public.is_fintrack_vault_member())
  WITH CHECK (public.is_fintrack_vault_member());

DROP POLICY IF EXISTS "Vault members only" ON public.investment_accounts;
CREATE POLICY "Vault members only" ON public.investment_accounts
  AS RESTRICTIVE FOR ALL TO authenticated
  USING (public.is_fintrack_vault_member())
  WITH CHECK (public.is_fintrack_vault_member());

DROP POLICY IF EXISTS "Vault members only" ON public.investment_holdings;
CREATE POLICY "Vault members only" ON public.investment_holdings
  AS RESTRICTIVE FOR ALL TO authenticated
  USING (public.is_fintrack_vault_member())
  WITH CHECK (public.is_fintrack_vault_member());

DROP POLICY IF EXISTS "Vault members only" ON public.investment_transactions;
CREATE POLICY "Vault members only" ON public.investment_transactions
  AS RESTRICTIVE FOR ALL TO authenticated
  USING (public.is_fintrack_vault_member())
  WITH CHECK (public.is_fintrack_vault_member());

DROP POLICY IF EXISTS "Vault members only" ON public.portfolio_snapshots;
CREATE POLICY "Vault members only" ON public.portfolio_snapshots
  AS RESTRICTIVE FOR ALL TO authenticated
  USING (public.is_fintrack_vault_member())
  WITH CHECK (public.is_fintrack_vault_member());

DROP POLICY IF EXISTS "Vault members only" ON public.investment_price_snapshots;
CREATE POLICY "Vault members only" ON public.investment_price_snapshots
  AS RESTRICTIVE FOR ALL TO authenticated
  USING (public.is_fintrack_vault_member())
  WITH CHECK (public.is_fintrack_vault_member());

DROP POLICY IF EXISTS "Vault members only" ON public.api_keys;
CREATE POLICY "Vault members only" ON public.api_keys
  AS RESTRICTIVE FOR ALL TO authenticated
  USING (public.is_fintrack_vault_member())
  WITH CHECK (public.is_fintrack_vault_member());

-- ------------------------------------------------------------------------------
-- Financial storage buckets require membership
-- ------------------------------------------------------------------------------
DROP POLICY IF EXISTS "Vault members only for financial buckets" ON storage.objects;
CREATE POLICY "Vault members only for financial buckets" ON storage.objects
  AS RESTRICTIVE FOR ALL TO authenticated
  USING (bucket_id NOT IN ('statements', 'receipts') OR public.is_fintrack_vault_member())
  WITH CHECK (bucket_id NOT IN ('statements', 'receipts') OR public.is_fintrack_vault_member());

-- ------------------------------------------------------------------------------
-- api_keys: membership-bound ownership
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.enforce_api_key_vault_membership()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' OR NEW.user_id IS DISTINCT FROM OLD.user_id THEN
    IF NOT EXISTS (SELECT 1 FROM private.vault_members m WHERE m.user_id = NEW.user_id) THEN
      RAISE EXCEPTION 'Access denied: not a FinTrack vault member' USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_api_key_vault_membership ON public.api_keys;
CREATE TRIGGER trg_enforce_api_key_vault_membership
  BEFORE INSERT OR UPDATE OF user_id ON public.api_keys
  FOR EACH ROW EXECUTE FUNCTION private.enforce_api_key_vault_membership();

CREATE OR REPLACE FUNCTION private.deactivate_removed_member_api_keys()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  UPDATE public.api_keys
  SET is_active = false, updated_at = now()
  WHERE user_id = OLD.user_id
    AND is_active;
  RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS trg_deactivate_removed_member_api_keys ON private.vault_members;
CREATE TRIGGER trg_deactivate_removed_member_api_keys
  AFTER DELETE ON private.vault_members
  FOR EACH ROW EXECUTE FUNCTION private.deactivate_removed_member_api_keys();

-- ------------------------------------------------------------------------------
-- verify_and_use_api_key: membership is part of validity
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.verify_and_use_api_key(
    p_key_hash TEXT,
    p_required_scope TEXT
)
RETURNS TABLE (
    valid BOOLEAN,
    user_id UUID,
    key_id UUID,
    name VARCHAR(100)
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_record RECORD;
BEGIN
    SELECT k.id, k.user_id, k.name, k.scopes, k.is_active, k.expires_at
    INTO v_record
    FROM public.api_keys k
    JOIN private.vault_members m ON m.user_id = k.user_id
    WHERE k.key_hash = p_key_hash
      AND k.is_active = true
      AND (k.expires_at IS NULL OR k.expires_at > now())
    LIMIT 1;

    IF NOT FOUND THEN
        RETURN QUERY SELECT false, NULL::UUID, NULL::UUID, NULL::VARCHAR(100);
        RETURN;
    END IF;

    IF NOT (p_required_scope = ANY(v_record.scopes)) THEN
        RETURN QUERY SELECT false, NULL::UUID, NULL::UUID, NULL::VARCHAR(100);
        RETURN;
    END IF;

    UPDATE public.api_keys
    SET last_used_at = now(), updated_at = now()
    WHERE id = v_record.id;

    RETURN QUERY SELECT true, v_record.user_id, v_record.id, v_record.name;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.verify_and_use_api_key(TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_and_use_api_key(TEXT, TEXT) TO service_role;

-- ------------------------------------------------------------------------------
-- get_cash_flow_summary: membership guard for authenticated callers
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_cash_flow_summary(
  p_user_id UUID,
  p_date_from TEXT DEFAULT NULL,
  p_date_to TEXT DEFAULT NULL
)
RETURNS TABLE (
  total_income NUMERIC,
  total_expense NUMERIC,
  net_balance NUMERIC,
  transaction_count BIGINT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_caller_role TEXT;
  v_caller_uid UUID;
BEGIN
  SELECT auth.role(), auth.uid() INTO v_caller_role, v_caller_uid;

  IF v_caller_role IS DISTINCT FROM 'service_role' THEN
    IF v_caller_uid IS NULL OR v_caller_uid <> p_user_id THEN
      RAISE EXCEPTION 'Access denied: cannot access cash flow data for another user' USING ERRCODE = '42501';
    END IF;
    IF NOT private.is_vault_member() THEN
      RAISE EXCEPTION 'Access denied: not a FinTrack vault member' USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN QUERY
  SELECT
    COALESCE(SUM(cf.income), 0)::NUMERIC AS total_income,
    COALESCE(SUM(cf.expense), 0)::NUMERIC AS total_expense,
    (COALESCE(SUM(cf.income), 0) - COALESCE(SUM(cf.expense), 0))::NUMERIC AS net_balance,
    COUNT(*)::BIGINT AS transaction_count
  FROM public.cash_flow cf
  WHERE cf.user_id = p_user_id
    AND (
      p_date_from IS NULL
      OR (CASE WHEN p_date_from ~ 'T' THEN cf.date >= p_date_from::TIMESTAMPTZ ELSE cf.date >= p_date_from::DATE END)
    )
    AND (
      p_date_to IS NULL
      OR (CASE WHEN p_date_to ~ 'T' THEN cf.date <= p_date_to::TIMESTAMPTZ ELSE cf.date < (p_date_to::DATE + INTERVAL '1 day') END)
    );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.get_cash_flow_summary(UUID, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_cash_flow_summary(UUID, TEXT, TEXT) TO authenticated, service_role;

-- ------------------------------------------------------------------------------
-- get_financial_analytics: membership guard for authenticated callers
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_financial_analytics(
  p_user_id UUID,
  p_date_from TEXT DEFAULT NULL,
  p_date_to TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_caller_role TEXT;
  v_caller_uid UUID;
  v_result JSONB;
BEGIN
  SELECT auth.role(), auth.uid() INTO v_caller_role, v_caller_uid;

  IF v_caller_role IS DISTINCT FROM 'service_role' THEN
    IF v_caller_uid IS NULL OR v_caller_uid <> p_user_id THEN
      RAISE EXCEPTION 'Access denied: cannot access financial analytics for another user' USING ERRCODE = '42501';
    END IF;
    IF NOT private.is_vault_member() THEN
      RAISE EXCEPTION 'Access denied: not a FinTrack vault member' USING ERRCODE = '42501';
    END IF;
  END IF;

  WITH filtered AS (
    SELECT
      cf.income,
      cf.expense,
      COALESCE(NULLIF(cf.main_category, ''), 'Uncategorized') AS category,
      COALESCE(NULLIF(cf.payment_method, ''), 'Unknown') AS payment_method
    FROM public.cash_flow cf
    WHERE cf.user_id = p_user_id
      AND (
        p_date_from IS NULL
        OR (CASE WHEN p_date_from ~ 'T' THEN cf.date >= p_date_from::TIMESTAMPTZ ELSE cf.date >= p_date_from::DATE END)
      )
      AND (
        p_date_to IS NULL
        OR (CASE WHEN p_date_to ~ 'T' THEN cf.date <= p_date_to::TIMESTAMPTZ ELSE cf.date < (p_date_to::DATE + INTERVAL '1 day') END)
      )
  ),
  totals AS (
    SELECT
      COALESCE(SUM(income), 0)::NUMERIC AS total_income,
      COALESCE(SUM(expense), 0)::NUMERIC AS total_expense,
      COUNT(*)::BIGINT AS transaction_count
    FROM filtered
  ),
  cat_agg AS (
    SELECT
      category,
      SUM(income)::NUMERIC AS inc,
      SUM(expense)::NUMERIC AS exp
    FROM filtered
    GROUP BY category
  ),
  pm_agg AS (
    SELECT
      payment_method,
      SUM(income + expense)::NUMERIC AS total_vol
    FROM filtered
    GROUP BY payment_method
  )
  SELECT jsonb_build_object(
    'total_income', (SELECT total_income FROM totals),
    'total_expense', (SELECT total_expense FROM totals),
    'net_savings', (SELECT total_income - total_expense FROM totals),
    'transaction_count', (SELECT transaction_count FROM totals),
    'category_breakdown', COALESCE((
      SELECT jsonb_object_agg(category, jsonb_build_object('income', inc, 'expense', exp))
      FROM cat_agg
    ), '{}'::JSONB),
    'payment_method_breakdown', COALESCE((
      SELECT jsonb_object_agg(payment_method, total_vol)
      FROM pm_agg
    ), '{}'::JSONB)
  ) INTO v_result;

  RETURN v_result;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.get_financial_analytics(UUID, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_financial_analytics(UUID, TEXT, TEXT) TO authenticated, service_role;
