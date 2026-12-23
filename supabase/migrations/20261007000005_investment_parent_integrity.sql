-- ==============================================================================
-- Migration: 20261007000005_investment_parent_integrity.sql
-- Description (finding: investment-parent-integrity):
--   1. Aborts (with counts, no reassignment/deletion) if any holding's owner
--      differs from its account owner, or any transaction's owner differs from
--      its holding owner.
--   2. Adds UNIQUE (id, user_id) on investment_accounts and investment_holdings.
--   3. Replaces the ID-only FKs with composite (account_id, user_id) and
--      (holding_id, user_id) FKs, preserving ON DELETE CASCADE. A child row can
--      no longer reference another owner's parent.
--   4. Keeps existing owner RLS and adds the missing UPDATE WITH CHECK clauses.
-- ==============================================================================

DO $$
DECLARE
  v_bad_holdings BIGINT;
  v_bad_transactions BIGINT;
  r RECORD;
BEGIN
  SELECT count(*)
    INTO v_bad_holdings
  FROM public.investment_holdings h
  JOIN public.investment_accounts a ON a.id = h.account_id
  WHERE a.user_id IS DISTINCT FROM h.user_id;

  SELECT count(*)
    INTO v_bad_transactions
  FROM public.investment_transactions t
  JOIN public.investment_holdings h ON h.id = t.holding_id
  WHERE h.user_id IS DISTINCT FROM t.user_id;

  IF v_bad_holdings > 0 OR v_bad_transactions > 0 THEN
    RAISE EXCEPTION 'investment-parent-integrity aborted: % holdings and % transactions have an owner that differs from their parent owner. Reconcile ownership from a verified backup/export before retrying; nothing was deleted or reassigned.',
      v_bad_holdings, v_bad_transactions;
  END IF;

  -- Drop the ID-only foreign keys (any name) before adding composite keys.
  FOR r IN
    SELECT con.conname
    FROM pg_catalog.pg_constraint con
    WHERE con.contype = 'f'
      AND con.conrelid = 'public.investment_holdings'::regclass
      AND con.confrelid = 'public.investment_accounts'::regclass
  LOOP
    EXECUTE format('ALTER TABLE public.investment_holdings DROP CONSTRAINT %I', r.conname);
  END LOOP;

  FOR r IN
    SELECT con.conname
    FROM pg_catalog.pg_constraint con
    WHERE con.contype = 'f'
      AND con.conrelid = 'public.investment_transactions'::regclass
      AND con.confrelid = 'public.investment_holdings'::regclass
  LOOP
    EXECUTE format('ALTER TABLE public.investment_transactions DROP CONSTRAINT %I', r.conname);
  END LOOP;
END;
$$;

-- ------------------------------------------------------------------------------
-- Composite parent keys
-- ------------------------------------------------------------------------------
ALTER TABLE public.investment_accounts
  DROP CONSTRAINT IF EXISTS investment_accounts_id_user_id_key;
ALTER TABLE public.investment_accounts
  ADD CONSTRAINT investment_accounts_id_user_id_key UNIQUE (id, user_id);

ALTER TABLE public.investment_holdings
  DROP CONSTRAINT IF EXISTS investment_holdings_id_user_id_key;
ALTER TABLE public.investment_holdings
  ADD CONSTRAINT investment_holdings_id_user_id_key UNIQUE (id, user_id);

-- ------------------------------------------------------------------------------
-- Composite foreign keys (ON DELETE CASCADE preserved)
-- ------------------------------------------------------------------------------
ALTER TABLE public.investment_holdings
  DROP CONSTRAINT IF EXISTS investment_holdings_account_owner_fkey;
ALTER TABLE public.investment_holdings
  ADD CONSTRAINT investment_holdings_account_owner_fkey
  FOREIGN KEY (account_id, user_id)
  REFERENCES public.investment_accounts(id, user_id)
  ON DELETE CASCADE;

ALTER TABLE public.investment_transactions
  DROP CONSTRAINT IF EXISTS investment_transactions_holding_owner_fkey;
ALTER TABLE public.investment_transactions
  ADD CONSTRAINT investment_transactions_holding_owner_fkey
  FOREIGN KEY (holding_id, user_id)
  REFERENCES public.investment_holdings(id, user_id)
  ON DELETE CASCADE;

-- ------------------------------------------------------------------------------
-- Owner RLS: add UPDATE WITH CHECK so user_id cannot be re-parented
-- ------------------------------------------------------------------------------
ALTER POLICY "Users can update own investment accounts" ON public.investment_accounts
  WITH CHECK (user_id = (SELECT auth.uid()));
ALTER POLICY "Users can update own holdings" ON public.investment_holdings
  WITH CHECK (user_id = (SELECT auth.uid()));
ALTER POLICY "Users can update own transactions" ON public.investment_transactions
  WITH CHECK (user_id = (SELECT auth.uid()));
ALTER POLICY "Users can update own api keys" ON public.api_keys
  WITH CHECK (user_id = (SELECT auth.uid()));
