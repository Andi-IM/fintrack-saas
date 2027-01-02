-- ==============================================================================
-- Migration: wallet import statement linking (ADR-115 §8)
-- Description:
--   * private.sync_bank_statement_item_to_cash_flow(): on item/statement
--     DELETE, detach a cash_flow row linked to a wallet import record the same
--     way receipt-linked rows are detached, instead of deleting it.
--   * Constraint trigger (deferred) on statement-sourced cash_flow INSERT:
--     when a replacement statement row inserts, move an import link from the
--     single detached matching row (same user, account, income, expense and
--     exact Asia/Jakarta date) to the new row, carrying categories, transfer
--     group and counterpart over, then remove the detached row.
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. Statement sync delete branch detaches import-linked rows
--    (latest definition lived in 20261224000001_accounts_entity.sql §7)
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
      ) OR EXISTS (
        SELECT 1 FROM public.wallet_import_links l
        WHERE l.cash_flow_id = v_cash_flow_id
          AND l.user_id = v_user_id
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

-- ------------------------------------------------------------------------------
-- 2. Deferred auto-relink of a detached import link to the replacement row
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.relink_wallet_import_cash_flow()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_match_count INTEGER;
  v_link public.wallet_import_links%ROWTYPE;
  v_old public.cash_flow%ROWTYPE;
BEGIN
  IF NEW.source_item_id IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT count(*)
    INTO v_match_count
  FROM public.wallet_import_links l
  JOIN public.cash_flow cf ON cf.id = l.cash_flow_id
  WHERE l.linked_existing
    AND l.user_id = NEW.user_id
    AND cf.user_id = NEW.user_id
    AND cf.source_item_id IS NULL
    AND cf.account_id IS NOT DISTINCT FROM NEW.account_id
    AND cf.income IS NOT DISTINCT FROM NEW.income
    AND cf.expense IS NOT DISTINCT FROM NEW.expense
    AND (cf.date AT TIME ZONE 'Asia/Jakarta')::date
        = (NEW.date AT TIME ZONE 'Asia/Jakarta')::date
    AND cf.id <> NEW.id;

  IF v_match_count <> 1 THEN
    RETURN NULL;
  END IF;

  SELECT l.*
    INTO v_link
  FROM public.wallet_import_links l
  JOIN public.cash_flow cf ON cf.id = l.cash_flow_id
  WHERE l.linked_existing
    AND l.user_id = NEW.user_id
    AND cf.user_id = NEW.user_id
    AND cf.source_item_id IS NULL
    AND cf.account_id IS NOT DISTINCT FROM NEW.account_id
    AND cf.income IS NOT DISTINCT FROM NEW.income
    AND cf.expense IS NOT DISTINCT FROM NEW.expense
    AND (cf.date AT TIME ZONE 'Asia/Jakarta')::date
        = (NEW.date AT TIME ZONE 'Asia/Jakarta')::date
    AND cf.id <> NEW.id
  LIMIT 1;

  SELECT * INTO v_old
  FROM public.cash_flow cf
  WHERE cf.id = v_link.cash_flow_id
  FOR UPDATE;

  UPDATE public.wallet_import_links
  SET cash_flow_id = NEW.id,
      prior = jsonb_build_object(
        'main_category', NEW.main_category,
        'sub_category', NEW.sub_category,
        'transfer_group_id', NEW.transfer_group_id,
        'counterpart_account_id', NEW.counterpart_account_id
      )
  WHERE record_id = v_link.record_id
    AND leg_key = v_link.leg_key;

  UPDATE public.cash_flow
  SET main_category = v_old.main_category,
      sub_category = v_old.sub_category,
      transfer_group_id = v_old.transfer_group_id,
      counterpart_account_id = v_old.counterpart_account_id
  WHERE id = NEW.id;

  DELETE FROM public.cash_flow WHERE id = v_old.id;
  RETURN NULL;
END;
$$;

REVOKE EXECUTE ON FUNCTION private.relink_wallet_import_cash_flow()
  FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_relink_wallet_import_cash_flow ON public.cash_flow;
CREATE CONSTRAINT TRIGGER trg_relink_wallet_import_cash_flow
  AFTER INSERT ON public.cash_flow
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  WHEN (NEW.source_item_id IS NOT NULL)
  EXECUTE FUNCTION private.relink_wallet_import_cash_flow();
