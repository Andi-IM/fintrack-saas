# ADR-101: Route-scoped providers, font subsets, reflow regions, and authenticated Lighthouse CI budgets

## Status

Proposed

## Context

Issue #92 findings 11, 17 and 20 cover three delivery gaps:

- The root layout wrapped every route in `QueryProvider` and `NuqsAdapter`, so
  the public `/login` route shipped react-query even though no login component
  uses query hooks.
- Investment holdings/transactions/accounts pages were full client components,
  and wide tables/fixed-width filter rows had no guaranteed narrow-viewport
  behaviour. Fonts loaded unused Poppins weights without `display: swap`, and
  several dashboard routes lacked segment-level loading skeletons.
- Lighthouse CI had no URL list, no authentication path for protected routes,
  and no metric assertions. ADR-038 set the original metric targets, but the
  committed configs only collected runs and uploaded reports publicly.

## Decision

1. **Route-scoped providers.** `QueryProvider` and `NuqsAdapter` move from
   `app/layout.tsx` into `app/(dashboard)/layout.tsx`. The root layout remains
   the `html`/`body` shell with `lang="id"`, fonts, `Toaster` and the Vercel
   telemetry island, so `/login` no longer loads react-query. A grep for
   `@tanstack/react-query` consumers confirms they all live under dashboard
   routes.
2. **Server page shells.** `investments/accounts`, `investments/holdings` and
   `investments/transactions` pages become server components that authorize
   with the request-cached `getCachedUser()` (redirecting to `/login` when it
   returns `null`) and render a co-located client island. Existing fetch, query
   and form behaviour is unchanged; no duplicate initial fetch is introduced
   because the islands fetch once on mount as before.
3. **Fonts and loading states.** Inter stays as the variable `--font-sans`
   font. Poppins is restricted to the weights actually used by `font-poppins`
   markup (`700` bold and `800` extrabold) and both fonts use `display: 'swap'`.
   Dashboard routes without a segment fallback (`accounts`, `add`, and the
   investments segments) get skeletons matching their page layout, using
   semantic theme tokens.
4. **Reflow and table regions.** Investment header rows stack below `sm`
   (`flex-col ... sm:flex-row`, `gap-4`), filters/search rows use `min-w-0`,
   `w-full` and `sm:max-w-*` instead of fixed pixel widths, and wide tables sit
   inside a labelled, keyboard-focusable horizontal scroll region
   (`role="region"`, `aria-label`, `tabIndex={0}`, plus a `caption`). This
   targets no horizontal page overflow at 320 CSS px and 200% text zoom.
5. **Authenticated LHCI production runner.**
   - `.lighthouserc.json` and `.lighthouserc.mobile.json` list the fixture
     routes `/login`, `/`, `/transactions`, `/receipts`, `/statements`,
     `/investments` and `/investments/settings` with `numberOfRuns: 3`, median
     aggregation, and assertions: performance score `>= 0.9`, LCP `<= 2500 ms`,
     CLS `<= 0.1`, TBT `<= 200 ms` at `error`; FCP `<= 1800 ms` and
     `server-response-time` (TTFB) `<= 800 ms` at `warn`.
   - Reports are written with the `filesystem` upload target under the ignored
     `e2e/.lighthouseci/artifacts` directory; `temporary-public-storage` is
     removed.
   - `e2e/lhci/puppeteer-auth.cjs` signs in through the Supabase Auth password
     API with `LHCI_EMAIL`/`LHCI_PASSWORD` (CI secrets, never committed), lets
     `@supabase/ssr` produce the official `sb-<ref>-auth-token` base64url
     cookie, installs it in the LHCI browser before protected URLs, verifies
     the app accepts the session (no `/login` redirect), and clears cookies
     while auditing `/login`.
   - `scripts/lhci-production.js` refuses fake flags, requires the Supabase
     fixture env, runs `next build` and `next start` on 127.0.0.1:3000 with
     `NODE_ENV=production`, then runs the locked `@lhci/cli` from `e2e`
     workspace for both desktop and mobile configs.

## Alternatives Considered

- **Keep providers in the root layout.** Simple, but ships react-query to
  unauthenticated `/login` and forces a global provider on every public route.
- **Server-fetch initial investment data into each island.** Would remove the
  client loading skeleton but duplicates repository/API serialization logic and
  changes caching/refetch semantics; the shell already authorizes and the
  island performs one fetch, so no duplicate request exists to eliminate.
- **Enforce CSP or rely on fake auth for Lighthouse.** Production auth uses a
  real Supabase fixture member and SSR cookies, matching ADR-097's rule that
  fakes only run on `next dev`.
- **Upload reports to temporary public storage.** Rejected because
  screenshots/DOM of authenticated pages would leave private control; reports
  stay as CI artifacts on disk.

## Consequences

- **Positive**: `/login` bundle no longer includes react-query; protected
  investment routes have server-side authorization shells; narrow layouts and
  wide tables reflow without body overflow; performance regressions fail CI on
  median budgets with production-realistic auth; font payload drops unused
  Poppins weights.
- **Negative**: CI perf runs need a disposable Supabase project with a seeded
  vault-member fixture and the `LHCI_EMAIL`/`LHCI_PASSWORD` secrets, plus the
  local `.lighthouseci` output retained as a private CI artifact. Runtime
  verification of the LHCI runner and 320px/zoom checks still requires a
  built app and browser session; they are not proven by unit tests alone.
- **Risk**: Lighthouse CI startup requires a Chrome installation discoverable
  by `chrome-launcher` (or `CHROME_PATH`). If the fixture is not a vault member
  or is not in `AUTHORIZED_EMAIL`, `puppeteer-auth.cjs` aborts instead of
  silently auditing the login redirect.

## Related Notes

- Issue #92 findings 11, 17, 20.
- ADR-038 (Lighthouse CI targets; superseded in part by CLS `<= 0.1` and the
  new authenticated production runner), ADR-097 (no fakes in production).
- Files: `frontend/app/layout.tsx`, `frontend/app/(dashboard)/layout.tsx`,
  `frontend/app/(dashboard)/investments/{accounts,holdings,transactions}/page.tsx`,
  `frontend/features/bank-statements/components/BankStatementListView.tsx`,
  `frontend/.lighthouserc.json`, `frontend/.lighthouserc.mobile.json`,
  `frontend/e2e/lhci/puppeteer-auth.cjs`,
  `frontend/scripts/lhci-production.js`.
