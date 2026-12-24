# ADR-099: Scan save idempotency and atomic receipt/statement writes

## Status

Proposed

## Context

Issue #92 findings 5 and 8 identified two data-integrity gaps in the scan
review flow:

- `saveReceipt` and `saveBankStatement` inserted the parent row and its child
  items in separate PostgREST calls. A failure after the parent insert left an
  orphan header (or forced a best-effort compensating delete) and a retried
  save could insert duplicates when the response was lost.
- OCR scans used a random server-side lease id, so the same client request
  could not be deduplicated by the OCR lease, and full-file uploads happened
  before the database write with no durable idempotency key to bind them to a
  commit.

## Decision

1. **Caller-generated idempotency key.** The scan review client creates one UUID
   `requestId` per reviewed payload and sends it with `saveReceipt` and
   `saveBankStatement` (the server actions validate it with Zod).
   `public.receipts` and `public.bank_statements` carry `request_id` and a
   SHA-256 `request_fingerprint`, with unique indexes on `(user_id, request_id)`
   where `request_id` is not null. A retry with the same key and fingerprint
   returns the committed row/id without inserting. Reusing a key with a
   different payload fails with a conflict and no write. The fingerprint hashes
   canonical request fields plus the uploaded file bytes; raw OCR text and file
   content are never stored in idempotency metadata.
2. **Atomic persistence RPCs.** `public.save_receipt_with_items()` writes a
   receipt header and its items in one transaction. `public
   .save_bank_statement_with_items()` writes the statement header, its items
   (which continue to trigger same-owner `cash_flow` sync) and removes
   superseded statement rows in the same transaction. Both are
   `SECURITY DEFINER` with `search_path = ''`, require the caller to be the row
   owner or `service_role`, require vault membership for authenticated callers,
   serialize concurrent retries per owner/key with an advisory transaction lock,
   and reject any `file_path` outside the owner's canonical storage prefix.
3. **Upload before commit with compensation.** Storage paths are built once on
   the server from the authenticated user id (`buildReceiptStoragePath` /
   `buildStatementStoragePath`). Files are uploaded before the RPC; if the RPC
   fails, the newly uploaded object is removed. When the RPC replays an
   already-committed request (`created = false`), the duplicate upload from the
   retry is removed and the original object is left untouched.
4. **OCR lease uses the request id.** `scanDocumentWithAI` and
   `reparseBankStatementWithAI` accept an optional `requestId` UUID (the
   scanner hook always sends one). It is used as the `p_run_id` for
   `acquire_ocr_lease`, so a duplicate in-flight scan with the same id is
   rejected with the existing lease-denied retry message instead of running
   OCR twice. Legacy callers without a `requestId` still get a server-generated
   UUID.
5. **Review recovery stays mounted.** The review form save button is disabled
   while saving; validation/network failures keep the scan review and file in
   place, and the retry reuses the same `requestId` for identical payloads.
   After an ambiguous transport failure, editing the payload is blocked until the
   pending request is retried unchanged; a definitive failure allows a new key
   when the payload changes.

## Alternatives Considered

- **Keep sequential inserts and rely on compensating deletes.** Rejected: the
  compensating path itself can fail and leaves orphans; a single RPC makes the
  write atomic and is the existing pattern for statement import.
- **Hash the uploaded file as the idempotency key.** Rejected: the same receipt
  or statement file can be intentionally imported again later; only a
  per-review request id expresses intent.
- **Enforce idempotency only in the client hook.** Rejected: network retries,
  double submits and multiple tabs are outside the hook's control; the database
  unique key is the authoritative guard.
- **Reuse `create_bank_statement_with_items` for the new save path.** Rejected:
  its signature is still called by the MCP server and lacks idempotency,
  superseded-row removal and item ownership validation; a new additive RPC
  keeps the external contract intact.

## Consequences

- Receipts and bank statements can no longer be partially written; item insert
  failures roll back the parent.
- A repeated save request is safe to retry, including after a lost HTTP
  response, and does not create duplicate cash-flow rows for statements.
- A reused `requestId` with a modified payload is rejected instead of silently
  returning unrelated data; the UI must keep the same payload on ambiguous
  retries or start a new review.
- Superseded statement files are deleted only after the replacement transaction
  commits; a failed replacement now preserves the old statement and its file.
- Additive migration `20261225000001_scan_idempotency_and_atomic_writes.sql`
  adds the columns, unique indexes, helper and RPCs; no existing RPC signature
  changes. `frontend/lib/database.types.ts` should be regenerated when the
  migration is applied so the new columns/RPCs become typed.

## Related Notes

- Supersedes nothing; builds on ADR-091 (security trust boundaries, canonical
  owner storage paths and OCR lease), ADR-095/ADR-096 (accounts and statement
  period uniqueness), ADR-020 (statement file ownership) and ADR-094 (statement
  reader pilot flow).
- Migration: `supabase/migrations/20261225000001_scan_idempotency_and_atomic_writes.sql`.
- Code: `frontend/lib/repositories/{receipts,statements}.ts`,
  `frontend/features/receipts/{actions/ocr.ts,actions/receipts.ts,hooks/use-submit-scanned-data.ts,hooks/use-ocr-scanner.ts,utils/scan-mapper.ts}`,
  `frontend/features/bank-statements/actions/statements.ts`.
- Tests: `frontend/lib/repositories/__tests__/{statements-save,scan-idempotency}.test.ts`,
  `frontend/features/receipts/__tests__/{receipts,ocr-security,use-submit-scanned-data,use-ocr-scanner,scan-mapper,statement-save-guards}.test.ts`,
  `frontend/features/bank-statements/__tests__/statements.test.ts`.
