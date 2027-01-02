-- ==============================================================================
-- Migration: wallet import review fixes (follow-up to 20270102000001/000002)
-- Description:
--   * public.post_wallet_import_record(): reject two transfer legs whose
--     amounts differ; reject before any write. One-sided transfer legs
--     (top-up / withdrawal) are unchanged.
--   * private.relink_wallet_import_cash_flow(): when a detached import-linked
--     statement row is replaced, carry cash_flow.receipt_id to the replacement
--     row before deleting the detached row, and rewrite the record's stored
--     overrides.links entry from the old cash_flow id to the new one.
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. post_wallet_import_record: equal transfer leg amounts
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.post_wallet_import_record(
  p_user_id UUID,
  p_record JSONB,
  p_legs JSONB DEFAULT '[]'::jsonb,
  p_unit_entry JSONB DEFAULT NULL,
  p_expected_revision INTEGER DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_caller_role TEXT;
  v_caller_uid UUID;
  v_source TEXT;
  v_external_id TEXT;
  v_sha TEXT;
  v_evidence TEXT;
  v_occurred TIMESTAMPTZ;
  v_status TEXT;
  v_reasons TEXT[];
  v_raw JSONB;
  v_overrides JSONB;
  v_existing public.wallet_import_records%ROWTYPE;
  v_has_existing BOOLEAN := false;
  v_match_ids UUID[];
  v_match_count INTEGER;
  v_record_id UUID;
  v_revision INTEGER;
  v_result TEXT;
  v_status_out TEXT;
  v_leg_count INTEGER;
  v_unit_present BOOLEAN;
  v_merged_raw JSONB;
  v_new_external TEXT;
  v_new_sha TEXT;
  v_new_evidence TEXT;
  v_new_occurred TIMESTAMPTZ;
  v_enriched BOOLEAN;
  v_changed BOOLEAN;
  v_legs_plan JSONB := '[]'::jsonb;
  v_leg JSONB;
  v_plan_leg JSONB;
  v_leg_key TEXT;
  v_kind TEXT;
  v_direction TEXT;
  v_amount NUMERIC;
  v_leg_date TIMESTAMPTZ;
  v_account_id UUID;
  v_account_name TEXT;
  v_account_status TEXT;
  v_account_currency TEXT;
  v_income NUMERIC;
  v_expense NUMERIC;
  v_main TEXT;
  v_sub TEXT;
  v_default_main TEXT;
  v_default_sub TEXT;
  v_explicit_main BOOLEAN;
  v_explicit_sub BOOLEAN;
  v_forced_category BOOLEAN;
  v_old_main TEXT;
  v_old_sub TEXT;
  v_old_linked BOOLEAN := false;
  v_desc TEXT;
  v_link_id UUID;
  v_has_link_key BOOLEAN;
  v_linked_existing BOOLEAN;
  v_effective_cf_id UUID;
  v_existing_import_cf_id UUID;
  v_transfer_out_acct UUID;
  v_transfer_in_acct UUID;
  v_transfer_out_amount NUMERIC;
  v_transfer_in_amount NUMERIC;
  v_transfer_count INTEGER := 0;
  v_i INTEGER;
  v_old_link public.wallet_import_links%ROWTYPE;
  v_old_has_link BOOLEAN;
  v_cf public.cash_flow%ROWTYPE;
  v_target_cf_id UUID;
  v_prior JSONB;
  v_group_id UUID;
  v_existing_group UUID;
  v_leg_group UUID;
  v_counterpart UUID;
  v_counterpart_account UUID;
  v_existing_link_count INTEGER := 0;
  v_plan_legs_sig JSONB;
  v_existing_legs_sig JSONB;
  v_plan_unit_sig JSONB;
  v_existing_unit_sig JSONB;
  v_same_plan BOOLEAN;
  v_do_apply BOOLEAN := false;
  v_update_overrides BOOLEAN := false;
  v_links_json JSONB;
  v_unit_account_id UUID;
  v_unit_amount_big BIGINT;
  v_unit_amount NUMERIC;
  v_unit_occurred TIMESTAMPTZ;
  v_unit_description TEXT;
  v_unit_entry_id UUID;
  v_existing_unit_id UUID;
  v_reuse_keys TEXT[] := ARRAY[]::TEXT[];
  v_reuse_ids UUID[] := ARRAY[]::UUID[];
  v_reuse_idx INTEGER;
BEGIN
  SELECT auth.role(), auth.uid() INTO v_caller_role, v_caller_uid;
  IF v_caller_role IS DISTINCT FROM 'service_role' THEN
    IF v_caller_uid IS NULL OR v_caller_uid <> p_user_id THEN
      RAISE EXCEPTION 'Access denied: cannot import wallet evidence for another user'
        USING ERRCODE = '42501';
    END IF;
    IF NOT private.is_vault_member() THEN
      RAISE EXCEPTION 'Access denied: not a FinTrack vault member'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'user id is required' USING ERRCODE = '22004';
  END IF;
  IF p_record IS NULL OR jsonb_typeof(p_record) <> 'object' THEN
    RAISE EXCEPTION 'wallet import record payload must be a JSON object' USING ERRCODE = '22023';
  END IF;
  IF p_legs IS NULL THEN
    p_legs := '[]'::jsonb;
  END IF;
  IF jsonb_typeof(p_legs) <> 'array' THEN
    RAISE EXCEPTION 'wallet import legs payload must be a JSON array' USING ERRCODE = '22023';
  END IF;
  IF p_unit_entry IS NOT NULL AND jsonb_typeof(p_unit_entry) <> 'object' THEN
    RAISE EXCEPTION 'wallet import unit entry must be a JSON object' USING ERRCODE = '22023';
  END IF;

  v_source := NULLIF(btrim(COALESCE(p_record->>'source', '')), '');
  IF v_source IS DISTINCT FROM 'gopay' THEN
    RAISE EXCEPTION 'wallet import source must be gopay' USING ERRCODE = '22023';
  END IF;

  v_raw := COALESCE(p_record->'raw', '{}'::jsonb);
  IF jsonb_typeof(v_raw) <> 'object' THEN
    RAISE EXCEPTION 'wallet import raw must be a JSON object' USING ERRCODE = '22023';
  END IF;
  v_overrides := COALESCE(p_record->'overrides', '{}'::jsonb);
  IF jsonb_typeof(v_overrides) <> 'object' THEN
    RAISE EXCEPTION 'wallet import overrides must be a JSON object' USING ERRCODE = '22023';
  END IF;

  v_external_id := NULLIF(btrim(COALESCE(p_record->>'externalId', '')), '');
  v_sha := NULLIF(lower(btrim(COALESCE(p_record->>'fileSha256', ''))), '');
  IF v_sha IS NOT NULL AND v_sha !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'fileSha256 must be a SHA-256 hex digest' USING ERRCODE = '22023';
  END IF;
  IF v_external_id IS NULL AND v_sha IS NULL THEN
    RAISE EXCEPTION 'wallet import record requires external_id or file_sha256'
      USING ERRCODE = '23514';
  END IF;

  v_evidence := NULLIF(btrim(COALESCE(p_record->>'evidencePath', '')), '');
  IF v_evidence IS NOT NULL
     AND (
       NOT private.is_owned_storage_object_key(v_evidence, p_user_id)
       OR v_evidence !~ '^[0-9a-f-]{36}/gopay/[0-9a-f]{64}\.(png|jpe?g|webp)$'
     ) THEN
    RAISE EXCEPTION 'evidencePath must be a canonical wallet-evidence object key under the owner folder'
      USING ERRCODE = '42501';
  END IF;

  v_occurred := NULLIF(btrim(COALESCE(p_record->>'occurredAt', '')), '')::timestamptz;
  v_status := NULLIF(btrim(COALESCE(p_record->>'status', '')), '');
  IF v_status IS NULL OR v_status NOT IN ('posted', 'evidence_only', 'needs_review') THEN
    RAISE EXCEPTION 'wallet import status must be posted, evidence_only or needs_review'
      USING ERRCODE = '22023';
  END IF;
  IF jsonb_typeof(COALESCE(p_record->'reviewReasons', '[]'::jsonb)) <> 'array' THEN
    RAISE EXCEPTION 'reviewReasons must be a JSON array' USING ERRCODE = '22023';
  END IF;
  v_reasons := ARRAY(
    SELECT jsonb_array_elements_text(COALESCE(p_record->'reviewReasons', '[]'::jsonb))
  );
  IF v_status = 'needs_review' AND cardinality(v_reasons) = 0 THEN
    RAISE EXCEPTION 'needs_review requires at least one review reason' USING ERRCODE = '23514';
  END IF;

  v_leg_count := jsonb_array_length(p_legs);
  v_unit_present := p_unit_entry IS NOT NULL;
  IF v_status = 'posted' AND v_leg_count = 0 AND NOT v_unit_present THEN
    RAISE EXCEPTION 'posted wallet import requires at least one leg or a unit entry'
      USING ERRCODE = '23514';
  END IF;
  IF v_status <> 'posted' AND (v_leg_count > 0 OR v_unit_present) THEN
    RAISE EXCEPTION 'non-posted wallet import must not have legs or a unit entry'
      USING ERRCODE = '23514';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(p_user_id::text || ':' || v_source, 0)
  );

  -- Identity resolution: external id OR file sha matches.
  SELECT COALESCE(array_agg(DISTINCT r.id), ARRAY[]::UUID[])
    INTO v_match_ids
  FROM public.wallet_import_records r
  WHERE r.user_id = p_user_id
    AND r.source = v_source
    AND (
      (v_external_id IS NOT NULL AND r.external_id = v_external_id)
      OR (v_sha IS NOT NULL AND r.file_sha256 = v_sha)
    );
  v_match_count := COALESCE(array_length(v_match_ids, 1), 0);
  IF v_match_count > 1 THEN
    RAISE EXCEPTION 'wallet_import_conflict' USING ERRCODE = 'P0001';
  END IF;

  IF v_match_count = 1 THEN
    SELECT * INTO v_existing
    FROM public.wallet_import_records r
    WHERE r.id = v_match_ids[1];
    v_has_existing := true;

    IF v_external_id IS NOT NULL AND v_existing.external_id IS NOT NULL
       AND v_external_id <> v_existing.external_id THEN
      RAISE EXCEPTION 'wallet_import_conflict' USING ERRCODE = 'P0001';
    END IF;
    IF v_sha IS NOT NULL AND v_existing.file_sha256 IS NOT NULL
       AND v_sha <> v_existing.file_sha256 THEN
      RAISE EXCEPTION 'wallet_import_conflict' USING ERRCODE = 'P0001';
    END IF;

    IF NOT (
      p_expected_revision IS NOT NULL AND p_expected_revision = v_existing.revision
    ) AND private.wallet_import_raw_conflicts(v_existing.raw, v_raw) THEN
      RAISE EXCEPTION 'wallet_import_conflict' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  -- Validate and derive every leg before writing anything.
  IF v_leg_count > 0 THEN
    FOR v_leg IN SELECT value FROM jsonb_array_elements(p_legs) LOOP
      IF jsonb_typeof(v_leg) <> 'object' THEN
        RAISE EXCEPTION 'each wallet import leg must be a JSON object' USING ERRCODE = '22023';
      END IF;

      v_leg_key := v_leg->>'key';
      v_kind := v_leg->>'kind';
      v_direction := v_leg->>'direction';

      IF v_leg_key IS NULL OR v_leg_key NOT IN (
        'spend:1', 'spend:2', 'income', 'refund', 'transfer_out', 'transfer_in', 'fee'
      ) THEN
        RAISE EXCEPTION 'invalid wallet import leg key' USING ERRCODE = '22023';
      END IF;
      IF v_kind IS NULL OR v_kind NOT IN ('spend', 'income', 'refund', 'transfer', 'fee') THEN
        RAISE EXCEPTION 'invalid wallet import leg kind' USING ERRCODE = '22023';
      END IF;
      IF NOT (
        (v_leg_key IN ('spend:1', 'spend:2') AND v_kind = 'spend' AND v_direction = 'out')
        OR (v_leg_key = 'income' AND v_kind = 'income' AND v_direction = 'in')
        OR (v_leg_key = 'refund' AND v_kind = 'refund' AND v_direction = 'in')
        OR (v_leg_key = 'transfer_out' AND v_kind = 'transfer' AND v_direction = 'out')
        OR (v_leg_key = 'transfer_in' AND v_kind = 'transfer' AND v_direction = 'in')
        OR (v_leg_key = 'fee' AND v_kind = 'fee' AND v_direction = 'out')
      ) THEN
        RAISE EXCEPTION 'wallet import leg key, kind and direction do not match'
          USING ERRCODE = '23514';
      END IF;

      v_account_id := NULLIF(btrim(COALESCE(v_leg->>'accountId', '')), '')::uuid;
      IF v_account_id IS NULL THEN
        RAISE EXCEPTION 'wallet import leg account is required' USING ERRCODE = '23502';
      END IF;
      SELECT a.display_name, a.status, a.currency
        INTO v_account_name, v_account_status, v_account_currency
      FROM public.accounts a
      WHERE a.id = v_account_id AND a.user_id = p_user_id;
      IF v_account_name IS NULL THEN
        RAISE EXCEPTION 'wallet import leg account must be owned by the record user'
          USING ERRCODE = '42501';
      END IF;
      IF v_account_status <> 'active' OR v_account_currency <> 'IDR' THEN
        RAISE EXCEPTION 'wallet import leg account must be active and IDR'
          USING ERRCODE = '23514';
      END IF;

      v_amount := NULLIF(btrim(COALESCE(v_leg->>'amount', '')), '')::numeric;
      IF v_amount IS NULL OR v_amount <= 0 THEN
        RAISE EXCEPTION 'wallet import leg amount must be greater than zero'
          USING ERRCODE = '23514';
      END IF;

      v_leg_date := COALESCE(
        NULLIF(btrim(COALESCE(v_leg->>'date', '')), '')::timestamptz,
        v_occurred
      );
      IF v_leg_date IS NULL THEN
        RAISE EXCEPTION 'wallet import leg date is required' USING ERRCODE = '23502';
      END IF;

      v_explicit_main := NULLIF(btrim(COALESCE(v_leg->>'mainCategory', '')), '') IS NOT NULL;
      v_explicit_sub := NULLIF(btrim(COALESCE(v_leg->>'subCategory', '')), '') IS NOT NULL;
      v_forced_category := false;

      IF v_kind = 'refund' THEN
        v_income := 0;
        v_expense := -v_amount;
        v_default_main := 'Kebutuhan (Needs)';
        v_default_sub := 'Lainnya';
      ELSIF v_kind = 'transfer' THEN
        v_income := CASE WHEN v_direction = 'in' THEN v_amount ELSE 0 END;
        v_expense := CASE WHEN v_direction = 'out' THEN v_amount ELSE 0 END;
        v_default_main := 'Transfer Antar Akun';
        v_default_sub := CASE WHEN v_direction = 'out' THEN 'Transfer Keluar' ELSE 'Transfer Masuk' END;
        v_forced_category := true;
        IF v_direction = 'out' THEN
          v_transfer_count := v_transfer_count + 1;
          v_transfer_out_acct := v_account_id;
          v_transfer_out_amount := v_amount;
        ELSE
          v_transfer_count := v_transfer_count + 1;
          v_transfer_in_acct := v_account_id;
          v_transfer_in_amount := v_amount;
        END IF;
      ELSIF v_kind = 'fee' THEN
        v_income := 0;
        v_expense := v_amount;
        v_default_main := 'Kebutuhan (Needs)';
        v_default_sub := 'Biaya Transfer';
        v_forced_category := true;
      ELSIF v_kind = 'income' THEN
        v_income := v_amount;
        v_expense := 0;
        v_default_main := 'Pendapatan (Income)';
        v_default_sub := 'Lainnya';
      ELSE
        v_income := 0;
        v_expense := v_amount;
        v_default_main := 'Kebutuhan (Needs)';
        v_default_sub := 'Lainnya';
      END IF;

      v_main := NULLIF(btrim(COALESCE(v_leg->>'mainCategory', '')), '');
      v_sub := NULLIF(btrim(COALESCE(v_leg->>'subCategory', '')), '');
      v_old_main := NULL;
      v_old_sub := NULL;
      v_old_linked := false;

      -- Preserve categories of a surviving import-created leg unless the
      -- caller passed an explicit category (override/mapping).
      IF v_has_existing THEN
        SELECT l.linked_existing, cf.main_category, cf.sub_category
          INTO v_old_linked, v_old_main, v_old_sub
        FROM public.wallet_import_links l
        JOIN public.cash_flow cf ON cf.id = l.cash_flow_id
        WHERE l.record_id = v_existing.id
          AND l.leg_key = v_leg_key;
      END IF;

      IF v_forced_category THEN
        v_main := v_default_main;
        v_sub := v_default_sub;
      ELSE
        IF v_main IS NULL THEN
          v_main := COALESCE(v_old_main, v_default_main);
        END IF;
        IF v_sub IS NULL THEN
          v_sub := COALESCE(v_old_sub, v_default_sub);
        END IF;
      END IF;

      v_desc := COALESCE(
        NULLIF(btrim(COALESCE(v_leg->>'description', '')), ''),
        NULLIF(btrim(COALESCE(v_raw->>'title', '')), ''),
        'Transaksi GoPay'
      );

      v_has_link_key := (v_leg ? 'linkCashFlowId');
      v_link_id := NULL;
      IF v_has_link_key
         AND NULLIF(btrim(COALESCE(v_leg->>'linkCashFlowId', '')), '') IS NOT NULL THEN
        v_link_id := (v_leg->>'linkCashFlowId')::uuid;
      END IF;

      v_plan_leg := jsonb_build_object(
        'key', v_leg_key,
        'kind', v_kind,
        'direction', v_direction,
        'account_id', v_account_id,
        'account_name', v_account_name,
        'amount', v_amount,
        'date', v_leg_date,
        'income', v_income,
        'expense', v_expense,
        'main_category', v_main,
        'sub_category', v_sub,
        'main_explicit', v_explicit_main,
        'sub_explicit', v_explicit_sub,
        'forced_category', v_forced_category,
        'description', v_desc,
        'link_key_present', v_has_link_key,
        'link_cash_flow_id', v_link_id,
        'linked_existing', false,
        'effective_cf_id', NULL,
        'existing_import_cf_id', NULL,
        'old_was_linked_existing', v_old_linked,
        'reuse_cf_id', NULL
      );
      v_legs_plan := v_legs_plan || jsonb_build_array(v_plan_leg);
    END LOOP;

    IF jsonb_array_length(v_legs_plan) <> (
      SELECT count(DISTINCT value->>'key') FROM jsonb_array_elements(v_legs_plan)
    ) THEN
      RAISE EXCEPTION 'duplicate wallet import leg key' USING ERRCODE = '23505';
    END IF;

    IF v_transfer_count > 2 THEN
      RAISE EXCEPTION 'at most two transfer legs are allowed per record' USING ERRCODE = '23514';
    END IF;
    IF v_transfer_count = 2 THEN
      IF v_transfer_out_acct IS NULL OR v_transfer_in_acct IS NULL
         OR v_transfer_out_acct = v_transfer_in_acct THEN
        RAISE EXCEPTION 'transfer legs must use two different accounts' USING ERRCODE = '23514';
      END IF;
      IF v_transfer_out_amount IS DISTINCT FROM v_transfer_in_amount THEN
        RAISE EXCEPTION 'transfer legs must use the same amount' USING ERRCODE = '23514';
      END IF;
    END IF;
  END IF;

  -- Validate unit entry basics (account ownership is checked here too).
  IF v_unit_present THEN
    v_unit_account_id := NULLIF(btrim(COALESCE(p_unit_entry->>'unitAccountId', '')), '')::uuid;
    IF v_unit_account_id IS NULL THEN
      RAISE EXCEPTION 'unit entry requires unitAccountId' USING ERRCODE = '23502';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM public.unit_accounts ua
      WHERE ua.id = v_unit_account_id
        AND ua.user_id = p_user_id
        AND ua.unit_code = 'GOPAY_COIN'
    ) THEN
      RAISE EXCEPTION 'unit entry account must be an owned GOPAY_COIN unit account'
        USING ERRCODE = '42501';
    END IF;
    v_unit_amount := NULLIF(btrim(COALESCE(p_unit_entry->>'amount', '')), '')::numeric;
    IF v_unit_amount IS NULL OR v_unit_amount = 0 OR v_unit_amount <> trunc(v_unit_amount) THEN
      RAISE EXCEPTION 'unit entry amount must be a non-zero integer'
        USING ERRCODE = '23514';
    END IF;
    IF v_unit_amount < -9007199254740991 OR v_unit_amount > 9007199254740991 THEN
      RAISE EXCEPTION 'unit entry amount is out of range' USING ERRCODE = '22003';
    END IF;
    v_unit_amount_big := v_unit_amount::bigint;
    v_unit_occurred := COALESCE(
      NULLIF(btrim(COALESCE(p_unit_entry->>'occurredAt', '')), '')::timestamptz,
      v_occurred
    );
    IF v_unit_occurred IS NULL THEN
      RAISE EXCEPTION 'unit entry occurredAt is required' USING ERRCODE = '23502';
    END IF;
    v_unit_description := COALESCE(
      NULLIF(btrim(COALESCE(p_unit_entry->>'description', '')), ''),
      NULLIF(btrim(COALESCE(v_raw->>'title', '')), ''),
      'GoPay Coins'
    );
  END IF;

  -- Resolve existing transfer group early so the plan group is stable.
  v_existing_group := NULL;
  IF v_has_existing THEN
    SELECT cf.transfer_group_id INTO v_existing_group
    FROM public.wallet_import_links l
    JOIN public.cash_flow cf ON cf.id = l.cash_flow_id
    WHERE l.record_id = v_existing.id
      AND cf.transfer_group_id IS NOT NULL
    ORDER BY l.leg_key
    LIMIT 1;
  END IF;
  v_group_id := COALESCE(v_existing_group, gen_random_uuid());

  -- Resolve links and effective categories per leg.
  IF jsonb_array_length(v_legs_plan) > 0 THEN
    FOR v_i IN 0 .. jsonb_array_length(v_legs_plan) - 1 LOOP
      v_plan_leg := v_legs_plan -> v_i;
      v_leg_key := v_plan_leg->>'key';
      v_kind := v_plan_leg->>'kind';
      v_direction := v_plan_leg->>'direction';
      v_account_id := (v_plan_leg->>'account_id')::uuid;
      v_amount := (v_plan_leg->>'amount')::numeric;
      v_leg_date := (v_plan_leg->>'date')::timestamptz;
      v_link_id := NULLIF(v_plan_leg->>'link_cash_flow_id', '')::uuid;
      v_has_link_key := COALESCE((v_plan_leg->>'link_key_present')::boolean, false);
      v_linked_existing := false;
      v_effective_cf_id := NULL;
      v_existing_import_cf_id := NULL;

      IF v_link_id IS NOT NULL THEN
        IF v_kind = 'refund' THEN
          RAISE EXCEPTION 'wallet_import_link_invalid' USING ERRCODE = 'P0001';
        END IF;

        SELECT * INTO v_cf
        FROM public.cash_flow cf
        WHERE cf.id = v_link_id AND cf.user_id = p_user_id;
        IF NOT FOUND OR NOT private.wallet_import_leg_matches(
          v_cf, v_account_id, v_direction, v_amount, v_leg_date
        ) THEN
          RAISE EXCEPTION 'wallet_import_link_invalid' USING ERRCODE = 'P0001';
        END IF;

        IF EXISTS (
          SELECT 1 FROM public.wallet_import_links l
          WHERE l.cash_flow_id = v_link_id
            AND NOT (
              v_has_existing
              AND l.record_id = v_existing.id
              AND l.leg_key = v_leg_key
            )
        ) THEN
          RAISE EXCEPTION 'wallet_import_link_invalid' USING ERRCODE = 'P0001';
        END IF;

        IF EXISTS (
          SELECT 1 FROM jsonb_array_elements(v_legs_plan) other
          WHERE other->>'key' <> v_leg_key
            AND NULLIF(other->>'link_cash_flow_id', '')::uuid = v_link_id
        ) THEN
          RAISE EXCEPTION 'wallet_import_link_invalid' USING ERRCODE = 'P0001';
        END IF;

        v_linked_existing := true;
        v_effective_cf_id := v_link_id;

        -- Preserve statement-row categories unless override/mapping/kind forces them.
        IF NOT COALESCE((v_plan_leg->>'forced_category')::boolean, false) THEN
          IF NOT COALESCE((v_plan_leg->>'main_explicit')::boolean, false) THEN
            v_plan_leg := v_plan_leg || jsonb_build_object('main_category', v_cf.main_category);
          END IF;
          IF NOT COALESCE((v_plan_leg->>'sub_explicit')::boolean, false) THEN
            v_plan_leg := v_plan_leg || jsonb_build_object('sub_category', v_cf.sub_category);
          END IF;
        END IF;
      ELSE
        v_old_has_link := false;
        IF v_has_existing THEN
          SELECT * INTO v_old_link
          FROM public.wallet_import_links l
          WHERE l.record_id = v_existing.id AND l.leg_key = v_leg_key;
          v_old_has_link := FOUND;
        END IF;

        IF v_old_has_link THEN
          IF v_old_link.linked_existing THEN
            IF NOT v_has_link_key AND v_kind <> 'refund' THEN
              SELECT * INTO v_cf
              FROM public.cash_flow cf
              WHERE cf.id = v_old_link.cash_flow_id AND cf.user_id = p_user_id;
              IF FOUND AND private.wallet_import_leg_matches(
                v_cf, v_account_id, v_direction, v_amount, v_leg_date
              ) THEN
                v_linked_existing := true;
                v_effective_cf_id := v_old_link.cash_flow_id;
                IF NOT COALESCE((v_plan_leg->>'forced_category')::boolean, false) THEN
                  IF NOT COALESCE((v_plan_leg->>'main_explicit')::boolean, false) THEN
                    v_plan_leg := v_plan_leg || jsonb_build_object('main_category', v_cf.main_category);
                  END IF;
                  IF NOT COALESCE((v_plan_leg->>'sub_explicit')::boolean, false) THEN
                    v_plan_leg := v_plan_leg || jsonb_build_object('sub_category', v_cf.sub_category);
                  END IF;
                END IF;
              END IF;
            END IF;
          ELSE
            -- Surviving import-created leg updates in place.
            v_existing_import_cf_id := v_old_link.cash_flow_id;
            v_plan_leg := v_plan_leg || jsonb_build_object('reuse_cf_id', v_old_link.cash_flow_id);
          END IF;
        END IF;
      END IF;

      IF v_kind = 'transfer' AND v_transfer_count = 2 THEN
        v_counterpart := CASE
          WHEN v_direction = 'out' THEN v_transfer_in_acct
          ELSE v_transfer_out_acct
        END;
      ELSE
        v_counterpart := NULL;
      END IF;
      v_leg_group := CASE WHEN v_kind IN ('transfer', 'fee') THEN v_group_id ELSE NULL END;

      v_plan_leg := v_plan_leg || jsonb_build_object(
        'linked_existing', v_linked_existing,
        'effective_cf_id', v_effective_cf_id,
        'existing_import_cf_id', v_existing_import_cf_id,
        'counterpart_account_id', v_counterpart,
        'group_id', v_leg_group
      );
      v_legs_plan := jsonb_set(v_legs_plan, ARRAY[v_i::text], v_plan_leg, false);
    END LOOP;
  END IF;

  -- Canonical plan signatures.
  v_plan_legs_sig := COALESCE((
    SELECT jsonb_agg(obj ORDER BY leg_key)
    FROM (
      SELECT l->>'key' AS leg_key, CASE
        WHEN COALESCE((l->>'linked_existing')::boolean, false) THEN
          jsonb_build_object(
            'key', l->>'key',
            'linked_existing', true,
            'link_target', l->>'effective_cf_id',
            'main_category', l->>'main_category',
            'sub_category', l->>'sub_category'
          ) || CASE WHEN l->>'kind' IN ('transfer', 'fee') THEN
            jsonb_build_object(
              'group_id', l->>'group_id',
              'counterpart_account_id', l->>'counterpart_account_id'
            ) ELSE '{}'::jsonb END
        ELSE
          jsonb_build_object(
            'key', l->>'key',
            'linked_existing', false,
            'account_id', l->>'account_id',
            'income', private.wallet_import_num_key((l->>'income')::numeric),
            'expense', private.wallet_import_num_key((l->>'expense')::numeric),
            'main_category', l->>'main_category',
            'sub_category', l->>'sub_category',
            'counterpart_account_id', l->>'counterpart_account_id',
            'group_id', l->>'group_id',
            'date', private.wallet_import_ts_key((l->>'date')::timestamptz),
            'description', l->>'description'
          )
      END AS obj
      FROM jsonb_array_elements(v_legs_plan) l
    ) s
  ), '[]'::jsonb);

  v_plan_unit_sig := CASE
    WHEN v_unit_present THEN jsonb_build_object(
      'unit_account_id', v_unit_account_id::text,
      'amount', v_unit_amount_big::text,
      'occurred_at', private.wallet_import_ts_key(v_unit_occurred),
      'description', v_unit_description
    )
    ELSE NULL
  END;

  IF v_has_existing THEN
    SELECT count(*) INTO v_existing_link_count
    FROM public.wallet_import_links l
    WHERE l.record_id = v_existing.id;

    SELECT COALESCE(jsonb_agg(obj ORDER BY leg_key), '[]'::jsonb)
      INTO v_existing_legs_sig
    FROM (
      SELECT l.leg_key, CASE
        WHEN l.linked_existing THEN
          jsonb_build_object(
            'key', l.leg_key,
            'linked_existing', true,
            'link_target', l.cash_flow_id::text,
            'main_category', cf.main_category,
            'sub_category', cf.sub_category
          ) || CASE WHEN l.leg_key IN ('transfer_out', 'transfer_in', 'fee') THEN
            jsonb_build_object(
              'group_id', cf.transfer_group_id::text,
              'counterpart_account_id', cf.counterpart_account_id::text
            ) ELSE '{}'::jsonb END
        ELSE
          jsonb_build_object(
            'key', l.leg_key,
            'linked_existing', false,
            'account_id', cf.account_id::text,
            'income', private.wallet_import_num_key(cf.income),
            'expense', private.wallet_import_num_key(cf.expense),
            'main_category', cf.main_category,
            'sub_category', cf.sub_category,
            'counterpart_account_id', cf.counterpart_account_id::text,
            'group_id', cf.transfer_group_id::text,
            'date', private.wallet_import_ts_key(cf.date),
            'description', cf.description
          )
      END AS obj
      FROM public.wallet_import_links l
      JOIN public.cash_flow cf ON cf.id = l.cash_flow_id
      WHERE l.record_id = v_existing.id
    ) s;

    SELECT ule.id, jsonb_build_object(
      'unit_account_id', ule.unit_account_id::text,
      'amount', ule.amount::text,
      'occurred_at', private.wallet_import_ts_key(ule.occurred_at),
      'description', ule.description
    )
      INTO v_existing_unit_id, v_existing_unit_sig
    FROM public.unit_ledger_entries ule
    WHERE ule.record_id = v_existing.id;

    v_merged_raw := private.wallet_import_merge_raw(v_existing.raw, v_raw, false);
    v_new_external := COALESCE(v_external_id, v_existing.external_id);
    v_new_sha := COALESCE(v_sha, v_existing.file_sha256);
    v_new_evidence := COALESCE(v_evidence, v_existing.evidence_path);
    v_new_occurred := COALESCE(v_occurred, v_existing.occurred_at);
    v_enriched := (v_merged_raw IS DISTINCT FROM v_existing.raw)
      OR (v_new_external IS DISTINCT FROM v_existing.external_id)
      OR (v_new_sha IS DISTINCT FROM v_existing.file_sha256)
      OR (v_new_evidence IS DISTINCT FROM v_existing.evidence_path)
      OR (v_new_occurred IS DISTINCT FROM v_existing.occurred_at);

    IF p_expected_revision IS NOT NULL THEN
      IF p_expected_revision <> v_existing.revision THEN
        v_same_plan := CASE
          WHEN v_status = 'posted' THEN
            v_existing.status = 'posted'
            AND v_existing_legs_sig = v_plan_legs_sig
            AND v_existing_unit_sig IS NOT DISTINCT FROM v_plan_unit_sig
          ELSE
            v_existing.status = v_status
            AND v_existing_link_count = 0
            AND v_existing_unit_sig IS NULL
            AND v_existing.review_reasons IS NOT DISTINCT FROM v_reasons
            AND v_existing.overrides = v_overrides
        END;
        IF v_same_plan THEN
          RETURN jsonb_build_object(
            'recordId', v_existing.id,
            'revision', v_existing.revision,
            'result', 'replayed',
            'status', v_existing.status,
            'links', private.wallet_import_links_json(v_existing.id),
            'unitEntryId', v_existing_unit_id
          );
        END IF;
        RAISE EXCEPTION 'wallet_import_stale' USING ERRCODE = 'P0001';
      END IF;

      v_result := 'replaced';
      v_do_apply := true;
      v_update_overrides := true;
      v_merged_raw := private.wallet_import_merge_raw(v_existing.raw, v_raw, true);
      v_new_external := COALESCE(v_external_id, v_existing.external_id);
      v_new_sha := COALESCE(v_sha, v_existing.file_sha256);
      v_new_evidence := COALESCE(v_evidence, v_existing.evidence_path);
      v_new_occurred := COALESCE(v_occurred, v_existing.occurred_at);
      v_status_out := v_status;
      v_revision := v_existing.revision + 1;
    ELSIF v_existing.status = 'needs_review'
          AND v_status = 'posted'
          AND v_existing_link_count = 0
          AND v_existing_unit_id IS NULL THEN
      v_result := 'resolved';
      v_do_apply := true;
      v_update_overrides := true;
      v_status_out := 'posted';
      v_revision := v_existing.revision + 1;
    ELSIF v_existing.status = 'needs_review' THEN
      v_changed := v_enriched
        OR (v_overrides IS DISTINCT FROM v_existing.overrides)
        OR (v_status IS DISTINCT FROM v_existing.status)
        OR (v_reasons IS DISTINCT FROM v_existing.review_reasons);
      IF v_changed THEN
        v_result := 'enriched';
        v_update_overrides := true;
        v_merged_raw := private.wallet_import_merge_raw(v_existing.raw, v_raw, false);
        v_new_external := COALESCE(v_external_id, v_existing.external_id);
        v_new_sha := COALESCE(v_sha, v_existing.file_sha256);
        v_new_evidence := COALESCE(v_evidence, v_existing.evidence_path);
        v_new_occurred := COALESCE(v_occurred, v_existing.occurred_at);
        v_status_out := v_status;
        v_revision := v_existing.revision + 1;
      ELSE
        RETURN jsonb_build_object(
          'recordId', v_existing.id,
          'revision', v_existing.revision,
          'result', 'replayed',
          'status', v_existing.status,
          'links', private.wallet_import_links_json(v_existing.id),
          'unitEntryId', v_existing_unit_id
        );
      END IF;
    ELSE
      -- posted / evidence_only without an explicit revision never changes plan.
      IF v_enriched THEN
        UPDATE public.wallet_import_records
        SET raw = v_merged_raw,
            external_id = v_new_external,
            file_sha256 = v_new_sha,
            evidence_path = v_new_evidence,
            occurred_at = v_new_occurred,
            revision = revision + 1
        WHERE id = v_existing.id;
        RETURN jsonb_build_object(
          'recordId', v_existing.id,
          'revision', v_existing.revision + 1,
          'result', 'enriched',
          'status', v_existing.status,
          'links', private.wallet_import_links_json(v_existing.id),
          'unitEntryId', v_existing_unit_id
        );
      END IF;
      RETURN jsonb_build_object(
        'recordId', v_existing.id,
        'revision', v_existing.revision,
        'result', 'replayed',
        'status', v_existing.status,
        'links', private.wallet_import_links_json(v_existing.id),
        'unitEntryId', v_existing_unit_id
      );
    END IF;
  ELSE
    v_result := 'created';
    v_do_apply := true;
    v_update_overrides := true;
    v_merged_raw := v_raw;
    v_new_external := v_external_id;
    v_new_sha := v_sha;
    v_new_evidence := v_evidence;
    v_new_occurred := v_occurred;
    v_status_out := v_status;
    v_revision := 1;
  END IF;

  -- Persist the record row before applying legs.
  IF NOT v_has_existing THEN
    INSERT INTO public.wallet_import_records (
      user_id, source, external_id, file_sha256, evidence_path, raw, overrides,
      occurred_at, status, review_reasons, revision
    ) VALUES (
      p_user_id, v_source, v_external_id, v_sha, v_evidence, v_raw, v_overrides,
      v_occurred, v_status, v_reasons, 1
    )
    RETURNING id INTO v_record_id;
  ELSE
    UPDATE public.wallet_import_records
    SET external_id = v_new_external,
        file_sha256 = v_new_sha,
        evidence_path = v_new_evidence,
        raw = v_merged_raw,
        overrides = CASE WHEN v_update_overrides THEN v_overrides ELSE overrides END,
        occurred_at = v_new_occurred,
        status = v_status_out,
        review_reasons = v_reasons,
        revision = v_revision
    WHERE id = v_existing.id;
    v_record_id := v_existing.id;
  END IF;

  IF v_do_apply THEN
    -- Unlink/delete old legs. Surviving import-created legs are remembered so
    -- their cash_flow id can be updated in place; linked statement rows are
    -- restored from prior before being detached.
    IF v_has_existing THEN
      FOR v_old_link IN
        SELECT l.*
        FROM public.wallet_import_links l
        WHERE l.record_id = v_record_id
      LOOP
        IF v_old_link.linked_existing THEN
          PERFORM private.restore_wallet_import_cash_flow(
            v_old_link.cash_flow_id, v_old_link.prior
          );
          DELETE FROM public.wallet_import_links
          WHERE record_id = v_old_link.record_id AND leg_key = v_old_link.leg_key;
        ELSE
          IF EXISTS (
            SELECT 1 FROM jsonb_array_elements(v_legs_plan) p
            WHERE p->>'key' = v_old_link.leg_key
              AND NOT COALESCE((p->>'linked_existing')::boolean, false)
          ) THEN
            v_reuse_keys := array_append(v_reuse_keys, v_old_link.leg_key);
            v_reuse_ids := array_append(v_reuse_ids, v_old_link.cash_flow_id);
            DELETE FROM public.wallet_import_links
            WHERE record_id = v_old_link.record_id AND leg_key = v_old_link.leg_key;
          ELSE
            DELETE FROM public.wallet_import_links
            WHERE record_id = v_old_link.record_id AND leg_key = v_old_link.leg_key;
            DELETE FROM public.cash_flow
            WHERE id = v_old_link.cash_flow_id AND user_id = p_user_id;
          END IF;
        END IF;
      END LOOP;
    END IF;

    -- Apply planned legs.
    FOR v_i IN 0 .. jsonb_array_length(v_legs_plan) - 1 LOOP
      v_plan_leg := v_legs_plan -> v_i;
      v_leg_key := v_plan_leg->>'key';
      v_kind := v_plan_leg->>'kind';
      v_direction := v_plan_leg->>'direction';
      v_account_id := (v_plan_leg->>'account_id')::uuid;
      v_account_name := v_plan_leg->>'account_name';
      v_leg_date := (v_plan_leg->>'date')::timestamptz;
      v_income := (v_plan_leg->>'income')::numeric;
      v_expense := (v_plan_leg->>'expense')::numeric;
      v_main := v_plan_leg->>'main_category';
      v_sub := v_plan_leg->>'sub_category';
      v_desc := v_plan_leg->>'description';
      v_counterpart := NULLIF(v_plan_leg->>'counterpart_account_id', '')::uuid;
      v_leg_group := NULLIF(v_plan_leg->>'group_id', '')::uuid;

      IF COALESCE((v_plan_leg->>'linked_existing')::boolean, false) THEN
        v_target_cf_id := (v_plan_leg->>'effective_cf_id')::uuid;
        SELECT * INTO v_cf
        FROM public.cash_flow cf
        WHERE cf.id = v_target_cf_id AND cf.user_id = p_user_id
        FOR UPDATE;
        IF NOT FOUND OR NOT private.wallet_import_leg_matches(
          v_cf, v_account_id, v_direction, (v_plan_leg->>'amount')::numeric, v_leg_date
        ) THEN
          RAISE EXCEPTION 'wallet_import_link_invalid' USING ERRCODE = 'P0001';
        END IF;
        v_prior := jsonb_build_object(
          'main_category', v_cf.main_category,
          'sub_category', v_cf.sub_category,
          'transfer_group_id', v_cf.transfer_group_id,
          'counterpart_account_id', v_cf.counterpart_account_id
        );
        INSERT INTO public.wallet_import_links (
          record_id, user_id, cash_flow_id, leg_key, linked_existing, prior
        ) VALUES (
          v_record_id, p_user_id, v_target_cf_id, v_leg_key, true, v_prior
        );
        UPDATE public.cash_flow
        SET main_category = v_main,
            sub_category = v_sub,
            transfer_group_id = CASE
              WHEN v_kind IN ('transfer', 'fee') THEN v_leg_group
              ELSE transfer_group_id
            END,
            counterpart_account_id = CASE
              WHEN v_kind = 'transfer' THEN v_counterpart
              WHEN v_kind = 'fee' THEN NULL
              ELSE counterpart_account_id
            END
        WHERE id = v_target_cf_id AND user_id = p_user_id;
      ELSE
        v_reuse_idx := array_position(v_reuse_keys, v_leg_key);
        IF v_reuse_idx IS NOT NULL THEN
          v_target_cf_id := v_reuse_ids[v_reuse_idx];
          UPDATE public.cash_flow
          SET account_id = v_account_id,
              counterpart_account_id = v_counterpart,
              transfer_group_id = v_leg_group,
              date = v_leg_date,
              transaction_time = v_leg_date,
              income = v_income,
              expense = v_expense,
              main_category = v_main,
              sub_category = v_sub,
              description = v_desc,
              payment_method = v_account_name
          WHERE id = v_target_cf_id AND user_id = p_user_id;
          UPDATE public.wallet_import_links
          SET prior = NULL
          WHERE record_id = v_record_id AND leg_key = v_leg_key;
          INSERT INTO public.wallet_import_links (
            record_id, user_id, cash_flow_id, leg_key, linked_existing, prior
          ) VALUES (
            v_record_id, p_user_id, v_target_cf_id, v_leg_key, false, NULL
          );
        ELSE
          INSERT INTO public.cash_flow (
            user_id, account_id, counterpart_account_id, transfer_group_id,
            date, transaction_time, income, expense,
            main_category, sub_category, description, payment_method
          ) VALUES (
            p_user_id, v_account_id, v_counterpart, v_leg_group,
            v_leg_date, v_leg_date, v_income, v_expense,
            v_main, v_sub, v_desc, v_account_name
          )
          RETURNING id INTO v_target_cf_id;

          INSERT INTO public.wallet_import_links (
            record_id, user_id, cash_flow_id, leg_key, linked_existing, prior
          ) VALUES (
            v_record_id, p_user_id, v_target_cf_id, v_leg_key, false, NULL
          );
        END IF;
      END IF;
    END LOOP;

    -- Apply unit entry (one per record).
    IF v_unit_present THEN
      INSERT INTO public.unit_ledger_entries (
        user_id, unit_account_id, record_id, amount, occurred_at, description
      ) VALUES (
        p_user_id, v_unit_account_id, v_record_id, v_unit_amount_big,
        v_unit_occurred, v_unit_description
      )
      ON CONFLICT (record_id) DO UPDATE
        SET unit_account_id = EXCLUDED.unit_account_id,
            amount = EXCLUDED.amount,
            occurred_at = EXCLUDED.occurred_at,
            description = EXCLUDED.description
      RETURNING id INTO v_unit_entry_id;
    ELSE
      DELETE FROM public.unit_ledger_entries WHERE record_id = v_record_id;
      v_unit_entry_id := NULL;
    END IF;
  ELSE
    v_unit_entry_id := v_existing_unit_id;
  END IF;

  v_links_json := private.wallet_import_links_json(v_record_id);
  RETURN jsonb_build_object(
    'recordId', v_record_id,
    'revision', v_revision,
    'result', v_result,
    'status', v_status_out,
    'links', v_links_json,
    'unitEntryId', v_unit_entry_id
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.post_wallet_import_record(UUID, JSONB, JSONB, JSONB, INTEGER)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.post_wallet_import_record(UUID, JSONB, JSONB, JSONB, INTEGER)
  TO authenticated, service_role;

-- ------------------------------------------------------------------------------
-- 2. relink_wallet_import_cash_flow: carry receipt_id and overrides.links
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.relink_wallet_import_cash_flow()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_match_count INTEGER;
  v_replacement_count INTEGER;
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
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  SELECT count(*)
    INTO v_replacement_count
  FROM public.cash_flow cf
  WHERE cf.source_item_id IS NOT NULL
    AND cf.user_id = NEW.user_id
    AND cf.account_id IS NOT DISTINCT FROM v_old.account_id
    AND cf.income IS NOT DISTINCT FROM v_old.income
    AND cf.expense IS NOT DISTINCT FROM v_old.expense
    AND (cf.date AT TIME ZONE 'Asia/Jakarta')::date
        = (v_old.date AT TIME ZONE 'Asia/Jakarta')::date;

  IF v_replacement_count <> 1 THEN
    RETURN NULL;
  END IF;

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

  UPDATE public.wallet_import_records r
  SET overrides = jsonb_set(
        r.overrides,
        ARRAY['links', v_link.leg_key],
        to_jsonb(NEW.id::text),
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
      receipt_id = COALESCE(v_old.receipt_id, NEW.receipt_id)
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
