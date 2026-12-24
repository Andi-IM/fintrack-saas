# ADR-097: Server-only E2E mode on `next dev`; no fakes in production builds

## Status

Proposed

## Supersedes

Partially supersedes ADR-044 (build-time E2E environment injection) and ADR-042
(`NEXT_PUBLIC_IS_TESTING=true` as the fake-auth switch). The dynamic DOM query
rules from ADR-044 remain valid.

## Context

ADR-042 and ADR-044 made test doubles part of the production build:

- `NEXT_PUBLIC_IS_TESTING=true` was baked into the client bundle and read by
  repositories, server actions and the `/api/e2e/reset` route.
- `BYPASS_AUTH=true` enabled `FakeAuthService`, and a production build with
  `NEXT_PUBLIC_IS_TESTING=true` was allowed to activate it.
- The E2E runner ran `next build` with the fake flag, so the artifact could
  serve fake auth and a reset endpoint if it were ever deployed.
- The reset endpoint had no authentication beyond the public flag.

Issue #92 finding 2 requires that no runtime path can turn a production build
into a fake-auth build, and that destructive test endpoints are unreachable
without server-only credentials.

## Decision

1. **One server-only switch.** `frontend/lib/e2e-mode.ts` exposes
   `isE2EMode()`, which is true only when `NODE_ENV !== 'production'` and
   `FINTRACK_E2E === 'true'`. Non-public env vars are never inlined into client
   bundles, so the function is always false in the browser. All fakes (auth,
   accounts, cash flow, receipts, statements, transfer user resolution) call it.
2. **Legacy flags removed.** `NEXT_PUBLIC_IS_TESTING` and `BYPASS_AUTH` are no
   longer read anywhere. They survive only in the production guard, tests and
   historical ADRs.
3. **Production refuses the flags.** `next.config.ts` and the server startup
   guard (`instrumentation.ts`) throw when `NODE_ENV === 'production'` and any of
   `FINTRACK_E2E`, `BYPASS_AUTH` or `NEXT_PUBLIC_IS_TESTING` is `'true'`. A
   production build never activates fake code paths, and a misconfigured
   production server refuses to start. Fake modules are still statically
   imported by the repositories and auth service, so they may remain in the
   server bundle; excluding them from the artifact is not verified.
4. **Fake E2E runs use `next dev`.** `run-alternated-tests.js` and
   `wdio.conf.js` start `next dev --hostname 127.0.0.1` with `FINTRACK_E2E=true`
   and a per-run `FINTRACK_E2E_RESET_SECRET`. The production build is never
   built with fake flags.
5. **Reset endpoint is authenticated.** `POST /api/e2e/reset` returns `404`
   outside E2E mode, `401` without both a valid `Authorization: Bearer <secret>`
   (constant-time compare, server-only secret) and a valid fake session cookie,
   and `200` only when both are present. The runner sends the request from Node;
   the secret never reaches the browser bundle.
6. **Performance gates are separate.** Production performance runs (Lighthouse)
   use a normal production build against a disposable Supabase project with a
   real member account, never the fake dev server.

## Alternatives Considered

- **Keep build-time injection behind an extra allowlist.** Rejected: any
  production artifact that can serve fake auth is one misconfiguration away
  from bypassing authentication; development-only fakes remove the class.
- **Header-gated fakes in production builds.** Rejected: the code path still
  ships in production and the gate depends on request data.
- **Unsecured reset endpoint reachable only in dev.** Rejected: `next dev` on a
  shared machine or tunnel exposes it to any local website, and the runner
  cannot tell whether a reset actually happened.

## Consequences

- **Positive**: no production build can activate fake auth or fakes; the reset
  endpoint is unusable without a server-only secret and a fake session; the
  contract is one flag and one guard.
- **Negative**: fake E2E runs no longer exercise the production build, so
  build-specific behaviour (static generation, minification) is covered only by
  the separate production performance runner.
- **Risk**: if a stale `.env.local` still defines `BYPASS_AUTH=true`, the
  production build fails with an explicit error instead of silently ignoring it.

## Related Notes

- `frontend/lib/e2e-mode.ts`, `frontend/instrumentation.ts`, `frontend/next.config.ts`
- `frontend/app/api/e2e/reset/route.ts`, `frontend/e2e/scripts/run-alternated-tests.js`, `frontend/e2e/wdio.conf.js`
