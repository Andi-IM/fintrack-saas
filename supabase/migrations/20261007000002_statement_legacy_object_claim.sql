-- ==============================================================================
-- Migration: 20261007000002_statement_legacy_object_claim.sql
-- Description (finding: statement-legacy-object-claim):
--   1. Replaces the storage.objects policies for bucket 'statements'
--      (previously from 20260707151200_fix_statements_bucket_policy.sql).
--      Access now requires EITHER a canonical UID-prefixed object key OR a
--      root-level legacy object whose storage owner UUID is the caller. A
--      mutable public.bank_statements.file_path row claim no longer grants
--      storage access. UPDATE gets an aligned WITH CHECK.
--   2. Enforces that new/changed public.bank_statements.file_path values are
--      canonical keys under the owner folder (trigger: applies to service_role
--      too). An unchanged stored path, including a verified legacy path, is
--      preserved.
--   3. Applies the same path contract to public.create_bank_statement_with_items.
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- Canonical storage key helper: <owner uuid>/<non-empty relative path>
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.is_owned_statement_object_key(p_name TEXT, p_owner UUID)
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

REVOKE EXECUTE ON FUNCTION private.is_owned_statement_object_key(TEXT, UUID) FROM PUBLIC, anon, authenticated;

-- ------------------------------------------------------------------------------
-- 1. statements bucket storage policies
-- ------------------------------------------------------------------------------
DROP POLICY IF EXISTS "Users can view own statements" ON storage.objects;
CREATE POLICY "Users can view own statements"
  ON storage.objects
  FOR SELECT
  TO authenticated
  USING (
    bucket_id = 'statements'
    AND (SELECT auth.uid()) IS NOT NULL
    AND (
      (
        name LIKE ((SELECT auth.uid())::text || '/%')
        AND length(name) > length((SELECT auth.uid())::text) + 1
        AND name !~ '(^|/)\.{1,2}(/|$)'
        AND name !~ '//'
        AND name !~ '[\\%]'
      )
      OR (
        position('/' in name) = 0
        AND owner = (SELECT auth.uid())
      )
    )
  );

DROP POLICY IF EXISTS "Users can upload own statements" ON storage.objects;
CREATE POLICY "Users can upload own statements"
  ON storage.objects
  FOR INSERT
  TO authenticated
  WITH CHECK (
    bucket_id = 'statements'
    AND (SELECT auth.uid()) IS NOT NULL
    AND name LIKE ((SELECT auth.uid())::text || '/%')
    AND length(name) > length((SELECT auth.uid())::text) + 1
    AND name !~ '(^|/)\.{1,2}(/|$)'
    AND name !~ '//'
    AND name !~ '[\\%]'
  );

DROP POLICY IF EXISTS "Users can update own statements" ON storage.objects;
CREATE POLICY "Users can update own statements"
  ON storage.objects
  FOR UPDATE
  TO authenticated
  USING (
    bucket_id = 'statements'
    AND (SELECT auth.uid()) IS NOT NULL
    AND (
      (
        name LIKE ((SELECT auth.uid())::text || '/%')
        AND length(name) > length((SELECT auth.uid())::text) + 1
        AND name !~ '(^|/)\.{1,2}(/|$)'
        AND name !~ '//'
        AND name !~ '[\\%]'
      )
      OR (
        position('/' in name) = 0
        AND owner = (SELECT auth.uid())
      )
    )
  )
  WITH CHECK (
    bucket_id = 'statements'
    AND (SELECT auth.uid()) IS NOT NULL
    AND name LIKE ((SELECT auth.uid())::text || '/%')
    AND length(name) > length((SELECT auth.uid())::text) + 1
    AND name !~ '(^|/)\.{1,2}(/|$)'
    AND name !~ '//'
    AND name !~ '[\\%]'
  );

DROP POLICY IF EXISTS "Users can delete own statements" ON storage.objects;
CREATE POLICY "Users can delete own statements"
  ON storage.objects
  FOR DELETE
  TO authenticated
  USING (
    bucket_id = 'statements'
    AND (SELECT auth.uid()) IS NOT NULL
    AND (
      (
        name LIKE ((SELECT auth.uid())::text || '/%')
        AND length(name) > length((SELECT auth.uid())::text) + 1
        AND name !~ '(^|/)\.{1,2}(/|$)'
        AND name !~ '//'
        AND name !~ '[\\%]'
      )
      OR (
        position('/' in name) = 0
        AND owner = (SELECT auth.uid())
      )
    )
  );

-- ------------------------------------------------------------------------------
-- 2. bank_statements.file_path write guard
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.enforce_bank_statement_file_path_ownership()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NEW.file_path IS NULL THEN
    RETURN NEW;
  END IF;

  -- Preserve an unchanged stored path (including verified legacy paths).
  IF TG_OP = 'UPDATE' AND NEW.file_path IS NOT DISTINCT FROM OLD.file_path THEN
    RETURN NEW;
  END IF;

  IF NOT private.is_owned_statement_object_key(NEW.file_path, NEW.user_id) THEN
    RAISE EXCEPTION 'bank_statements.file_path must be a canonical storage object key under the owner folder'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION private.enforce_bank_statement_file_path_ownership() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_enforce_bank_statement_file_path ON public.bank_statements;
CREATE TRIGGER trg_enforce_bank_statement_file_path
  BEFORE INSERT OR UPDATE ON public.bank_statements
  FOR EACH ROW EXECUTE FUNCTION private.enforce_bank_statement_file_path_ownership();

-- ------------------------------------------------------------------------------
-- 3. create_bank_statement_with_items: validate caller-supplied file_path
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_bank_statement_with_items(
  p_user_id uuid,
  p_bank_name text,
  p_statement_period date,
  p_opening_balance numeric DEFAULT 0,
  p_closing_balance numeric DEFAULT 0,
  p_total_items int DEFAULT NULL,
  p_file_path text DEFAULT NULL,
  p_items jsonb DEFAULT '[]'::jsonb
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
BEGIN
  SELECT auth.role(), auth.uid() INTO v_caller_role, v_caller_uid;
  IF v_caller_role IS DISTINCT FROM 'service_role' AND (v_caller_uid IS NULL OR v_caller_uid <> p_user_id) THEN
    RAISE EXCEPTION 'Access denied: cannot create bank statement for another user';
  END IF;

  IF v_caller_role IS DISTINCT FROM 'service_role' AND NOT private.is_vault_member() THEN
    RAISE EXCEPTION 'Access denied: not a FinTrack vault member' USING ERRCODE = '42501';
  END IF;

  v_total := COALESCE(p_total_items, jsonb_array_length(COALESCE(p_items, '[]'::jsonb)));

  IF p_file_path IS NULL OR length(p_file_path) = 0 THEN
    v_file_path := p_user_id::text || '/'
      || lower(regexp_replace(p_bank_name, '[^a-zA-Z0-9]+', '-', 'g'))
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
    bank_name,
    statement_period,
    opening_balance,
    closing_balance,
    file_path,
    total_items
  ) VALUES (
    p_user_id,
    p_bank_name,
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
          CASE WHEN (v_item->>'type') IN ('income', 'CR') THEN 'Pendapatan (Income)' ELSE 'Kebutuhan (Needs)' END
        ),
        CASE
          WHEN v_item ? 'metadata' AND jsonb_typeof(v_item->'metadata') = 'object' THEN v_item->'metadata'
          ELSE NULL
        END,
        CASE
          WHEN v_item ? 'balance' AND (v_item->>'balance') IS NOT NULL THEN (v_item->>'balance')::numeric
          ELSE NULL
        END
      ) RETURNING id, cash_flow_id INTO v_item_id, v_cash_flow_id;

      v_items_array := v_items_array || jsonb_build_object(
        'id', v_item_id,
        'statement_id', v_stmt_id,
        'date', (v_item->>'date'),
        'description', (v_item->>'description'),
        'amount', COALESCE((v_item->>'amount')::numeric, 0),
        'type', CASE WHEN (v_item->>'type') IN ('income', 'CR') THEN 'income' ELSE 'expense' END,
        'category', (v_item->>'category'),
        'balance', CASE WHEN v_item ? 'balance' AND (v_item->>'balance') IS NOT NULL THEN (v_item->>'balance')::numeric ELSE NULL END,
        'cash_flow_id', v_cash_flow_id
      );
    END LOOP;
  END IF;

  RETURN jsonb_build_object(
    'statement_id', v_stmt_id,
    'total_items', jsonb_array_length(v_items_array),
    'items', v_items_array
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.create_bank_statement_with_items(uuid, text, date, numeric, numeric, int, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_bank_statement_with_items(uuid, text, date, numeric, numeric, int, text, jsonb) TO authenticated, service_role;
