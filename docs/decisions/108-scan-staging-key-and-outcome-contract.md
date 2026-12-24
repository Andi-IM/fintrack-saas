# ADR-108: Scan staging key and save outcome contract

## Status

Proposed

## Context

ADR-105 made scan saves idempotent in the database: `scan_request_ops` maps
`(user_id, kind, request_id)` to a payload fingerprint and a result, and the
parent, item, and cash-flow writes run in one RPC transaction. The client side
was not complete for issue #92 finding 8:

- The staged file path was generated with a timestamp and a random suffix
  (`buildReceiptStoragePath`, `buildStatementStoragePath`). A retry of the same
  request therefore uploaded a second object, and a committed row could point
  at a file that a later retry would not reuse.
- A failed RPC removed the staged object whether or not the commit had
  happened. A transport error after commit therefore deleted the file that the
  committed row referenced.
- The UI could not tell a definitive failure (nothing committed, edit and
  resubmit is safe) from an unknown outcome (the commit may have happened, the
  same request must be retried). An unknown outcome from the action arrived as
  a generic error and allowed an edited payload under a new key.

## Decision

1. **Deterministic staging key.** A staged file is stored at
   `${userId}/${requestId}` in the `receipts` or `statements` bucket. The key
   has no timestamp, folder from the merchant name, or extension. The owner
   prefix keeps storage RLS unchanged. The request id is already validated as a
   UUID at the server action boundary.
2. **Upload without overwrite.** `stageRequestFile` uploads with `upsert: false`.
   If the object exists, it is reused only when its bytes equal the bytes of this
   attempt. Different bytes under the same request id are an
   `IDEMPOTENCY_CONFLICT_ERROR`. The file is not hashed into the fingerprint;
   the fingerprint covers the canonical payload, and the bytes are compared
   directly.
3. **Cleanup only on a definitive failure.** A staged object is removed only when
   this attempt created it and the RPC error carries a five-character SQLSTATE.
   Database functions roll back on error, so the commit did not happen. Errors
   without a SQLSTATE (transport, PostgREST) are treated as ambiguous and the
   object is kept. A reused object is never removed by the attempt that reused it.
4. **Outcome in the action contract.** `AmbiguousSaveError` is thrown by the
   repositories for an ambiguous RPC error. The receipt and statement actions
   return `{ success: false, error, unknownOutcome: true }` for it. The review
   hook keeps the request id and the payload, shows the ambiguous message, and
   blocks an edited resubmit until the user retries the same payload or reloads.
   A definitive failure allows an edit, which starts a new request id.
5. **Messages.** Repository errors for conflict and removed keys use the constants
   in `lib/repositories/scan-idempotency.ts`. The generic statement failure does
   not forward the raw database message to the UI.
6. **Database.** No new migration is needed for the key or the period guard.
   `scan_request_ops` (`20261227000001`) and the tombstone RPCs
   (`20261230000001`) already provide the key and the result. Statement exact
   period uniqueness is `bank_statements_account_period_unique` on
   `(account_id, statement_period)` (`20261224000002`); `account_id` belongs to one
   owner, so a separate owner column in the index adds nothing.
   pgTAP additions cover a second account in the same period and set
   `request.jwt.claims` so `auth.role()` and `auth.uid()` resolve in tests.

## Consequences

- Retrying the same request after a timeout replays the committed result and
  does not upload a second object.
- A committed row never loses its file to a later error for the same request.
- **Residual risk.** Two concurrent requests with the same id and the same bytes
  share one object. If one of them fails with a definitive SQLSTATE and removes
  the object while the other is still in its transaction, the other can commit a
  row whose file is gone. Deterministic validation makes both fail together, so
  the window needs a transient SQLSTATE on one side only. The fix would be a
  per-request advisory lock before upload, which is not part of this change.
- Orphaned objects are still possible when the process dies between upload and
  RPC for a request that never retries. This change does not add a sweeper for
  them; the deterministic key limits them to one object per request id.
- The pgTAP suites are written but were not executed against any project in this
  change. Execution needs explicit permission on the disposable project.

## Refines

- ADR-105: the key, fingerprint, and tombstone rules are unchanged. This ADR
  decides the client staging key and the outcome contract around them.
- ADR-020: the old file is removed after commit only when no other row
  references it.
