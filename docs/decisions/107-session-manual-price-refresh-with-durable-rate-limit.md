# ADR-107: Session-Authenticated Manual Price Refresh with Durable Rate Limit

## Status

Accepted

## Supersedes

ADR-100, decision item 4 only: "refresh is job-only; the browser never triggers ingestion and no manual refresh button exists." The scheduled job path in ADR-092 is unchanged.

## Context

Issue #92 asks for a settings action that refreshes investment prices on demand. Price ingestion is a shared, global dataset. Only the scheduled job, which authenticates with a server-only bearer secret, was allowed to invoke the ingestion Edge Functions.

## Decision

1. `POST /api/investments/refresh-prices/manual` accepts a same-origin cookie session only. Bearer callers are rejected.
2. The route calls only the existing `price-ingestion-*` functions for the asset classes the caller holds. The caller's holdings are read through the owner's session client, so RLS scopes the lookup. The route authenticates to the functions with the server-only `PRICE_INGESTION_JOB_SECRET`, which never reaches the browser.
3. The rate limit is durable and lives in the database. It uses `consume_price_refresh_attempt` with a 5-minute bucket, checked per user first and then globally. A limited request returns 429 with `Retry-After`.
4. An ingestion lease that is already held (409) returns 429 "busy". Any failed function returns 502 with a fixed message and no provider output. Success is reported only when every function succeeds and the owner's snapshot is recomputed.
5. Missing configuration returns 503 before any rate-limit attempt is spent.
6. Shared price history is not owned by the user. The refresh does not change backup or delete scope, and it does not perform extension sync.
7. The settings page exposes one "Refresh prices" button. It is disabled while the request is pending, shows a success toast only on server success, and refreshes the investment queries and the server view. It does not reload the window.

## Consequences

- The global window allows one refresh per 5 minutes across all users. A second user can be rate limited by the first user's refresh. This trade-off is accepted for cost and provider-protection reasons.
- The scheduled job and its existing tests are unchanged.
- Migration `20261225000002_investment_rpcs_and_rate_limit.sql` must be applied before this route works. No new migration is added.
