-- ==============================================================================
-- Migration: 20261225000001_scan_idempotency_and_atomic_writes.sql
-- Description (ADR-099):
--   * Idempotency keys for scan saves: receipts/bank_statements carry a
--     caller-generated request_id (UUID) plus a SHA-256 request fingerprint.
--     (user_id, request_id) is unique, so a retry returns the committed row
--     instead of inserting twice. A reused key with a different fingerprint is
--     rejected with 23505 without any write.
--   * Atomic writes: save_receipt_with_items() persists the receipt header and
--     its items in one transaction; save_bank_statement_with_items() persists
--     the statement, its items (which trigger cash_flow sync) and removes
--     superseded statements in the same transaction.
--   * Both RPCs are SECURITY DEFINER, require the caller to be the owner (or
--     service_role), require vault membership for authenticated callers and
--     reject file_path values outside the owner's storage folder.
-- ==============================================================================

ALTER TABLE public.receipts
  ADD COLUMN IF NOT EXISTS request_id UUID,
  ADD COLUMN IF NOT EXISTS request_fingerprint TEXT;

ALTER TABLE public.bank_statements
  ADD COLUMN IF NOT EXISTS request_id UUID,
  ADD COLUMN IF NOT EXISTS request_fingerprint TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS receipts_user_request_unique
  ON public.receipts(user_id, request_id)
  WHERE request_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS bank_statements_user_request_unique
  ON public.bank_statements(user_id, request_id)
  WHERE request_id IS NOT NULL;

-- ------------------------------------------------------------------------------
-- Generic canonical owner-folder storage key check (shared by both RPCs).
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.is_owned_storage_object_key(p_name TEXT, p_owner UUID)
RETURNS BOOLEAN
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT p_name IS NOT NULL
     AND p_owner IS NOT NULL
     AND p_name LIKE p_owner::text || '/%'
     AND length(p_name) > length(p_owner::text) + 1
     AND p_name !~ '(^|/)\.{1,2}(/|$)'
     AND p_name !~ '//'
     AND p_name !~ '[\\%]';
$$;

REVOKE EXECUTE ON FUNCTION private.is_owned_storage_object_key(TEXT, UUID)
  FROM PUBLIC, anon, authenticated;

-- ------------------------------------------------------------------------------
-- Receipt + receipt_items atomic write with idempotency.
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.save_receipt_with_items(
  p_user_id UUID,
  p_request_id UUID,
  p_request_fingerprint TEXT,
  p_receipt JSONB,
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
  v_existing public.receipts%ROWTYPE;
  v_receipt public.receipts%ROWTYPE;
  v_file_path TEXT;
  v_account_id UUID;
  v_account_status TEXT;
  v_bank_statement_item_id UUID;
  v_item JSONB;
  v_qty NUMERIC;
  v_price NUMERIC;
  v_items_array JSONB := '[]'::jsonb;
  v_item_id UUID;
BEGIN
  SELECT auth.role(), auth.uid() INTO v_caller_role, v_caller_uid;
  IF v_caller_role IS DISTINCT FROM 'service_role' THEN
    IF v_caller_uid IS NULL OR v_caller_uid <> p_user_id THEN
      RAISE EXCEPTION 'Access denied: cannot save a receipt for another user'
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
  IF p_receipt IS NULL OR jsonb_typeof(p_receipt) <> 'object' THEN
    RAISE EXCEPTION 'receipt payload must be a JSON object'
      USING ERRCODE = '22023';
  END IF;
  IF p_items IS NOT NULL AND jsonb_typeof(p_items) <> 'array' THEN
    RAISE EXCEPTION 'receipt items payload must be a JSON array'
      USING ERRCODE = '22023';
  END IF;

  -- Serialize concurrent retries for the same owner + request key.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(p_user_id::text || ':' || p_request_id::text, 0)
  );

  SELECT * INTO v_existing
  FROM public.receipts r
  WHERE r.user_id = p_user_id
    AND r.request_id = p_request_id;

  IF FOUND THEN
    IF v_existing.request_fingerprint IS DISTINCT FROM p_request_fingerprint THEN
      RAISE EXCEPTION 'request_id was already used with a different payload'
        USING ERRCODE = '23505';
    END IF;
    RETURN jsonb_build_object(
      'receipt', to_jsonb(v_existing),
      'created', false
    );
  END IF;

  v_file_path := NULLIF(p_receipt->>'file_path', '');
  IF v_file_path IS NOT NULL AND NOT private.is_owned_storage_object_key(v_file_path, p_user_id) THEN
    RAISE EXCEPTION 'file_path must be a canonical storage object key under the owner folder'
      USING ERRCODE = '42501';
  END IF;

  v_account_id := NULLIF(p_receipt->>'account_id', '')::UUID;
  IF v_account_id IS NOT NULL THEN
    SELECT a.status INTO v_account_status
    FROM public.accounts a
    WHERE a.id = v_account_id
      AND a.user_id = p_user_id;
    IF v_account_status IS NULL THEN
      RAISE EXCEPTION 'account_id must reference an account owned by the receipt user'
        USING ERRCODE = '42501';
    END IF;
    IF v_account_status <> 'active' THEN
      RAISE EXCEPTION 'account_id must reference an active account'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  v_bank_statement_item_id := NULLIF(p_receipt->>'bank_statement_item_id', '')::UUID;
  IF v_bank_statement_item_id IS NOT NULL AND NOT EXISTS (
    SELECT 1
    FROM public.bank_statement_items bsi
    JOIN public.bank_statements bs ON bs.id = bsi.statement_id
    WHERE bsi.id = v_bank_statement_item_id
      AND bs.user_id = p_user_id
  ) THEN
    RAISE EXCEPTION 'bank_statement_item_id must reference a statement item owned by the receipt user'
      USING ERRCODE = '42501';
  END IF;

  IF NULLIF(btrim(p_receipt->>'store_name'), '') IS NULL THEN
    RAISE EXCEPTION 'store_name is required'
      USING ERRCODE = '23502';
  END IF;

  INSERT INTO public.receipts (
    user_id,
    request_id,
    request_fingerprint,
    type,
    store_name,
    store_address,
    date,
    total_price,
    payment_method,
    account_id,
    amount_paid,
    change,
    atm_id,
    transaction_type,
    fee,
    file_path,
    bank_statement_item_id
  ) VALUES (
    p_user_id,
    p_request_id,
    p_request_fingerprint,
    COALESCE(NULLIF(p_receipt->>'type', ''), 'shopping'),
    p_receipt->>'store_name',
    NULLIF(p_receipt->>'store_address', ''),
    COALESCE((p_receipt->>'date')::TIMESTAMPTZ, now()),
    COALESCE((p_receipt->>'total_price')::NUMERIC, 0),
    NULLIF(p_receipt->>'payment_method', ''),
    v_account_id,
    NULLIF(p_receipt->>'amount_paid', '')::NUMERIC,
    NULLIF(p_receipt->>'change', '')::NUMERIC,
    NULLIF(p_receipt->>'atm_id', ''),
    NULLIF(p_receipt->>'transaction_type', ''),
    COALESCE((p_receipt->>'fee')::NUMERIC, 0),
    v_file_path,
    v_bank_statement_item_id
  )
  RETURNING * INTO v_receipt;

  IF p_items IS NOT NULL THEN
    FOR v_item IN SELECT * FROM jsonb_array_elements(p_items)
    LOOP
      IF NULLIF(btrim(v_item->>'product_name'), '') IS NULL THEN
        RAISE EXCEPTION 'receipt item product_name is required'
          USING ERRCODE = '23502';
      END IF;
      v_qty := (v_item->>'quantity')::NUMERIC;
      v_price := (v_item->>'price')::NUMERIC;
      IF v_qty IS NULL OR v_qty <= 0 THEN
        RAISE EXCEPTION 'receipt item quantity must be greater than zero'
          USING ERRCODE = '23514';
      END IF;
      IF v_price IS NULL OR v_price < 0 THEN
        RAISE EXCEPTION 'receipt item price cannot be negative'
          USING ERRCODE = '23514';
      END IF;

      INSERT INTO public.receipts_items (receipt_id, product_name, quantity, price)
      VALUES (v_receipt.id, v_item->>'product_name', v_qty, v_price)
      RETURNING id INTO v_item_id;

      v_items_array := v_items_array || jsonb_build_object(
        'id', v_item_id,
        'receipt_id', v_receipt.id,
        'product_name', v_item->>'product_name',
        'quantity', v_qty,
        'price', v_price
      );
    END LOOP;
  END IF;

  RETURN jsonb_build_object(
    'receipt', to_jsonb(v_receipt),
    'created', true,
    'items', v_items_array
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.save_receipt_with_items(UUID, UUID, TEXT, JSONB, JSONB)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_receipt_with_items(UUID, UUID, TEXT, JSONB, JSONB)
  TO authenticated, service_role;

-- ------------------------------------------------------------------------------
-- Bank statement + items + superseded statement removal atomic write.
-- ------------------------------------------------------------------------------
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
  v_existing public.bank_statements%ROWTYPE;
  v_stmt public.bank_statements%ROWTYPE;
  v_account_id UUID;
  v_account_status TEXT;
  v_account_display_name TEXT;
  v_account_type TEXT;
  v_bank_name TEXT;
  v_period DATE;
  v_file_path TEXT;
  v_replace_ids JSONB;
  v_replace_id_text TEXT;
  v_replace_id UUID;
  v_deleted INTEGER;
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

  SELECT * INTO v_existing
  FROM public.bank_statements bs
  WHERE bs.user_id = p_user_id
    AND bs.request_id = p_request_id;

  IF FOUND THEN
    IF v_existing.request_fingerprint IS DISTINCT FROM p_request_fingerprint THEN
      RAISE EXCEPTION 'request_id was already used with a different payload'
        USING ERRCODE = '23505';
    END IF;
    RETURN jsonb_build_object(
      'statement_id', v_existing.id,
      'account_id', v_existing.account_id,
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

  v_replace_ids := COALESCE(p_statement->'replace_statement_ids', '[]'::jsonb);
  IF jsonb_typeof(v_replace_ids) <> 'array' THEN
    RAISE EXCEPTION 'replace_statement_ids must be a JSON array'
      USING ERRCODE = '22023';
  END IF;

  FOR v_replace_id_text IN SELECT jsonb_array_elements_text(v_replace_ids)
  LOOP
    v_replace_id := v_replace_id_text::UUID;
    DELETE FROM public.bank_statements bs
    WHERE bs.id = v_replace_id
      AND bs.user_id = p_user_id;
    GET DIAGNOSTICS v_deleted = ROW_COUNT;
    IF v_deleted = 0 THEN
      RAISE EXCEPTION 'replace_statement_ids must reference statements owned by the caller'
        USING ERRCODE = '42501';
    END IF;
  END LOOP;

  IF EXISTS (
    SELECT 1 FROM public.bank_statements bs
    WHERE bs.account_id = v_account_id
      AND bs.statement_period = v_period
  ) THEN
    RAISE EXCEPTION 'a statement already exists for this account and period'
      USING ERRCODE = '23505';
  END IF;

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
    'items', v_items_array
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.save_bank_statement_with_items(UUID, UUID, TEXT, JSONB, JSONB)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_bank_statement_with_items(UUID, UUID, TEXT, JSONB, JSONB)
  TO authenticated, service_role;
