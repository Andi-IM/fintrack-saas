-- ==============================================================================
-- supabase/tests/authenticated_table_grants.test.sql
-- pgTAP regression test for issue #92: signed-in users keep the table privileges
-- their RLS policies expect. Without these grants the app fails with
-- "permission denied for table ..." on a database whose default privileges omit
-- authenticated. Run with `supabase test db` against a disposable database only.
-- Role-independent: no SET ROLE, because pgTAP writes its result bookkeeping in
-- the current session.
-- ==============================================================================

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;

SELECT no_plan();

SELECT is(
  has_table_privilege('authenticated', t.name, p.privilege),
  true,
  format('authenticated has %s on %s', p.privilege, t.name)
)
FROM (VALUES
  ('public.cash_flow'),
  ('public.bank_statements'),
  ('public.bank_statement_items'),
  ('public.receipts'),
  ('public.receipts_items'),
  ('public.investment_accounts'),
  ('public.investment_holdings'),
  ('public.investment_transactions'),
  ('public.api_keys')
) AS t(name)
CROSS JOIN (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE')) AS p(privilege);

SELECT is(
  has_table_privilege('authenticated', t.name, 'SELECT'),
  true,
  format('authenticated has SELECT on %s', t.name)
)
FROM (VALUES
  ('public.portfolio_snapshots'),
  ('public.investment_price_snapshots')
) AS t(name);

SELECT is(
  has_table_privilege('authenticated', t.name, 'INSERT'),
  false,
  format('authenticated has no INSERT on %s (service_role writes it)', t.name)
)
FROM (VALUES
  ('public.portfolio_snapshots'),
  ('public.investment_price_snapshots')
) AS t(name);

SELECT * FROM finish();

ROLLBACK;
