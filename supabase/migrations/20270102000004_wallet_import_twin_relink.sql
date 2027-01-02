-- ==============================================================================
-- Migration: wallet import multi-row relink (follow-up to 20270102000002/000003)
-- Description:
--   * private.relink_wallet_import_cash_flow(): pair detached import-linked
--     cash_flow rows with unlinked statement replacement rows inside the
--     same user/account/income/expense/Asia-Jakarta-day group, one-to-one.
--     New-side rows must belong to the same bank statement as the row that
--     fired the trigger, so unlinked twins from older statements are never
--     taken. Identical descriptions pair first (ranked deterministically), then
--     the remainder pairs in time order with an id tie-break. Surplus old rows
--     stay detached; surplus new rows stay unlinked. Single-pair behaviour is
--     unchanged (move link, capture prior, rewrite overrides.links, carry
--     categories/transfer/receipt, delete old row).
-- ==============================================================================

CREATE OR REPLACE FUNCTION private.relink_wallet_import_cash_flow()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_pair RECORD;
  v_link public.wallet_import_links%ROWTYPE;
  v_old public.cash_flow%ROWTYPE;
  v_new public.cash_flow%ROWTYPE;
BEGIN
  IF NEW.source_item_id IS NULL THEN
    RETURN NULL;
  END IF;

  -- Serialize relink work for the group by locking every detached candidate
  -- row in a deterministic order.
  PERFORM 1
  FROM public.cash_flow cf
  JOIN public.wallet_import_links l ON l.cash_flow_id = cf.id
  WHERE l.linked_existing
    AND l.user_id = NEW.user_id
    AND cf.user_id = NEW.user_id
    AND cf.source_item_id IS NULL
    AND cf.account_id IS NOT DISTINCT FROM NEW.account_id
    AND cf.income IS NOT DISTINCT FROM NEW.income
    AND cf.expense IS NOT DISTINCT FROM NEW.expense
    AND (cf.date AT TIME ZONE 'Asia/Jakarta')::date
        = (NEW.date AT TIME ZONE 'Asia/Jakarta')::date
  ORDER BY cf.id
  FOR UPDATE OF cf;

  FOR v_pair IN
    WITH old_rows AS (
      SELECT
        l.record_id,
        l.leg_key,
        cf.id AS old_cf_id,
        cf.description,
        cf.date,
        row_number() OVER (
          PARTITION BY cf.description
          ORDER BY cf.date, cf.id
        ) AS desc_rank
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
    ),
    new_rows AS (
      SELECT
        cf.id AS new_cf_id,
        cf.description,
        cf.date,
        row_number() OVER (
          PARTITION BY cf.description
          ORDER BY cf.date, cf.id
        ) AS desc_rank
      FROM public.cash_flow cf
      WHERE cf.user_id = NEW.user_id
        AND cf.source_item_id IS NOT NULL
        AND cf.account_id IS NOT DISTINCT FROM NEW.account_id
        AND cf.income IS NOT DISTINCT FROM NEW.income
        AND cf.expense IS NOT DISTINCT FROM NEW.expense
        AND (cf.date AT TIME ZONE 'Asia/Jakarta')::date
            = (NEW.date AT TIME ZONE 'Asia/Jakarta')::date
        AND NOT EXISTS (
          SELECT 1
          FROM public.wallet_import_links l
          WHERE l.cash_flow_id = cf.id
        )
        AND EXISTS (
          SELECT 1
          FROM public.bank_statement_items bsi
          WHERE bsi.cash_flow_id = cf.id
            AND bsi.statement_id = (
              SELECT bsi_new.statement_id
              FROM public.bank_statement_items bsi_new
              WHERE bsi_new.cash_flow_id = NEW.id
            )
        )
    ),
    desc_pairs AS (
      SELECT
        o.record_id,
        o.leg_key,
        o.old_cf_id,
        n.new_cf_id
      FROM old_rows o
      JOIN new_rows n
        ON n.description IS NOT DISTINCT FROM o.description
       AND n.desc_rank = o.desc_rank
    ),
    old_rest AS (
      SELECT
        o.*,
        row_number() OVER (ORDER BY o.date, o.old_cf_id) AS time_rank
      FROM old_rows o
      WHERE NOT EXISTS (
        SELECT 1
        FROM desc_pairs p
        WHERE p.record_id = o.record_id
          AND p.leg_key = o.leg_key
      )
    ),
    new_rest AS (
      SELECT
        n.*,
        row_number() OVER (ORDER BY n.date, n.new_cf_id) AS time_rank
      FROM new_rows n
      WHERE NOT EXISTS (
        SELECT 1
        FROM desc_pairs p
        WHERE p.new_cf_id = n.new_cf_id
      )
    ),
    rest_pairs AS (
      SELECT
        o.record_id,
        o.leg_key,
        o.old_cf_id,
        n.new_cf_id
      FROM old_rest o
      JOIN new_rest n ON n.time_rank = o.time_rank
    )
    SELECT record_id, leg_key, old_cf_id, new_cf_id
    FROM desc_pairs
    UNION ALL
    SELECT record_id, leg_key, old_cf_id, new_cf_id
    FROM rest_pairs
    ORDER BY old_cf_id
  LOOP
    SELECT * INTO v_link
    FROM public.wallet_import_links l
    WHERE l.record_id = v_pair.record_id
      AND l.leg_key = v_pair.leg_key
    FOR UPDATE;
    IF NOT FOUND THEN
      CONTINUE;
    END IF;
    IF NOT v_link.linked_existing
       OR v_link.user_id IS DISTINCT FROM NEW.user_id
       OR v_link.cash_flow_id IS DISTINCT FROM v_pair.old_cf_id THEN
      CONTINUE;
    END IF;

    SELECT * INTO v_old
    FROM public.cash_flow cf
    WHERE cf.id = v_pair.old_cf_id
      AND cf.user_id = NEW.user_id
      AND cf.source_item_id IS NULL
    FOR UPDATE;
    IF NOT FOUND THEN
      CONTINUE;
    END IF;

    SELECT * INTO v_new
    FROM public.cash_flow cf
    WHERE cf.id = v_pair.new_cf_id
      AND cf.user_id = NEW.user_id
      AND cf.source_item_id IS NOT NULL
      AND cf.account_id IS NOT DISTINCT FROM NEW.account_id
      AND cf.income IS NOT DISTINCT FROM NEW.income
      AND cf.expense IS NOT DISTINCT FROM NEW.expense
      AND (cf.date AT TIME ZONE 'Asia/Jakarta')::date
          = (NEW.date AT TIME ZONE 'Asia/Jakarta')::date
      AND EXISTS (
        SELECT 1
        FROM public.bank_statement_items bsi
        WHERE bsi.cash_flow_id = cf.id
          AND bsi.statement_id = (
            SELECT bsi_new.statement_id
            FROM public.bank_statement_items bsi_new
            WHERE bsi_new.cash_flow_id = NEW.id
          )
      )
    FOR UPDATE;
    IF NOT FOUND THEN
      CONTINUE;
    END IF;
    IF EXISTS (
      SELECT 1
      FROM public.wallet_import_links l
      WHERE l.cash_flow_id = v_new.id
    ) THEN
      CONTINUE;
    END IF;

    UPDATE public.wallet_import_links
    SET cash_flow_id = v_new.id,
        prior = jsonb_build_object(
          'main_category', v_new.main_category,
          'sub_category', v_new.sub_category,
          'transfer_group_id', v_new.transfer_group_id,
          'counterpart_account_id', v_new.counterpart_account_id
        )
    WHERE record_id = v_link.record_id
      AND leg_key = v_link.leg_key;

    UPDATE public.wallet_import_records r
    SET overrides = jsonb_set(
          r.overrides,
          ARRAY['links', v_link.leg_key],
          to_jsonb(v_new.id::text),
          false
        )
    WHERE r.id = v_link.record_id
      AND r.user_id = NEW.user_id
      AND lower(r.overrides->'links'->>v_link.leg_key) = v_old.id::text;

    UPDATE public.cash_flow
    SET main_category = v_old.main_category,
        sub_category = v_old.sub_category,
        transfer_group_id = v_old.transfer_group_id,
        counterpart_account_id = v_old.counterpart_account_id,
        receipt_id = COALESCE(v_old.receipt_id, v_new.receipt_id)
    WHERE id = v_new.id;

    DELETE FROM public.cash_flow WHERE id = v_old.id;
  END LOOP;

  RETURN NULL;
END;
$$;

REVOKE EXECUTE ON FUNCTION private.relink_wallet_import_cash_flow()
  FROM PUBLIC, anon, authenticated;
