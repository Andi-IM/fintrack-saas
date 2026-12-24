-- ==============================================================================
-- supabase/tests/accounts_completion.test.sql
-- pgTAP regression tests for ADR-096 accounts completion.
-- Run with `supabase test db` against a disposable local database only.
-- ==============================================================================

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;

SELECT no_plan();

INSERT INTO auth.users (id, email) VALUES
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'completion-a@example.com'),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'completion-b@example.com');

INSERT INTO private.vault_members (user_id) VALUES
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');

INSERT INTO public.accounts (
  id, user_id, type, institution_name, display_name, currency,
  opening_balance, opening_balance_at, metadata
) VALUES
  ('20000000-0000-4000-8000-000000000001',
   'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'bank', 'BNI', 'BNI', 'IDR',
   0, '2026-01-01T00:00:00Z', '{}'::jsonb),
  ('20000000-0000-4000-8000-000000000002',
   'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'cash', NULL, 'Dompet Utama', 'IDR',
   100000, '2026-01-01T00:00:00Z',
   '{"legacy_cash_wallet_id":"30000000-0000-4000-8000-000000000001","migrated_from":"cash_wallets"}'::jsonb),
  ('20000000-0000-4000-8000-000000000003',
   'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'ewallet', 'DANA', 'DANA', 'IDR',
   50000, '2026-01-01T00:00:00Z', '{}'::jsonb),
  ('20000000-0000-4000-8000-000000000004',
   'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'bank', 'BNI', 'BNI B', 'IDR',
   0, '2026-01-01T00:00:00Z', '{}'::jsonb);

-- Statement closing balance is authoritative; statement-derived cash flow is
-- not added again, manual rows after the statement month are.
INSERT INTO public.bank_statements (
  id, user_id, account_id, bank_name, statement_period,
  opening_balance, closing_balance, file_path, total_items
) VALUES (
  '40000000-0000-4000-8000-000000000001',
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  '20000000-0000-4000-8000-000000000001',
  'BNI', DATE '2026-11-01', 900000, 1000000,
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/bni_2026-11-01.pdf', 1
);

INSERT INTO public.bank_statement_items (
  id, statement_id, date, description, amount, type, category
) VALUES (
  '50000000-0000-4000-8000-000000000001',
  '40000000-0000-4000-8000-000000000001',
  '2026-11-10T00:00:00Z', 'Gaji', 100000, 'income', 'Transfer'
);

INSERT INTO public.cash_flow (
  user_id, account_id, date, income, expense, main_category, description, payment_method
) VALUES
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
   '20000000-0000-4000-8000-000000000001',
   '2026-12-05T00:00:00Z', 0, 200000, 'Kebutuhan (Needs)', 'Manual sesudah statement', 'BNI'),
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
   NULL,
   '2026-12-06T00:00:00Z', 0, 999999, 'Kebutuhan (Needs)', 'Ambigu legacy', 'Debit Card'),
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
   '20000000-0000-4000-8000-000000000002',
   '2026-12-07T00:00:00Z', 0, 30000, 'Kebutuhan (Needs)', 'Tunai', 'Dompet Utama');

SELECT is(
  (SELECT current_balance FROM public.account_balances
   WHERE account_id = '20000000-0000-4000-8000-000000000001'),
  800000::numeric,
  'bank balance = latest closing + manual after statement month, no double count, ambiguous null excluded'
);

SELECT is(
  (SELECT balance_source FROM public.account_balances
   WHERE account_id = '20000000-0000-4000-8000-000000000001'),
  'latest_statement',
  'bank balance source is the latest statement'
);

SELECT is(
  (SELECT current_balance FROM public.account_balances
   WHERE account_id = '20000000-0000-4000-8000-000000000002'),
  70000::numeric,
  'cash balance = opening + ledger'
);

-- Tightening: account_id required and one statement per account per month.
SELECT throws_ok(
  $$INSERT INTO public.bank_statements (user_id, account_id, bank_name, statement_period, file_path)
    VALUES ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', NULL, 'BNI', DATE '2026-12-01', 'x.pdf')$$,
  '23502',
  NULL,
  'new statements must reference an account'
);

SELECT throws_ok(
  $$INSERT INTO public.bank_statements (user_id, account_id, bank_name, statement_period, file_path)
    VALUES ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            '20000000-0000-4000-8000-000000000001', 'BNI', DATE '2026-11-01', 'x.pdf')$$,
  '23505',
  NULL,
  'statement period cannot overlap for the same account'
);

SET LOCAL ROLE service_role;
SELECT set_config('request.jwt.claim.role', 'service_role', true);
SELECT set_config('request.jwt.claim.sub', '', true);

SELECT throws_ok(
  $$SELECT public.create_bank_statement_with_items(
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'BNI', DATE '2026-12-01',
      0, 0, 0, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/legacy.pdf', '[]'::jsonb)$$,
  '23502',
  'account_id is required for new bank statements; select or create the bank account during review',
  'RPC rejects statements without account_id'
);

-- Transfer: two legs plus fee, balances move, analytics exclude legs only.
SELECT ok(
  (public.create_account_transfer(
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    '20000000-0000-4000-8000-000000000001',
    '20000000-0000-4000-8000-000000000003',
    100000, '2026-12-10T00:00:00Z', 'Top up DANA', 2500
  )->>'transfer_group_id') IS NOT NULL,
  'transfer creates a group'
);

RESET ROLE;

SELECT is(
  (SELECT count(*) FROM public.cash_flow
   WHERE transfer_group_id IS NOT NULL
     AND user_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
  3::bigint,
  'transfer writes outgoing, incoming, and fee rows'
);

SELECT is(
  (SELECT current_balance FROM public.account_balances
   WHERE account_id = '20000000-0000-4000-8000-000000000001'),
  697500::numeric,
  'source balance moves by amount plus fee'
);

SELECT is(
  (SELECT current_balance FROM public.account_balances
   WHERE account_id = '20000000-0000-4000-8000-000000000003'),
  150000::numeric,
  'destination balance moves by amount'
);

SELECT is(
  (SELECT total_expense FROM public.get_cash_flow_summary(
     'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '2026-12-01', '2026-12-31')),
  (200000 + 999999 + 30000 + 2500)::numeric,
  'summary excludes transfer legs but keeps the fee as expense'
);

SELECT is(
  (SELECT total_income FROM public.get_cash_flow_summary(
     'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '2026-12-01', '2026-12-31')),
  0::numeric,
  'summary excludes the incoming transfer leg from income'
);

-- Edit and delete stay atomic per group.
SET LOCAL ROLE service_role;
SELECT set_config('request.jwt.claim.role', 'service_role', true);
SELECT set_config('request.jwt.claim.sub', '', true);

SELECT ok(
  (public.update_account_transfer(
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    (SELECT transfer_group_id FROM public.cash_flow
     WHERE transfer_group_id IS NOT NULL LIMIT 1),
    '20000000-0000-4000-8000-000000000001',
    '20000000-0000-4000-8000-000000000003',
    50000, '2026-12-11T00:00:00Z', 'Top up DANA revisi', 0
  )->>'amount')::numeric = 50000,
  'transfer edit rewrites the group'
);

SELECT throws_ok(
  $$SELECT public.create_account_transfer(
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      '20000000-0000-4000-8000-000000000001',
      '20000000-0000-4000-8000-000000000004',
      1000, now(), 'cross owner', 0)$$,
  '42501',
  'transfer accounts must be owned by the transfer user',
  'transfer rejects another user account'
);

SELECT is(
  (public.delete_account_transfer(
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    (SELECT transfer_group_id FROM public.cash_flow
     WHERE transfer_group_id IS NOT NULL LIMIT 1)
  )->>'deleted_rows')::int,
  2,
  'transfer delete removes both legs'
);

RESET ROLE;

-- cash_wallets compatibility view over accounts.
SELECT is(
  (SELECT name FROM public.cash_wallets
   WHERE id = '30000000-0000-4000-8000-000000000001'),
  'Dompet Utama',
  'legacy wallet id still resolves through the view'
);

INSERT INTO public.cash_wallets (user_id, name, currency, opening_balance)
VALUES ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'Dompet Cadangan', 'IDR', 10000);

SELECT is(
  (SELECT type FROM public.accounts WHERE display_name = 'Dompet Cadangan'),
  'cash',
  'insert through cash_wallets view creates a cash account'
);

DELETE FROM public.cash_wallets WHERE name = 'Dompet Cadangan';

SELECT is(
  (SELECT status FROM public.accounts WHERE display_name = 'Dompet Cadangan'),
  'closed',
  'delete through cash_wallets view archives instead of hard-deleting'
);

SELECT * FROM finish();

ROLLBACK;
