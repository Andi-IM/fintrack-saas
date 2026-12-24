-- ADR-105: statement coverage replacement runs inside the save transaction.
-- Same signature as 20261227000001, so deployed grants are preserved.

CREATE OR REPLACE FUNCTION public.save_bank_statement_with_items(
  p_user_id UUID,
  p_request_id UUID,
  p_request_fingerprint TEXT,
  p_statement JSONB,
  p_items JSONB DEFAULT '[]'::jsonb
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_caller_role TEXT;
  v_caller_uid UUID;
  v_op public.scan_request_ops%ROWTYPE;
  v_stmt public.bank_statements%ROWTYPE;
  v_account_id UUID;
  v_account_status TEXT;
  v_account_display_name TEXT;
  v_account_type TEXT;
  v_bank_name TEXT;
  v_period DATE;
  v_file_path TEXT;
  v_cov_start DATE;
  v_cov_end DATE;
  v_candidate_paths JSONB;
  v_candidate_path TEXT;
  v_unreferenced_paths JSONB := '[]'::jsonb;
  v_item JSONB;
  v_amount NUMERIC;
  v_item_id UUID;
  v_cash_flow_id UUID;
  v_items_array JSONB := '[]'::jsonb;
BEGIN
  SELECT auth.role(), auth.uid() INTO v_caller_role, v_caller_uid;
  IF v_caller_role IS DISTINCT FROM 'service_role' THEN
    IF v_caller_uid IS NULL OR v_caller_uid <> p_user_id THEN
      RAISE EXCEPTION 'Access denied: cannot create bank statement for another user'
        USING ERRCODE = '42501';
    END IF;
    IF NOT private.is_vault_member() THEN
      RAISE EXCEPTION 'Access denied: not a FinTrack vault member'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF p_user_id IS NULL OR p_request_id IS NULL THEN
    RAISE EXCEPTION 'user id and request id are required'
      USING ERRCODE = '22004';
  END IF;
  IF p_request_fingerprint IS NULL OR p_request_fingerprint !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'request fingerprint must be a SHA-256 hex digest'
      USING ERRCODE = '22023';
  END IF;
  IF p_statement IS NULL OR jsonb_typeof(p_statement) <> 'object' THEN
    RAISE EXCEPTION 'statement payload must be a JSON object'
      USING ERRCODE = '22023';
  END IF;
  IF p_items IS NOT NULL AND jsonb_typeof(p_items) <> 'array' THEN
    RAISE EXCEPTION 'statement items payload must be a JSON array'
      USING ERRCODE = '22023';
  END IF;

  -- Serialize concurrent retries for the same owner + request key.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(p_user_id::text || ':' || p_request_id::text, 0)
  );

  SELECT * INTO v_op
  FROM public.scan_request_ops o
  WHERE o.user_id = p_user_id
    AND o.kind = 'bank_statement'
    AND o.request_id = p_request_id;

  IF FOUND THEN
    IF v_op.fingerprint IS DISTINCT FROM p_request_fingerprint THEN
      RAISE EXCEPTION 'request_id was already used with a different payload'
        USING ERRCODE = '23505';
    END IF;
    SELECT bs.account_id INTO v_account_id
    FROM public.bank_statements bs
    WHERE bs.id = v_op.statement_id;
    RETURN jsonb_build_object(
      'statement_id', v_op.statement_id,
      'account_id', v_account_id,
      'created', false,
      'items', '[]'::jsonb
    );
  END IF;

  v_account_id := NULLIF(p_statement->>'account_id', '')::UUID;
  IF v_account_id IS NULL THEN
    RAISE EXCEPTION 'account_id is required for new bank statements; select or create the bank account during review'
      USING ERRCODE = '23502';
  END IF;

  SELECT a.display_name, a.status, a.type
    INTO v_account_display_name, v_account_status, v_account_type
  FROM public.accounts a
  WHERE a.id = v_account_id
    AND a.user_id = p_user_id;

  IF v_account_display_name IS NULL OR v_account_type IS DISTINCT FROM 'bank' THEN
    RAISE EXCEPTION 'account_id must reference an active bank account owned by the statement user'
      USING ERRCODE = '42501';
  END IF;
  IF v_account_status IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'account_id must reference an active bank account owned by the statement user'
      USING ERRCODE = '42501';
  END IF;

  v_period := NULLIF(p_statement->>'statement_period', '')::DATE;
  IF v_period IS NULL THEN
    RAISE EXCEPTION 'statement_period is required'
      USING ERRCODE = '23502';
  END IF;

  v_file_path := NULLIF(p_statement->>'file_path', '');
  IF v_file_path IS NULL OR NOT private.is_owned_storage_object_key(v_file_path, p_user_id) THEN
    RAISE EXCEPTION 'file_path must be a canonical storage object key under the owner folder'
      USING ERRCODE = '42501';
  END IF;

  -- Serialize saves per account, then apply superseded-statement removal and
  -- duplicate detection inside the same transaction as the insert.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(p_user_id::text || ':' || v_account_id::text || ':statements', 0)
  );

  IF EXISTS (
    SELECT 1 FROM public.bank_statements bs
    WHERE bs.account_id = v_account_id
      AND bs.statement_period = v_period
  ) THEN
    RAISE EXCEPTION 'a statement already exists for this account and period'
      USING ERRCODE = '23505';
  END IF;

  -- Covered months are the upload's coverage range (first day of each month).
  -- Stored periods are single months, so a covered row is one inside the range;
  -- the exact-period row was rejected above.
  v_cov_start := COALESCE(NULLIF(p_statement->>'coverage_start', '')::DATE, v_period);
  v_cov_end := COALESCE(NULLIF(p_statement->>'coverage_end', '')::DATE, v_period);
  IF v_cov_start > v_period OR v_cov_end < v_period OR v_cov_start > v_cov_end THEN
    RAISE EXCEPTION 'coverage range must contain the statement period'
      USING ERRCODE = '22023';
  END IF;

  SELECT COALESCE(jsonb_agg(DISTINCT bs.file_path), '[]'::jsonb) INTO v_candidate_paths
  FROM public.bank_statements bs
  WHERE bs.user_id = p_user_id
    AND bs.account_id = v_account_id
    AND bs.statement_period BETWEEN v_cov_start AND v_cov_end;

  DELETE FROM public.bank_statements bs
  WHERE bs.user_id = p_user_id
    AND bs.account_id = v_account_id
    AND bs.statement_period BETWEEN v_cov_start AND v_cov_end;

  -- Report only files no longer referenced after the delete; the caller removes them after commit.
  FOR v_candidate_path IN SELECT jsonb_array_elements_text(v_candidate_paths)
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM public.bank_statements r WHERE r.file_path = v_candidate_path
    ) THEN
      v_unreferenced_paths := v_unreferenced_paths || to_jsonb(v_candidate_path);
    END IF;
  END LOOP;

  v_bank_name := COALESCE(NULLIF(btrim(p_statement->>'bank_name'), ''), v_account_display_name);

  INSERT INTO public.bank_statements (
    user_id,
    request_id,
    request_fingerprint,
    account_id,
    bank_name,
    statement_period,
    opening_balance,
    closing_balance,
    file_path,
    total_items,
    metadata
  ) VALUES (
    p_user_id,
    p_request_id,
    p_request_fingerprint,
    v_account_id,
    v_bank_name,
    v_period,
    COALESCE((p_statement->>'opening_balance')::NUMERIC, 0),
    COALESCE((p_statement->>'closing_balance')::NUMERIC, 0),
    v_file_path,
    COALESCE(
      NULLIF(p_statement->>'total_items', '')::INTEGER,
      jsonb_array_length(COALESCE(p_items, '[]'::jsonb))
    ),
    '{}'::jsonb
  )
  RETURNING * INTO v_stmt;

  INSERT INTO public.scan_request_ops (user_id, kind, request_id, fingerprint, statement_id)
  VALUES (p_user_id, 'bank_statement', p_request_id, p_request_fingerprint, v_stmt.id);

  IF p_items IS NOT NULL THEN
    FOR v_item IN SELECT * FROM jsonb_array_elements(p_items)
    LOOP
      v_amount := (v_item->>'amount')::NUMERIC;
      IF v_amount IS NULL OR v_amount <= 0 THEN
        RAISE EXCEPTION 'statement item amount must be greater than zero'
          USING ERRCODE = '23514';
      END IF;

      INSERT INTO public.bank_statement_items (
        statement_id,
        date,
        description,
        amount,
        type,
        category,
        balance,
        metadata
      ) VALUES (
        v_stmt.id,
        COALESCE((v_item->>'date')::TIMESTAMPTZ, now()),
        COALESCE(NULLIF(v_item->>'description', ''), 'Transaksi'),
        v_amount,
        CASE WHEN (v_item->>'type') IN ('income', 'CR') THEN 'income' ELSE 'expense' END,
        COALESCE(NULLIF(v_item->>'category', ''), 'Other'),
        CASE
          WHEN v_item ? 'balance' AND (v_item->>'balance') IS NOT NULL
            THEN (v_item->>'balance')::NUMERIC
          ELSE 0
        END,
        CASE
          WHEN v_item ? 'metadata' AND jsonb_typeof(v_item->'metadata') = 'object'
            THEN v_item->'metadata'
          ELSE '{}'::jsonb
        END
      )
      RETURNING id, cash_flow_id INTO v_item_id, v_cash_flow_id;

      v_items_array := v_items_array || jsonb_build_object(
        'id', v_item_id,
        'statement_id', v_stmt.id,
        'date', (v_item->>'date'),
        'description', COALESCE(NULLIF(v_item->>'description', ''), 'Transaksi'),
        'amount', v_amount,
        'type', CASE WHEN (v_item->>'type') IN ('income', 'CR') THEN 'income' ELSE 'expense' END,
        'category', COALESCE(NULLIF(v_item->>'category', ''), 'Other'),
        'balance', CASE
          WHEN v_item ? 'balance' AND (v_item->>'balance') IS NOT NULL
            THEN (v_item->>'balance')::NUMERIC
          ELSE 0
        END,
        'cash_flow_id', v_cash_flow_id
      );
    END LOOP;
  END IF;

  RETURN jsonb_build_object(
    'statement_id', v_stmt.id,
    'account_id', v_account_id,
    'created', true,
    'total_items', jsonb_array_length(v_items_array),
    'items', v_items_array,
    'replaced_file_paths', v_unreferenced_paths
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.save_bank_statement_with_items(UUID, UUID, TEXT, JSONB, JSONB)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_bank_statement_with_items(UUID, UUID, TEXT, JSONB, JSONB)
  TO authenticated, service_role;
