# ADR-092: Harden CI supply chain, deployment config, price snapshot reads, Modal OCR gate and trusted principal

## Status

Accepted

## Supersedes

Partially supersedes ADR-031 (floating global semantic-release install), ADR-067 (VPS SSH scripts with accept-new host keys and inline secret transfer), ADR-014/ADR-015 (single X-API-Key OCR authentication without a platform gate) and ADR-091's `cached-user` reliance on middleware-forwarded identity headers. Preserves all other ADR-091 trust-boundary decisions.

## Context

A second OMP security scan of the working tree after ADR-091 reported nine findings (1 medium, 7 low, 1 informational):

1. `ci-unpinned-release-dependencies`: `.github/workflows/release.yml` installed six floating npm packages globally and ran `npx semantic-release` with `id-token: write`.
2. `ci-floating-cli-with-supabase-token`: the scheduled `price-ingestion.yml` workflow also held `SUPABASE_ACCESS_TOKEN`, installed a floating Supabase CLI and deployed all five Edge Functions on every cron tick.
3. `ci-ssh-host-key-not-verified`: `.github/workflows/deploy.yml` used `ssh-keyscan`/`StrictHostKeyChecking=accept-new` and interpolated secrets into shell strings.
4. `deploy-env-file-permissions`: both `deploy-vps` scripts wrote the service-role `.env` directly to its final path, used default permissions and accepted symlinked directories.
5. `db-anon-read-price-snapshots`: `investment_price_snapshots` still granted `anon` SELECT and exposed a permissive read policy, even though the table can carry per-user Bibit portfolio values.
6. `ocr-unauthenticated-gpu-start`: the Modal ASGI endpoint had no platform-level proxy auth, so unauthenticated requests could start a GPU container; no container cap was set.
7. `auth-callback-open-redirect`: the OAuth callback concatenated an unchecked `next` parameter onto the origin and trusted `x-forwarded-host`.
8. `agent-tool-unvalidated-remote-directive`: `.agents/skills/impeccable/scripts/context.mjs` interpolated cached/remote version strings into an `UPDATE_AVAILABLE` directive without validation.
9. `proxy-excluded-paths-trust-identity-headers`: `getCachedUser()` trusted `x-user-id`/`x-user-email` request headers (populated by middleware but bypassable for proxy-excluded paths).

## Decision

- **Release supply chain.** Root private `package.json` pins `semantic-release@24.2.9` and the five configured plugins (`commit-analyzer@13.0.1`, `release-notes-generator@14.1.0`, `changelog@6.0.3`, `git@10.0.1`, `github@11.0.6`) with a committed `package-lock.json`. `release.yml` installs with `npm ci --ignore-scripts --no-audit --no-fund`, runs `npm run release`, drops `id-token: write`, pins `actions/checkout` and `actions/setup-node` to commit SHAs and keeps `.releaserc.json` unchanged.
- **Scheduler/deployment split.** `price-ingestion.yml` is now invocation-only (`permissions: {}`, no checkout, no Supabase CLI, no management token) and keeps its cron schedule, dispatch trigger, non-cancelling concurrency group and job-secret curl calls. New `deploy-price-ingestion.yml` deploys the five functions on pushes to `main` touching `supabase/functions/**` or itself, plus manual dispatch restricted to `main`; `supabase/setup-cli` is SHA-pinned to a fixed CLI version and `SUPABASE_ACCESS_TOKEN` is scoped to the deploy step only. Edge Functions keep verifying the dedicated job secret and lease.
- **Pinned host key and private config.** `deploy.yml` writes `DEPLOY_SSH_KEY` and the new `VPS_KNOWN_HOSTS` secret through env (never shell interpolation), enforces `umask 077`, requires `ssh-keygen -F "$VM_HOST" -f ~/.ssh/known_hosts` to find the host entry, and uses `StrictHostKeyChecking=yes`, `UserKnownHostsFile=~/.ssh/known_hosts`, `BatchMode=yes` for every `ssh`. `ssh-keyscan` is removed. The deploy scripts use the same strict host-key checking against the operator's existing verified `known_hosts`.
- **Private remote env upload.** All four `deploy-vps` scripts validate `REMOTE_APP_DIR` (absolute, non-root, no single quote/control chars), refuse a symlinked app directory, create it with `umask 077` and mode 700, tighten any existing regular `.env` to 600 and reject non-regular `.env` entries. The `.env` is uploaded to a same-directory `mktemp .env.XXXXXX` staging file, chmod 600, atomically `mv -fT` renamed, and the final `.env` (600) and directory (700) modes are verified. Bash uses stdin redirection; PowerShell validates the staged basename (`^\.env\.[A-Za-z0-9]+$`) before `scp`, checks `$LASTEXITCODE` after every remote call and cleans up the staging file on failure.
- **Price snapshot privacy.** Migration `20261007000010_restrict_price_snapshot_reads.sql` restricts the former public read policy to `authenticated` (renamed `Vault members can view price snapshots`) and revokes all table privileges from `anon` and `PUBLIC`. The restrictive `Vault members only` policy and `service_role` management policy are unchanged. pgTAP covers anon denial (no privilege + 42501), authenticated non-member zero rows, member read of the seeded quote and service_role read/insert.
- **Modal OCR gate.** The Modal app uses `max_containers=1` and `@modal.asgi_app(label="ocr-api", requires_proxy_auth=True)`; the ASGI `X-API-Key` guard, upload/timeout limits and serialized inference remain. `DoctrOcrExtractor` requires server-only `OCR_MODAL_TOKEN_ID` and `OCR_MODAL_TOKEN_SECRET` (trimmed, non-empty) and sends `Modal-Key`/`Modal-Secret` with `X-API-Key`. README operator instructions document the proxy token, env vars and spend limit.
- **Confined OAuth redirect.** `frontend/features/auth/actions/auth-helpers.ts` derives the OAuth initiation origin only from a validated HTTP(S) `APP_URL` or HTTPS `NEXT_PUBLIC_VERCEL_URL`; it never reads request host/forwarded headers. Development falls back to `http://localhost:3000`; production fails closed if neither trusted origin is configured. `frontend/app/auth/callback/route.ts` resolves its redirect base from a valid `APP_URL` origin (falling back to the request origin when unset or invalid) and ignores `x-forwarded-host`. The callback's `next` must be a relative path starting with `/`, not `//` or `/\\`, with no literal backslash or control characters, must resolve to the same origin, and otherwise falls back to `/`. Error and sign-out redirects use the same base.
- **Untrusted update directive.** `context.mjs` validates versions with an exact ASCII `major.minor.patch` match (length ≤ 32, safe-integer components) before caching fetched versions and before comparing/formatting either the local or cached version; invalid values return no directive.
- **Trusted principal.** `getCachedUser()` no longer reads request headers; it always resolves the verified session through `getAuthService().getUser()`, enforces a verified email, `isAuthorizedEmail` and `authService.isVaultMember() === true`, and returns `{ id, email }` or null. Middleware stops emitting `x-user-*` headers (still strips client-supplied values as defense in depth) and returns the cookie-preserving response.

## Alternatives Considered

- **Keep global npm installs but pin versions.** Rejected: global installs remain unpinned in resolution/lockfile terms and require network resolution per run; a root lockfile with `npm ci` is reproducible.
- **Keep deployment inside the cron workflow behind a conditional.** Rejected: the scheduled job would still hold the management token; separating workflows removes the secret from the high-frequency path and stops per-tick deploys.
- **Trust-on-first-use SSH host keys with `accept-new`.** Rejected: a network attacker at first connect could capture the deploy key; an operator-provisioned `VPS_KNOWN_HOSTS` secret pins the host key out of band.
- **Create a stub `public.rls_auto_enable()` for local resets.** Rejected: the function is provisioned by the hosted Supabase dashboard; masking it locally would hide a real fresh-reset failure. Disposable verification skips the two historical migrations that reference it and documents the gap.
- **Serve price snapshots publicly and scrub Bibit rows only.** Rejected: historical contamination is possible and the table is vault-internal data; restricting to vault members is the smaller, safer boundary.
- **Keep header-forwarded identity for prefetch performance.** Rejected: proxy-excluded paths bypass middleware, so headers are attacker-controllable; a per-request `React.cache()` session lookup is the safe default.

## Consequences

- Operators must set `VPS_KNOWN_HOSTS` (complete OpenSSH known_hosts line matching `VM_HOST`, obtained out of band) before running `deploy.yml`, and configure branch protection on `main`/`dev` to restrict release writes.
- Operators must create a Modal workspace proxy token, set server-only `OCR_MODAL_TOKEN_ID`/`OCR_MODAL_TOKEN_SECRET` in the frontend deployment, redeploy the Modal app and configure a workspace spend limit. Requests without proxy tokens are expected to fail at the Modal platform edge (401) before GPU start (not verified against live Modal); requests with valid proxy tokens but a wrong `X-API-Key` still fail with the ASGI 401.
- `anon` clients can no longer read `investment_price_snapshots`; only vault members and `service_role` can. Any external consumer relying on anon reads breaks by design.
- Local verification does not prove hosted behavior: `supabase test db` on a fresh local reset is blocked by the historical `public.rls_auto_enable()` migrations, and the local stack requires Docker. The pgTAP suite was not executed in this remediation pass and must run against a disposable Supabase database before merge. Production Supabase configuration, hosted Modal proxy behavior, real VPS file modes (`stat -c '%a %n' /opt/fintrack-mcp /opt/fintrack-mcp/.env`) and branch protection remain operator checks.
- OAuth initiation in production requires `APP_URL` or `NEXT_PUBLIC_VERCEL_URL`; behind a reverse proxy, set `APP_URL` to the public origin. Missing or invalid production configuration fails closed rather than deriving a redirect from request headers. Callback redirects use request origin only when `APP_URL` is unset or invalid.

## Related Notes

- Workflows: `.github/workflows/release.yml`, `.github/workflows/price-ingestion.yml`, `.github/workflows/deploy-price-ingestion.yml`, `.github/workflows/deploy.yml`.
- Release manifest: root `package.json`, `package-lock.json`.
- Deploy scripts: `scripts/deploy-vps.{sh,ps1}`, `mcp-server/scripts/deploy-vps.{sh,ps1}`, `scripts/test-deploy-registry-security.ps1`, `scripts/test-deploy-env-permissions.sh`.
- Migration and tests: `supabase/migrations/20261007000010_restrict_price_snapshot_reads.sql`, `supabase/tests/security_remediation.test.sql`.
- OCR: `backend/document-reader-service/main.py`, `backend/document-reader-service/README.md`, `frontend/lib/ocr/doctr.ts`, `frontend/lib/ocr/doctr.test.ts`.
- Auth and principal: `frontend/features/auth/actions/auth-helpers.ts`, `frontend/features/auth/__tests__/auth-helpers.test.ts`, `frontend/app/auth/callback/route.ts`, `frontend/app/auth/callback/route.test.ts`, `frontend/lib/supabase/cached-user.ts`, `frontend/lib/supabase/cached-user.test.ts`, `frontend/lib/supabase/middleware.ts`, `frontend/lib/auth/__tests__/membership.test.ts`.
- Skill script: `.agents/skills/impeccable/scripts/context.mjs`, `.agents/skills/impeccable/scripts/context-security.test.mjs`.
- Trusted OAuth origin: `docs/decisions/093-trusted-oauth-redirect-origin.md`.
