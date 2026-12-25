-- ==============================================================================
-- supabase/tests/scan_request_tombstones.test.sql
-- pgTAP regression tests for ADR-105 amendment (tombstoned request keys).
-- Run with `supabase test db` against a disposable local database only.
-- Requires migrations 20261227000001, 20261229000001 and 20261230000001.
-- ==============================================================================

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;

SELECT no_plan();

INSERT INTO auth.users (id, email) VALUES
  ('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', 'tombstone-e@example.com');

INSERT INTO private.vault_members (user_id) VALUES
  ('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee');

INSERT INTO public.accounts (
  id, user_id, type, institution_name, display_name, currency,
  opening_balance, opening_balance_at, metadata
) VALUES (
  '60000000-0000-4000-8000-000000000011',
  'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', 'bank', 'BCA', 'BCA', 'IDR',
  0, '2026-01-01T00:00:00Z', '{}'::jsonb
);

SELECT set_config('request.jwt.claim.role', 'service_role', true);
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);

-- Receipt: a deleted receipt leaves a tombstone; retry does not recreate it.
SELECT public.save_receipt_with_items(
  'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'::uuid,
  '71000000-0000-4000-8000-000000000011'::uuid,
  repeat('e', 64),
  '{"store_name":"Warung","total_price":15000,"file_path":"eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee/t1.jpg"}'::jsonb,
  '[]'::jsonb
);

DELETE FROM public.receipts
WHERE user_id = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';

SELECT is(
  (SELECT count(*)::int FROM public.scan_request_ops
   WHERE user_id = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
     AND kind = 'receipt'
     AND request_id = '71000000-0000-4000-8000-000000000011'
     AND receipt_id IS NULL),
  1,
  'deleting the receipt keeps its ledger row as a tombstone'
);

SELECT throws_ok(
  $$SELECT public.save_receipt_with_items(
      'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'::uuid,
      '71000000-0000-4000-8000-000000000011'::uuid,
      repeat('e', 64),
      '{"store_name":"Warung","total_price":15000,"file_path":"eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee/t1-retry.jpg"}'::jsonb,
      '[]'::jsonb)$$,
  '23505',
  'request_id was already committed and its receipt was removed',
  'retry of a deleted receipt key is rejected without recreating it'
);

SELECT is(
  (SELECT count(*)::int FROM public.receipts
   WHERE user_id = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'),
  0,
  'tombstone retry leaves no receipt row'
);

-- Bank statement: a superseded statement leaves a tombstone; retry does not
-- recreate it or the covered month.
SELECT public.save_bank_statement_with_items(
  'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'::uuid,
  '81000000-0000-4000-8000-000000000011'::uuid,
  repeat('f', 64),
  '{"account_id":"60000000-0000-4000-8000-000000000011","statement_period":"2026-06-01","file_path":"eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee/t_jun.pdf"}'::jsonb,
  '[]'::jsonb
);

SELECT public.save_bank_statement_with_items(
  'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'::uuid,
  '82000000-0000-4000-8000-000000000011'::uuid,
  repeat('0', 64),
  '{"account_id":"60000000-0000-4000-8000-000000000011","statement_period":"2026-07-01","coverage_start":"2026-06-01","coverage_end":"2026-07-01","file_path":"eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee/t_jul.pdf"}'::jsonb,
  '[]'::jsonb
);

SELECT is(
  (SELECT count(*)::int FROM public.scan_request_ops
   WHERE user_id = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
     AND kind = 'bank_statement'
     AND request_id = '81000000-0000-4000-8000-000000000011'
     AND statement_id IS NULL),
  1,
  'superseding the statement keeps its ledger row as a tombstone'
);

SELECT throws_ok(
  $$SELECT public.save_bank_statement_with_items(
      'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'::uuid,
      '81000000-0000-4000-8000-000000000011'::uuid,
      repeat('f', 64),
      '{"account_id":"60000000-0000-4000-8000-000000000011","statement_period":"2026-06-01","file_path":"eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee/t_jun-retry.pdf"}'::jsonb,
      '[]'::jsonb)$$,
  '23505',
  'request_id was already committed and its statement was removed',
  'retry of a superseded statement key is rejected without recreating it'
);

SELECT is(
  (SELECT count(*)::int FROM public.bank_statements
   WHERE user_id = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'),
  1,
  'only the superseding statement remains after the tombstone retry'
);

-- Direct PostgREST-style INSERT as the owner (ADR-112): authenticated holds
-- table INSERT, so the tombstone trigger must reject a removed request key.
SELECT set_config('request.jwt.claims', '{"sub":"eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee","role":"authenticated"}', true);
SET LOCAL ROLE authenticated;

SELECT throws_ok(
  $$INSERT INTO public.receipts (user_id, request_id, request_fingerprint, store_name, date, total_price)
    VALUES (
      'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'::uuid,
      '71000000-0000-4000-8000-000000000011'::uuid,
      repeat('e', 64), 'Warung', '2026-06-15 00:00:00+00'::timestamptz, 15000)$$,
  '23505',
  'request_id was already committed and its receipt was removed',
  'direct insert of a tombstoned receipt key is rejected'
);

SELECT lives_ok(
  $$INSERT INTO public.receipts (user_id, request_id, request_fingerprint, store_name, date, total_price)
    VALUES (
      'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'::uuid,
      '72000000-0000-4000-8000-000000000011'::uuid,
      repeat('e', 64), 'Warung', '2026-06-15 00:00:00+00'::timestamptz, 15000)$$,
  'direct insert with a fresh request key succeeds'
);

-- Direct INSERT of a superseded statement key (ADR-112). The June period was
-- freed when the statement was superseded, so only the trigger can reject it.
SELECT throws_ok(
  $$INSERT INTO public.bank_statements (user_id, account_id, request_id, request_fingerprint, bank_name, statement_period, file_path)
    VALUES (
      'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'::uuid,
      '60000000-0000-4000-8000-000000000011'::uuid,
      '81000000-0000-4000-8000-000000000011'::uuid,
      repeat('f', 64), 'BCA', '2026-06-01'::date,
      'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee/t_jun-direct.pdf')$$,
  '23505',
  'request_id was already committed and its statement was removed',
  'direct insert of a tombstoned statement key is rejected'
);

SELECT lives_ok(
  $$INSERT INTO public.bank_statements (user_id, account_id, request_id, request_fingerprint, bank_name, statement_period, file_path)
    VALUES (
      'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'::uuid,
      '60000000-0000-4000-8000-000000000011'::uuid,
      '83000000-0000-4000-8000-000000000011'::uuid,
      repeat('a', 64), 'BCA', '2026-08-01'::date,
      'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee/t_aug.pdf')$$,
  'direct insert of a statement with a fresh request key succeeds'
);

RESET ROLE;

SELECT * FROM finish();

ROLLBACK;
