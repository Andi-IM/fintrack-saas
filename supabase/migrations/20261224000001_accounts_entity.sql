-- ==============================================================================
-- Migration: Unified accounts entity (ADR-095, phase 1)
-- Description:
--   Adds public.accounts for cash, bank, and e-wallet positions; nullable
--   account_id links from bank_statements, cash_flow, and receipts; transfer
--   support columns on cash_flow (feature deferred to a later phase); owner
--   and vault-member RLS; account ownership validation; statement sync that
--   copies account_id and the account display-name snapshot; a backward
--   compatible create_bank_statement_with_items RPC with optional p_account_id;
--   and an idempotent seed/backfill from cash_wallets plus explicitly known
--   statement names. Legacy bank_name/payment_method and cash_wallets remain.
--   Full account numbers are never stored: account_last4 only.
-- ==============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";
CREATE SCHEMA IF NOT EXISTS private;

-- ------------------------------------------------------------------------------
-- 1. accounts table
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('cash', 'bank', 'ewallet')),
  institution_name TEXT,
  display_name TEXT NOT NULL CHECK (length(btrim(display_name)) > 0),
  account_last4 TEXT,
  currency TEXT NOT NULL DEFAULT 'IDR' CHECK (currency ~ '^[A-Z]{3}$'),
  ownership TEXT NOT NULL DEFAULT 'own'
    CHECK (ownership IN ('own', 'custodial', 'shared')),
  owner_label TEXT,
  include_in_net_worth BOOLEAN NOT NULL DEFAULT true,
  opening_balance NUMERIC(20, 2) NOT NULL DEFAULT 0,
  opening_balance_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'closed')),
  is_default BOOLEAN NOT NULL DEFAULT false,
  sort_order INTEGER NOT NULL DEFAULT 0,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (type <> 'bank' OR institution_name IS NOT NULL),
  CHECK (account_last4 IS NULL OR account_last4 ~ '^[0-9A-Za-z]{4}$')
);

CREATE INDEX IF NOT EXISTS accounts_user_status_idx
  ON public.accounts(user_id, status, sort_order, display_name);

CREATE UNIQUE INDEX IF NOT EXISTS accounts_unique_bank_identity
  ON public.accounts(user_id, lower(institution_name), account_last4, currency)
  WHERE type = 'bank' AND account_last4 IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS accounts_one_default_per_user_currency
  ON public.accounts(user_id, currency)
  WHERE is_default;

ALTER TABLE public.accounts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view own accounts" ON public.accounts;
CREATE POLICY "Users can view own accounts" ON public.accounts
  FOR SELECT USING (user_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS "Users can insert own accounts" ON public.accounts;
CREATE POLICY "Users can insert own accounts" ON public.accounts
  FOR INSERT WITH CHECK (user_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS "Users can update own accounts" ON public.accounts;
CREATE POLICY "Users can update own accounts" ON public.accounts
  FOR UPDATE USING (user_id = (SELECT auth.uid()))
  WITH CHECK (user_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS "Users can delete own accounts" ON public.accounts;
CREATE POLICY "Users can delete own accounts" ON public.accounts
  FOR DELETE USING (user_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS "Vault members only" ON public.accounts;
CREATE POLICY "Vault members only" ON public.accounts
  AS RESTRICTIVE FOR ALL TO authenticated
  USING (public.is_fintrack_vault_member())
  WITH CHECK (public.is_fintrack_vault_member());

DROP TRIGGER IF EXISTS trg_set_user_id_accounts ON public.accounts;
CREATE TRIGGER trg_set_user_id_accounts
  BEFORE INSERT ON public.accounts
  FOR EACH ROW EXECUTE FUNCTION private.set_user_id();

DROP TRIGGER IF EXISTS update_accounts_updated_at ON public.accounts;
CREATE TRIGGER update_accounts_updated_at
  BEFORE UPDATE ON public.accounts
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- Keep at most one default account per user/currency without forcing callers
-- to clear the previous default in a separate, racy request.
CREATE OR REPLACE FUNCTION private.enforce_single_default_account()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NEW.is_default THEN
    UPDATE public.accounts
    SET is_default = false
    WHERE user_id = NEW.user_id
      AND currency = NEW.currency
      AND id <> NEW.id
      AND is_default;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION private.enforce_single_default_account()
  FROM PUBLIC, anon, authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.accounts TO authenticated;
GRANT ALL ON public.accounts TO service_role;

DROP TRIGGER IF EXISTS trg_single_default_account ON public.accounts;
CREATE TRIGGER trg_single_default_account
  BEFORE INSERT OR UPDATE OF is_default, user_id, currency ON public.accounts
  FOR EACH ROW EXECUTE FUNCTION private.enforce_single_default_account();

-- ------------------------------------------------------------------------------
-- 2. Nullable account links and deferred-transfer support columns
-- ------------------------------------------------------------------------------
ALTER TABLE public.bank_statements
  ADD COLUMN IF NOT EXISTS account_id UUID
    REFERENCES public.accounts(id) ON DELETE RESTRICT;

ALTER TABLE public.cash_flow
  ADD COLUMN IF NOT EXISTS account_id UUID
    REFERENCES public.accounts(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS transfer_group_id UUID,
  ADD COLUMN IF NOT EXISTS counterpart_account_id UUID
    REFERENCES public.accounts(id) ON DELETE SET NULL;

ALTER TABLE public.receipts
  ADD COLUMN IF NOT EXISTS account_id UUID
    REFERENCES public.accounts(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS bank_statements_account_period_idx
  ON public.bank_statements(account_id, statement_period DESC);

CREATE INDEX IF NOT EXISTS cash_flow_account_date_idx
  ON public.cash_flow(account_id, date DESC);

CREATE INDEX IF NOT EXISTS cash_flow_counterpart_account_idx
  ON public.cash_flow(counterpart_account_id)
  WHERE counterpart_account_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS cash_flow_transfer_group_idx
  ON public.cash_flow(transfer_group_id)
  WHERE transfer_group_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS receipts_account_date_idx
  ON public.receipts(account_id, date DESC);

-- ------------------------------------------------------------------------------
-- 3. Account ownership validation for every related row
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.validate_account_ownership()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_account_type TEXT;
BEGIN
  IF NEW.account_id IS NOT NULL THEN
    SELECT a.type
      INTO v_account_type
    FROM public.accounts a
    WHERE a.id = NEW.account_id
      AND a.user_id = NEW.user_id;

    IF v_account_type IS NULL THEN
      RAISE EXCEPTION 'account_id must reference an account owned by the row user'
        USING ERRCODE = '42501';
    END IF;

    IF TG_TABLE_NAME = 'bank_statements' AND v_account_type <> 'bank' THEN
      RAISE EXCEPTION 'bank statement account_id must reference a bank account'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  IF TG_TABLE_NAME = 'cash_flow' THEN
   IF NEW.counterpart_account_id IS NOT NULL THEN
    IF NEW.counterpart_account_id = NEW.account_id THEN
      RAISE EXCEPTION 'counterpart_account_id must differ from account_id'
        USING ERRCODE = '23514';
    END IF;

    IF NOT EXISTS (
      SELECT 1
      FROM public.accounts a
      WHERE a.id = NEW.counterpart_account_id
        AND a.user_id = NEW.user_id
    ) THEN
      RAISE EXCEPTION 'counterpart_account_id must reference an account owned by the row user'
        USING ERRCODE = '42501';
    END IF;
   END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION private.validate_account_ownership()
  FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_validate_bank_statement_account ON public.bank_statements;
CREATE TRIGGER trg_validate_bank_statement_account
  BEFORE INSERT OR UPDATE OF account_id, user_id ON public.bank_statements
  FOR EACH ROW EXECUTE FUNCTION private.validate_account_ownership();

DROP TRIGGER IF EXISTS trg_validate_cash_flow_account ON public.cash_flow;
CREATE TRIGGER trg_validate_cash_flow_account
  BEFORE INSERT OR UPDATE OF account_id, counterpart_account_id, user_id ON public.cash_flow
  FOR EACH ROW EXECUTE FUNCTION private.validate_account_ownership();

DROP TRIGGER IF EXISTS trg_validate_receipt_account ON public.receipts;
CREATE TRIGGER trg_validate_receipt_account
  BEFORE INSERT OR UPDATE OF account_id, user_id ON public.receipts
  FOR EACH ROW EXECUTE FUNCTION private.validate_account_ownership();

-- ------------------------------------------------------------------------------
-- 4. Idempotent seed from cash_wallets
--
-- Known bank positions that were stored as wallets become bank accounts.
-- Every other legacy wallet remains a cash account, matching ADR-087 intent.
-- BSI Dana Amanah is custodial and excluded from personal net worth; when BSI
-- statements exist, the earliest statement opening position is the account
-- baseline and the latest statement closing balance remains authoritative.
-- ------------------------------------------------------------------------------
WITH mapped_wallets AS (
  SELECT
    w.id AS wallet_id,
    w.user_id,
    w.name AS wallet_name,
    w.currency AS wallet_currency,
    w.opening_balance AS wallet_opening_balance,
    COALESCE(w.created_at, now()) AS wallet_created_at,
    CASE
      WHEN w.name = 'BNI' THEN 'bank'
      WHEN w.name IN ('Jenius (Rupiah)', 'Jenius (USD)') THEN 'bank'
      WHEN lower(w.name) LIKE 'bsi - dana amanah%' THEN 'bank'
      ELSE 'cash'
    END AS account_type,
    CASE
      WHEN w.name = 'BNI' THEN 'BNI'
      WHEN w.name IN ('Jenius (Rupiah)', 'Jenius (USD)') THEN 'Jenius'
      WHEN lower(w.name) LIKE 'bsi - dana amanah%' THEN 'BSI'
      ELSE NULL
    END AS institution_name,
    CASE
      WHEN w.name = 'BNI' THEN 'BNI'
      WHEN w.name = 'Jenius (Rupiah)' THEN 'Jenius Rupiah'
      WHEN w.name = 'Jenius (USD)' THEN 'Jenius USD'
      WHEN lower(w.name) LIKE 'bsi - dana amanah%' THEN 'BSI Dana Amanah'
      ELSE w.name
    END AS display_name,
    CASE
      WHEN w.name = 'Jenius (USD)' THEN 'USD'
      WHEN w.name IN ('BNI', 'Jenius (Rupiah)') THEN 'IDR'
      WHEN lower(w.name) LIKE 'bsi - dana amanah%' THEN 'IDR'
      ELSE COALESCE(NULLIF(upper(w.currency), ''), 'IDR')
    END AS account_currency,
    CASE
      WHEN lower(w.name) LIKE 'bsi - dana amanah%' THEN 'custodial'
      ELSE 'own'
    END AS ownership,
    CASE
      WHEN lower(w.name) LIKE 'bsi - dana amanah%' THEN 'Bunda'
      ELSE NULL
    END AS owner_label,
    CASE
      WHEN lower(w.name) LIKE 'bsi - dana amanah%' THEN false
      ELSE true
    END AS include_in_net_worth
  FROM public.cash_wallets w
), deduped_wallets AS (
  SELECT DISTINCT ON (
    user_id, account_type, COALESCE(lower(institution_name), ''), display_name, account_currency
  ) *
  FROM mapped_wallets
  ORDER BY user_id, account_type, COALESCE(lower(institution_name), ''),
           display_name, account_currency, wallet_created_at ASC, wallet_id ASC
)
INSERT INTO public.accounts (
  user_id,
  type,
  institution_name,
  display_name,
  currency,
  ownership,
  owner_label,
  include_in_net_worth,
  opening_balance,
  opening_balance_at,
  metadata
)
SELECT
  mw.user_id,
  mw.account_type,
  mw.institution_name,
  mw.display_name,
  mw.account_currency,
  mw.ownership,
  mw.owner_label,
  mw.include_in_net_worth,
  CASE
    WHEN mw.institution_name = 'BSI' THEN COALESCE(earliest.opening_balance, mw.wallet_opening_balance)
    ELSE mw.wallet_opening_balance
  END,
  CASE
    WHEN mw.institution_name = 'BSI' AND earliest.statement_period IS NOT NULL
      THEN earliest.statement_period::TIMESTAMPTZ
    ELSE mw.wallet_created_at
  END,
  jsonb_build_object(
    'legacy_cash_wallet_id', mw.wallet_id,
    'legacy_cash_wallet_name', mw.wallet_name,
    'migrated_from', 'cash_wallets'
  )
FROM deduped_wallets mw
LEFT JOIN LATERAL (
  SELECT bs.opening_balance, bs.statement_period
  FROM public.bank_statements bs
  WHERE bs.user_id = mw.user_id
    AND bs.bank_name = 'BSI'
  ORDER BY bs.statement_period ASC, bs.created_at ASC NULLS LAST, bs.id ASC
  LIMIT 1
) earliest ON mw.institution_name = 'BSI'
WHERE NOT EXISTS (
  SELECT 1
  FROM public.accounts a
  WHERE a.user_id = mw.user_id
    AND (
      a.metadata->>'legacy_cash_wallet_id' = mw.wallet_id::TEXT
      OR (
        a.type = mw.account_type
        AND COALESCE(lower(a.institution_name), '') = COALESCE(lower(mw.institution_name), '')
        AND a.display_name = mw.display_name
        AND a.currency = mw.account_currency
      )
    )
);

-- ------------------------------------------------------------------------------
-- 5. Idempotent seed for explicitly known statement accounts
--
-- Only names confirmed in the approved design are mapped. Unknown bank names
-- remain unmapped for user review instead of silently creating accounts.
-- ------------------------------------------------------------------------------
WITH known_statements AS (
  SELECT DISTINCT ON (bs.user_id, bs.bank_name)
    bs.user_id,
    bs.bank_name,
    bs.opening_balance,
    bs.statement_period
  FROM public.bank_statements bs
  WHERE bs.bank_name IN (
    'BNI',
    'BSI',
    'Bank JAGO - Kantong Utama',
    'Bank JAGO - Kartu Bayar Online',
    'SeaBank'
  )
  ORDER BY bs.user_id, bs.bank_name, bs.statement_period ASC,
           bs.created_at ASC NULLS LAST, bs.id ASC
), mapped_statements AS (
  SELECT
    ks.*,
    CASE ks.bank_name
      WHEN 'BNI' THEN 'BNI'
      WHEN 'BSI' THEN 'BSI'
      WHEN 'SeaBank' THEN 'SeaBank'
      ELSE 'Bank Jago'
    END AS institution_name,
    CASE ks.bank_name
      WHEN 'BSI' THEN 'BSI Dana Amanah'
      ELSE ks.bank_name
    END AS display_name,
    CASE WHEN ks.bank_name = 'BSI' THEN 'custodial' ELSE 'own' END AS ownership,
    CASE WHEN ks.bank_name = 'BSI' THEN 'Bunda' ELSE NULL END AS owner_label,
    CASE WHEN ks.bank_name = 'BSI' THEN false ELSE true END AS include_in_net_worth
  FROM known_statements ks
)
INSERT INTO public.accounts (
  user_id,
  type,
  institution_name,
  display_name,
  currency,
  ownership,
  owner_label,
  include_in_net_worth,
  opening_balance,
  opening_balance_at,
  metadata
)
SELECT
  ms.user_id,
  'bank',
  ms.institution_name,
  ms.display_name,
  'IDR',
  ms.ownership,
  ms.owner_label,
  ms.include_in_net_worth,
  COALESCE(ms.opening_balance, 0),
  ms.statement_period::TIMESTAMPTZ,
  jsonb_build_object(
    'legacy_bank_name', ms.bank_name,
    'migrated_from', 'bank_statements'
  )
FROM mapped_statements ms
WHERE NOT EXISTS (
  SELECT 1
  FROM public.accounts a
  WHERE a.user_id = ms.user_id
    AND a.type = 'bank'
    AND lower(a.institution_name) = lower(ms.institution_name)
    AND a.display_name = ms.display_name
    AND a.currency = 'IDR'
);

-- If the BSI account came from the wallet seed, make the custodial/net-worth
-- classification explicit even if that wallet name was edited before migration
-- but a BSI statement proves the same confirmed account. This only touches the
-- single mapped BSI Dana Amanah display name.
UPDATE public.accounts a
SET ownership = 'custodial',
    owner_label = COALESCE(a.owner_label, 'Bunda'),
    include_in_net_worth = false
WHERE a.type = 'bank'
  AND lower(a.institution_name) = 'bsi'
  AND a.display_name = 'BSI Dana Amanah'
  AND EXISTS (
    SELECT 1 FROM public.bank_statements bs
    WHERE bs.user_id = a.user_id AND bs.bank_name = 'BSI'
  );

-- ------------------------------------------------------------------------------
-- 6. Backfill statements and cash flow through explicit mappings only
-- ------------------------------------------------------------------------------
WITH statement_mapping(bank_name, institution_name, display_name) AS (
  VALUES
    ('BNI', 'BNI', 'BNI'),
    ('BSI', 'BSI', 'BSI Dana Amanah'),
    ('Bank JAGO - Kantong Utama', 'Bank Jago', 'Bank JAGO - Kantong Utama'),
    ('Bank JAGO - Kartu Bayar Online', 'Bank Jago', 'Bank JAGO - Kartu Bayar Online'),
    ('SeaBank', 'SeaBank', 'SeaBank')
)
UPDATE public.bank_statements bs
SET account_id = a.id
FROM statement_mapping sm
JOIN public.accounts a
  ON a.type = 'bank'
 AND lower(a.institution_name) = lower(sm.institution_name)
 AND a.display_name = sm.display_name
 AND a.currency = 'IDR'
WHERE bs.account_id IS NULL
  AND bs.bank_name = sm.bank_name
  AND a.user_id = bs.user_id;

-- Statement-derived cash flow inherits the parent statement account exactly.
UPDATE public.cash_flow cf
SET account_id = bs.account_id
FROM public.bank_statement_items bsi
JOIN public.bank_statements bs ON bs.id = bsi.statement_id
WHERE cf.account_id IS NULL
  AND cf.source_item_id = bsi.id
  AND cf.user_id = bs.user_id
  AND bs.account_id IS NOT NULL;

-- Exact legacy payment-method mapping. Ambiguous values such as Cash, Tunai,
-- QRIS, Transfer, Jenius (currency unknown), and Bank JAGO (pocket unknown)
-- intentionally remain NULL for review.
WITH payment_mapping(payment_method, account_type, institution_name, display_name, currency) AS (
  VALUES
    ('BNI', 'bank', 'BNI', 'BNI', 'IDR'),
    ('BSI', 'bank', 'BSI', 'BSI Dana Amanah', 'IDR'),
    ('Bank JAGO - Kantong Utama', 'bank', 'Bank Jago', 'Bank JAGO - Kantong Utama', 'IDR'),
    ('Bank JAGO - Kartu Bayar Online', 'bank', 'Bank Jago', 'Bank JAGO - Kartu Bayar Online', 'IDR'),
    ('SeaBank', 'bank', 'SeaBank', 'SeaBank', 'IDR'),
    ('Jenius (Rupiah)', 'bank', 'Jenius', 'Jenius Rupiah', 'IDR'),
    ('Jenius (USD)', 'bank', 'Jenius', 'Jenius USD', 'USD'),
    ('Dompet Utama', 'cash', NULL, 'Dompet Utama', 'IDR')
)
UPDATE public.cash_flow cf
SET account_id = a.id
FROM payment_mapping pm
JOIN public.accounts a
  ON a.type = pm.account_type
 AND COALESCE(lower(a.institution_name), '') = COALESCE(lower(pm.institution_name), '')
 AND a.display_name = pm.display_name
 AND a.currency = pm.currency
WHERE cf.account_id IS NULL
  AND cf.payment_method = pm.payment_method
  AND a.user_id = cf.user_id;

-- Exact legacy wallet names map through the wallet provenance recorded during
-- seed. This covers user-named cash wallets without guessing generic labels.
UPDATE public.cash_flow cf
SET account_id = a.id
FROM public.cash_wallets w
JOIN public.accounts a
  ON a.user_id = w.user_id
 AND a.metadata->>'legacy_cash_wallet_id' = w.id::TEXT
WHERE cf.account_id IS NULL
  AND cf.user_id = w.user_id
  AND cf.payment_method = w.name;

WITH payment_mapping(payment_method, account_type, institution_name, display_name, currency) AS (
  VALUES
    ('BNI', 'bank', 'BNI', 'BNI', 'IDR'),
    ('BSI', 'bank', 'BSI', 'BSI Dana Amanah', 'IDR'),
    ('Bank JAGO - Kantong Utama', 'bank', 'Bank Jago', 'Bank JAGO - Kantong Utama', 'IDR'),
    ('Bank JAGO - Kartu Bayar Online', 'bank', 'Bank Jago', 'Bank JAGO - Kartu Bayar Online', 'IDR'),
    ('SeaBank', 'bank', 'SeaBank', 'SeaBank', 'IDR'),
    ('Jenius (Rupiah)', 'bank', 'Jenius', 'Jenius Rupiah', 'IDR'),
    ('Jenius (USD)', 'bank', 'Jenius', 'Jenius USD', 'USD'),
    ('Dompet Utama', 'cash', NULL, 'Dompet Utama', 'IDR')
)
UPDATE public.receipts r
SET account_id = a.id
FROM payment_mapping pm
JOIN public.accounts a
  ON a.type = pm.account_type
 AND COALESCE(lower(a.institution_name), '') = COALESCE(lower(pm.institution_name), '')
 AND a.display_name = pm.display_name
 AND a.currency = pm.currency
WHERE r.account_id IS NULL
  AND r.payment_method = pm.payment_method
  AND a.user_id = r.user_id;

UPDATE public.receipts r
SET account_id = a.id
FROM public.cash_wallets w
JOIN public.accounts a
  ON a.user_id = w.user_id
 AND a.metadata->>'legacy_cash_wallet_id' = w.id::TEXT
WHERE r.account_id IS NULL
  AND r.user_id = w.user_id
  AND r.payment_method = w.name;

-- ------------------------------------------------------------------------------
-- 7. Statement item sync: copy account_id and display-name snapshot
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.sync_bank_statement_item_to_cash_flow()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_bank_name TEXT;
  v_account_id UUID;
  v_account_display_name TEXT;
  v_user_id UUID;
  v_cash_flow_id UUID;
  v_income NUMERIC;
  v_expense NUMERIC;
BEGIN
  IF TG_OP = 'DELETE' THEN
    SELECT bs.bank_name, bs.account_id, bs.user_id
      INTO v_bank_name, v_account_id, v_user_id
    FROM public.bank_statements bs
    WHERE bs.id = OLD.statement_id;

    IF v_user_id IS NULL OR OLD.cash_flow_id IS NULL THEN
      RETURN OLD;
    END IF;

    SELECT cf.id
      INTO v_cash_flow_id
    FROM public.cash_flow cf
    WHERE cf.id = OLD.cash_flow_id
      AND cf.source_item_id = OLD.id
      AND cf.user_id = v_user_id;

    IF v_cash_flow_id IS NOT NULL THEN
      IF EXISTS (
        SELECT 1 FROM public.cash_flow cf
        WHERE cf.id = v_cash_flow_id
          AND cf.user_id = v_user_id
          AND cf.receipt_id IS NOT NULL
      ) THEN
        UPDATE public.cash_flow
        SET source_item_id = NULL
        WHERE id = v_cash_flow_id
          AND user_id = v_user_id
          AND source_item_id = OLD.id;
      ELSE
        DELETE FROM public.cash_flow
        WHERE id = v_cash_flow_id
          AND user_id = v_user_id
          AND source_item_id = OLD.id;
      END IF;
    END IF;

    RETURN OLD;
  END IF;

  SELECT bs.bank_name, bs.account_id, a.display_name, bs.user_id
    INTO v_bank_name, v_account_id, v_account_display_name, v_user_id
  FROM public.bank_statements bs
  LEFT JOIN public.accounts a
    ON a.id = bs.account_id
   AND a.user_id = bs.user_id
  WHERE bs.id = NEW.statement_id;

  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Cannot sync statement item: parent bank statement % is missing an owner', NEW.statement_id
      USING ERRCODE = '23503';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.cash_flow_id IS NOT NULL THEN
      RAISE EXCEPTION 'bank_statement_items.cash_flow_id is managed by the statement sync trigger'
        USING ERRCODE = '42501';
    END IF;

    IF NEW.type = 'income' THEN
      v_income := NEW.amount;
      v_expense := 0;
    ELSE
      v_income := 0;
      v_expense := NEW.amount;
    END IF;

    INSERT INTO public.cash_flow (
      user_id,
      account_id,
      date,
      transaction_time,
      income,
      expense,
      main_category,
      sub_category,
      description,
      payment_method,
      source_item_id
    ) VALUES (
      v_user_id,
      v_account_id,
      COALESCE(NEW.date::TIMESTAMPTZ, now()),
      COALESCE(NEW.date::TIMESTAMPTZ, now()),
      v_income,
      v_expense,
      CASE WHEN NEW.type = 'income' THEN 'Pendapatan (Income)' ELSE 'Kebutuhan (Needs)' END,
      COALESCE(NEW.category, 'Lainnya'),
      NEW.description,
      COALESCE(v_account_display_name, v_bank_name, 'Bank'),
      NEW.id
    ) RETURNING id INTO v_cash_flow_id;

    NEW.cash_flow_id := v_cash_flow_id;
    RETURN NEW;
  END IF;

  IF NEW.statement_id IS DISTINCT FROM OLD.statement_id THEN
    RAISE EXCEPTION 'bank_statement_items.statement_id cannot be changed'
      USING ERRCODE = '42501';
  END IF;

  IF NEW.cash_flow_id IS DISTINCT FROM OLD.cash_flow_id THEN
    IF NOT (
      NEW.cash_flow_id IS NULL
      AND OLD.cash_flow_id IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM public.cash_flow cf WHERE cf.id = OLD.cash_flow_id)
    ) THEN
      RAISE EXCEPTION 'bank_statement_items.cash_flow_id is managed by the statement sync trigger'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF OLD.date IS DISTINCT FROM NEW.date
     OR OLD.amount IS DISTINCT FROM NEW.amount
     OR OLD.type IS DISTINCT FROM NEW.type
     OR OLD.description IS DISTINCT FROM NEW.description
     OR OLD.category IS DISTINCT FROM NEW.category
  THEN
    IF NEW.type = 'income' THEN
      v_income := NEW.amount;
      v_expense := 0;
    ELSE
      v_income := 0;
      v_expense := NEW.amount;
    END IF;

    UPDATE public.cash_flow cf
    SET date = COALESCE(NEW.date::TIMESTAMPTZ, now()),
        transaction_time = COALESCE(NEW.date::TIMESTAMPTZ, now()),
        income = v_income,
        expense = v_expense,
        description = NEW.description,
        sub_category = COALESCE(NEW.category, 'Lainnya'),
        account_id = v_account_id,
        payment_method = COALESCE(v_account_display_name, v_bank_name, 'Bank')
    WHERE cf.id = NEW.cash_flow_id
      AND cf.source_item_id = NEW.id
      AND cf.user_id = v_user_id;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION private.sync_bank_statement_item_to_cash_flow()
  FROM PUBLIC, anon, authenticated;

-- If a statement is assigned to an account after import, propagate the link
-- and snapshot to its already synchronized cash-flow rows.
CREATE OR REPLACE FUNCTION private.sync_statement_account_to_cash_flow()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_display_name TEXT;
BEGIN
  SELECT a.display_name
    INTO v_display_name
  FROM public.accounts a
  WHERE a.id = NEW.account_id
    AND a.user_id = NEW.user_id;

  UPDATE public.cash_flow cf
  SET account_id = NEW.account_id,
      payment_method = COALESCE(v_display_name, NEW.bank_name, 'Bank')
  FROM public.bank_statement_items bsi
  WHERE bsi.statement_id = NEW.id
    AND cf.source_item_id = bsi.id
    AND cf.user_id = NEW.user_id;

  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION private.sync_statement_account_to_cash_flow()
  FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_sync_statement_account_to_cash_flow ON public.bank_statements;
CREATE TRIGGER trg_sync_statement_account_to_cash_flow
  AFTER UPDATE OF account_id, bank_name ON public.bank_statements
  FOR EACH ROW
  WHEN (OLD.account_id IS DISTINCT FROM NEW.account_id
        OR OLD.bank_name IS DISTINCT FROM NEW.bank_name)
  EXECUTE FUNCTION private.sync_statement_account_to_cash_flow();

-- ------------------------------------------------------------------------------
-- 8. Backward-compatible statement RPC with optional p_account_id
--
-- The old eight-argument function is replaced by the same signature plus a
-- defaulted ninth argument, so named and positional legacy calls still resolve.
-- ------------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.create_bank_statement_with_items(
  uuid, text, date, numeric, numeric, int, text, jsonb
);

CREATE FUNCTION public.create_bank_statement_with_items(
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

  IF p_account_id IS NOT NULL THEN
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
  END IF;

  v_bank_name := COALESCE(NULLIF(btrim(p_bank_name), ''), v_account_display_name);
  IF v_bank_name IS NULL THEN
    RAISE EXCEPTION 'bank name or account_id is required'
      USING ERRCODE = '23502';
  END IF;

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
