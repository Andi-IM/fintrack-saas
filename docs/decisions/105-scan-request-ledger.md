# ADR-105: Scan request ledger for idempotent saves

## Status

Proposed

## Context

ADR-099 added `request_id` and `request_fingerprint` columns to `receipts` and
`bank_statements`, with a unique index on `(user_id, request_id)`, and moved
parent and item writes into single RPCs. That protects against duplicate rows,
but idempotency still depends on the parent row being present. Two gaps remain
for issue #92 finding 8:

- The key-to-result mapping is not a first-class record. Replay and conflict
  decisions read parent columns, and a request key cannot be recorded without
  creating a parent row.
- The ledger and the parent cannot be reasoned about separately, so future
  scan kinds would need their own columns on their own tables.

## Decision

1. **Ledger table.** `public.scan_request_ops` is keyed by
   `(user_id, kind, request_id)`, where `kind` is `receipt` or
   `bank_statement`. It stores the SHA-256 payload fingerprint and a foreign key
   to the committed row (`receipt_id` or `statement_id`, exactly one set per
   kind). It holds no OCR text, file bytes, or raw payload.
2. **Replay and conflict in the RPC.** `save_receipt_with_items` and
   `save_bank_statement_with_items` take the owner+request advisory lock, read
   the ledger first, return `created = false` for a matching fingerprint, and
   raise `23505` without any write for a different fingerprint. Each insert
   writes its ledger row in the same transaction as the parent.
3. **Backfill.** The migration copies existing parent rows that carry
   `request_id` and a valid fingerprint into the ledger, so retries issued
   after deployment still resolve to the committed row.
4. **Access.** RLS is enabled. `PUBLIC`, `anon` and `authenticated` have no
   privileges on the table. Only the SECURITY DEFINER RPCs read or write it.
5. **Lifetime.** Ledger rows outlive the committed row. The foreign keys use
   `ON DELETE SET NULL`. When a committed scan is later deleted or superseded,
   its ledger row stays as a tombstone (`receipt_id` or `statement_id` is NULL).
   A retry of that key raises `23505` and writes nothing, so a removed row is
   never recreated. See the addendum below.

Parent `request_id` columns and their unique indexes from ADR-099 stay in place
as a second guard. Only the RPC bodies change, with the same signatures.

## Consequences

- The application code is unchanged, and the RPC signatures are unchanged. The
  app therefore works with the ADR-099 bodies (`20261225000001`) and with the
  bodies in `20261227000001`. Apply `20261227000001` to enable ledger replay.
- Range overlap decisions for statements remain in the server action (ADR-020),
  which passes `replace_statement_ids`; the RPC deletes those rows in the same
  transaction as the insert. The SQL guard enforces only exact `(account_id,
  statement_period)` equality, which `bank_statements_account_period_unique`
  already backs.
- The repository still removes an uploaded object on any RPC error. Changing
  that to remove only on definitive SQLSTATE errors is deferred until the
  pinned repository tests are updated with approval.
- No application code paths call the ledger table directly, so no generated
  Supabase types change.

## Refines

ADR-099 (the request key, fingerprint and atomic RPC contract are unchanged).

## Addendum: coverage replacement inside the transaction

Migration `20261229000001` moves covered-month deletion into `save_bank_statement_with_items`. The application sends `coverage_start`/`coverage_end` and removes only the `replaced_file_paths` returned after commit. Stored periods are single months, so partial overlap cannot occur; an exact month is still rejected as a duplicate. The application requires this migration before deployment.

## Addendum: tombstoned request keys

Migration `20261230000001` replaces Decision 5. Deleting a receipt or
superseding a statement no longer removes its ledger row. The row keeps the
key and fingerprint and sets the committed-row id to NULL. The check constraint
allows NULL only for that removed-row case. A replay of a tombstoned key raises
`23505` with a message that names the removed row, before any write. Both RPC
signatures are unchanged. The application requires this migration before a
retry path can reach a removed row.
