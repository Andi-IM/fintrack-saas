# ADR-112: Reject direct inserts of tombstoned scan requests

## Status

Proposed

## Supersedes

None. Extends the tombstone rules in ADR-105.

## Context

ADR-105 keeps a `scan_request_ops` ledger row when a receipt or statement is
removed. The row's `receipt_id` or `statement_id` becomes NULL, and the save RPCs
raise 23505 for that request key, so a retry cannot recreate the removed scan.

The RPC check is the only enforcement. `authenticated` holds table
`INSERT` on `public.receipts` and `public.bank_statements`
(`20261226000002_grant_authenticated_finance_tables.sql`). The owner INSERT
policies check only `user_id` and the `file_path` prefix. The restrictive
"Vault members only" policies check only membership. None of them inspect
`request_id`. A signed-in member can therefore send a direct PostgREST insert with
a tombstoned `request_id` and bypass the RPC.

The unique index on `(user_id, request_id)` does not cover this case. It applies
only while a live row exists, and a deleted row leaves no row to collide with.

Constraints:
- The fix must not change the RPC path. A fresh key has no ledger row when the
  parent insert runs.
- The ledger table has no grants for `authenticated`, so the check must run in a
  `SECURITY DEFINER` function.

## Decision

Add BEFORE INSERT triggers on `public.receipts` and `public.bank_statements`
(migration `20261231000001_reject_removed_scan_request_insert.sql`). Each trigger
raises 23505 when a `scan_request_ops` row exists with the same `user_id`, the
matching `kind`, the same `request_id`, and a NULL parent id. The functions are
`SECURITY DEFINER` with `SET search_path = ''`, and `EXECUTE` is revoked from
PUBLIC, anon, and authenticated. The trigger names carry a `trg_zz_` prefix so
they run after `trg_set_user_id_*`.

## Alternatives Considered

- **REVOKE INSERT on both parent tables from authenticated.** This closes the
  path directly. It was not chosen as the first step because it changes grants
  for every caller and needs a full frontend audit for direct parent inserts.
  It remains a candidate if the trigger proves insufficient.
- **Tighten the INSERT RLS policy with a `NOT EXISTS` on the ledger.** The policy
  would need to read `scan_request_ops`, which `authenticated` cannot select,
  so it would need the same definer function. RLS would also add a subquery to
  every insert.
- **Rely on the RPCs and document the gap.** Rejected: the direct path is open
  to any vault member.

## Consequences

- Positive: a removed scan cannot be recreated through the table API.
- Positive: the RPC behavior is unchanged. Tombstones were already rejected before
  the insert, and a fresh key has no ledger row.
- Trade-off: one indexed EXISTS lookup per insert on both tables when
  `request_id` is set. The lookup uses the ledger primary key.
- Risk: a `request_id` that was reused by a legitimate direct insert after a
  delete now fails. Direct inserts with `request_id` are not produced by the app.
- Risk: the trigger is a second enforcement point for the same rule. The
  migration and tests must stay in step with the RPC messages.

## Related Notes

- [ADR-105](105-scan-request-ledger.md) - Scan request ledger for idempotent saves
- `supabase/migrations/20261231000001_reject_removed_scan_request_insert.sql`
- `supabase/tests/scan_request_tombstones.test.sql`
