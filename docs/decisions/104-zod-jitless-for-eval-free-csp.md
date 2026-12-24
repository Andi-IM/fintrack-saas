# ADR-104: Zod Jitless Through a Single Import Entry Point

## Status

Accepted

## Supersedes

None. Implements the eval-free CSP requirement in ADR-098 (issue #92, finding 1).

## Context

ADR-098 sets the production Content-Security-Policy without `'unsafe-eval'`. Zod 4 builds object parsers with the JIT compiler, which uses `new Function`. Zod runs a one-time probe for this on the first object schema it builds. Under a policy without `'unsafe-eval'`, that probe is reported as a CSP violation, and under enforcement the browser blocks it. The app builds schemas in client and server code, so the probe fires on normal pages, not only on rare paths.

Zod 4 exposes a global switch, `z.config({ jitless: true })`, which skips the probe and the JIT parser and uses the interpreter path. The switch is process-wide for the module instance: it only applies to schemas built after it runs, so it must run before any schema is constructed.

## Decision

1. `frontend/lib/zod.ts` calls `z.config({ jitless: true })` once at module load and re-exports `z`.
2. Application modules import `z` from `@/lib/zod`, never from `'zod'`. This makes the wrapper the only path that builds schemas in the app.
3. Test files may import `'zod'` directly. Vitest does not apply the production CSP, and tests that need the wrapper import it explicitly.
4. The wrapper is a convention, not a compile-time guarantee. Reviewers reject new direct `from 'zod'` imports in application code.

## Alternatives Considered

- **Document the probe as an expected violation (ADR-098 only).** Rejected: enforcement would block the probe and the CSP report stream would stay noisy, so real violations would be harder to see.
- **Allow `'unsafe-eval'` in production.** Rejected: issue #92 finding 1 requires a policy without it.
- **Downgrade to Zod 3.** Rejected: it is a larger migration across all schemas, and it changes the validation API used by the investment and receipt contracts. The jitless switch solves the CSP problem without it.
- **Disable JIT per schema.** Not used: the switch is global in Zod 4, so a per-schema toggle would not isolate the probe.

## Consequences

- Positive: production CSP can enforce without `'unsafe-eval'` for schema validation. The `new Function` probe no longer appears in CSP reports.
- Trade-off: schema parsing uses the interpreter. Its runtime cost is not measured in this repo; the Fase 6 performance gate must check it on the production build before the CSP is enforced.
- Risk: a module that imports `'zod'` directly and builds a schema before `lib/zod.ts` loads brings back the probe. No layout imports the wrapper; it loads when the first module importing it is evaluated, and the compiler does not enforce that order. Review and grep (`git grep -n "from 'zod'" -- frontend ':!frontend/**/__tests__/**'`) are the checks.
- Implication: upgrading Zod requires confirming that `z.config` still exists and that the jitless option still disables the probe.

## Related Notes

- ADR-098 (security headers and nonce CSP)
- `frontend/lib/zod.ts`
- `frontend/lib/csp.ts`
- PR #107 (merged to `dev`, merge commit `8c96e367d6d9c68ac3d49760dbd518427684bd61`)
