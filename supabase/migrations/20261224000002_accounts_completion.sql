-- ==============================================================================
-- Migration: Accounts completion (ADR-096)
-- Description:
--   Completes the unified accounts design: running balances per account,
--   atomic inter-account transfers, statement account tightening (new
--   statements must reference an account and may not overlap a period for the
--   same account), analytics exclusion of internal transfers, and replacement
--   of the legacy cash_wallets table with a compatibility view over accounts.
--   Ambiguous legacy cash_flow rows keep account_id NULL by design; they are
--   excluded from account balances and never guessed into an account.
--   Full account numbers are never stored: account_last4 only.
-- ==============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";
CREATE SCHEMA IF NOT EXISTS private;

-- ------------------------------------------------------------------------------
-- 1. Running balance per account
--
-- Bank: closing_balance of the latest statement plus manual (non-statement)
-- cash flow after that statement month. Statement-derived rows
-- (source_item_id NOT NULL) are never added on top of a closing balance, so
-- statement money cannot be counted twice. Without any statement, and for
-- cash/ewallet: opening_balance plus ledger rows at/after opening_balance_at.
-- Legacy rows with account_id NULL belong to no account and are excluded.
-- ------------------------------------------------------------------------------
CREATE OR REPLACE VIEW public.account_balances
WITH (security_invoker = true) AS
SELECT
  a.id AS account_id,
  a.user_id,
  CASE
    WHEN a.type = 'bank' AND latest.id IS NOT NULL THEN
      COALESCE(latest.closing_balance, 0) + COALESCE(manual.net, 0)
    ELSE
      a.opening_balance + COALESCE(ledger.net, 0)
  END AS current_balance,
  CASE
    WHEN a.type = 'bank' AND latest.id IS NOT NULL THEN 'latest_statement'
    ELSE 'opening_plus_ledger'
  END AS balance_source,
  CASE
    WHEN a.type = 'bank' AND latest.id IS NOT NULL THEN
      (latest.statement_period + INTERVAL '1 month')::TIMESTAMPTZ
    ELSE a.opening_balance_at
  END AS balance_as_of
FROM public.accounts a
LEFT JOIN LATERAL (
  SELECT bs.id, bs.closing_balance, bs.statement_period
  FROM public.bank_statements bs
  WHERE bs.account_id = a.id
    AND bs.user_id = a.user_id
  ORDER BY bs.statement_period DESC, bs.created_at DESC NULLS LAST, bs.id DESC
  LIMIT 1
) latest ON a.type = 'bank'
LEFT JOIN LATERAL (
  SELECT COALESCE(SUM(cf.income - cf.expense), 0) AS net
  FROM public.cash_flow cf
  WHERE cf.account_id = a.id
    AND cf.user_id = a.user_id
    AND cf.source_item_id IS NULL
    AND cf.date >= (latest.statement_period + INTERVAL '1 month')::TIMESTAMPTZ
) manual ON latest.id IS NOT NULL
LEFT JOIN LATERAL (
  SELECT COALESCE(SUM(cf.income - cf.expense), 0) AS net
  FROM public.cash_flow cf
  WHERE cf.account_id = a.id
    AND cf.user_id = a.user_id
    AND cf.date >= a.opening_balance_at
) ledger ON true;

REVOKE ALL ON public.account_balances FROM PUBLIC, anon;
GRANT SELECT ON public.account_balances TO authenticated, service_role;

COMMENT ON VIEW public.account_balances IS
  'Running balance per account. Bank accounts use the latest statement closing balance plus manual cash flow after that statement month; cash/ewallet use opening balance plus ledger. Rows with account_id NULL are excluded, never guessed.';

-- ------------------------------------------------------------------------------
-- 2. Atomic inter-account transfers
--
-- One transfer = two cash_flow legs sharing transfer_group_id, plus an
-- optional separate fee expense on the source account (same group, so edit
-- and delete stay atomic). Analytics exclude every row in a transfer group
-- except the fee leg, which is identified by sub_category = 'Biaya Transfer'
-- and main_category <> 'Transfer Antar Akun'.
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.assert_transfer_accounts(
  p_user_id UUID,
  p_from_account_id UUID,
  p_to_account_id UUID
)
RETURNS TABLE (from_name TEXT, to_name TEXT)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_from RECORD;
  v_to RECORD;
BEGIN
  IF p_from_account_id IS NULL OR p_to_account_id IS NULL THEN
    RAISE EXCEPTION 'transfer requires from_account_id and to_account_id'
      USING ERRCODE = '23502';
  END IF;
  IF p_from_account_id = p_to_account_id THEN
    RAISE EXCEPTION 'transfer source and destination accounts must differ'
      USING ERRCODE = '23514';
  END IF;

  SELECT a.display_name, a.currency, a.status INTO v_from
  FROM public.accounts a
  WHERE a.id = p_from_account_id AND a.user_id = p_user_id;
  SELECT a.display_name, a.currency, a.status INTO v_to
  FROM public.accounts a
  WHERE a.id = p_to_account_id AND a.user_id = p_user_id;

  IF v_from IS NULL OR v_to IS NULL THEN
    RAISE EXCEPTION 'transfer accounts must be owned by the transfer user'
      USING ERRCODE = '42501';
  END IF;
  IF v_from.status <> 'active' OR v_to.status <> 'active' THEN
    RAISE EXCEPTION 'transfer accounts must be active'
      USING ERRCODE = '23514';
  END IF;
  IF v_from.currency <> v_to.currency THEN
    RAISE EXCEPTION 'transfer accounts must share a currency; record cross-currency moves as separate entries with the applied rate'
      USING ERRCODE = '23514';
  END IF;

  RETURN QUERY SELECT v_from.display_name, v_to.display_name;
END;
$$;

REVOKE EXECUTE ON FUNCTION private.assert_transfer_accounts(UUID, UUID, UUID)
  FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION private.assert_transfer_caller(p_user_id UUID)
RETURNS VOID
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
      RAISE EXCEPTION 'Access denied: cannot manage transfers for another user'
        USING ERRCODE = '42501';
    END IF;
    IF NOT private.is_vault_member() THEN
      RAISE EXCEPTION 'Access denied: not a FinTrack vault member'
        USING ERRCODE = '42501';
    END IF;
  END IF;
END;
$$;

REVOKE EXECUTE ON FUNCTION private.assert_transfer_caller(UUID)
  FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.create_account_transfer(
  p_user_id UUID,
  p_from_account_id UUID,
  p_to_account_id UUID,
  p_amount NUMERIC,
  p_date TIMESTAMPTZ DEFAULT now(),
  p_description TEXT DEFAULT NULL,
  p_fee NUMERIC DEFAULT 0
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_group_id UUID := gen_random_uuid();
  v_from_name TEXT;
  v_to_name TEXT;
  v_out_id UUID;
  v_in_id UUID;
  v_fee_id UUID;
  v_description TEXT;
BEGIN
  PERFORM private.assert_transfer_caller(p_user_id);
  SELECT from_name, to_name INTO v_from_name, v_to_name
  FROM private.assert_transfer_accounts(p_user_id, p_from_account_id, p_to_account_id);

  IF p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION 'transfer amount must be greater than zero' USING ERRCODE = '23514';
  END IF;
  IF COALESCE(p_fee, 0) < 0 THEN
    RAISE EXCEPTION 'transfer fee cannot be negative' USING ERRCODE = '23514';
  END IF;

  v_description := COALESCE(NULLIF(btrim(p_description), ''),
    'Transfer ' || v_from_name || ' → ' || v_to_name);

  INSERT INTO public.cash_flow (
    user_id, account_id, counterpart_account_id, transfer_group_id,
    date, transaction_time, income, expense,
    main_category, sub_category, description, payment_method
  ) VALUES (
    p_user_id, p_from_account_id, p_to_account_id, v_group_id,
    COALESCE(p_date, now()), COALESCE(p_date, now()), 0, p_amount,
    'Transfer Antar Akun', 'Transfer Keluar', v_description, v_from_name
  ) RETURNING id INTO v_out_id;

  INSERT INTO public.cash_flow (
    user_id, account_id, counterpart_account_id, transfer_group_id,
    date, transaction_time, income, expense,
    main_category, sub_category, description, payment_method
  ) VALUES (
    p_user_id, p_to_account_id, p_from_account_id, v_group_id,
    COALESCE(p_date, now()), COALESCE(p_date, now()), p_amount, 0,
    'Transfer Antar Akun', 'Transfer Masuk', v_description, v_to_name
  ) RETURNING id INTO v_in_id;

  IF COALESCE(p_fee, 0) > 0 THEN
    INSERT INTO public.cash_flow (
      user_id, account_id, counterpart_account_id, transfer_group_id,
      date, transaction_time, income, expense,
      main_category, sub_category, description, payment_method
    ) VALUES (
      p_user_id, p_from_account_id, p_to_account_id, v_group_id,
      COALESCE(p_date, now()), COALESCE(p_date, now()), 0, p_fee,
      'Kebutuhan (Needs)', 'Biaya Transfer',
      'Biaya transfer ' || v_from_name || ' → ' || v_to_name, v_from_name
    ) RETURNING id INTO v_fee_id;
  END IF;

  RETURN jsonb_build_object(
    'transfer_group_id', v_group_id,
    'outgoing_id', v_out_id,
    'incoming_id', v_in_id,
    'fee_id', v_fee_id,
    'from_account_id', p_from_account_id,
    'to_account_id', p_to_account_id,
    'amount', p_amount,
    'fee', COALESCE(p_fee, 0)
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.create_account_transfer(UUID, UUID, UUID, NUMERIC, TIMESTAMPTZ, TEXT, NUMERIC)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_account_transfer(UUID, UUID, UUID, NUMERIC, TIMESTAMPTZ, TEXT, NUMERIC)
  TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.update_account_transfer(
  p_user_id UUID,
  p_transfer_group_id UUID,
  p_from_account_id UUID,
  p_to_account_id UUID,
  p_amount NUMERIC,
  p_date TIMESTAMPTZ DEFAULT now(),
  p_description TEXT DEFAULT NULL,
  p_fee NUMERIC DEFAULT 0
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_from_name TEXT;
  v_to_name TEXT;
  v_description TEXT;
  v_deleted INT;
BEGIN
  PERFORM private.assert_transfer_caller(p_user_id);
  SELECT from_name, to_name INTO v_from_name, v_to_name
  FROM private.assert_transfer_accounts(p_user_id, p_from_account_id, p_to_account_id);

  IF p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION 'transfer amount must be greater than zero' USING ERRCODE = '23514';
  END IF;
  IF COALESCE(p_fee, 0) < 0 THEN
    RAISE EXCEPTION 'transfer fee cannot be negative' USING ERRCODE = '23514';
  END IF;

  DELETE FROM public.cash_flow
  WHERE transfer_group_id = p_transfer_group_id
    AND user_id = p_user_id
    AND source_item_id IS NULL;
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  IF v_deleted = 0 THEN
    RAISE EXCEPTION 'transfer group not found for this user' USING ERRCODE = 'P0002';
  END IF;

  v_description := COALESCE(NULLIF(btrim(p_description), ''),
    'Transfer ' || v_from_name || ' → ' || v_to_name);

  INSERT INTO public.cash_flow (
    user_id, account_id, counterpart_account_id, transfer_group_id,
    date, transaction_time, income, expense,
    main_category, sub_category, description, payment_method
  ) VALUES
  (
    p_user_id, p_from_account_id, p_to_account_id, p_transfer_group_id,
    COALESCE(p_date, now()), COALESCE(p_date, now()), 0, p_amount,
    'Transfer Antar Akun', 'Transfer Keluar', v_description, v_from_name
  ),
  (
    p_user_id, p_to_account_id, p_from_account_id, p_transfer_group_id,
    COALESCE(p_date, now()), COALESCE(p_date, now()), p_amount, 0,
    'Transfer Antar Akun', 'Transfer Masuk', v_description, v_to_name
  );

  IF COALESCE(p_fee, 0) > 0 THEN
    INSERT INTO public.cash_flow (
      user_id, account_id, counterpart_account_id, transfer_group_id,
      date, transaction_time, income, expense,
      main_category, sub_category, description, payment_method
    ) VALUES (
      p_user_id, p_from_account_id, p_to_account_id, p_transfer_group_id,
      COALESCE(p_date, now()), COALESCE(p_date, now()), 0, p_fee,
      'Kebutuhan (Needs)', 'Biaya Transfer',
      'Biaya transfer ' || v_from_name || ' → ' || v_to_name, v_from_name
    );
  END IF;

  RETURN jsonb_build_object(
    'transfer_group_id', p_transfer_group_id,
    'from_account_id', p_from_account_id,
    'to_account_id', p_to_account_id,
    'amount', p_amount,
    'fee', COALESCE(p_fee, 0)
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.update_account_transfer(UUID, UUID, UUID, UUID, NUMERIC, TIMESTAMPTZ, TEXT, NUMERIC)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_account_transfer(UUID, UUID, UUID, UUID, NUMERIC, TIMESTAMPTZ, TEXT, NUMERIC)
  TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.delete_account_transfer(
  p_user_id UUID,
  p_transfer_group_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_deleted INT;
BEGIN
  PERFORM private.assert_transfer_caller(p_user_id);

  DELETE FROM public.cash_flow
  WHERE transfer_group_id = p_transfer_group_id
    AND user_id = p_user_id
    AND source_item_id IS NULL;
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  IF v_deleted = 0 THEN
    RAISE EXCEPTION 'transfer group not found for this user' USING ERRCODE = 'P0002';
  END IF;

  RETURN jsonb_build_object(
    'transfer_group_id', p_transfer_group_id,
    'deleted_rows', v_deleted
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.delete_account_transfer(UUID, UUID)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.delete_account_transfer(UUID, UUID)
  TO authenticated, service_role;

-- ------------------------------------------------------------------------------
-- 3. Analytics exclude internal transfer legs (fee leg stays a real expense)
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
      cf.transfer_group_id IS NULL
      OR cf.main_category IS DISTINCT FROM 'Transfer Antar Akun'
    )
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
        cf.transfer_group_id IS NULL
        OR cf.main_category IS DISTINCT FROM 'Transfer Antar Akun'
      )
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
    SELECT category, SUM(income)::NUMERIC AS inc, SUM(expense)::NUMERIC AS exp
    FROM filtered GROUP BY category
  ),
  pm_agg AS (
    SELECT payment_method, SUM(income + expense)::NUMERIC AS total_vol
    FROM filtered GROUP BY payment_method
  )
  SELECT jsonb_build_object(
    'total_income', (SELECT total_income FROM totals),
    'total_expense', (SELECT total_expense FROM totals),
    'net_savings', (SELECT total_income - total_expense FROM totals),
    'transaction_count', (SELECT transaction_count FROM totals),
    'category_breakdown', COALESCE((
      SELECT jsonb_object_agg(category, jsonb_build_object('income', inc, 'expense', exp)) FROM cat_agg
    ), '{}'::JSONB),
    'payment_method_breakdown', COALESCE((
      SELECT jsonb_object_agg(payment_method, total_vol) FROM pm_agg
    ), '{}'::JSONB)
  ) INTO v_result;

  RETURN v_result;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.get_financial_analytics(UUID, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_financial_analytics(UUID, TEXT, TEXT) TO authenticated, service_role;


-- Dashboard entries expose transfer_group_id so income/expense analytics can
-- exclude internal transfer legs by identity, not by category heuristics.
CREATE OR REPLACE VIEW public.dashboard_cash_flow_entries
WITH (security_invoker = true) AS
SELECT
  cf.id,
  cf.date,
  cf.main_category,
  cf.description,
  cf.income,
  cf.expense,
  cf.payment_method,
  cf.sub_category,
  cf.account_id,
  cf.transfer_group_id
FROM public.cash_flow cf;

REVOKE ALL ON public.dashboard_cash_flow_entries FROM PUBLIC, anon;
GRANT SELECT ON public.dashboard_cash_flow_entries TO authenticated, service_role;

-- ------------------------------------------------------------------------------
-- 4. Statement tightening
--
-- Existing statements all reference an account (verified in production
-- backfill), so account_id becomes NOT NULL. statement_period is the first
-- day of the statement month, therefore one statement per account per month
-- is exactly the no-overlap rule. The RPC keeps its signature but now
-- requires p_account_id.
-- ------------------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.bank_statements WHERE account_id IS NULL) THEN
    RAISE EXCEPTION 'bank_statements still has rows without account_id; map them explicitly before tightening';
  END IF;
END;
$$;

ALTER TABLE public.bank_statements
  ALTER COLUMN account_id SET NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS bank_statements_account_period_unique
  ON public.bank_statements(account_id, statement_period);

CREATE OR REPLACE FUNCTION public.create_bank_statement_with_items(
  p_user_id uuid,
  p_bank_name text,
  p_statement_period date,
  p_opening_balance numeric DEFAULT 0,
  p_closing_balance numeric DEFAULT 0,
  p_total_items int DEFAULT NULL,
  p_file_path text DEFAULT NULL,
  p_items jsonb DEFAULT '[]'::jsonb,
  p_account_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_caller_role text;
  v_caller_uid uuid;
  v_stmt_id uuid;
  v_item jsonb;
  v_item_id uuid;
  v_cash_flow_id uuid;
  v_items_array jsonb := '[]'::jsonb;
  v_total int;
  v_file_path text;
  v_bank_name text;
  v_account_display_name text;
BEGIN
  SELECT auth.role(), auth.uid() INTO v_caller_role, v_caller_uid;
  IF v_caller_role IS DISTINCT FROM 'service_role'
     AND (v_caller_uid IS NULL OR v_caller_uid <> p_user_id) THEN
    RAISE EXCEPTION 'Access denied: cannot create bank statement for another user';
  END IF;

  IF v_caller_role IS DISTINCT FROM 'service_role'
     AND NOT private.is_vault_member() THEN
    RAISE EXCEPTION 'Access denied: not a FinTrack vault member'
      USING ERRCODE = '42501';
  END IF;

  IF p_account_id IS NULL THEN
    RAISE EXCEPTION 'account_id is required for new bank statements; select or create the bank account during review'
      USING ERRCODE = '23502';
  END IF;

  SELECT a.display_name
    INTO v_account_display_name
  FROM public.accounts a
  WHERE a.id = p_account_id
    AND a.user_id = p_user_id
    AND a.type = 'bank'
    AND a.status = 'active';

  IF v_account_display_name IS NULL THEN
    RAISE EXCEPTION 'account_id must reference an active bank account owned by the statement user'
      USING ERRCODE = '42501';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.bank_statements bs
    WHERE bs.account_id = p_account_id
      AND bs.statement_period = p_statement_period
  ) THEN
    RAISE EXCEPTION 'a statement already exists for this account and period'
      USING ERRCODE = '23505';
  END IF;

  v_bank_name := COALESCE(NULLIF(btrim(p_bank_name), ''), v_account_display_name);
  v_total := COALESCE(p_total_items, jsonb_array_length(COALESCE(p_items, '[]'::jsonb)));

  IF p_file_path IS NULL OR length(p_file_path) = 0 THEN
    v_file_path := p_user_id::text || '/'
      || lower(regexp_replace(v_bank_name, '[^a-zA-Z0-9]+', '-', 'g'))
      || '_' || p_statement_period::text || '.pdf';
  ELSE
    v_file_path := p_file_path;
  END IF;

  IF NOT private.is_owned_statement_object_key(v_file_path, p_user_id) THEN
    RAISE EXCEPTION 'file_path must be a canonical storage object key under the owner folder'
      USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.bank_statements (
    user_id,
    account_id,
    bank_name,
    statement_period,
    opening_balance,
    closing_balance,
    file_path,
    total_items
  ) VALUES (
    p_user_id,
    p_account_id,
    v_bank_name,
    p_statement_period,
    COALESCE(p_opening_balance, 0),
    COALESCE(p_closing_balance, 0),
    v_file_path,
    v_total
  ) RETURNING id INTO v_stmt_id;

  IF p_items IS NOT NULL AND jsonb_array_length(p_items) > 0 THEN
    FOR v_item IN SELECT * FROM jsonb_array_elements(p_items)
    LOOP
      INSERT INTO public.bank_statement_items (
        statement_id,
        date,
        description,
        amount,
        type,
        category,
        metadata,
        balance
      ) VALUES (
        v_stmt_id,
        COALESCE((v_item->>'date')::timestamptz, now()),
        COALESCE(v_item->>'description', 'Transaksi'),
        COALESCE((v_item->>'amount')::numeric, 0),
        CASE
          WHEN (v_item->>'type') IN ('income', 'CR') THEN 'income'
          ELSE 'expense'
        END,
        COALESCE(
          v_item->>'category',
          CASE WHEN (v_item->>'type') IN ('income', 'CR')
            THEN 'Pendapatan (Income)' ELSE 'Kebutuhan (Needs)' END
        ),
        CASE
          WHEN v_item ? 'metadata' AND jsonb_typeof(v_item->'metadata') = 'object'
            THEN v_item->'metadata'
          ELSE NULL
        END,
        CASE
          WHEN v_item ? 'balance' AND (v_item->>'balance') IS NOT NULL
            THEN (v_item->>'balance')::numeric
          ELSE NULL
        END
      ) RETURNING id, cash_flow_id INTO v_item_id, v_cash_flow_id;

      v_items_array := v_items_array || jsonb_build_object(
        'id', v_item_id,
        'statement_id', v_stmt_id,
        'account_id', p_account_id,
        'date', (v_item->>'date'),
        'description', (v_item->>'description'),
        'amount', COALESCE((v_item->>'amount')::numeric, 0),
        'type', CASE WHEN (v_item->>'type') IN ('income', 'CR') THEN 'income' ELSE 'expense' END,
        'category', (v_item->>'category'),
        'balance', CASE
          WHEN v_item ? 'balance' AND (v_item->>'balance') IS NOT NULL
            THEN (v_item->>'balance')::numeric
          ELSE NULL
        END,
        'cash_flow_id', v_cash_flow_id
      );
    END LOOP;
  END IF;

  RETURN jsonb_build_object(
    'statement_id', v_stmt_id,
    'account_id', p_account_id,
    'total_items', jsonb_array_length(v_items_array),
    'items', v_items_array
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.create_bank_statement_with_items(
  uuid, text, date, numeric, numeric, int, text, jsonb, uuid
) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_bank_statement_with_items(
  uuid, text, date, numeric, numeric, int, text, jsonb, uuid
) TO authenticated, service_role;

-- ------------------------------------------------------------------------------
-- 5. cash_wallets becomes a compatibility view over accounts
--
-- Every legacy wallet was seeded into accounts in phase 1 with
-- metadata.legacy_cash_wallet_id preserved. The view exposes cash accounts
-- plus migrated legacy positions under their legacy id where known. Writes
-- through the view map to accounts; delete archives instead of hard-deleting
-- so history is never destroyed by a legacy caller. bank_name/payment_method
-- text columns stay as historical snapshots (see ADR-096).
-- ------------------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM public.cash_wallets w
    WHERE NOT EXISTS (
      SELECT 1 FROM public.accounts a
      WHERE a.user_id = w.user_id
        AND a.metadata->>'legacy_cash_wallet_id' = w.id::TEXT
    )
  ) THEN
    RAISE EXCEPTION 'cash_wallets has rows not seeded into accounts; seed them before replacing the table with a view';
  END IF;
END;
$$;

DROP TABLE public.cash_wallets;

CREATE VIEW public.cash_wallets
WITH (security_invoker = true) AS
SELECT
  COALESCE((a.metadata->>'legacy_cash_wallet_id')::UUID, a.id) AS id,
  a.user_id,
  a.display_name AS name,
  a.currency,
  a.opening_balance,
  a.metadata,
  a.created_at,
  a.updated_at
FROM public.accounts a
WHERE a.status = 'active'
  AND (a.type = 'cash' OR a.metadata->>'migrated_from' = 'cash_wallets');

CREATE OR REPLACE FUNCTION private.cash_wallets_view_insert()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_account_id UUID;
BEGIN
  INSERT INTO public.accounts (
    user_id, type, display_name, currency, opening_balance, metadata
  ) VALUES (
    COALESCE(NEW.user_id, auth.uid()),
    'cash',
    NEW.name,
    COALESCE(NULLIF(upper(NEW.currency), ''), 'IDR'),
    COALESCE(NEW.opening_balance, 0),
    COALESCE(NEW.metadata, '{}'::jsonb)
  ) RETURNING id INTO v_account_id;

  NEW.id := v_account_id;
  NEW.user_id := COALESCE(NEW.user_id, auth.uid());
  NEW.created_at := COALESCE(NEW.created_at, now());
  NEW.updated_at := COALESCE(NEW.updated_at, now());
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION private.cash_wallets_view_update()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  UPDATE public.accounts a
  SET display_name = NEW.name,
      currency = COALESCE(NULLIF(upper(NEW.currency), ''), a.currency),
      opening_balance = COALESCE(NEW.opening_balance, a.opening_balance),
      metadata = COALESCE(NEW.metadata, a.metadata)
  WHERE a.user_id = OLD.user_id
    AND COALESCE((a.metadata->>'legacy_cash_wallet_id')::UUID, a.id) = OLD.id;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION private.cash_wallets_view_delete()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  UPDATE public.accounts a
  SET status = 'closed', is_default = false
  WHERE a.user_id = OLD.user_id
    AND COALESCE((a.metadata->>'legacy_cash_wallet_id')::UUID, a.id) = OLD.id;
  RETURN OLD;
END;
$$;

REVOKE EXECUTE ON FUNCTION private.cash_wallets_view_insert() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION private.cash_wallets_view_update() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION private.cash_wallets_view_delete() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER trg_cash_wallets_view_insert
  INSTEAD OF INSERT ON public.cash_wallets
  FOR EACH ROW EXECUTE FUNCTION private.cash_wallets_view_insert();

CREATE TRIGGER trg_cash_wallets_view_update
  INSTEAD OF UPDATE ON public.cash_wallets
  FOR EACH ROW EXECUTE FUNCTION private.cash_wallets_view_update();

CREATE TRIGGER trg_cash_wallets_view_delete
  INSTEAD OF DELETE ON public.cash_wallets
  FOR EACH ROW EXECUTE FUNCTION private.cash_wallets_view_delete();

REVOKE ALL ON public.cash_wallets FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.cash_wallets TO authenticated, service_role;

COMMENT ON VIEW public.cash_wallets IS
  'Deprecated compatibility view over public.accounts. Prefer accounts/account_balances. Delete through this view archives the account.';
