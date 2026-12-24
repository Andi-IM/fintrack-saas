-- ==============================================================================
-- supabase/tests/scan_request_ops.test.sql
-- pgTAP regression tests for ADR-105 (scan request ledger and idempotent saves).
-- Run with `supabase test db` against a disposable local database only.
-- Requires migrations 20261227000001 and 20261229000001.
-- ==============================================================================

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;

SELECT no_plan();

INSERT INTO auth.users (id, email) VALUES
  ('cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'scan-ops-a@example.com'),
  ('dddddddd-dddd-4ddd-8ddd-dddddddddddd', 'scan-ops-b@example.com');

INSERT INTO private.vault_members (user_id) VALUES
  ('cccccccc-cccc-4ccc-8ccc-cccccccccccc');

INSERT INTO public.accounts (
  id, user_id, type, institution_name, display_name, currency,
  opening_balance, opening_balance_at, metadata
) VALUES (
  '60000000-0000-4000-8000-000000000001',
  'cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'bank', 'BCA', 'BCA', 'IDR',
  0, '2026-01-01T00:00:00Z', '{}'::jsonb
);

-- Owner A saves a receipt with request key R1 (service_role bypasses vault).
SELECT set_config('request.jwt.claim.role', 'service_role', true);
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);

CREATE TEMP TABLE scan_ops_first ON COMMIT DROP AS
SELECT public.save_receipt_with_items(
  'cccccccc-cccc-4ccc-8ccc-cccccccccccc'::uuid,
  '70000000-0000-4000-8000-000000000001'::uuid,
  repeat('a', 64),
  '{"store_name":"Warung","total_price":15000,"file_path":"cccccccc-cccc-4ccc-8ccc-cccccccccccc/r1.jpg"}'::jsonb,
  '[{"product_name":"Nasi","quantity":1,"price":15000}]'::jsonb
) AS result;

SELECT is(
  (SELECT (result->>'created')::boolean FROM scan_ops_first),
  true,
  'first receipt save creates the row'
);

SELECT is(
  (SELECT count(*)::int FROM public.scan_request_ops
   WHERE user_id = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
     AND kind = 'receipt'
     AND request_id = '70000000-0000-4000-8000-000000000001'),
  1,
  'first receipt save records one ledger row'
);

-- Retry with the same key and fingerprint replays the committed receipt.
SELECT is(
  public.save_receipt_with_items(
    'cccccccc-cccc-4ccc-8ccc-cccccccccccc'::uuid,
    '70000000-0000-4000-8000-000000000001'::uuid,
    repeat('a', 64),
    '{"store_name":"Warung","total_price":15000,"file_path":"cccccccc-cccc-4ccc-8ccc-cccccccccccc/r1-retry.jpg"}'::jsonb,
    '[{"product_name":"Nasi","quantity":1,"price":15000}]'::jsonb
  )->>'created',
  'false',
  'same key and fingerprint replays without inserting'
);

SELECT is(
  (SELECT count(*)::int FROM public.receipts
   WHERE user_id = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'),
  1,
  'replay leaves exactly one receipt row'
);

-- Same key with a different payload is a conflict and writes nothing.
SELECT throws_ok(
  $$SELECT public.save_receipt_with_items(
      'cccccccc-cccc-4ccc-8ccc-cccccccccccc'::uuid,
      '70000000-0000-4000-8000-000000000001'::uuid,
      repeat('b', 64),
      '{"store_name":"Other","total_price":1,"file_path":"cccccccc-cccc-4ccc-8ccc-cccccccccccc/r1-other.jpg"}'::jsonb,
      '[]'::jsonb)$$,
  '23505',
  'request_id was already used with a different payload',
  'reused key with a different fingerprint is rejected'
);

SELECT is(
  (SELECT count(*)::int FROM public.receipts
   WHERE user_id = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'),
  1,
  'conflicting key does not write a receipt'
);

-- Bank statement: first save commits, retry with same key replays the id.
CREATE TEMP TABLE scan_ops_stmt ON COMMIT DROP AS
SELECT public.save_bank_statement_with_items(
  'cccccccc-cccc-4ccc-8ccc-cccccccccccc'::uuid,
  '80000000-0000-4000-8000-000000000001'::uuid,
  repeat('c', 64),
  '{"account_id":"60000000-0000-4000-8000-000000000001","statement_period":"2026-06-01","file_path":"cccccccc-cccc-4ccc-8ccc-cccccccccccc/bca_2026-06-01.pdf","opening_balance":100,"closing_balance":150}'::jsonb,
  '[{"date":"2026-06-02","description":"Gaji","amount":50,"type":"income","category":"Income"}]'::jsonb
) AS result;

SELECT is(
  public.save_bank_statement_with_items(
    'cccccccc-cccc-4ccc-8ccc-cccccccccccc'::uuid,
    '80000000-0000-4000-8000-000000000001'::uuid,
    repeat('c', 64),
    '{"account_id":"60000000-0000-4000-8000-000000000001","statement_period":"2026-06-01","file_path":"cccccccc-cccc-4ccc-8ccc-cccccccccccc/bca_2026-06-01-retry.pdf","opening_balance":100,"closing_balance":150}'::jsonb,
    '[]'::jsonb
  )->>'statement_id',
  (SELECT result->>'statement_id' FROM scan_ops_stmt),
  'statement retry with same key returns the committed statement id'
);

SELECT is(
  (SELECT count(*)::int FROM public.bank_statement_items bsi
   JOIN public.bank_statements bs ON bs.id = bsi.statement_id
   WHERE bs.user_id = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'),
  1,
  'statement retry does not duplicate items or cash flow rows'
);

-- A different key for the same account and month is rejected by the period guard.
SELECT throws_ok(
  $$SELECT public.save_bank_statement_with_items(
      'cccccccc-cccc-4ccc-8ccc-cccccccccccc'::uuid,
      '80000000-0000-4000-8000-000000000002'::uuid,
      repeat('d', 64),
      '{"account_id":"60000000-0000-4000-8000-000000000001","statement_period":"2026-06-01","file_path":"cccccccc-cccc-4ccc-8ccc-cccccccccccc/bca_dup.pdf"}'::jsonb,
      '[]'::jsonb)$$,
  '23505',
  'a statement already exists for this account and period',
  'new key for an existing account and month is rejected'
);

-- The period guard is per account: the same month on a second account is allowed.
INSERT INTO public.accounts (
  id, user_id, type, institution_name, display_name, currency,
  opening_balance, opening_balance_at, metadata
) VALUES (
  '60000000-0000-4000-8000-000000000002',
  'cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'bank', 'Mandiri', 'Mandiri', 'IDR',
  0, '2026-01-01T00:00:00Z', '{}'::jsonb
);

SELECT isnt(
  public.save_bank_statement_with_items(
    'cccccccc-cccc-4ccc-8ccc-cccccccccccc'::uuid,
    '80000000-0000-4000-8000-000000000006'::uuid,
    repeat('f', 64),
    '{"account_id":"60000000-0000-4000-8000-000000000002","statement_period":"2026-06-01","file_path":"cccccccc-cccc-4ccc-8ccc-cccccccccccc/mandiri_2026-06-01.pdf","opening_balance":0,"closing_balance":0}'::jsonb,
    '[]'::jsonb
  )->>'statement_id',
  NULL,
  'same period on a different account for the same owner is accepted'
);

-- Coverage range must contain the statement period; nothing is deleted.
SELECT throws_ok(
  $$SELECT public.save_bank_statement_with_items(
      'cccccccc-cccc-4ccc-8ccc-cccccccccccc'::uuid,
      '80000000-0000-4000-8000-000000000003'::uuid,
      repeat('e', 64),
      '{"account_id":"60000000-0000-4000-8000-000000000001","statement_period":"2026-08-01","coverage_start":"2026-05-01","coverage_end":"2026-07-01","file_path":"cccccccc-cccc-4ccc-8ccc-cccccccccccc/bad.pdf"}'::jsonb,
      '[]'::jsonb)$$,
  '22023',
  'coverage range must contain the statement period',
  'coverage that excludes the period is rejected'
);

-- A failing superset upload rolls back the covered-row delete.
SELECT throws_ok(
  $$SELECT public.save_bank_statement_with_items(
      'cccccccc-cccc-4ccc-8ccc-cccccccccccc'::uuid,
      '80000000-0000-4000-8000-000000000004'::uuid,
      repeat('f', 64),
      '{"account_id":"60000000-0000-4000-8000-000000000001","statement_period":"2026-07-01","coverage_start":"2026-06-01","coverage_end":"2026-07-01","file_path":"cccccccc-cccc-4ccc-8ccc-cccccccccccc/broken.pdf"}'::jsonb,
      '[{"date":"not-a-date","description":"x","amount":1,"type":"income"}]'::jsonb)$$,
  '22007',
  NULL,
  'invalid statement item date aborts the replacement transaction'
);

SELECT is(
  (SELECT count(*)::int FROM public.bank_statements
   WHERE user_id = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' AND statement_period = '2026-06-01'
     AND account_id = '60000000-0000-4000-8000-000000000001'),
  1,
  'failed superset keeps the covered statement'
);

-- A successful superset replaces the covered month and reports its file.
SELECT is(
  public.save_bank_statement_with_items(
    'cccccccc-cccc-4ccc-8ccc-cccccccccccc'::uuid,
    '80000000-0000-4000-8000-000000000005'::uuid,
    repeat('1', 64),
    '{"account_id":"60000000-0000-4000-8000-000000000001","statement_period":"2026-07-01","coverage_start":"2026-06-01","coverage_end":"2026-07-01","file_path":"cccccccc-cccc-4ccc-8ccc-cccccccccccc/q.pdf"}'::jsonb,
    '[]'::jsonb
  )->'replaced_file_paths',
  '["cccccccc-cccc-4ccc-8ccc-cccccccccccc/bca_2026-06-01.pdf"]'::jsonb,
  'superset reports the replaced file'
);

SELECT is(
  (SELECT count(*)::int FROM public.bank_statements
   WHERE user_id = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
     AND account_id = '60000000-0000-4000-8000-000000000001'),
  1,
  'only the superset statement remains'
);

-- Cross-owner denial: user B cannot write or replay under user A's id.
SELECT set_config('request.jwt.claim.role', 'authenticated', true);
SELECT set_config('request.jwt.claim.sub', 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', true);
SELECT set_config('request.jwt.claims', '{"role":"authenticated","sub":"dddddddd-dddd-4ddd-8ddd-dddddddddddd"}', true);
SET LOCAL ROLE authenticated;

SELECT throws_ok(
  $$SELECT public.save_receipt_with_items(
      'cccccccc-cccc-4ccc-8ccc-cccccccccccc'::uuid,
      '70000000-0000-4000-8000-000000000001'::uuid,
      repeat('a', 64),
      '{"store_name":"Warung","file_path":"cccccccc-cccc-4ccc-8ccc-cccccccccccc/r1.jpg"}'::jsonb,
      '[]'::jsonb)$$,
  '42501',
  NULL,
  'another user cannot replay a receipt key'
);

SELECT is(
  has_table_privilege('authenticated', 'public.scan_request_ops', 'SELECT'),
  false,
  'authenticated cannot read the request ledger directly'
);

SELECT * FROM finish();

ROLLBACK;
