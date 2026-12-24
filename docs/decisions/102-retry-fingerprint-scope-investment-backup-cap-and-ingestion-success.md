# ADR-102: Retry Fingerprint Scope, Investment Backup Cap, and Ingestion Success

## Status

Accepted

## Supersedes

Refines the fingerprint and retry rules in ADR-099 and the export and price-refresh rules in ADR-100. It does not replace either ADR.

## Context

Issue #92 review found three gaps not covered by ADR-099 or ADR-100:

- A bank statement save retried with the same `requestId` was rejected by the period and overlap checks before the RPC could recognize the committed row. ADR-099 says the fingerprint decides replay versus conflict, but it does not say which fields count as canonical.
- `GET /api/investments/export` read all accounts and holdings in one unbounded query and had no size limit. A backup larger than the 4 MiB import limit could be exported but not restored.
- `POST /api/investments/refresh-prices` treated any HTTP 200 from an ingestion function as success. The IDX function returns `success: true` with `updated: 0` when it fails to write any price, so a silent failure was reported as success.

## Decision

1. **Same-key retries go to the RPC.** A bank statement save with a `requestId` that already has a committed row skips the period and overlap checks. `public.save_bank_statement_with_items()` decides replay versus conflict from the fingerprint.
2. **Fingerprint fields.** The repository fingerprint covers the account ID, statement period, opening and closing balances, the item fields (date, description, amount, type, category), and the SHA-256 of the uploaded bytes. It excludes `bankName` and `replaceStatementIds`: both are derived from the account and the current rows, so including them makes a committed retry look like a different payload.
3. **Export is paged and capped.** Accounts and holdings are read in pages of `PAGE_SIZE` ordered by `id`. A serialized backup larger than `MAX_INVESTMENT_BACKUP_BYTES` (4 MiB, `frontend/lib/investments/backup-limits.ts`) returns `413`. Export and import share this constant, so every exported backup can be restored.
4. **Ingestion success requires written prices.** The refresh job counts a function run as successful only when the body has `success === true` and, for runs with `totalSymbols > 0`, `updated > 0`. Any other run returns `502`. The IDX function sets `updated` to the number of successful upserts, and each run uses a new timestamp, so a day with unchanged prices still writes rows and is not a false failure.

## Alternatives Considered

- **Keep the period checks before replay.** Rejected: they reject the row the same request already committed, which produces a false conflict.
- **Include `bankName` and `replaceStatementIds` in the fingerprint.** Rejected: both change between attempts, so committed retries would conflict.
- **Export without a cap.** Rejected: backups above the import limit cannot be restored, and the response is unbounded in memory.
- **Export cap above the import cap.** Rejected for the same reason: the exported file would be unrestorable.
- **Trust HTTP 200 alone.** Rejected: the IDX function returns 200 with `updated: 0` when it writes nothing.

## Consequences

- Positive: a committed bank statement retry returns its original ID instead of an error. Every exported backup can be imported. A run that writes no prices is visible as a failure.
- Trade-off: an export above 4 MiB fails with `413` and gives no partial file. Users with very large portfolios need a different backup path, which is out of scope.
- Trade-off: export and the item-level fingerprint now make more queries and hash the file bytes on each save attempt.
- Risk: the zero-update rule depends on the ingestion functions counting successful upserts. If a function changes `updated` to mean changed rows only, runs with no price change will be reported as failures. Tests in `frontend/app/api/investments/__tests__/refresh-prices.test.ts` pin the current meaning only through a mock.
- Limitation: the in-memory fake statement repository (`frontend/lib/repositories/fake-statements.ts`) identifies the file by name and size, not by SHA-256. Its retry behavior does not match production for a same-key retry with different bytes of equal size.

## Related Notes

- ADR-099 (scan idempotency and atomic writes).
- ADR-100 (investment data routes and price refresh job).
- `frontend/features/bank-statements/actions/statements.ts`
- `frontend/lib/repositories/statements.ts`
- `frontend/app/api/investments/export/route.ts`
- `frontend/app/api/investments/refresh-prices/route.ts`
- `supabase/functions/price-ingestion-idx/index.ts`
