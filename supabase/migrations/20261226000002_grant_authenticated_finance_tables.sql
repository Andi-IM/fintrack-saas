-- Explicit table privileges for finance tables. Row access stays governed by RLS
-- (owner policies and the restrictive "Vault members only" policy). Grants follow
-- the policies: full CRUD where users have CRUD policies, SELECT only where writes
-- happen through service_role. Tables created under a role whose default privileges
-- omit authenticated are otherwise unreadable by signed-in users. anon is
-- intentionally not granted here (see 20261226000001).

GRANT SELECT, INSERT, UPDATE, DELETE ON public.cash_flow TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.bank_statements TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.bank_statement_items TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.receipts TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.receipts_items TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.investment_accounts TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.investment_holdings TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.investment_transactions TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.api_keys TO authenticated;
GRANT SELECT ON public.portfolio_snapshots TO authenticated;
GRANT SELECT ON public.investment_price_snapshots TO authenticated;

GRANT ALL ON public.cash_flow TO service_role;
GRANT ALL ON public.bank_statements TO service_role;
GRANT ALL ON public.bank_statement_items TO service_role;
GRANT ALL ON public.receipts TO service_role;
GRANT ALL ON public.receipts_items TO service_role;
GRANT ALL ON public.investment_accounts TO service_role;
GRANT ALL ON public.investment_holdings TO service_role;
GRANT ALL ON public.investment_transactions TO service_role;
GRANT ALL ON public.api_keys TO service_role;
GRANT ALL ON public.portfolio_snapshots TO service_role;
GRANT ALL ON public.investment_price_snapshots TO service_role;
