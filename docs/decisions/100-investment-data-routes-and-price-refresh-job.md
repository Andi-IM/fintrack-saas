# ADR-100: Investment Data Routes and Price Refresh Job

## Status

Proposed

## Supersedes

None

## Context

The investment settings page previously exposed export, import, manual price
refresh, and "delete everything" controls, but only export had a server route
behind it. Import and delete had no server contract, and manual refresh assumed
the browser could trigger the privileged price-ingestion jobs. Issue #92
(finding 10) also requires that no settings button call a route that does not
exist and that every mutation report a server error instead of a generic
failure.

Investment data is owner-scoped under RLS, with composite parent foreign keys
and existing `SECURITY DEFINER` RPC conventions from ADR-091. The price
ingestion Edge Functions already authenticate schedulers with
`PRICE_INGESTION_JOB_SECRET`, acquire DB leases, and are invoked only by
workflows (ADR-092). Shared market price history is global data and must never
be treated as user-owned portfolio data.

## Decision

1. **Export** remains `GET /api/investments/export` (format version 1), with
   attachment and `Cache-Control: private, no-store` headers. It exports only
   the owner's allowlisted account, holding, transaction, and
   `portfolioSnapshots` columns; it never exports `user_id`, generated columns,
   shared price snapshots, API keys, or tokens.
2. **Import** is `POST /api/investments/import`, accepting the multipart `file`
   field used by the settings page (or a raw JSON body). The payload is
   validated with a strict Zod schema matching the version 1 export format and
   the SQL column enums/precision, including ID uniqueness and parent
   references, before any write. Writes happen in one transaction through
   `public.import_investment_data(jsonb)`, which is executable by
   `authenticated` only, requires a vault member, forces ownership from
   `auth.uid()`, allocates fresh UUIDs for every row, and refuses a non-empty
   portfolio (`409`) rather than merging or overwriting. Decimal values stay
   as numbers in the export/import contract; the server schema and SQL numeric
   casts remain authoritative.
3. **Delete all** is `DELETE /api/investments/data` with a strict JSON body
   `{ "confirmation": "DELETE" }`. It calls
   `public.delete_investment_data()` in one transaction scoped to
   `auth.uid()`. Accounts cascade to holdings and transactions; portfolio
   snapshots are deleted. Shared price snapshots, cash-flow accounts, extension
   API keys, and other tenants are not touched. The settings dialog requires
   the user to type `DELETE` and the button stays disabled otherwise.
4. **Price refresh** is a job endpoint, `POST /api/investments/refresh-prices`.
   It requires `Authorization: Bearer <PRICE_REFRESH_JOB_SECRET>` (server-only
   env, at least 32 characters, timing-safe comparison, JWT-shaped tokens
   rejected). It is never called from the browser and the settings page shows
   an honest status line instead of a manual refresh button. The endpoint is
   rate limited to one run per five-minute window through the durable,
   service-role-only `public.consume_price_refresh_attempt(text)` RPC backed by
   `private.price_refresh_buckets`, returning `429` with `Retry-After`.
   Authorized runs invoke only the price-ingestion Edge Functions matching the
   asset classes present, using the server-only `PRICE_INGESTION_JOB_SECRET`,
   with a bounded timeout, then refresh portfolio snapshots for vault members.
   Provider output and secrets are never returned to the caller.
5. **Settings UI** previews import counts in the browser and requires explicit
   confirmation before upload; it shows server validation, conflict, and
   failure messages inline. Every mutation displays a success toast only after
   the server confirms or shows the server error otherwise.

Routes map database failures to safe messages: `400` invalid payload, `401`
unauthenticated, `403` forbidden, `409` non-empty portfolio, `413` oversized
import, `429` rate limited, `500`/`502` failure, and `503` unconfigured or
unavailable service. Server logs carry the operation and error code only, not
payloads, files, secrets, or user identifiers.

## Alternatives Considered

- **Client-side multi-request import/restore** — rejected because a failure
  midway would leave partial rows and could mix owners if IDs were reused.
  A single owner-scoped transaction is atomic and maps every old ID to a fresh
  UUID.
- **Merging an import into existing data** — rejected as ambiguous for
  holdings and transactions; restore is only allowed into an empty portfolio
  after an explicit backup/delete step.
- **Browser-triggered manual price refresh** — rejected because it would
  require exposing job credentials or adding a privileged browser path outside
  the scheduler contract in ADR-092.
- **Reusing the API-key attempt bucket directly** — the existing bucket is
  keyed by key prefix with a one-minute window and 30 attempts for API key
  verification; a separate documented five-minute bucket keeps the two rate
  limits independent while following the same atomic pattern.

## Consequences

- Restores are intentional and destructive-safe: a user must export, delete,
  then import; a non-empty portfolio returns `409` with a clear message.
- Imported rows get new IDs, so external references to old investment IDs are
  not preserved. Transaction metadata such as Bibit fields in
  `holdings.metadata` is preserved.
- The price refresh route is a scheduler/job surface only. Operators must
  configure both `PRICE_REFRESH_JOB_SECRET` and
  `PRICE_INGESTION_JOB_SECRET`; without them the route returns `503` instead
  of pretending success.
- The migration is additive: new functions, one new private table, and
  explicit grants. No existing table or function is dropped.

## Related Notes

- Issue #92, Phase 4.
- ADR-091 (security trust boundaries and `SECURITY DEFINER` RPC conventions).
- ADR-092 (price-ingestion scheduler, job secret, and leases).
- ADR-097 (server-only flags/secrets and no fake production paths).
- `supabase/migrations/20261225000002_investment_rpcs_and_rate_limit.sql`
- `frontend/app/api/investments/{export,import,refresh-prices,data}/route.ts`
