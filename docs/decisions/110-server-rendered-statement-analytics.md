# ADR-110: Server-rendered statement analytics

## Status

Accepted

## Context

The `/statements` page rendered `StatementAnalytics` as a client-only dynamic
import (`ssr: false`), so the server HTML contained only
`StatementAnalyticsSkeleton`. After hydration, `useQuery` fetched
`getStatementAnalytics`. When the user had no statements, the component returned
`null`, so the skeleton (about 1000 px) disappeared and the bank list below moved
up. Lighthouse on `/statements` reported CLS 0.336, then 0.26 after aligning the
skeleton with the real two-column chart layout (PR #135). The remaining shift is
the skeleton-to-`null` transition, which the skeleton height cannot fix.

Constraints:
- `getStatementAnalytics` is a `'use server'` action that already runs server-side
  through the statement repository.
- The bank list stays client-only; it is below the analytics block and does not
  shift content above it.
- The analytics query key `['bank-statement-analytics']` is invalidated by the
  upload and mutation hooks and must keep working.
- The Lighthouse gate measures the authenticated page, so the first paint must
  already contain the real data.

## Decision

`app/(dashboard)/statements/page.tsx` becomes an async server component. It calls
`getStatementAnalytics()` and passes the result as `initialData` to
`StatementAnalytics`. `StatementAnalyticsLazy` drops `ssr: false`, so the chunk
renders on the server with the data. `StatementAnalytics` seeds `useQuery` with
`initialData`; the existing query key and invalidation stay unchanged. If the
server call fails, `initialData` is `undefined` and the client keeps the previous
behavior (skeleton, then query).

## Alternatives Considered

- **Keep the client fetch and seed the Lighthouse fixture with a statement.**
  This only changes what the gate measures. Real members without statements still
  get the skeleton-to-`null` shift.
- **Keep the skeleton and reserve its height when the result is empty.** This
  leaves a blank block for users with no statements, which is a worse empty state.
- **Move the bank list to the server too.** Not needed for this shift and widens
  the scope; left for a later change if the list still shifts.

## Consequences

- Positive: the first HTML contains the analytics, so there is no skeleton-to-
  `null` transition for either empty or populated accounts.
- Positive: one fewer client round-trip on first load.
- Trade-off: `/statements` now waits for `getStatementAnalytics` on the server
  before streaming the page. Latency becomes server-bound.
- Trade-off: the chart bundle is SSR-rendered. `ResponsiveContainer` renders
  empty on the server and fills on the client; the chart wrappers have fixed
  heights (`h-75`, `h-50`), so the fill does not move the layout.
- Risk: a server-side error in `getStatementAnalytics` is hidden behind the
  client fallback. The client path keeps the query error alert.

## Related Notes

- `frontend/app/(dashboard)/statements/page.tsx`
- `frontend/components/statements/DynamicStatementComponents.tsx`
- `frontend/components/statements/StatementAnalytics.tsx`
- `frontend/features/bank-statements/actions/statements.ts`
- ADR-101 (authenticated Lighthouse CI budgets)
- Issue #92
