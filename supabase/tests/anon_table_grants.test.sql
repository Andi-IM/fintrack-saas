-- ==============================================================================
-- supabase/tests/anon_table_grants.test.sql
-- pgTAP regression test for issue #92: the anon role has no table privileges
-- on the finance tables. Run with `supabase test db` against a disposable
-- database only. Role-independent: no SET ROLE, because pgTAP writes its
-- result bookkeeping in the current session.
-- ==============================================================================

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;

SELECT no_plan();

SELECT is(
  has_table_privilege('anon', t.name, p.privilege),
  false,
  format('anon has no %s on %s', p.privilege, t.name)
)
FROM (VALUES
  ('public.accounts'),
  ('public.bank_statement_items'),
  ('public.bank_statements'),
  ('public.cash_flow'),
  ('public.receipts')
) AS t(name)
CROSS JOIN (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE')) AS p(privilege);

SELECT * FROM finish();

ROLLBACK;
