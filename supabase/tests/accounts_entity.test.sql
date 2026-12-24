-- ==============================================================================
-- supabase/tests/accounts_entity.test.sql
-- pgTAP regression tests for ADR-095 phase 1 accounts entity.
-- Run with `supabase test db` against a disposable local database only.
-- ==============================================================================

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;

SELECT no_plan();

INSERT INTO auth.users (id, email) VALUES
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'accounts-a@example.com'),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'accounts-b@example.com'),
  ('cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'accounts-c@example.com');

INSERT INTO private.vault_members (user_id) VALUES
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');

INSERT INTO public.accounts (
  id, user_id, type, institution_name, display_name, account_last4, currency,
  ownership, owner_label, include_in_net_worth, opening_balance
) VALUES
  ('10000000-0000-4000-8000-000000000001',
   'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'bank', 'Jenius', 'Jenius Rupiah',
   '1234', 'IDR', 'own', NULL, true, 100000),
  ('10000000-0000-4000-8000-000000000002',
   'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'bank', 'BSI', 'BSI Dana Amanah',
   NULL, 'IDR', 'custodial', 'Bunda', false, 0),
  ('10000000-0000-4000-8000-000000000003',
   'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'ewallet', 'GoPay', 'GoPay',
   NULL, 'IDR', 'own', NULL, true, 50000),
  ('10000000-0000-4000-8000-000000000004',
   'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'bank', 'BNI', 'BNI',
   NULL, 'IDR', 'own', NULL, true, 0);

SELECT is(
  (SELECT include_in_net_worth FROM public.accounts
   WHERE id = '10000000-0000-4000-8000-000000000002'),
  false,
  'custodial BSI Dana Amanah account is excluded from net worth'
);

SELECT throws_ok(
  $$INSERT INTO public.accounts (user_id, type, institution_name, display_name, account_last4)
    VALUES ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'bank', 'Jenius', 'Full number', '1234567890')$$,
  '23514',
  NULL,
  'full account numbers cannot be stored in account_last4'
);

SELECT throws_ok(
  $$INSERT INTO public.cash_flow (user_id, account_id, date, income, expense, main_category, description)
    VALUES ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            '10000000-0000-4000-8000-000000000004', now(), 0, 1, 'X', 'cross owner')$$,
  '42501',
  'account_id must reference an account owned by the row user',
  'cash_flow account ownership is validated'
);

SELECT throws_ok(
  $$INSERT INTO public.cash_flow (
      user_id, account_id, counterpart_account_id, transfer_group_id,
      date, income, expense, main_category, description
    ) VALUES (
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      '10000000-0000-4000-8000-000000000001',
      '10000000-0000-4000-8000-000000000001',
      gen_random_uuid(), now(), 0, 1, 'Transfer', 'same account'
    )$$,
  '23514',
  'counterpart_account_id must differ from account_id',
  'transfer counterpart cannot be the source account'
);

SELECT lives_ok(
  $$INSERT INTO public.cash_flow (
      user_id, account_id, counterpart_account_id, transfer_group_id,
      date, income, expense, main_category, description, payment_method
    ) VALUES (
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      '10000000-0000-4000-8000-000000000001',
      '10000000-0000-4000-8000-000000000003',
      '20000000-0000-4000-8000-000000000001',
      now(), 0, 1000, 'Transfer', 'future transfer support', 'Jenius Rupiah'
    )$$,
  'transfer support columns accept a same-owner counterpart account'
);

-- Statement sync copies account_id and the display-name snapshot.
INSERT INTO public.bank_statements (
  id, user_id, account_id, bank_name, statement_period, file_path,
  opening_balance, closing_balance, total_items
) VALUES (
  '30000000-0000-4000-8000-000000000001',
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  '10000000-0000-4000-8000-000000000002',
  'BSI', DATE '2026-11-01',
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/bsi.pdf',
  100000, 90000, 1
);

INSERT INTO public.bank_statement_items (
  id, statement_id, date, description, amount, type, category
) VALUES (
  '40000000-0000-4000-8000-000000000001',
  '30000000-0000-4000-8000-000000000001',
  DATE '2026-11-02', 'amanah expense', 10000, 'expense', 'Transfer'
);

SELECT is(
  (SELECT account_id FROM public.cash_flow
   WHERE source_item_id = '40000000-0000-4000-8000-000000000001'),
  '10000000-0000-4000-8000-000000000002'::uuid,
  'statement item sync copies account_id to cash_flow'
);

SELECT is(
  (SELECT payment_method FROM public.cash_flow
   WHERE source_item_id = '40000000-0000-4000-8000-000000000001'),
  'BSI Dana Amanah',
  'statement item sync uses account display name as payment_method snapshot'
);

SELECT throws_ok(
  $$INSERT INTO public.bank_statements (
      user_id, account_id, bank_name, statement_period, file_path
    ) VALUES (
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      '10000000-0000-4000-8000-000000000003',
      'GoPay', DATE '2026-11-01',
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/gopay.pdf'
    )$$,
  '23514',
  'bank statement account_id must reference a bank account',
  'bank statements cannot point at e-wallet accounts'
);

-- RPC: legacy eight-argument call still resolves; account call stores link.
SET LOCAL ROLE service_role;
SELECT set_config('request.jwt.claim.role', 'service_role', true);
SELECT set_config('request.jwt.claim.sub', '', true);

SELECT throws_ok(
  $$SELECT public.create_bank_statement_with_items(
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    'Legacy Bank',
    DATE '2026-10-01',
    0,
    0,
    0,
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/legacy.pdf',
    '[]'::jsonb
  )$$,
  '23502',
  'account_id is required for new bank statements; select or create the bank account during review',
  'create_bank_statement_with_items without p_account_id is rejected after tightening (ADR-096)'
);

SELECT is(
  (public.create_bank_statement_with_items(
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    'Jenius',
    DATE '2026-12-01',
    100000,
    110000,
    1,
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/jenius.pdf',
    '[{"date":"2026-12-02T00:00:00Z","description":"income","amount":10000,"type":"income","category":"Transfer"}]'::jsonb,
    '10000000-0000-4000-8000-000000000001'
  )->>'account_id')::uuid,
  '10000000-0000-4000-8000-000000000001'::uuid,
  'RPC returns the selected account_id'
);

RESET ROLE;

SELECT is(
  (SELECT account_id FROM public.bank_statements
   WHERE bank_name = 'Jenius' AND statement_period = DATE '2026-12-01'),
  '10000000-0000-4000-8000-000000000001'::uuid,
  'RPC stores account_id on the statement'
);

SELECT is(
  (SELECT cf.account_id
   FROM public.cash_flow cf
   JOIN public.bank_statement_items bsi ON bsi.id = cf.source_item_id
   JOIN public.bank_statements bs ON bs.id = bsi.statement_id
   WHERE bs.bank_name = 'Jenius' AND bs.statement_period = DATE '2026-12-01'),
  '10000000-0000-4000-8000-000000000001'::uuid,
  'RPC statement items sync account_id to cash_flow'
);

-- RLS: owner member sees own accounts; non-member sees none.
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', true);
SELECT set_config('request.jwt.claim.role', 'authenticated', true);

SELECT is(
  (SELECT count(*) FROM public.accounts),
  3::bigint,
  'vault member sees only own accounts'
);

SELECT set_config('request.jwt.claim.sub', 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', true);

SELECT is(
  (SELECT count(*) FROM public.accounts),
  0::bigint,
  'non-vault member cannot read accounts'
);

RESET ROLE;

SELECT * FROM finish();

ROLLBACK;
