# ADR-111: Dashboard sections stream independently

## Status

Proposed

## Context

`app/(dashboard)/page.tsx` rendered all dashboard data in one async component
(`DashboardData`) behind one `Suspense` boundary. That component awaited four
queries with `Promise.all`: two cash-flow queries (current and previous period),
investment overview, and accounts with balance. The fallback was the full
`DashboardSkeleton`, so no card appeared until the slowest query finished.

Lighthouse on `/` (median of 3 runs, PR #136 branch `fix/issue-92-chart-defer`)
still reported Speed Index 4445 ms (score 0.06). A filmstrip from the run showed
the header, sidebar, and skeleton at ~0.4 s, and the data cards still skeleton at
~2.9 s. Speed Index is the largest remaining gap to the performance budget of
0.9.

Constraints:
- Each query is a server action in a separate feature module; they have no shared
  caller-level memoization.
- `getDashboardCashFlow` is called twice with different arguments, and the
  overview and chart sections both need the current-period transactions. A split
  must not duplicate those queries.
- The Lighthouse gate forbids layout shift above the 0.1 budget; fallbacks must
  not change the layout in a way that shifts visible content.

## Decision

`DashboardPage` renders four independent `Suspense` boundaries, one per section:
overview cards, cash card, investment card, and charts with insights. Each section
is its own async server component and awaits only its own data. Requests within
one render share results through React `cache()`, keyed by arguments
(`loadTransactions(range)`, `loadPreviousTransactions(range)`,
`loadCashAccounts()`, `loadInvestmentOverview()`), so the chart and overview
sections reuse one cash-flow query per range.

`loading.tsx` keeps `DashboardSkeleton` for the route-level fallback. The per-section
fallbacks are small skeletons sized to each section's slot.

## Alternatives Considered

- **Keep one boundary and speed up the slowest query.** Not chosen: the filmstrip
  points to the aggregate wait, and no single query was shown to be slow. Query
  optimization stays open if the split alone is not enough.
- **Pass promises down and use `use()` in client components.** Not chosen: it
  moves data fetching to client components and needs serialization of the
  promises and a wider refactor.
- **Drop the previous-period query.** Not chosen: the overview delta depends on it
  and removing it changes displayed behavior.

## Consequences

Positive:
- Cards appear as soon as their own data resolves; the slowest query no longer
  blocks the others.
- `cache()` keeps one query per range within a request, so streaming adds no
  extra database calls.

Trade-offs and risks:
- Four fallbacks must match section heights; mismatch causes layout shift. The
  LHCI CLS gate verifies this.
- The per-section skeletons are separate from `DashboardSkeleton`, so two
  loading visuals now exist for the same route. `loading.tsx` still shows the
  full skeleton before the page shell arrives.

## Related Notes

- `app/(dashboard)/page.tsx`
- `app/(dashboard)/loading.tsx`
- `components/ui/dashboard-skeleton.tsx`
- `components/dashboard/DynamicCharts.tsx` (ADR-110 chart deferral is the previous step)
- Issue #92
