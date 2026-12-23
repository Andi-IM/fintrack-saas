-- ==============================================================================
-- supabase/tests/security_remediation.test.sql
-- pgTAP regression tests for the FinTrack security remediation migrations.
-- Run with `supabase test db` against a disposable local database only.
--
-- Fixtures: tenant A and tenant B are explicitly provisioned vault members;
-- tenant C is a valid Supabase user that is NOT a member.
-- ==============================================================================

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;

SELECT no_plan();

-- ------------------------------------------------------------------------------
-- Fixtures (run as the migration owner: RLS is bypassed for setup)
-- ------------------------------------------------------------------------------
INSERT INTO auth.users (id, email) VALUES
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'tenant-a@example.com'),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'tenant-b@example.com'),
  ('cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'tenant-c@example.com');

INSERT INTO private.vault_members (user_id) VALUES
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');

-- ==============================================================================
-- 1. statement-trigger-owner
-- ==============================================================================
INSERT INTO public.bank_statements (id, user_id, bank_name, statement_period, file_path) VALUES
  ('00000000-0000-4000-8000-000000000001', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'BCA', DATE '2026-01-01', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/statement.pdf'),
  ('00000000-0000-4000-8000-000000000002', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'BRI', DATE '2026-01-01', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb/statement.pdf');

INSERT INTO public.bank_statement_items (id, statement_id, date, description, amount, type) VALUES
  ('00000000-0000-4000-8000-000000001001', '00000000-0000-4000-8000-000000000001', DATE '2026-01-05', 'coffee', 25000, 'expense');

SELECT is(
  (SELECT user_id FROM public.cash_flow WHERE source_item_id = '00000000-0000-4000-8000-000000001001'),
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'::uuid,
  'item insert creates cash_flow owned by the parent statement owner'
);

SELECT is(
  (SELECT cash_flow_id FROM public.bank_statement_items WHERE id = '00000000-0000-4000-8000-000000001001'),
  (SELECT id FROM public.cash_flow WHERE source_item_id = '00000000-0000-4000-8000-000000001001'),
  'item cash_flow_id links back to the generated cash_flow row'
);

-- same-owner edit propagates to the linked cash_flow row
UPDATE public.bank_statement_items
SET amount = 30000
WHERE id = '00000000-0000-4000-8000-000000001001';

SELECT is(
  (SELECT expense FROM public.cash_flow WHERE source_item_id = '00000000-0000-4000-8000-000000001001'),
  30000::numeric,
  'same-owner item edit updates the linked cash_flow amount'
);

-- an unrelated same-owner cash_flow row is never touched
INSERT INTO public.cash_flow (id, user_id, date, income, expense, main_category, description, payment_method)
VALUES ('00000000-0000-4000-8000-000000002001', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', now(), 0, 5, 'Lainnya', 'unrelated', 'Cash');

UPDATE public.bank_statement_items
SET description = 'coffee edited'
WHERE id = '00000000-0000-4000-8000-000000001001';

SELECT is(
  (SELECT expense FROM public.cash_flow WHERE id = '00000000-0000-4000-8000-000000002001'),
  5::numeric,
  'item edit leaves an unrelated same-owner cash_flow row untouched'
);

-- caller cannot re-parent an item or rewrite its cash_flow link
SELECT throws_ok(
  $$UPDATE public.bank_statement_items SET statement_id = '00000000-0000-4000-8000-000000000002' WHERE id = '00000000-0000-4000-8000-000000001001'$$,
  '42501',
  'bank_statement_items.statement_id cannot be changed',
  'item statement_id change rejected'
);

SELECT throws_ok(
  $$UPDATE public.bank_statement_items SET cash_flow_id = gen_random_uuid() WHERE id = '00000000-0000-4000-8000-000000001001'$$,
  '42501',
  'bank_statement_items.cash_flow_id is managed by the statement sync trigger',
  'item cash_flow_id change rejected'
);

-- direct cash_flow writes cannot forge a reciprocal source_item_id link
SELECT throws_ok(
  $$INSERT INTO public.cash_flow (user_id, date, income, expense, main_category, description, payment_method, source_item_id)
    VALUES ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', now(), 0, 1, 'X', 'forged', 'X', '00000000-0000-4000-8000-000000001001');
    SET CONSTRAINTS ALL IMMEDIATE;$$,
  '42501',
  'cash_flow.source_item_id must reference a same-owner statement item linked back to this row',
  'forged cash_flow source_item_id rejected'
);

-- deleting an item without a receipt removes its cash_flow row
INSERT INTO public.bank_statement_items (id, statement_id, date, description, amount, type) VALUES
  ('00000000-0000-4000-8000-000000001002', '00000000-0000-4000-8000-000000000001', DATE '2026-01-06', 'transport', 10000, 'expense');

DELETE FROM public.bank_statement_items WHERE id = '00000000-0000-4000-8000-000000001002';

SELECT is(
  (SELECT count(*) FROM public.cash_flow WHERE source_item_id = '00000000-0000-4000-8000-000000001002'),
  0::bigint,
  'deleting an unlinked-receipt item deletes its cash_flow row'
);

-- deleting a receipt-linked item detaches instead of deleting the cash_flow row
INSERT INTO public.receipts (id, user_id, store_name, date, total_price) VALUES
  ('00000000-0000-4000-8000-000000003001', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'Store', now(), 1000);

INSERT INTO public.bank_statement_items (id, statement_id, date, description, amount, type) VALUES
  ('00000000-0000-4000-8000-000000001003', '00000000-0000-4000-8000-000000000001', DATE '2026-01-07', 'grocery', 20000, 'expense');

UPDATE public.cash_flow
SET receipt_id = '00000000-0000-4000-8000-000000003001'
WHERE source_item_id = '00000000-0000-4000-8000-000000001003';

DELETE FROM public.bank_statement_items WHERE id = '00000000-0000-4000-8000-000000001003';

SELECT is(
  (SELECT source_item_id FROM public.cash_flow WHERE receipt_id = '00000000-0000-4000-8000-000000003001'),
  NULL::uuid,
  'deleting a receipt-linked item detaches the cash_flow row'
);

-- parent deletion still knows the owner (BEFORE DELETE cleanup runs while the parent exists)
INSERT INTO public.bank_statements (id, user_id, bank_name, statement_period, file_path) VALUES
  ('00000000-0000-4000-8000-000000000003', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'BNI', DATE '2026-02-01', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/feb.pdf');
INSERT INTO public.bank_statement_items (id, statement_id, date, description, amount, type) VALUES
  ('00000000-0000-4000-8000-000000001004', '00000000-0000-4000-8000-000000000003', DATE '2026-02-05', 'bill', 50000, 'expense');

DELETE FROM public.bank_statements WHERE id = '00000000-0000-4000-8000-000000000003';

SELECT is(
  (SELECT count(*) FROM public.bank_statement_items WHERE statement_id = '00000000-0000-4000-8000-000000000003'),
  0::bigint,
  'parent delete removes its items'
);
SELECT is(
  (SELECT count(*) FROM public.cash_flow WHERE source_item_id = '00000000-0000-4000-8000-000000001004'),
  0::bigint,
  'parent delete removes the owner-derived cash_flow rows of its items'
);

-- service-role insert still derives the owner from the parent statement
SET LOCAL ROLE service_role;
SELECT set_config('request.jwt.claim.role', 'service_role', true);
SELECT set_config('request.jwt.claim.sub', '', true);

INSERT INTO public.bank_statements (id, user_id, bank_name, statement_period, file_path) VALUES
  ('00000000-0000-4000-8000-000000000004', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'BRI', DATE '2026-03-01', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb/mar.pdf');
INSERT INTO public.bank_statement_items (id, statement_id, date, description, amount, type) VALUES
  ('00000000-0000-4000-8000-000000001005', '00000000-0000-4000-8000-000000000004', DATE '2026-03-05', 'service role item', 7000, 'income');

SELECT is(
  (SELECT user_id FROM public.cash_flow WHERE source_item_id = '00000000-0000-4000-8000-000000001005'),
  'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'::uuid,
  'service-role item insert derives owner from parent (no auth.uid fallback)'
);
RESET ROLE;

-- authenticated tenant A cannot insert items into tenant B's statement
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', true);
SELECT set_config('request.jwt.claim.role', 'authenticated', true);

SELECT throws_ok(
  $$INSERT INTO public.bank_statement_items (statement_id, date, description, amount, type)
    VALUES ('00000000-0000-4000-8000-000000000002', DATE '2026-04-01', 'cross tenant', 100, 'expense')$$,
  '42501',
  NULL,
  'tenant A cannot attach items to tenant B statement'
);
RESET ROLE;

-- ==============================================================================
-- 2. statement-legacy-object-claim
-- ==============================================================================
INSERT INTO storage.objects (bucket_id, name, owner) VALUES
  ('statements', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/own.pdf', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
  ('statements', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb/foreign.pdf', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'),
  ('statements', 'legacy-owned-a.pdf', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
  ('statements', 'legacy-unowned.pdf', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');

-- mutable metadata claim pointing at an object the user does not own
-- (simulates a pre-trigger legacy row: the trigger is disabled only for this fixture)
ALTER TABLE public.bank_statements DISABLE TRIGGER trg_enforce_bank_statement_file_path;
UPDATE public.bank_statements
SET file_path = 'legacy-unowned.pdf'
WHERE id = '00000000-0000-4000-8000-000000000002';
ALTER TABLE public.bank_statements ENABLE TRIGGER trg_enforce_bank_statement_file_path;

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', true);
SELECT set_config('request.jwt.claim.role', 'authenticated', true);

SELECT is(
  (SELECT count(*) FROM storage.objects WHERE bucket_id = 'statements' AND name = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/own.pdf'),
  1::bigint,
  'owner can read a canonical UID-prefixed statements object'
);
SELECT is(
  (SELECT count(*) FROM storage.objects WHERE bucket_id = 'statements' AND name = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb/foreign.pdf'),
  0::bigint,
  'foreign canonical statements object is hidden'
);
SELECT is(
  (SELECT count(*) FROM storage.objects WHERE bucket_id = 'statements' AND name = 'legacy-owned-a.pdf'),
  1::bigint,
  'root-level legacy object readable only via its verified storage owner UUID'
);
SELECT is(
  (SELECT count(*) FROM storage.objects WHERE bucket_id = 'statements' AND name = 'legacy-unowned.pdf'),
  0::bigint,
  'forged bank_statements.file_path claim does not grant storage access'
);
RESET ROLE;

-- path write guard: service role cannot store a new non-canonical path
SELECT throws_ok(
  $$INSERT INTO public.bank_statements (user_id, bank_name, statement_period, file_path)
    VALUES ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'BCA', DATE '2026-05-01', 'statements/foo.pdf')$$,
  '42501',
  'bank_statements.file_path must be a canonical storage object key under the owner folder',
  'new non-canonical statement path rejected'
);

SELECT lives_ok(
  $$UPDATE public.bank_statements SET bank_name = 'BRI updated'
    WHERE id = '00000000-0000-4000-8000-000000000002'$$,
  'unchanged legacy verified path is preserved on unrelated updates'
);

SELECT throws_ok(
  $$UPDATE public.bank_statements SET file_path = 'new-root-level.pdf'
    WHERE id = '00000000-0000-4000-8000-000000000002'$$,
  '42501',
  'bank_statements.file_path must be a canonical storage object key under the owner folder',
  'assigning a new root-level statement path rejected'
);

DELETE FROM public.bank_statements WHERE id = '00000000-0000-4000-8000-000000000002';

-- create_bank_statement_with_items enforces the same path contract
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', true);
SELECT set_config('request.jwt.claim.role', 'authenticated', true);

SELECT throws_ok(
  $$SELECT public.create_bank_statement_with_items(
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'BCA', DATE '2026-06-01', 0, 0, NULL,
      'statements/legacy-style.pdf', '[]'::jsonb)$$,
  '42501',
  'file_path must be a canonical storage object key under the owner folder',
  'RPC rejects non-canonical statement path'
);

SELECT ok(
  (public.create_bank_statement_with_items(
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'BCA', DATE '2026-06-02', 0, 0, NULL, NULL,
      '[{"date":"2026-06-03","description":"rpc item","amount":1234,"type":"expense"}]'::jsonb
   ) ->> 'statement_id') IS NOT NULL,
  'RPC with default canonical path creates statement and items'
);

SELECT is(
  (SELECT count(*) FROM public.cash_flow WHERE description = 'rpc item' AND user_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
  1::bigint,
  'RPC-created items sync to owner-derived cash_flow'
);
RESET ROLE;

-- ==============================================================================
-- 3. investment schema: valuation, authorization, parent integrity
-- ==============================================================================
INSERT INTO public.investment_price_snapshots (symbol, asset_class, price, currency, source, "timestamp")
VALUES ('BBCA', 'equity', 1000, 'IDR', 'yahoo', now() - INTERVAL '1 minute');

-- price snapshot reads: anon denied, authenticated non-member sees zero,
-- member and service_role see the seeded quote; service_role can insert.
SET LOCAL ROLE anon;
SELECT set_config('request.jwt.claim.role', 'anon', true);
SELECT set_config('request.jwt.claim.sub', '', true);
SELECT is(
  has_table_privilege('anon', 'public.investment_price_snapshots', 'SELECT'),
  false,
  'anon has no SELECT privilege on investment_price_snapshots'
);
SELECT throws_ok(
  $$SELECT * FROM public.investment_price_snapshots$$,
  '42501',
  NULL,
  'anon SELECT on investment_price_snapshots is denied'
);
RESET ROLE;
SELECT set_config('request.jwt.claim.role', '', true);

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.role', 'authenticated', true);
SELECT set_config('request.jwt.claim.sub', 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', true);
SELECT is(
  (SELECT count(*) FROM public.investment_price_snapshots),
  0::bigint,
  'authenticated non-member sees zero price snapshots'
);
RESET ROLE;
SELECT set_config('request.jwt.claim.role', '', true);

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.role', 'authenticated', true);
SELECT set_config('request.jwt.claim.sub', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', true);
SELECT is(
  (SELECT count(*) FROM public.investment_price_snapshots WHERE symbol = 'BBCA'),
  1::bigint,
  'vault member reads the seeded BBCA price quote'
);
RESET ROLE;
SELECT set_config('request.jwt.claim.role', '', true);

SET LOCAL ROLE service_role;
SELECT set_config('request.jwt.claim.role', 'service_role', true);
SELECT set_config('request.jwt.claim.sub', '', true);
SELECT is(
  (SELECT count(*) FROM public.investment_price_snapshots WHERE symbol = 'BBCA'),
  1::bigint,
  'service role reads the seeded BBCA price quote'
);
SELECT lives_ok(
  $$INSERT INTO public.investment_price_snapshots (symbol, asset_class, price, currency, source, "timestamp")
    VALUES ('TESTQ', 'equity', 1234, 'IDR', 'yahoo', now())$$,
  'service role inserts a price quote'
);
RESET ROLE;
SELECT set_config('request.jwt.claim.role', '', true);

INSERT INTO public.investment_accounts (id, user_id, name, type, broker) VALUES
  ('10000000-0000-4000-8000-000000000001', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'A Stock', 'stock', 'Broker'),
  ('10000000-0000-4000-8000-000000000002', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'B Bibit', 'mutual_fund', 'Bibit');

INSERT INTO public.investment_holdings (id, account_id, user_id, symbol, name, asset_class, quantity, avg_buy_price, metadata) VALUES
  ('20000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'BBCA', 'BBCA', 'equity', 2, 900, '{}'),
  ('20000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000001', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'BIBIT-X', 'Bibit X', 'fixed_income', 1, 50, '{"market_value": 100}'),
  ('20000000-0000-4000-8000-000000000003', '10000000-0000-4000-8000-000000000002', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'BIBIT-X', 'Bibit X', 'fixed_income', 1, 50, '{"market_value": 250}'),
  ('20000000-0000-4000-8000-000000000004', '10000000-0000-4000-8000-000000000002', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'BIBIT-RDN', 'Saldo RDN', 'cash', 30, 1, '{}');

INSERT INTO public.investment_transactions (holding_id, user_id, type, quantity, price, transaction_date) VALUES
  ('20000000-0000-4000-8000-000000000001', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'buy', 10, 100, now() - INTERVAL '10 days'),
  ('20000000-0000-4000-8000-000000000001', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'buy', 10, 200, now() - INTERVAL '5 days');

-- shared Bibit price rows are refused
SELECT throws_ok(
  $$INSERT INTO public.investment_price_snapshots (symbol, asset_class, price, currency, source, "timestamp")
    VALUES ('BIBIT-X', 'fixed_income', 250, 'IDR', 'bibit', now())$$,
  '23514',
  NULL,
  'shared price snapshot with source bibit is rejected'
);

-- portfolio snapshot authorization + private Bibit valuation
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', true);
SELECT set_config('request.jwt.claim.role', 'authenticated', true);

SELECT is(
  (SELECT total_value FROM public.refresh_portfolio_snapshot('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')),
  2100.00::numeric,
  'tenant A snapshot uses its own private Bibit market_value (100) plus shared quote for BBCA'
);

SELECT throws_ok(
  $$SELECT * FROM public.refresh_portfolio_snapshot('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb')$$,
  '42501',
  'Access denied: cannot refresh portfolio snapshot for another user',
  'tenant A cannot refresh tenant B snapshot'
);

SELECT throws_ok(
  $$SELECT * FROM public.refresh_portfolio_snapshot(NULL::uuid)$$,
  '22004',
  'p_user_id is required',
  'refresh with NULL owner rejected'
);

SELECT is(
  public.recalculate_holding_avg_price('20000000-0000-4000-8000-000000000001'),
  150::numeric(24, 8),
  'owner recalculates own holding average price'
);

SELECT throws_ok(
  $$SELECT public.recalculate_holding_avg_price('20000000-0000-4000-8000-000000000003')$$,
  '42501',
  'Access denied: cannot recalculate another user''s holding',
  'tenant A cannot recalculate tenant B holding'
);

SELECT throws_ok(
  $$SELECT public.recalculate_holding_avg_price('20000000-0000-4000-8000-000000009999')$$,
  'P0002',
  'Holding not found',
  'recalculating a missing holding is rejected before reading transactions'
);

-- RLS reads stay owner scoped
SELECT is(
  (SELECT count(*) FROM public.investment_holdings WHERE user_id <> 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
  0::bigint,
  'tenant A sees only its own holdings'
);

SELECT is(
  (SELECT total_value FROM public.refresh_portfolio_snapshot('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')),
  2100.00::numeric,
  'owner can refresh repeatedly (idempotent upsert)'
);
RESET ROLE;

-- tenant B through service_role: 250 + 30 RDN, never tenant A's 100
SET LOCAL ROLE service_role;
SELECT set_config('request.jwt.claim.role', 'service_role', true);
SELECT set_config('request.jwt.claim.sub', '', true);

SELECT is(
  (SELECT total_value FROM public.refresh_portfolio_snapshot('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb')),
  280.00::numeric,
  'service_role refresh of tenant B uses private 250 plus RDN cost 30'
);
SELECT is(
  (SELECT day_change FROM public.portfolio_snapshots WHERE user_id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' AND snapshot_date = CURRENT_DATE),
  0::numeric,
  'day change resets to 0 without an uncontaminated predecessor snapshot'
);
RESET ROLE;

-- non-member tenant C cannot refresh even its own snapshot
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', true);
SELECT set_config('request.jwt.claim.role', 'authenticated', true);

SELECT throws_ok(
  $$SELECT * FROM public.refresh_portfolio_snapshot('cccccccc-cccc-4ccc-8ccc-cccccccccccc')$$,
  '42501',
  'Access denied: not a FinTrack vault member',
  'non-member cannot refresh own portfolio snapshot'
);

-- membership gate on RLS
SELECT is(
  (SELECT count(*) FROM public.investment_holdings),
  0::bigint,
  'non-member sees no investment holdings'
);

RESET ROLE;

-- fixture row owned by the non-member, inserted by the migration owner
INSERT INTO public.cash_flow (user_id, date, income, expense, main_category, description, payment_method)
VALUES ('cccccccc-cccc-4ccc-8ccc-cccccccccccc', now(), 10, 0, 'X', 'own', 'X');

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', true);
SELECT set_config('request.jwt.claim.role', 'authenticated', true);

SELECT is(
  (SELECT count(*) FROM public.cash_flow),
  0::bigint,
  'non-member direct database read is denied'
);

SELECT throws_ok(
  $$INSERT INTO public.cash_flow (user_id, date, income, expense, main_category, description, payment_method)
    VALUES ('cccccccc-cccc-4ccc-8ccc-cccccccccccc', now(), 10, 0, 'X', 'blocked', 'X')$$,
  '42501',
  NULL,
  'non-member direct database insert is denied'
);

SELECT throws_ok(
  $$SELECT * FROM public.get_cash_flow_summary('cccccccc-cccc-4ccc-8ccc-cccccccccccc')$$,
  '42501',
  'Access denied: not a FinTrack vault member',
  'non-member SECURITY DEFINER RPC is denied'
);
RESET ROLE;

-- authenticated member RPC access still works and stays owner-bound
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', true);
SELECT set_config('request.jwt.claim.role', 'authenticated', true);

SELECT lives_ok(
  $$SELECT * FROM public.get_cash_flow_summary('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')$$,
  'member can read own cash flow summary'
);
SELECT throws_ok(
  $$SELECT * FROM public.get_financial_analytics('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb')$$,
  '42501',
  'Access denied: cannot access financial analytics for another user',
  'member cannot read another tenant analytics'
);
RESET ROLE;

-- investment parent integrity (composite FKs)
SELECT throws_ok(
  $$INSERT INTO public.investment_holdings (account_id, user_id, symbol, name, asset_class)
    VALUES ('10000000-0000-4000-8000-000000000002', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'CROSS', 'cross', 'equity')$$,
  '23503',
  NULL,
  'holding cannot reference another owner''s investment account'
);

SELECT throws_ok(
  $$INSERT INTO public.investment_transactions (holding_id, user_id, type, quantity, price, transaction_date)
    VALUES ('20000000-0000-4000-8000-000000000003', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'buy', 1, 1, now())$$,
  '23503',
  NULL,
  'transaction cannot reference another owner''s holding'
);

SELECT lives_ok(
  $$INSERT INTO public.investment_transactions (holding_id, user_id, type, quantity, price, transaction_date)
    VALUES ('20000000-0000-4000-8000-000000000003', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'buy', 1, 1, now())$$,
  'same-owner transaction insert succeeds'
);

-- owner RLS UPDATE WITH CHECK prevents re-parenting rows
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', true);
SELECT set_config('request.jwt.claim.role', 'authenticated', true);

SELECT throws_ok(
  $$UPDATE public.investment_holdings SET user_id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
    WHERE id = '20000000-0000-4000-8000-000000000001'$$,
  '42501',
  NULL,
  'owner cannot move a holding to another owner'
);
RESET ROLE;

-- ==============================================================================
-- 4. api_keys membership + rate limit
-- ==============================================================================
INSERT INTO public.api_keys (user_id, name, key_hash, key_prefix, scopes)
VALUES ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'test', 'h1', 'ft_sync_aaaaaaaa', ARRAY['investments:sync']);

SELECT throws_ok(
  $$INSERT INTO public.api_keys (user_id, name, key_hash, key_prefix, scopes)
    VALUES ('cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'nonmember', 'h2', 'ft_sync_bbbbbbbb', ARRAY['investments:sync'])$$,
  '42501',
  'Access denied: not a FinTrack vault member',
  'non-member cannot own an API key'
);

SET LOCAL ROLE service_role;
SELECT set_config('request.jwt.claim.role', 'service_role', true);

SELECT is(
  (SELECT valid FROM public.verify_and_use_api_key('h1', 'investments:sync')),
  true,
  'member API key verifies'
);

SELECT is(
  (SELECT allowed FROM public.consume_api_key_attempt('ft_sync_aaaaaaaa')),
  true,
  'known prefix attempt allowed'
);
SELECT is(
  (SELECT allowed FROM public.consume_api_key_attempt('not-a-prefix')),
  false,
  'malformed prefix never allowed'
);
RESET ROLE;

-- 31st attempt in the same minute window is throttled
DO $$
DECLARE i INTEGER;
BEGIN
  FOR i IN 2..30 LOOP
    PERFORM public.consume_api_key_attempt('ft_sync_aaaaaaaa');
  END LOOP;
END $$;

SET LOCAL ROLE service_role;
SELECT set_config('request.jwt.claim.role', 'service_role', true);
SELECT is(
  (SELECT allowed FROM public.consume_api_key_attempt('ft_sync_aaaaaaaa')),
  false,
  '31st attempt in the same window is throttled'
);
RESET ROLE;

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.role', 'authenticated', true);
SELECT set_config('request.jwt.claim.sub', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', true);
SELECT throws_ok(
  $$SELECT public.consume_api_key_attempt('ft_sync_aaaaaaaa')$$,
  '42501',
  NULL,
  'rate-limit RPC is service_role only'
);
RESET ROLE;

-- removing a member deactivates its API keys
DELETE FROM private.vault_members WHERE user_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
SELECT is(
  (SELECT bool_and(is_active = false) FROM public.api_keys WHERE user_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
  true,
  'removing a vault member deactivates its API keys'
);
INSERT INTO private.vault_members (user_id) VALUES ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');

-- ==============================================================================
-- 5. privileged job lease
-- ==============================================================================
SET LOCAL ROLE service_role;
SELECT set_config('request.jwt.claim.role', 'service_role', true);

SELECT is(
  public.acquire_job_lease('price-ingestion-idx', '90000000-0000-4000-8000-000000000001'),
  true,
  'first job run acquires the lease'
);
SELECT is(
  public.acquire_job_lease('price-ingestion-idx', '90000000-0000-4000-8000-000000000002'),
  false,
  'parallel job run is rejected while the lease is held'
);
SELECT is(
  public.release_job_lease('price-ingestion-idx', '90000000-0000-4000-8000-000000000002'),
  false,
  'lease release with a non-matching run id does nothing'
);
SELECT is(
  public.release_job_lease('price-ingestion-idx', '90000000-0000-4000-8000-000000000001'),
  true,
  'lease release with the matching run id succeeds'
);
SELECT is(
  public.acquire_job_lease('price-ingestion-idx', '90000000-0000-4000-8000-000000000002'),
  true,
  'lease is available after completion'
);
RESET ROLE;

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.role', 'authenticated', true);
SELECT set_config('request.jwt.claim.sub', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', true);
SELECT throws_ok(
  $$SELECT public.acquire_job_lease('price-ingestion-idx', gen_random_uuid())$$,
  '42501',
  NULL,
  'job lease RPC is service_role only'
);
RESET ROLE;

-- ==============================================================================
-- 6. OCR usage and lease
-- ==============================================================================
DELETE FROM private.ocr_leases;
DELETE FROM private.ocr_usage_buckets;

SET LOCAL ROLE service_role;
SELECT set_config('request.jwt.claim.role', 'service_role', true);

SELECT is(public.acquire_ocr_lease('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '91000000-0000-4000-8000-000000000001'), 'ok', 'OCR lease acquired');
SELECT is(public.acquire_ocr_lease('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '91000000-0000-4000-8000-000000000002'), 'user_busy', 'second concurrent request for the same user is rejected');
SELECT is(public.acquire_ocr_lease('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', '91000000-0000-4000-8000-000000000003'), 'ok', 'other user can acquire in parallel');
SELECT is(public.acquire_ocr_lease('cccccccc-cccc-4ccc-8ccc-cccccccccccc', '91000000-0000-4000-8000-000000000004'), 'ok', 'third concurrent lease acquired');
SELECT is(public.acquire_ocr_lease('dddddddd-dddd-4ddd-8ddd-dddddddddddd', '91000000-0000-4000-8000-000000000005'), 'ok', 'fourth concurrent lease acquired');
SELECT is(public.acquire_ocr_lease('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', '91000000-0000-4000-8000-000000000006'), 'global_busy', 'fifth concurrent request is rejected globally');
SELECT is(public.release_ocr_lease('91000000-0000-4000-8000-000000000001'), true, 'release matching run succeeds');
SELECT is(public.release_ocr_lease('91000000-0000-4000-8000-000000000001'), false, 'second release of the same run is a no-op');
SELECT is(public.acquire_ocr_lease('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', '91000000-0000-4000-8000-000000000006'), 'ok', 'new lease accepted after release');
RESET ROLE;

DELETE FROM private.ocr_leases;
DELETE FROM private.ocr_usage_buckets;

-- hourly quota: 20 requests per user per hour
SET LOCAL ROLE service_role;
SELECT set_config('request.jwt.claim.role', 'service_role', true);
DO $$
DECLARE
  i INTEGER;
  v_run UUID;
BEGIN
  FOR i IN 1..20 LOOP
    v_run := gen_random_uuid();
    IF public.acquire_ocr_lease('ffffffff-ffff-4fff-8fff-ffffffffffff', v_run) <> 'ok' THEN
      RAISE EXCEPTION 'expected ok for request %, got a rejection', i;
    END IF;
    IF public.release_ocr_lease(v_run) IS NOT TRUE THEN
      RAISE EXCEPTION 'expected release for request %', i;
    END IF;
  END LOOP;
END $$;
SELECT is(
  public.acquire_ocr_lease('ffffffff-ffff-4fff-8fff-ffffffffffff', gen_random_uuid()),
  'rate_limited',
  '21st OCR request in the same hour window is rate limited'
);
RESET ROLE;
SELECT is(
  (SELECT count(*) FROM private.ocr_leases WHERE user_id = 'ffffffff-ffff-4fff-8fff-ffffffffffff'),
  0::bigint,
  'rate-limited request acquired no lease'
);

ROLLBACK;
