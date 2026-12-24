# ADR-103: Decimal Strings in Investment Backup Files

## Status

Accepted

## Supersedes

None. Extends the backup contract in ADR-102 (4 MiB cap).

## Context

The investment backup (`GET /api/investments/export`, `POST /api/investments/import`) wrote every money and quantity column as a JSON number. Postgres stores these columns as `NUMERIC(24,8)` (quantities and unit prices), `NUMERIC(24,2)` (portfolio totals), and `NUMERIC(10,4)` (percentages). PostgREST sends NUMERIC as a bare JSON number, and JavaScript holds IEEE-754 doubles, which keep about 15 to 17 significant digits. A value such as `9999999999999999.99999999` (24 significant digits) cannot survive the round trip through `number`, so an export could silently change a stored value.

The import RPC `import_investment_data` already accepts JSON strings for NUMERIC fields, because `jsonb_to_recordset` converts them with the column's input function. The import route validated numbers only, so a string-based file could not be checked at the route boundary.

## Decision

1. **Export writes decimals as strings.** Numeric columns are selected with `::text` (for example `quantity::text`), so Postgres writes every digit. The values are emitted as JSON strings, such as `"quantity": "12345678.12345678"`.
2. **Export reads through the caller's client.** The route queries `investment_accounts`, `investment_holdings`, `investment_transactions`, and `portfolio_snapshots` through `auth.supabase`, filtered by `user_id` and paged with `.range()` in 1000-row pages. RLS still applies. The repository layer (`select('*')` mapped to `number`) is not used for export.
3. **Import accepts decimal strings and checks them as text.** A value must match `^-?\d+(\.\d+)?$`. The integer part (leading zeros removed) must fit the column's integer digits, and the fraction must fit its scale. No float conversion happens for string input.
4. **Import still accepts JSON numbers.** Version 1 backups written before this change store numbers. They keep importing with the same range and scale checks.
5. **Format version stays `1`.** The RPC checks `version = '1'`. Keeping the version avoids a database migration on the import path. The file format change is additive on import and different on export.

## Alternatives Considered

- **Bump the format to version 2 and reject version 1.** Clean, but every existing backup would stop importing. It also requires changing the RPC version check, which means a migration.
- **Add an owner-scoped `export_investment_data()` RPC.** Keeps all casts inside SQL. Rejected for now: it adds a new production function and a second data path to maintain, and the same result is available through `::text` selects under RLS.
- **Keep JSON numbers and document the precision limit.** Rejected: the loss is silent and affects values near the column limits.
- **Reject JSON numbers on import.** Rejected: it breaks restore for every backup downloaded before this change.

## Consequences

Positive:
- Exported decimal values are exact text, and the import check matches the database column limits.
- No migration. The import RPC is unchanged.
- Existing backups still restore.

Trade-offs and risks:
- Import keeps a number path for legacy files. Remove it when no version 1 files are expected.
- Export no longer goes through `InvestmentRepository`. Any future export column must be added to the explicit select lists in `export/route.ts`.
- Not yet verified against a live project: PostgREST's `::text` select cast on the investment tables, and the RPC's string-to-NUMERIC conversion. The CLI SQL proof and the anon-key PostgREST check could not run because no `sbp_` access token or anon key was available. Verify with a real export and import on a disposable project before closing issue #92.

## Related Notes

- `frontend/app/api/investments/export/route.ts`
- `frontend/app/api/investments/import/route.ts`
- `supabase/migrations/20261225000002_investment_rpcs_and_rate_limit.sql` (`import_investment_data`)
- `docs/decisions/102-retry-fingerprint-scope-investment-backup-cap-and-ingestion-success.md`
