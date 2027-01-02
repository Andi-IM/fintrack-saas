-- ==============================================================================
-- supabase/tests/wallet_import.test.sql
-- pgTAP regression tests for ADR-115 (GoPay evidence import).
-- Run with `supabase test db` against a disposable local database only.
-- Requires migrations 20270102000001 and 20270102000002.
-- ==============================================================================

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;

SELECT no_plan();

-- Fixtures: A and B are vault members; C is a user without vault membership.
INSERT INTO auth.users (id, email) VALUES
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'wallet-a@example.com'),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'wallet-b@example.com'),
  ('cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'wallet-c@example.com');

INSERT INTO private.vault_members (user_id) VALUES
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');

INSERT INTO public.accounts (
  id, user_id, type, institution_name, display_name, currency,
  opening_balance, opening_balance_at, metadata
) VALUES
  ('60000000-0000-4000-8000-000000000001', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
   'ewallet', 'GoPay', 'GoPay Saldo', 'IDR', 1193, '2026-12-31T17:00:00Z', '{}'::jsonb),
  ('60000000-0000-4000-8000-000000000002', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
   'bank', 'Jago', 'Jago', 'IDR', 0, '2026-12-31T17:00:00Z', '{}'::jsonb),
  ('60000000-0000-4000-8000-000000000003', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
   'ewallet', 'Jago', 'Tabungan by Jago', 'IDR', 0, '2026-12-31T17:00:00Z', '{}'::jsonb),
  ('60000000-0000-4000-8000-000000000004', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
   'cash', NULL, 'Kas', 'IDR', 0, '2026-12-31T17:00:00Z', '{}'::jsonb),
  ('60000000-0000-4000-8000-000000000005', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
   'ewallet', 'GoPay', 'GoPay B', 'IDR', 0, '2026-12-31T17:00:00Z', '{}'::jsonb);

INSERT INTO public.unit_accounts (
  id, user_id, unit_code, display_name, opening_balance, opening_balance_at
) VALUES (
  '70000000-0000-4000-8000-000000000001',
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  'GOPAY_COIN', 'GoPay Coins', 0, '2026-12-31T17:00:00Z'
);

SELECT set_config('request.jwt.claim.role', 'service_role', true);
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);
SELECT set_config('request.jwt.claim.sub', '', true);

-- Force deferred constraint triggers to run inside this test transaction.
-- Every bank_statement_items insert must switch back to DEFERRED: the sync
-- trigger creates the cash_flow row before the item row exists.
SET CONSTRAINTS ALL IMMEDIATE;

-- ------------------------------------------------------------------------------
-- 1. 105 -> Jago Rp30.950 + 50 coins; 331 -> Tabungan Rp9.631 + 10 coins
-- ------------------------------------------------------------------------------
CREATE TEMP TABLE first_result ON COMMIT DROP AS
SELECT public.post_wallet_import_record(
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'::uuid,
  '{"source":"gopay","externalId":"EXT105","fileSha256":null,"evidencePath":null,
    "raw":{"title":"Merchant 105","nominal":-31000,"total":31000,"occurredAt":"2024-08-04T04:39:00Z","cancelled":false},
    "overrides":{},"occurredAt":"2024-08-04T04:39:00Z","status":"posted","reviewReasons":[]}'::jsonb,
  '[{"key":"spend:1","kind":"spend","accountId":"60000000-0000-4000-8000-000000000002",
     "direction":"out","amount":30950,"date":"2024-08-04T04:39:00Z","description":"Merchant 105"}]'::jsonb,
  '{"unitAccountId":"70000000-0000-4000-8000-000000000001","amount":-50,
    "occurredAt":"2024-08-04T04:39:00Z","description":"Merchant 105"}'::jsonb
) AS result;

SELECT is((SELECT result->>'result' FROM first_result), 'created', '105 creates a record');
SELECT is((SELECT result->>'status' FROM first_result), 'posted', '105 is posted');
SELECT is(
  (SELECT cf.expense FROM public.cash_flow cf
   JOIN public.wallet_import_links l ON l.cash_flow_id = cf.id
   JOIN public.wallet_import_records r ON r.id = l.record_id
   WHERE r.external_id = 'EXT105' AND l.leg_key = 'spend:1'),
  30950::numeric,
  '105 books Rp30.950 in Jago'
);
SELECT is(
  (SELECT ule.amount FROM public.unit_ledger_entries ule
   JOIN public.wallet_import_records r ON r.id = ule.record_id
   WHERE r.external_id = 'EXT105'),
  -50::bigint,
  '105 books -50 coins in the unit ledger'
);
SELECT is(
  (SELECT count(*)::int FROM public.cash_flow cf
   JOIN public.wallet_import_links l ON l.cash_flow_id = cf.id
   JOIN public.wallet_import_records r ON r.id = l.record_id
   WHERE r.external_id = 'EXT105'),
  1,
  '105 creates exactly one Rupiah row'
);

SELECT public.post_wallet_import_record(
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'::uuid,
  '{"source":"gopay","externalId":"EXT331","raw":{"title":"Merchant 331","nominal":-9641,"total":9641,"occurredAt":"2026-10-11T02:01:00Z","cancelled":false},
    "overrides":{},"occurredAt":"2026-10-11T02:01:00Z","status":"posted","reviewReasons":[]}'::jsonb,
  '[{"key":"spend:1","kind":"spend","accountId":"60000000-0000-4000-8000-000000000003",
     "direction":"out","amount":9631,"date":"2026-10-11T02:01:00Z","description":"Merchant 331"}]'::jsonb,
  '{"unitAccountId":"70000000-0000-4000-8000-000000000001","amount":-10,
    "occurredAt":"2026-10-11T02:01:00Z","description":"Merchant 331"}'::jsonb
);

SELECT is(
  (SELECT cf.expense FROM public.cash_flow cf
   JOIN public.wallet_import_links l ON l.cash_flow_id = cf.id
   JOIN public.wallet_import_records r ON r.id = l.record_id
   WHERE r.external_id = 'EXT331' AND l.leg_key = 'spend:1'),
  9631::numeric,
  '331 books Rp9.631 in Tabungan by Jago'
);
SELECT is(
  (SELECT ule.amount FROM public.unit_ledger_entries ule
   JOIN public.wallet_import_records r ON r.id = ule.record_id
   WHERE r.external_id = 'EXT331'),
  -10::bigint,
  '331 books -10 coins'
);

-- ------------------------------------------------------------------------------
-- 2. 183 -> 20.400; 261 -> transfer 200.000 + fee 5.000; 074 refund -605;
--    073/075 net 605
-- ------------------------------------------------------------------------------
SELECT public.post_wallet_import_record(
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'::uuid,
  '{"source":"gopay","externalId":"EXT183","raw":{"title":"GoBills - PLN Token","nominal":-20400,"total":21600,"occurredAt":"2024-10-07T02:39:00Z","cancelled":false},
    "overrides":{},"occurredAt":"2024-10-07T02:39:00Z","status":"posted","reviewReasons":[]}'::jsonb,
  '[{"key":"spend:1","kind":"spend","accountId":"60000000-0000-4000-8000-000000000001",
     "direction":"out","amount":20400,"date":"2024-10-07T02:39:00Z","description":"GoBills - PLN Token"}]'::jsonb
);
SELECT is(
  (SELECT cf.expense FROM public.cash_flow cf
   JOIN public.wallet_import_links l ON l.cash_flow_id = cf.id
   JOIN public.wallet_import_records r ON r.id = l.record_id
   WHERE r.external_id = 'EXT183'),
  20400::numeric,
  '183 books |nominal| 20.400, not total 21.600'
);

SELECT public.post_wallet_import_record(
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'::uuid,
  '{"source":"gopay","externalId":"EXT261","raw":{"title":"Tarik tunai","nominal":-205000,"total":200000,"occurredAt":"2024-11-20T04:55:00Z","cancelled":false},
    "overrides":{},"occurredAt":"2024-11-20T04:55:00Z","status":"posted","reviewReasons":[]}'::jsonb,
  '[
    {"key":"transfer_out","kind":"transfer","accountId":"60000000-0000-4000-8000-000000000001","direction":"out","amount":200000,"date":"2024-11-20T04:55:00Z","description":"Tarik tunai"},
    {"key":"transfer_in","kind":"transfer","accountId":"60000000-0000-4000-8000-000000000004","direction":"in","amount":200000,"date":"2024-11-20T04:55:00Z","description":"Tarik tunai"},
    {"key":"fee","kind":"fee","accountId":"60000000-0000-4000-8000-000000000001","direction":"out","amount":5000,"date":"2024-11-20T04:55:00Z","description":"Tarik tunai"}
  ]'::jsonb
);
SELECT is(
  (SELECT count(DISTINCT cf.transfer_group_id)::int FROM public.cash_flow cf
   JOIN public.wallet_import_links l ON l.cash_flow_id = cf.id
   JOIN public.wallet_import_records r ON r.id = l.record_id
   WHERE r.external_id = 'EXT261' AND cf.transfer_group_id IS NOT NULL),
  1,
  '261 transfer principal and fee share one transfer group'
);
SELECT is(
  (SELECT cf.expense FROM public.cash_flow cf
   JOIN public.wallet_import_links l ON l.cash_flow_id = cf.id
   JOIN public.wallet_import_records r ON r.id = l.record_id
   WHERE r.external_id = 'EXT261' AND l.leg_key = 'fee'),
  5000::numeric,
  '261 fee is Rp5.000'
);
SELECT is(
  (SELECT cf.income FROM public.cash_flow cf
   JOIN public.wallet_import_links l ON l.cash_flow_id = cf.id
   JOIN public.wallet_import_records r ON r.id = l.record_id
   WHERE r.external_id = 'EXT261' AND l.leg_key = 'transfer_in'),
  200000::numeric,
  '261 principal reaches Kas'
);

SELECT public.post_wallet_import_record(
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'::uuid,
  '{"source":"gopay","externalId":"EXT074","raw":{"title":"Pengembalian Dana","nominal":605,"total":605,"occurredAt":"2024-06-30T05:37:00Z","cancelled":false},
    "overrides":{},"occurredAt":"2024-06-30T05:37:00Z","status":"posted","reviewReasons":[]}'::jsonb,
  '[{"key":"refund","kind":"refund","accountId":"60000000-0000-4000-8000-000000000001",
     "direction":"in","amount":605,"date":"2024-06-30T05:37:00Z","description":"Pengembalian Dana"}]'::jsonb
);
SELECT is(
  (SELECT cf.expense FROM public.cash_flow cf
   JOIN public.wallet_import_links l ON l.cash_flow_id = cf.id
   JOIN public.wallet_import_records r ON r.id = l.record_id
   WHERE r.external_id = 'EXT074'),
  -605::numeric,
  '074 refund stores expense = -605'
);
SELECT is(
  (SELECT cf.income FROM public.cash_flow cf
   JOIN public.wallet_import_links l ON l.cash_flow_id = cf.id
   JOIN public.wallet_import_records r ON r.id = l.record_id
   WHERE r.external_id = 'EXT074'),
  0::numeric,
  '074 refund keeps income = 0'
);

SELECT public.post_wallet_import_record(
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'::uuid,
  '{"source":"gopay","externalId":"EXT073","raw":{"title":"Merchant 73","nominal":-605,"total":605,"occurredAt":"2024-06-30T05:35:00Z","cancelled":false},
    "overrides":{},"occurredAt":"2024-06-30T05:35:00Z","status":"posted","reviewReasons":[]}'::jsonb,
  '[{"key":"spend:1","kind":"spend","accountId":"60000000-0000-4000-8000-000000000001",
     "direction":"out","amount":605,"date":"2024-06-30T05:35:00Z","description":"Merchant 73"}]'::jsonb
);
SELECT public.post_wallet_import_record(
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'::uuid,
  '{"source":"gopay","externalId":"EXT075","raw":{"title":"Merchant 75","nominal":-605,"total":605,"occurredAt":"2024-06-30T05:43:00Z","cancelled":false},
    "overrides":{},"occurredAt":"2024-06-30T05:43:00Z","status":"posted","reviewReasons":[]}'::jsonb,
  '[{"key":"spend:1","kind":"spend","accountId":"60000000-0000-4000-8000-000000000001",
     "direction":"out","amount":605,"date":"2024-06-30T05:43:00Z","description":"Merchant 75"}]'::jsonb
);
SELECT is(
  (SELECT COALESCE(SUM(cf.expense), 0) FROM public.cash_flow cf
   JOIN public.wallet_import_links l ON l.cash_flow_id = cf.id
   JOIN public.wallet_import_records r ON r.id = l.record_id
   WHERE r.external_id IN ('EXT073', 'EXT074', 'EXT075')),
  605::numeric,
  '073-075 net real expense is Rp605'
);
SELECT is(
  (SELECT COALESCE(SUM(cf.income), 0) FROM public.cash_flow cf
   JOIN public.wallet_import_links l ON l.cash_flow_id = cf.id
   JOIN public.wallet_import_records r ON r.id = l.record_id
   WHERE r.external_id IN ('EXT073', 'EXT074', 'EXT075')),
  0::numeric,
  '073-075 real income is 0'
);

-- ------------------------------------------------------------------------------
-- 3. Replay zero duplicates, sha identity, conflict, enrichment, stale
-- ------------------------------------------------------------------------------
CREATE TEMP TABLE replay_result ON COMMIT DROP AS
SELECT public.post_wallet_import_record(
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'::uuid,
  '{"source":"gopay","externalId":"EXT105","raw":{"title":"Merchant 105","nominal":-31000,"total":31000,"occurredAt":"2024-08-04T04:39:00Z","cancelled":false},
    "overrides":{},"occurredAt":"2024-08-04T04:39:00Z","status":"posted","reviewReasons":[]}'::jsonb,
  '[{"key":"spend:1","kind":"spend","accountId":"60000000-0000-4000-8000-000000000002",
     "direction":"out","amount":30950,"date":"2024-08-04T04:39:00Z","description":"Merchant 105"}]'::jsonb,
  '{"unitAccountId":"70000000-0000-4000-8000-000000000001","amount":-50,
    "occurredAt":"2024-08-04T04:39:00Z","description":"Merchant 105"}'::jsonb
) AS result;

SELECT is((SELECT result->>'result' FROM replay_result), 'replayed', 'same proof replays');
SELECT is((SELECT (result->>'revision')::int FROM replay_result), 1, 'replay keeps revision');
SELECT is(
  (SELECT count(*)::int FROM public.wallet_import_records WHERE external_id = 'EXT105'),
  1,
  'replay leaves one record'
);
SELECT is(
  (SELECT count(*)::int FROM public.cash_flow cf
   JOIN public.wallet_import_links l ON l.cash_flow_id = cf.id
   JOIN public.wallet_import_records r ON r.id = l.record_id
   WHERE r.external_id = 'EXT105'),
  1,
  'replay leaves one cash row'
);
SELECT is(
  (SELECT count(*)::int FROM public.unit_ledger_entries ule
   JOIN public.wallet_import_records r ON r.id = ule.record_id
   WHERE r.external_id = 'EXT105'),
  1,
  'replay leaves one unit entry'
);

-- Sha-only record (no external id).
SELECT public.post_wallet_import_record(
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'::uuid,
  '{"source":"gopay","externalId":null,"fileSha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "raw":{"title":"Sha only","nominal":-1000,"total":1000,"occurredAt":"2024-08-10T03:00:00Z","cancelled":false},
    "overrides":{},"occurredAt":"2024-08-10T03:00:00Z","status":"posted","reviewReasons":[]}'::jsonb,
  '[{"key":"spend:1","kind":"spend","accountId":"60000000-0000-4000-8000-000000000001",
     "direction":"out","amount":1000,"date":"2024-08-10T03:00:00Z","description":"Sha only"}]'::jsonb
);
SELECT is(
  (SELECT (public.post_wallet_import_record(
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'::uuid,
    '{"source":"gopay","externalId":null,"fileSha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "raw":{"title":"Sha only","nominal":-1000,"total":1000,"occurredAt":"2024-08-10T03:00:00Z","cancelled":false},
      "overrides":{},"occurredAt":"2024-08-10T03:00:00Z","status":"posted","reviewReasons":[]}'::jsonb,
    '[{"key":"spend:1","kind":"spend","accountId":"60000000-0000-4000-8000-000000000001",
       "direction":"out","amount":1000,"date":"2024-08-10T03:00:00Z","description":"Sha only"}]'::jsonb,
    null, null
  ))->>'result'),
  'replayed',
  'record without external id is keyed by sha256'
);
SELECT throws_ok(
  $$SELECT public.post_wallet_import_record(
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'::uuid,
    '{"source":"gopay","externalId":null,"fileSha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "raw":{"title":"Sha only","nominal":-2000,"total":2000,"occurredAt":"2024-08-10T03:00:00Z","cancelled":false},
      "overrides":{},"occurredAt":"2024-08-10T03:00:00Z","status":"posted","reviewReasons":[]}'::jsonb,
    '[{"key":"spend:1","kind":"spend","accountId":"60000000-0000-4000-8000-000000000001",
       "direction":"out","amount":2000,"date":"2024-08-10T03:00:00Z","description":"Sha only"}]'::jsonb
  )$$,
  'P0001',
  'wallet_import_conflict',
  'different raw nominal on the same identity is a conflict'
);

-- Needs-review -> resolved without expected revision; then replay.
SELECT public.post_wallet_import_record(
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'::uuid,
  '{"source":"gopay","externalId":"EXT039","raw":{"title":"GoPulsa","nominal":-101500,"total":101500,"occurredAt":"2024-05-17T13:24:00Z","cancelled":false},
    "overrides":{},"occurredAt":"2024-05-17T13:24:00Z","status":"needs_review","reviewReasons":["coins_split_unknown"]}'::jsonb
);
SELECT is(
  (SELECT count(*)::int FROM public.cash_flow cf
   JOIN public.wallet_import_links l ON l.cash_flow_id = cf.id
   JOIN public.wallet_import_records r ON r.id = l.record_id
   WHERE r.external_id = 'EXT039'),
  0,
  '039 needs_review stores no cash row'
);

CREATE TEMP TABLE resolve_result ON COMMIT DROP AS
SELECT public.post_wallet_import_record(
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'::uuid,
  '{"source":"gopay","externalId":"EXT039","raw":{"title":"GoPulsa","nominal":-101500,"total":101500,"occurredAt":"2024-05-17T13:24:00Z","cancelled":false},
    "overrides":{"rupiahAmount":100000},"occurredAt":"2024-05-17T13:24:00Z","status":"posted","reviewReasons":[]}'::jsonb,
  '[{"key":"spend:1","kind":"spend","accountId":"60000000-0000-4000-8000-000000000001",
     "direction":"out","amount":100000,"date":"2024-05-17T13:24:00Z","description":"GoPulsa"}]'::jsonb,
  '{"unitAccountId":"70000000-0000-4000-8000-000000000001","amount":-1500,
    "occurredAt":"2024-05-17T13:24:00Z","description":"GoPulsa"}'::jsonb
) AS result;

SELECT is((SELECT result->>'result' FROM resolve_result), 'resolved', '039 resolves once completed');
SELECT is((SELECT (result->>'revision')::int FROM resolve_result), 2, 'resolve bumps revision');
SELECT is(
  (SELECT count(*)::int FROM public.wallet_import_records WHERE external_id = 'EXT039'),
  1,
  'resolve leaves one record'
);
SELECT is(
  (SELECT count(*)::int FROM public.unit_ledger_entries ule
   JOIN public.wallet_import_records r ON r.id = ule.record_id
   WHERE r.external_id = 'EXT039'),
  1,
  'resolve creates one unit entry'
);

-- Stale revision with a different plan is rejected.
SELECT public.post_wallet_import_record(
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'::uuid,
  '{"source":"gopay","externalId":"EXT039","raw":{"title":"GoPulsa","nominal":-101500,"total":101500,"occurredAt":"2024-05-17T13:24:00Z","cancelled":false},
    "overrides":{"rupiahAmount":90000},"occurredAt":"2024-05-17T13:24:00Z","status":"posted","reviewReasons":[]}'::jsonb,
  '[{"key":"spend:1","kind":"spend","accountId":"60000000-0000-4000-8000-000000000001",
     "direction":"out","amount":90000,"date":"2024-05-17T13:24:00Z","description":"GoPulsa"}]'::jsonb,
  '{"unitAccountId":"70000000-0000-4000-8000-000000000001","amount":-11500,
    "occurredAt":"2024-05-17T13:24:00Z","description":"GoPulsa"}'::jsonb,
  2
);
SELECT is(
  (SELECT (public.post_wallet_import_record(
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'::uuid,
    '{"source":"gopay","externalId":"EXT039","raw":{"title":"GoPulsa","nominal":-101500,"total":101500,"occurredAt":"2024-05-17T13:24:00Z","cancelled":false},
      "overrides":{"rupiahAmount":90000},"occurredAt":"2024-05-17T13:24:00Z","status":"posted","reviewReasons":[]}'::jsonb,
    '[{"key":"spend:1","kind":"spend","accountId":"60000000-0000-4000-8000-000000000001",
       "direction":"out","amount":90000,"date":"2024-05-17T13:24:00Z","description":"GoPulsa"}]'::jsonb,
    '{"unitAccountId":"70000000-0000-4000-8000-000000000001","amount":-11500,
      "occurredAt":"2024-05-17T13:24:00Z","description":"GoPulsa"}'::jsonb,
    2
  ))->>'result'),
  'replayed',
  'same plan with matching revision/duplicate revision replays'
);
SELECT throws_ok(
  $$SELECT public.post_wallet_import_record(
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'::uuid,
    '{"source":"gopay","externalId":"EXT039","raw":{"title":"GoPulsa","nominal":-101500,"total":101500,"occurredAt":"2024-05-17T13:24:00Z","cancelled":false},
      "overrides":{"rupiahAmount":80000},"occurredAt":"2024-05-17T13:24:00Z","status":"posted","reviewReasons":[]}'::jsonb,
    '[{"key":"spend:1","kind":"spend","accountId":"60000000-0000-4000-8000-000000000001",
       "direction":"out","amount":80000,"date":"2024-05-17T13:24:00Z","description":"GoPulsa"}]'::jsonb,
    '{"unitAccountId":"70000000-0000-4000-8000-000000000001","amount":-21500,
      "occurredAt":"2024-05-17T13:24:00Z","description":"GoPulsa"}'::jsonb,
    1
  )$$,
  'P0001',
  'wallet_import_stale',
  'stale revision with a different plan is rejected'
);

-- ------------------------------------------------------------------------------
-- 4. Forced failure: no partial rows, no record, no unit entry
-- ------------------------------------------------------------------------------
SELECT throws_ok(
  $$SELECT public.post_wallet_import_record(
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'::uuid,
    '{"source":"gopay","externalId":"EXTFAIL","raw":{"title":"Atomic failure","nominal":-5000,"total":5000,"occurredAt":"2024-09-01T05:00:00Z","cancelled":false},
      "overrides":{},"occurredAt":"2024-09-01T05:00:00Z","status":"posted","reviewReasons":[]}'::jsonb,
    '[
      {"key":"transfer_out","kind":"transfer","accountId":"60000000-0000-4000-8000-000000000001","direction":"out","amount":5000,"date":"2024-09-01T05:00:00Z","description":"Atomic failure"},
      {"key":"transfer_in","kind":"transfer","accountId":"60000000-0000-4000-8000-000000000001","direction":"in","amount":5000,"date":"2024-09-01T05:00:00Z","description":"Atomic failure"}
    ]'::jsonb,
    '{"unitAccountId":"70000000-0000-4000-8000-000000000001","amount":-1,"occurredAt":"2024-09-01T05:00:00Z","description":"Atomic failure"}'::jsonb
  )$$,
  '23514',
  NULL,
  'invalid transfer legs abort the whole proof'
);
SELECT is(
  (SELECT count(*)::int FROM public.wallet_import_records WHERE external_id = 'EXTFAIL'),
  0,
  'failed proof leaves no record'
);
SELECT is(
  (SELECT count(*)::int FROM public.cash_flow WHERE description = 'Atomic failure'),
  0,
  'failed proof leaves no cash row'
);
SELECT is(
  (SELECT count(*)::int FROM public.unit_ledger_entries WHERE description = 'Atomic failure'),
  0,
  'failed proof leaves no unit entry'
);

-- ------------------------------------------------------------------------------
-- 5. Balances: GoPay Rp1.193, Coins 0; Jago/Kas/Tabungan unchanged
-- ------------------------------------------------------------------------------
SELECT is(
  (SELECT current_balance FROM public.account_balances
   WHERE account_id = '60000000-0000-4000-8000-000000000001'),
  1193::numeric,
  'GoPay Saldo stays Rp1.193 after historical import'
);
SELECT is(
  (SELECT current_balance FROM public.unit_account_balances
   WHERE unit_account_id = '70000000-0000-4000-8000-000000000001'),
  0::bigint,
  'GoPay Coins stays 0 before the cutoff'
);
SELECT is(
  (SELECT current_balance FROM public.account_balances
   WHERE account_id = '60000000-0000-4000-8000-000000000003'),
  0::numeric,
  'Tabungan by Jago balance is unchanged'
);

-- A 1 Jan 2027 transaction moves Rupiah and coin balances.
SELECT public.post_wallet_import_record(
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'::uuid,
  '{"source":"gopay","externalId":"EXT2027","raw":{"title":"Future","nominal":-500,"total":500,"occurredAt":"2027-01-01T03:00:00Z","cancelled":false},
    "overrides":{},"occurredAt":"2027-01-01T03:00:00Z","status":"posted","reviewReasons":[]}'::jsonb,
  '[{"key":"spend:1","kind":"spend","accountId":"60000000-0000-4000-8000-000000000001",
     "direction":"out","amount":500,"date":"2027-01-01T03:00:00Z","description":"Future"}]'::jsonb,
  '{"unitAccountId":"70000000-0000-4000-8000-000000000001","amount":10,
    "occurredAt":"2027-01-02T03:00:00Z","description":"Future"}'::jsonb
);
SELECT is(
  (SELECT current_balance FROM public.account_balances
   WHERE account_id = '60000000-0000-4000-8000-000000000001'),
  693::numeric,
  '1 Jan 2027 Rupiah transaction changes GoPay balance'
);
SELECT is(
  (SELECT current_balance FROM public.unit_account_balances
   WHERE unit_account_id = '70000000-0000-4000-8000-000000000001'),
  10::bigint,
  '1 Jan 2027 coin entry changes coin balance'
);

-- One-sided top up never counts as income.
CREATE TEMP TABLE summary_before ON COMMIT DROP AS
SELECT * FROM public.get_cash_flow_summary('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'::uuid, NULL, NULL);

SELECT public.post_wallet_import_record(
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'::uuid,
  '{"source":"gopay","externalId":"EXTTopup","raw":{"title":"GoPay Top Up via Flip","nominal":50000,"total":50000,"occurredAt":"2025-01-01T03:00:00Z","cancelled":false},
    "overrides":{"viaSource":"Flip"},"occurredAt":"2025-01-01T03:00:00Z","status":"posted","reviewReasons":[]}'::jsonb,
  '[{"key":"transfer_in","kind":"transfer","accountId":"60000000-0000-4000-8000-000000000001",
     "direction":"in","amount":50000,"date":"2025-01-01T03:00:00Z","description":"GoPay Top Up via Flip"}]'::jsonb
);
SELECT is(
  (SELECT cf.transfer_group_id IS NOT NULL AND cf.main_category = 'Transfer Antar Akun'
   FROM public.cash_flow cf
   JOIN public.wallet_import_links l ON l.cash_flow_id = cf.id
   JOIN public.wallet_import_records r ON r.id = l.record_id
   WHERE r.external_id = 'EXTTopup'),
  true,
  'one-sided top up is a transfer group, not income'
);
SELECT is(
  (SELECT total_income FROM public.get_cash_flow_summary('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'::uuid, NULL, NULL)),
  (SELECT total_income FROM summary_before),
  'one-sided top up does not change real income'
);

-- ------------------------------------------------------------------------------
-- 6. Statement linking: link, preserve date, restore prior on unlink
-- ------------------------------------------------------------------------------
SELECT public.post_wallet_import_record(
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'::uuid,
  '{"source":"gopay","externalId":"EXTLINK","raw":{"title":"Linked","nominal":-12345,"total":12345,"occurredAt":"2024-09-10T04:00:00Z","cancelled":false},
    "overrides":{},"occurredAt":"2024-09-10T04:00:00Z","status":"posted","reviewReasons":[]}'::jsonb,
  '[{"key":"spend:1","kind":"spend","accountId":"60000000-0000-4000-8000-000000000002",
     "direction":"out","amount":12345,"date":"2024-09-10T04:00:00Z","mainCategory":"Keinginan (Wants)","subCategory":"Hiburan","description":"Linked"}]'::jsonb
);

INSERT INTO public.bank_statements (
  id, user_id, account_id, bank_name, statement_period, opening_balance, closing_balance, file_path
) VALUES (
  '80000000-0000-4000-8000-000000000001',
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  '60000000-0000-4000-8000-000000000002', 'Jago', '2024-09-01', 0, 0, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/statement.pdf'
);
SET CONSTRAINTS ALL DEFERRED;
INSERT INTO public.bank_statement_items (
  id, statement_id, date, description, amount, type
) VALUES (
  '81000000-0000-4000-8000-000000000001',
  '80000000-0000-4000-8000-000000000001',
  '2024-09-10', 'Statement linked row', 12345, 'expense'
);
SET CONSTRAINTS ALL IMMEDIATE;
SELECT is(
  (SELECT cf.main_category FROM public.cash_flow cf WHERE cf.source_item_id = '81000000-0000-4000-8000-000000000001'),
  'Kebutuhan (Needs)',
  'statement row starts with its own category'
);

SELECT public.post_wallet_import_record(
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'::uuid,
  '{"source":"gopay","externalId":"EXTLINK2","raw":{"title":"Linked 2","nominal":-12345,"total":12345,"occurredAt":"2024-09-10T04:00:00Z","cancelled":false},
    "overrides":{},"occurredAt":"2024-09-10T04:00:00Z","status":"posted","reviewReasons":[]}'::jsonb,
  jsonb_set(
    '[{"key":"spend:1","kind":"spend","accountId":"60000000-0000-4000-8000-000000000002",
       "direction":"out","amount":12345,"date":"2024-09-10T04:00:00Z","mainCategory":"Keinginan (Wants)","subCategory":"Hiburan","description":"Linked 2"}]'::jsonb,
    '{0,linkCashFlowId}',
    (SELECT to_jsonb(id) FROM public.cash_flow WHERE source_item_id = '81000000-0000-4000-8000-000000000001')
  )
);
SELECT is(
  (SELECT cf.id FROM public.cash_flow cf
   JOIN public.wallet_import_links l ON l.cash_flow_id = cf.id
   JOIN public.wallet_import_records r ON r.id = l.record_id
   WHERE r.external_id = 'EXTLINK2' AND l.leg_key = 'spend:1'),
  (SELECT cf.id FROM public.cash_flow cf WHERE cf.source_item_id = '81000000-0000-4000-8000-000000000001'),
  'link keeps the statement row id'
);
SELECT is(
  (SELECT l.linked_existing FROM public.wallet_import_links l
   JOIN public.wallet_import_records r ON r.id = l.record_id
   WHERE r.external_id = 'EXTLINK2'),
  true,
  'link is marked linked_existing'
);
SELECT is(
  (SELECT cf.main_category FROM public.cash_flow cf WHERE cf.source_item_id = '81000000-0000-4000-8000-000000000001'),
  'Keinginan (Wants)',
  'link applies import categories to the statement row'
);
SELECT is(
  (SELECT cf.date FROM public.cash_flow cf WHERE cf.source_item_id = '81000000-0000-4000-8000-000000000001'),
  '2024-09-10T00:00:00Z'::timestamptz,
  'link preserves the statement row date'
);

-- Explicit unlink restores prior categories and creates a separate import row.
SELECT public.post_wallet_import_record(
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'::uuid,
  '{"source":"gopay","externalId":"EXTLINK2","raw":{"title":"Linked 2","nominal":-12345,"total":12345,"occurredAt":"2024-09-10T04:00:00Z","cancelled":false},
    "overrides":{},"occurredAt":"2024-09-10T04:00:00Z","status":"posted","reviewReasons":[]}'::jsonb,
  '[{"key":"spend:1","kind":"spend","accountId":"60000000-0000-4000-8000-000000000002",
     "direction":"out","amount":12345,"date":"2024-09-10T04:00:00Z","mainCategory":"Keinginan (Wants)","subCategory":"Hiburan","description":"Linked 2",
     "linkCashFlowId":null}]'::jsonb,
  NULL,
  1
);
SELECT is(
  (SELECT cf.main_category FROM public.cash_flow cf WHERE cf.source_item_id = '81000000-0000-4000-8000-000000000001'),
  'Kebutuhan (Needs)',
  'unlink restores prior main category'
);
SELECT is(
  (SELECT l.linked_existing FROM public.wallet_import_links l
   JOIN public.wallet_import_records r ON r.id = l.record_id
   WHERE r.external_id = 'EXTLINK2'),
  false,
  'unlink replaces the link with an import-created row'
);

-- ------------------------------------------------------------------------------
-- 7. Statement replacement: detach on delete, auto-relink single replacement
-- ------------------------------------------------------------------------------
SELECT public.post_wallet_import_record(
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'::uuid,
  '{"source":"gopay","externalId":"EXTRELINK","raw":{"title":"Relink","nominal":-22222,"total":22222,"occurredAt":"2024-10-05T04:00:00Z","cancelled":false},
    "overrides":{},"occurredAt":"2024-10-05T04:00:00Z","status":"posted","reviewReasons":[]}'::jsonb,
  '[{"key":"spend:1","kind":"spend","accountId":"60000000-0000-4000-8000-000000000002",
     "direction":"out","amount":22222,"date":"2024-10-05T04:00:00Z","mainCategory":"Keinginan (Wants)","subCategory":"Hiburan","description":"Relink"}]'::jsonb
);

INSERT INTO public.bank_statements (
  id, user_id, account_id, bank_name, statement_period, opening_balance, closing_balance, file_path
) VALUES (
  '80000000-0000-4000-8000-000000000002',
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  '60000000-0000-4000-8000-000000000002', 'Jago', '2024-10-01', 0, 0, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/statement-oct.pdf'
);
SET CONSTRAINTS ALL DEFERRED;
INSERT INTO public.bank_statement_items (
  id, statement_id, date, description, amount, type
) VALUES (
  '81000000-0000-4000-8000-000000000002',
  '80000000-0000-4000-8000-000000000002',
  '2024-10-05', 'Statement oct row', 22222, 'expense'
);
SET CONSTRAINTS ALL IMMEDIATE;
SELECT public.post_wallet_import_record(
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'::uuid,
  '{"source":"gopay","externalId":"EXTRELINK2","raw":{"title":"Relink 2","nominal":-22222,"total":22222,"occurredAt":"2024-10-05T04:00:00Z","cancelled":false},
    "overrides":{},"occurredAt":"2024-10-05T04:00:00Z","status":"posted","reviewReasons":[]}'::jsonb,
  jsonb_set(
    '[{"key":"spend:1","kind":"spend","accountId":"60000000-0000-4000-8000-000000000002",
       "direction":"out","amount":22222,"date":"2024-10-05T04:00:00Z","mainCategory":"Keinginan (Wants)","subCategory":"Hiburan","description":"Relink 2"}]'::jsonb,
    '{0,linkCashFlowId}',
    (SELECT to_jsonb(id) FROM public.cash_flow WHERE source_item_id = '81000000-0000-4000-8000-000000000002')
  )
);

DELETE FROM public.bank_statements WHERE id = '80000000-0000-4000-8000-000000000002';
SELECT is(
  (SELECT cf.source_item_id IS NULL
   FROM public.cash_flow cf
   JOIN public.wallet_import_links l ON l.cash_flow_id = cf.id
   JOIN public.wallet_import_records r ON r.id = l.record_id
   WHERE r.external_id = 'EXTRELINK2'),
  true,
  'deleting a statement detaches the import-linked row instead of deleting it'
);

INSERT INTO public.bank_statements (
  id, user_id, account_id, bank_name, statement_period, opening_balance, closing_balance, file_path
) VALUES (
  '80000000-0000-4000-8000-000000000003',
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  '60000000-0000-4000-8000-000000000002', 'Jago', '2024-10-01', 0, 0, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/statement-oct-replacement.pdf'
);
-- Deferred so the relink trigger runs after the statement item row exists.
SET CONSTRAINTS ALL DEFERRED;
INSERT INTO public.bank_statement_items (
  id, statement_id, date, description, amount, type
) VALUES (
  '81000000-0000-4000-8000-000000000003',
  '80000000-0000-4000-8000-000000000003',
  '2024-10-05', 'Statement oct replacement', 22222, 'expense'
);
SET CONSTRAINTS ALL IMMEDIATE;

SELECT is(
  (SELECT count(*)::int FROM public.cash_flow
   WHERE source_item_id = '81000000-0000-4000-8000-000000000003'),
  1,
  'replacement statement creates its own single row'
);
SELECT is(
  (SELECT cf.source_item_id FROM public.cash_flow cf
   JOIN public.wallet_import_links l ON l.cash_flow_id = cf.id
   JOIN public.wallet_import_records r ON r.id = l.record_id
   WHERE r.external_id = 'EXTRELINK2'),
  '81000000-0000-4000-8000-000000000003'::uuid,
  'auto-relink moves the import link to the unique replacement row'
);
SELECT is(
  (SELECT count(*)::int FROM public.cash_flow WHERE id = (
    SELECT cf.cash_flow_id FROM public.wallet_import_links cf
    JOIN public.wallet_import_records r ON r.id = cf.record_id
    WHERE r.external_id = 'EXTRELINK'
  )),
  1,
  'the earlier non-linked proof still exists'
);

-- Multiple identical rows. Replacement rows of one upload are inserted with
-- constraints deferred, as the relink trigger sees them in a real transaction.

-- Posts a GoPay proof linked to the statement row created from p_item_id.
CREATE FUNCTION pg_temp.link_import(p_external_id text, p_amount numeric, p_day date, p_item_id uuid)
RETURNS jsonb
LANGUAGE sql
AS $$
  SELECT public.post_wallet_import_record(
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'::uuid,
    jsonb_build_object(
      'source', 'gopay', 'externalId', p_external_id,
      'raw', jsonb_build_object(
        'title', p_external_id, 'nominal', -p_amount, 'total', p_amount,
        'occurredAt', p_day::text || 'T04:00:00Z', 'cancelled', false),
      'overrides', '{}'::jsonb, 'occurredAt', p_day::text || 'T04:00:00Z',
      'status', 'posted', 'reviewReasons', '[]'::jsonb),
    jsonb_build_array(jsonb_build_object(
      'key', 'spend:1', 'kind', 'spend', 'accountId', '60000000-0000-4000-8000-000000000002',
      'direction', 'out', 'amount', p_amount, 'date', p_day::text || 'T04:00:00Z',
      'description', p_external_id,
      'linkCashFlowId', (SELECT id FROM public.cash_flow WHERE source_item_id = p_item_id)))
  );
$$;

-- Statement item behind the row that an import is currently linked to
-- (NULL when that row is detached).
CREATE FUNCTION pg_temp.linked_item(p_external_id text)
RETURNS uuid
LANGUAGE sql
AS $$
  SELECT cf.source_item_id
  FROM public.wallet_import_records r
  JOIN public.wallet_import_links l ON l.record_id = r.id AND l.leg_key = 'spend:1'
  JOIN public.cash_flow cf ON cf.id = l.cash_flow_id
  WHERE r.external_id = p_external_id;
$$;

INSERT INTO public.bank_statements (
  id, user_id, account_id, bank_name, statement_period, opening_balance, closing_balance, file_path
) VALUES
  ('80000000-0000-4000-8000-000000000011', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
   '60000000-0000-4000-8000-000000000002', 'Jago', '2023-01-01', 0, 0, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/twins.pdf'),
  ('80000000-0000-4000-8000-000000000012', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
   '60000000-0000-4000-8000-000000000002', 'Jago', '2023-02-01', 0, 0, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/desc.pdf'),
  ('80000000-0000-4000-8000-000000000013', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
   '60000000-0000-4000-8000-000000000002', 'Jago', '2023-03-01', 0, 0, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/surplus.pdf'),
  ('80000000-0000-4000-8000-000000000014', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
   '60000000-0000-4000-8000-000000000002', 'Jago', '2023-04-01', 0, 0, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/taken.pdf');
SET CONSTRAINTS ALL DEFERRED;
INSERT INTO public.bank_statement_items (
  id, statement_id, date, description, amount, type
) VALUES
  ('81000000-0000-4000-8000-000000000011', '80000000-0000-4000-8000-000000000011',
   '2023-01-10', 'Twin', 33333, 'expense'),
  ('81000000-0000-4000-8000-000000000012', '80000000-0000-4000-8000-000000000011',
   '2023-01-10', 'Twin', 33333, 'expense'),
  ('81000000-0000-4000-8000-000000000021', '80000000-0000-4000-8000-000000000012',
   '2023-02-10', 'Kopi', 44444, 'expense'),
  ('81000000-0000-4000-8000-000000000022', '80000000-0000-4000-8000-000000000012',
   '2023-02-10', 'Bensin', 44444, 'expense'),
  ('81000000-0000-4000-8000-000000000031', '80000000-0000-4000-8000-000000000013',
   '2023-03-10', 'Surplus', 55555, 'expense'),
  ('81000000-0000-4000-8000-000000000032', '80000000-0000-4000-8000-000000000013',
   '2023-03-10', 'Surplus', 55555, 'expense'),
  ('81000000-0000-4000-8000-000000000041', '80000000-0000-4000-8000-000000000014',
   '2023-04-10', 'Taken', 66666, 'expense');
SET CONSTRAINTS ALL IMMEDIATE;

SELECT pg_temp.link_import('EXTTWIN1', 33333, '2023-01-10', '81000000-0000-4000-8000-000000000011');
SELECT pg_temp.link_import('EXTTWIN2', 33333, '2023-01-10', '81000000-0000-4000-8000-000000000012');
SELECT pg_temp.link_import('EXTKOPI', 44444, '2023-02-10', '81000000-0000-4000-8000-000000000021');
SELECT pg_temp.link_import('EXTBENSIN', 44444, '2023-02-10', '81000000-0000-4000-8000-000000000022');
SELECT pg_temp.link_import('EXTSURPLUS1', 55555, '2023-03-10', '81000000-0000-4000-8000-000000000031');
SELECT pg_temp.link_import('EXTSURPLUS2', 55555, '2023-03-10', '81000000-0000-4000-8000-000000000032');
SELECT pg_temp.link_import('EXTTAKEN1', 66666, '2023-04-10', '81000000-0000-4000-8000-000000000041');

-- Old time order: Kopi, then Bensin. The replacements below reverse it.
UPDATE public.cash_flow
SET date = '2023-02-10T01:00:00Z', transaction_time = '2023-02-10T01:00:00Z'
WHERE source_item_id = '81000000-0000-4000-8000-000000000021';
UPDATE public.cash_flow
SET date = '2023-02-10T02:00:00Z', transaction_time = '2023-02-10T02:00:00Z'
WHERE source_item_id = '81000000-0000-4000-8000-000000000022';

DELETE FROM public.bank_statements WHERE id IN (
  '80000000-0000-4000-8000-000000000011',
  '80000000-0000-4000-8000-000000000012',
  '80000000-0000-4000-8000-000000000013',
  '80000000-0000-4000-8000-000000000014'
);

SET CONSTRAINTS ALL DEFERRED;

INSERT INTO public.bank_statements (
  id, user_id, account_id, bank_name, statement_period, opening_balance, closing_balance, file_path
) VALUES
  ('80000000-0000-4000-8000-000000000015', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
   '60000000-0000-4000-8000-000000000002', 'Jago', '2023-01-01', 0, 0, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/twins-replacement.pdf'),
  ('80000000-0000-4000-8000-000000000016', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
   '60000000-0000-4000-8000-000000000002', 'Jago', '2023-02-01', 0, 0, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/desc-replacement.pdf'),
  ('80000000-0000-4000-8000-000000000017', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
   '60000000-0000-4000-8000-000000000002', 'Jago', '2023-03-01', 0, 0, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/surplus-replacement.pdf'),
  ('80000000-0000-4000-8000-000000000018', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
   '60000000-0000-4000-8000-000000000002', 'Jago', '2023-04-01', 0, 0, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/taken-replacement.pdf');
INSERT INTO public.bank_statement_items (
  id, statement_id, date, description, amount, type
) VALUES
  ('81000000-0000-4000-8000-000000000013', '80000000-0000-4000-8000-000000000015',
   '2023-01-10', 'Twin', 33333, 'expense'),
  ('81000000-0000-4000-8000-000000000014', '80000000-0000-4000-8000-000000000015',
   '2023-01-10', 'Twin', 33333, 'expense'),
  ('81000000-0000-4000-8000-000000000023', '80000000-0000-4000-8000-000000000016',
   '2023-02-10', 'Bensin', 44444, 'expense'),
  ('81000000-0000-4000-8000-000000000024', '80000000-0000-4000-8000-000000000016',
   '2023-02-10', 'Kopi', 44444, 'expense'),
  ('81000000-0000-4000-8000-000000000033', '80000000-0000-4000-8000-000000000017',
   '2023-03-10', 'Surplus', 55555, 'expense'),
  ('81000000-0000-4000-8000-000000000042', '80000000-0000-4000-8000-000000000018',
   '2023-04-10', 'Taken', 66666, 'expense');

UPDATE public.cash_flow
SET date = '2023-02-10T01:00:00Z', transaction_time = '2023-02-10T01:00:00Z'
WHERE source_item_id = '81000000-0000-4000-8000-000000000023';
UPDATE public.cash_flow
SET date = '2023-02-10T02:00:00Z', transaction_time = '2023-02-10T02:00:00Z'
WHERE source_item_id = '81000000-0000-4000-8000-000000000024';

-- Another record claims the replacement row before the relink trigger runs.
SELECT pg_temp.link_import('EXTTAKEN2', 66666, '2023-04-10', '81000000-0000-4000-8000-000000000042');

SET CONSTRAINTS ALL IMMEDIATE;

SELECT results_eq(
  $$SELECT item FROM (VALUES
      (pg_temp.linked_item('EXTTWIN1')), (pg_temp.linked_item('EXTTWIN2'))
    ) AS t(item) ORDER BY item$$,
  $$VALUES ('81000000-0000-4000-8000-000000000013'::uuid),
           ('81000000-0000-4000-8000-000000000014'::uuid)$$,
  'twin imports are relinked one-to-one to the two replacement rows'
);
SELECT is(
  (SELECT count(*)::int FROM public.cash_flow
   WHERE expense = 33333 AND source_item_id IS NULL),
  0,
  'twin replacement leaves no detached row'
);
SELECT is(
  (SELECT sum(expense) FROM public.cash_flow WHERE expense = 33333),
  66666::numeric,
  'twin replacement does not duplicate the total'
);

SELECT is(
  pg_temp.linked_item('EXTKOPI'),
  '81000000-0000-4000-8000-000000000024'::uuid,
  'identical description wins over time order (Kopi)'
);
SELECT is(
  pg_temp.linked_item('EXTBENSIN'),
  '81000000-0000-4000-8000-000000000023'::uuid,
  'identical description wins over time order (Bensin)'
);

SELECT is(
  num_nonnulls(pg_temp.linked_item('EXTSURPLUS1'), pg_temp.linked_item('EXTSURPLUS2')),
  1,
  '2 old and 1 new relinks exactly one import'
);
SELECT is(
  (SELECT count(*)::int FROM public.cash_flow
   WHERE expense = 55555 AND source_item_id IS NULL),
  1,
  '2 old and 1 new keeps exactly one detached row'
);

SELECT is(
  pg_temp.linked_item('EXTTAKEN2'),
  '81000000-0000-4000-8000-000000000042'::uuid,
  'a replacement linked to another record stays with that record'
);
SELECT is(
  (SELECT count(*)::int
   FROM public.wallet_import_records r
   JOIN public.wallet_import_links l ON l.record_id = r.id
   JOIN public.cash_flow cf ON cf.id = l.cash_flow_id
   WHERE r.external_id = 'EXTTAKEN1' AND cf.source_item_id IS NULL),
  1,
  'the detached import does not take an already linked replacement'
);

-- Replacements come only from the newly uploaded statement: an identical
-- unlinked row of an earlier, different statement is not a candidate.
INSERT INTO public.bank_statements (
  id, user_id, account_id, bank_name, statement_period, opening_balance, closing_balance, file_path
) VALUES
  ('80000000-0000-4000-8000-000000000019', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
   '60000000-0000-4000-8000-000000000002', 'Jago', '2023-05-01', 0, 0, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/earlier.pdf'),
  ('80000000-0000-4000-8000-000000000020', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
   '60000000-0000-4000-8000-000000000002', 'Jago', '2023-06-01', 0, 0, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/original.pdf');
SET CONSTRAINTS ALL DEFERRED;
INSERT INTO public.bank_statement_items (
  id, statement_id, date, description, amount, type
) VALUES
  ('81000000-0000-4000-8000-000000000051', '80000000-0000-4000-8000-000000000019',
   '2023-05-10', 'Overlap', 77777, 'expense');
INSERT INTO public.bank_statement_items (
  id, statement_id, date, description, amount, type
) VALUES
  ('81000000-0000-4000-8000-000000000052', '80000000-0000-4000-8000-000000000020',
   '2023-05-10', 'Overlap', 77777, 'expense');
SET CONSTRAINTS ALL IMMEDIATE;
SELECT pg_temp.link_import('EXTOVERLAP', 77777, '2023-05-10', '81000000-0000-4000-8000-000000000052');

DELETE FROM public.bank_statements WHERE id = '80000000-0000-4000-8000-000000000020';

INSERT INTO public.bank_statements (
  id, user_id, account_id, bank_name, statement_period, opening_balance, closing_balance, file_path
) VALUES (
  '80000000-0000-4000-8000-000000000021', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  '60000000-0000-4000-8000-000000000002', 'Jago', '2023-06-01', 0, 0, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/original-replacement.pdf'
);
SET CONSTRAINTS ALL DEFERRED;
INSERT INTO public.bank_statement_items (
  id, statement_id, date, description, amount, type
) VALUES (
  '81000000-0000-4000-8000-000000000053', '80000000-0000-4000-8000-000000000021',
  '2023-05-10', 'Overlap', 77777, 'expense'
);
SET CONSTRAINTS ALL IMMEDIATE;

SELECT is(
  pg_temp.linked_item('EXTOVERLAP'),
  '81000000-0000-4000-8000-000000000053'::uuid,
  'the row of the new upload takes the link'
);
SELECT results_eq(
  $$SELECT cf.main_category::text,
      EXISTS (SELECT 1 FROM public.wallet_import_links l WHERE l.cash_flow_id = cf.id)
    FROM public.cash_flow cf
    WHERE cf.source_item_id = '81000000-0000-4000-8000-000000000051'$$,
  $$VALUES ('Kebutuhan (Needs)'::text, false)$$,
  'the earlier statement row stays unlinked and untouched'
);

-- ------------------------------------------------------------------------------
-- 8. Transfer RPC guards
-- ------------------------------------------------------------------------------
SELECT throws_ok(
  $$SELECT public.update_account_transfer(
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'::uuid,
    (SELECT cf.transfer_group_id FROM public.cash_flow cf
     JOIN public.wallet_import_links l ON l.cash_flow_id = cf.id
     JOIN public.wallet_import_records r ON r.id = l.record_id
     WHERE r.external_id = 'EXT261' LIMIT 1),
    '60000000-0000-4000-8000-000000000001'::uuid,
    '60000000-0000-4000-8000-000000000004'::uuid,
    200000
  )$$,
  'P0001',
  'transfer_managed_by_import',
  'update_account_transfer refuses an import-owned group'
);

-- Manual transfer still works after the guard.
CREATE TEMP TABLE manual_transfer ON COMMIT DROP AS
SELECT public.create_account_transfer(
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'::uuid,
  '60000000-0000-4000-8000-000000000001'::uuid,
  '60000000-0000-4000-8000-000000000004'::uuid,
  10000,
  '2024-11-21T04:00:00Z'::timestamptz
) AS result;
SELECT is(
  (SELECT (result->>'transfer_group_id') IS NOT NULL FROM manual_transfer),
  true,
  'create_account_transfer still works'
);

-- Delete guard for a group containing linked_existing rows.
INSERT INTO public.bank_statements (
  id, user_id, account_id, bank_name, statement_period, opening_balance, closing_balance, file_path
) VALUES (
  '80000000-0000-4000-8000-000000000004',
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  '60000000-0000-4000-8000-000000000002', 'Jago', '2024-11-01', 0, 0, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/statement-nov.pdf'
);
SET CONSTRAINTS ALL DEFERRED;
INSERT INTO public.bank_statement_items (
  id, statement_id, date, description, amount, type
) VALUES (
  '81000000-0000-4000-8000-000000000004',
  '80000000-0000-4000-8000-000000000004',
  '2024-11-22', 'Statement transfer leg', 15000, 'expense'
);
SET CONSTRAINTS ALL IMMEDIATE;
SELECT public.post_wallet_import_record(
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'::uuid,
  '{"source":"gopay","externalId":"EXTTRANSFERLINK","raw":{"title":"Linked transfer","nominal":-15000,"total":15000,"occurredAt":"2024-11-22T04:00:00Z","cancelled":false},
    "overrides":{},"occurredAt":"2024-11-22T04:00:00Z","status":"posted","reviewReasons":[]}'::jsonb,
  jsonb_set('[{"key":"transfer_out","kind":"transfer","accountId":"60000000-0000-4000-8000-000000000002",
     "direction":"out","amount":15000,"date":"2024-11-22T04:00:00Z","description":"Linked transfer"}]'::jsonb,
    '{0,linkCashFlowId}',
    (SELECT to_jsonb(id) FROM public.cash_flow WHERE source_item_id = '81000000-0000-4000-8000-000000000004'))
);
SELECT throws_ok(
  $$SELECT public.delete_account_transfer(
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'::uuid,
    (SELECT cf.transfer_group_id FROM public.cash_flow cf
     JOIN public.wallet_import_links l ON l.cash_flow_id = cf.id
     JOIN public.wallet_import_records r ON r.id = l.record_id
     WHERE r.external_id = 'EXTTRANSFERLINK' LIMIT 1)
  )$$,
  'P0001',
  'transfer_managed_by_import',
  'delete_account_transfer refuses a group with linked_existing rows'
);

-- ------------------------------------------------------------------------------
-- 9. RLS and membership isolation
-- ------------------------------------------------------------------------------
SELECT set_config('request.jwt.claim.role', 'service_role', true);
SELECT set_config('request.jwt.claim.sub', '', true);
INSERT INTO public.wallet_import_records (
  id, user_id, source, external_id, file_sha256, raw, overrides, occurred_at,
  status, review_reasons, revision
) VALUES
  ('90000000-0000-4000-8000-000000000001', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
   'gopay', 'EXT-B', NULL, '{"title":"B record"}'::jsonb, '{}'::jsonb, NULL, 'evidence_only', '{}', 1),
  ('90000000-0000-4000-8000-000000000002', 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
   'gopay', 'EXT-C', NULL, '{"title":"C record"}'::jsonb, '{}'::jsonb, NULL, 'evidence_only', '{}', 1);

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.role', 'authenticated', true);
SELECT set_config('request.jwt.claims', '{"role":"authenticated"}', true);
SELECT set_config('request.jwt.claim.sub', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', true);
SELECT is(
  (SELECT count(*)::int FROM public.wallet_import_records WHERE user_id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'),
  0,
  'user A cannot read user B records'
);
SELECT ok(
  (SELECT count(*)::int FROM public.wallet_import_records) > 0,
  'user A can read own records'
);

SELECT set_config('request.jwt.claim.sub', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', true);
SELECT is(
  (SELECT count(*)::int FROM public.wallet_import_records WHERE user_id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'),
  1,
  'user B can read own record'
);
SELECT is(
  (SELECT count(*)::int FROM public.wallet_import_records),
  1,
  'user B sees no other records'
);

SELECT set_config('request.jwt.claim.sub', 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', true);
SELECT is(
  (SELECT count(*)::int FROM public.wallet_import_records),
  0,
  'non-member user C sees no records even for their own row'
);

-- Authenticated writes to RPC-only tables are denied.
SELECT set_config('request.jwt.claim.sub', 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', true);
SELECT throws_ok(
  $$INSERT INTO public.wallet_import_records (
      user_id, source, external_id, raw, status
    ) VALUES (
      'cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'gopay', 'EXT-C2', '{}'::jsonb, 'evidence_only'
    )$$,
  '42501',
  NULL,
  'authenticated cannot insert wallet_import_records directly'
);

-- Mapping ownership trigger rejects another user's account.
SELECT set_config('request.jwt.claim.sub', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', true);
INSERT INTO public.wallet_import_mappings (user_id, source, kind, key, account_id)
VALUES ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'gopay', 'account', '  GO PAY   SALDO ', '60000000-0000-4000-8000-000000000001');
SELECT is(
  (SELECT key FROM public.wallet_import_mappings
   WHERE user_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' AND kind = 'account'),
  'go pay saldo',
  'mapping key is trimmed, lowercased and space-normalized'
);
SELECT throws_ok(
  $$INSERT INTO public.wallet_import_mappings (user_id, source, kind, key, account_id)
    VALUES ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'gopay', 'account', 'foreign', '60000000-0000-4000-8000-000000000005')$$,
  '42501',
  NULL,
  'mapping cannot reference another user account'
);
SELECT throws_ok(
  $$INSERT INTO public.wallet_import_mappings (user_id, source, kind, key, main_category)
    VALUES ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'gopay', 'merchant_category', 'x', 'Transfer Antar Akun')$$,
  '23514',
  NULL,
  'merchant category mapping rejects transfer categories'
);

-- RPC caller boundary.
SELECT set_config('request.jwt.claim.sub', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', true);
SELECT throws_ok(
  $$SELECT public.post_wallet_import_record(
    'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'::uuid,
    '{"source":"gopay","externalId":"EXT-X","raw":{"title":"X"},"overrides":{},"status":"evidence_only","reviewReasons":[]}'::jsonb
  )$$,
  '42501',
  NULL,
  'authenticated caller cannot import for another user'
);
SELECT set_config('request.jwt.claim.sub', 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', true);
SELECT throws_ok(
  $$SELECT public.post_wallet_import_record(
    'cccccccc-cccc-4ccc-8ccc-cccccccccccc'::uuid,
    '{"source":"gopay","externalId":"EXT-Y","raw":{"title":"Y"},"overrides":{},"status":"evidence_only","reviewReasons":[]}'::jsonb
  )$$,
  '42501',
  NULL,
  'non-member caller cannot post records'
);

-- ------------------------------------------------------------------------------
-- 10. Storage policies: owner folder, unreferenced delete, membership
-- ------------------------------------------------------------------------------
RESET ROLE;
SELECT set_config('request.jwt.claim.role', 'service_role', true);
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);
SELECT set_config('request.jwt.claim.sub', '', true);

SELECT is(
  (SELECT public FROM storage.buckets WHERE id = 'wallet-evidence'),
  false,
  'wallet-evidence bucket is private'
);
SELECT is(
  (SELECT file_size_limit FROM storage.buckets WHERE id = 'wallet-evidence'),
  4194304::bigint,
  'wallet-evidence bucket limits files to 4 MB'
);
SELECT ok(
  (SELECT allowed_mime_types FROM storage.buckets WHERE id = 'wallet-evidence')
    @> ARRAY['image/png', 'image/jpeg', 'image/webp'],
  'wallet-evidence bucket allows png/jpeg/webp'
);

INSERT INTO storage.objects (bucket_id, name, owner) VALUES
  ('wallet-evidence', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/gopay/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.png', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
  ('wallet-evidence', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb/gopay/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.png', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');

UPDATE public.wallet_import_records
SET evidence_path = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/gopay/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.png'
WHERE user_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' AND external_id = 'EXT105';

-- Owner A can see own object but not B's object.
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.role', 'authenticated', true);
SELECT set_config('request.jwt.claims', '{"role":"authenticated"}', true);
SELECT set_config('request.jwt.claim.sub', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', true);
SELECT is(
  (SELECT count(*)::int FROM storage.objects
   WHERE bucket_id = 'wallet-evidence'
     AND name = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb/gopay/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.png'),
  0,
  'user A cannot read user B wallet evidence'
);
SELECT is(
  (SELECT count(*)::int FROM storage.objects
   WHERE bucket_id = 'wallet-evidence'
     AND name = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/gopay/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.png'),
  1,
  'user A can read own wallet evidence'
);

-- Referenced path cannot be deleted; unreferenced path can.
-- Newer Storage schemas block direct DELETEs unless this is set; RLS still applies.
SELECT set_config('storage.allow_delete_query', 'true', true);
DELETE FROM storage.objects
WHERE bucket_id = 'wallet-evidence'
  AND name = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/gopay/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.png';
SELECT is(
  (SELECT count(*)::int FROM storage.objects
   WHERE bucket_id = 'wallet-evidence'
     AND name = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/gopay/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.png'),
  1,
  'storage DELETE policy refuses a referenced evidence path'
);

-- Non-member C cannot read the bucket.
SELECT set_config('request.jwt.claim.sub', 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', true);
SELECT is(
  (SELECT count(*)::int FROM storage.objects WHERE bucket_id = 'wallet-evidence'),
  0,
  'non-member cannot read wallet evidence'
);

RESET ROLE;
SELECT set_config('request.jwt.claim.role', 'service_role', true);
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);
SELECT set_config('request.jwt.claim.sub', '', true);

SELECT * FROM finish();
ROLLBACK;
