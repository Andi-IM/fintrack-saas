-- ==============================================================================
-- Migration: 20261007000001_statement_trigger_owner.sql
-- Description (finding: statement-trigger-owner):
--   Replaces private.sync_bank_statement_item_to_cash_flow() so that:
--     1. The cash_flow owner always comes from the parent public.bank_statements
--        row. There is no auth.uid() fallback.
--     2. Caller changes to statement_id / cash_flow_id are rejected, except the
--        FK-generated NULL when the referenced cash_flow row no longer exists.
--     3. The linked cash_flow row is resolved by cash_flow_id AND reciprocal
--        source_item_id AND owner: unrelated rows are never touched.
--     4. DELETE returns OLD; detaches receipt-linked rows, deletes otherwise.
--     5. Parent cascades still know the owner: a BEFORE DELETE trigger on
--        public.bank_statements removes the items while the parent is present.
--     6. Direct cash_flow writes cannot forge source_item_id: a deferred
--        constraint trigger verifies the reciprocal link at commit time.
--   The existing deferred source FK (transactions_source_item_id_fkey) is kept.
-- ==============================================================================

CREATE OR REPLACE FUNCTION private.sync_bank_statement_item_to_cash_flow()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_bank_name TEXT;
  v_user_id UUID;
  v_cash_flow_id UUID;
  v_income NUMERIC;
  v_expense NUMERIC;
BEGIN
  IF TG_OP = 'DELETE' THEN
    SELECT bs.bank_name, bs.user_id
      INTO v_bank_name, v_user_id
    FROM public.bank_statements bs
    WHERE bs.id = OLD.statement_id;

    -- Without a parent owner nothing can be verified: leave cash_flow untouched.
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

  -- INSERT / UPDATE: owner and bank name are always derived from the parent.
  SELECT bs.bank_name, bs.user_id
    INTO v_bank_name, v_user_id
  FROM public.bank_statements bs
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
      date,
      income,
      expense,
      main_category,
      sub_category,
      description,
      payment_method,
      source_item_id
    ) VALUES (
      v_user_id,
      COALESCE(NEW.date::TIMESTAMPTZ, now()),
      v_income,
      v_expense,
      CASE WHEN NEW.type = 'income' THEN 'Pendapatan (Income)' ELSE 'Kebutuhan (Needs)' END,
      COALESCE(NEW.category, 'Lainnya'),
      NEW.description,
      COALESCE(v_bank_name, 'Bank'),
      NEW.id
    ) RETURNING id INTO v_cash_flow_id;

    NEW.cash_flow_id := v_cash_flow_id;
    RETURN NEW;
  END IF;

  -- UPDATE
  IF NEW.statement_id IS DISTINCT FROM OLD.statement_id THEN
    RAISE EXCEPTION 'bank_statement_items.statement_id cannot be changed'
      USING ERRCODE = '42501';
  END IF;

  IF NEW.cash_flow_id IS DISTINCT FROM OLD.cash_flow_id THEN
    -- Only the FK-generated NULL from a deleted cash_flow row is acceptable.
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
        income = v_income,
        expense = v_expense,
        description = NEW.description,
        sub_category = COALESCE(NEW.category, 'Lainnya'),
        payment_method = COALESCE(v_bank_name, 'Bank')
    WHERE cf.id = NEW.cash_flow_id
      AND cf.source_item_id = NEW.id
      AND cf.user_id = v_user_id;
  END IF;

  RETURN NEW;
END;
$$;

-- ------------------------------------------------------------------------------
-- Parent cascade keeps the owner: delete items while the parent still exists.
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.cleanup_bank_statement_items_before_delete()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  DELETE FROM public.bank_statement_items
  WHERE statement_id = OLD.id;
  RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS trg_cleanup_bank_statement_items_before_delete ON public.bank_statements;
CREATE TRIGGER trg_cleanup_bank_statement_items_before_delete
  BEFORE DELETE ON public.bank_statements
  FOR EACH ROW EXECUTE FUNCTION private.cleanup_bank_statement_items_before_delete();

-- ------------------------------------------------------------------------------
-- Direct cash_flow writes may not forge a reciprocal source_item_id link.
-- Deferred so the BEFORE INSERT item trigger can create the cash_flow row first.
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.assert_cash_flow_source_item_link()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_source_item_id UUID;
  v_user_id UUID;
  v_item_cash_flow_id UUID;
  v_owner_id UUID;
BEGIN
  SELECT cf.source_item_id, cf.user_id
    INTO v_source_item_id, v_user_id
  FROM public.cash_flow cf
  WHERE cf.id = NEW.id;

  IF NOT FOUND OR v_source_item_id IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT bsi.cash_flow_id, bs.user_id
    INTO v_item_cash_flow_id, v_owner_id
  FROM public.bank_statement_items bsi
  JOIN public.bank_statements bs ON bs.id = bsi.statement_id
  WHERE bsi.id = v_source_item_id;

  IF v_owner_id IS NULL
     OR v_owner_id IS DISTINCT FROM v_user_id
     OR v_item_cash_flow_id IS DISTINCT FROM NEW.id
  THEN
    RAISE EXCEPTION 'cash_flow.source_item_id must reference a same-owner statement item linked back to this row'
      USING ERRCODE = '42501';
  END IF;

  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_assert_cash_flow_source_item_link ON public.cash_flow;
CREATE CONSTRAINT TRIGGER trg_assert_cash_flow_source_item_link
  AFTER INSERT OR UPDATE OF source_item_id ON public.cash_flow
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION private.assert_cash_flow_source_item_link();

REVOKE EXECUTE ON FUNCTION private.sync_bank_statement_item_to_cash_flow() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION private.cleanup_bank_statement_items_before_delete() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION private.assert_cash_flow_source_item_link() FROM PUBLIC, anon, authenticated;
