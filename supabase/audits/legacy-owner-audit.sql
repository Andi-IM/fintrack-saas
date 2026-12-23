-- ==============================================================================
-- Read-only audit: legacy owner distribution (finding: legacy-owner-backfill)
-- Run on an ALREADY DEPLOYED database in a read-only session. Writes nothing.
--
-- Operator procedure
--   1. Run this script (psql -f supabase/audits/legacy-owner-audit.sql) and keep
--      the output with the deployment record.
--   2. Compare the NULL-owner counts and owner distribution against a verified
--      historical backup / owner evidence (login records, uploaded files, old
--      single-user deployment notes). Never conclude that the first row in
--      auth.users owns the data.
--   3. If NULL-owner rows remain on a pre-fix database and evidence names one
--      legacy owner, apply the backfill migration in a transaction with
--      SET LOCAL fintrack.legacy_owner_id = '<verified uuid>'.
--   4. If rows belong to more than one person, reconcile row by row from the
--      backup before running the backfill. Do not delete financial rows.
-- ==============================================================================

-- 1. NULL owner counts (only non-zero on databases that never completed the
--    explicit-owner backfill migration).
SELECT 'cash_flow' AS table_name, count(*) AS null_owner_rows
FROM public.cash_flow WHERE user_id IS NULL
UNION ALL
SELECT 'bank_statements', count(*)
FROM public.bank_statements WHERE user_id IS NULL
UNION ALL
SELECT 'receipts', count(*)
FROM public.receipts WHERE user_id IS NULL;

-- 2. Owner distribution per financial table.
SELECT 'cash_flow' AS table_name, user_id, count(*) AS rows, min(created_at) AS first_seen, max(created_at) AS last_seen
FROM public.cash_flow
GROUP BY user_id
UNION ALL
SELECT 'bank_statements', user_id, count(*), min(created_at), max(created_at)
FROM public.bank_statements
GROUP BY user_id
UNION ALL
SELECT 'receipts', user_id, count(*), min(created_at), max(created_at)
FROM public.receipts
GROUP BY user_id
ORDER BY table_name, rows DESC;

-- 3. Accounts present in auth.users vs. accounts that actually own data.
SELECT u.id AS user_id,
       u.email,
       u.created_at,
       EXISTS (SELECT 1 FROM private.vault_members m WHERE m.user_id = u.id) AS is_vault_member,
       (SELECT count(*) FROM public.api_keys k WHERE k.user_id = u.id AND k.is_active) AS active_api_keys
FROM auth.users u
ORDER BY u.created_at;

-- 4. Operator query: deactivate API keys owned by anyone who is not a verified
--    vault member (run only after private.vault_members is provisioned):
--
--   UPDATE public.api_keys k
--   SET is_active = false, updated_at = now()
--   WHERE NOT EXISTS (SELECT 1 FROM private.vault_members m WHERE m.user_id = k.user_id);
