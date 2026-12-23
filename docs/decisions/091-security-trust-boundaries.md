# ADR-091: Security trust boundaries for tenant data, paid jobs, OCR and MCP

## Status

Accepted

## Supersedes

Partially supersedes ADR-049 and ADR-084 (allowlist-only API access and the earlier SECURITY DEFINER hardening), and supersedes the cookie/refresh-token extension authentication described in ADR-079 and ADR-082. Preserves ADR-006 (single-vault allowlist policy), ADR-020 (partitioned statements share one file), ADR-060 (owned legacy receipt file access), ADR-086 (container image path mapping), ADR-088 (Bibit v4 schema).

## Context

A OMP security scan of revision `d79c9ae7d4db296cf55d7760a6e426237b7c0250` reported 25 repository findings (12 high, 11 medium, 2 low). They cover five trust boundaries that previously trusted caller-controlled input or shared state:

1. Database triggers and RPCs that derived ownership from `auth.uid()` or accepted caller-supplied ids, ID-only investment foreign keys, storage object access granted via mutable `bank_statements.file_path`, and a migration that assigned all legacy rows to the oldest `auth.users` row.
2. Shared `investment_price_snapshots` rows containing per-user Bibit portfolio amounts, a local-credential login gate based on `NODE_ENV`/`VERCEL`, an unverified API-key path that hashed arbitrary prefixes synchronously, and no membership check beyond an email allowlist.
3. Privileged Edge Functions and the GitHub workflow invoking them with the service-role key, plus unrestricted OCR uploads, provider prompt sizes, concurrency and raw financial logging.
4. The MCP server trusting `FINTRACK_USER_ID` overrides, mutable record paths for storage signing, and existence-first local file reads.
5. The browser extension returning session credentials to a page content script, and an optional Impeccable "live" helper that exposed a browser-to-agent protocol.

## Decision

### Database trust boundary

- `private.sync_bank_statement_item_to_cash_flow()` (SECURITY DEFINER, `search_path = ''`) derives the cash-flow owner only from `public.bank_statements`, rejects caller changes to `statement_id`/`cash_flow_id` (except the FK-generated NULL after a deleted cash-flow row), resolves the linked row by `cash_flow_id` + reciprocal `source_item_id` + owner, returns OLD on DELETE, and cleans items in a BEFORE DELETE trigger on the parent so cascades keep the owner. A deferred constraint trigger rejects forged `cash_flow.source_item_id` writes.
- `storage.objects` policies for the `statements` bucket allow only canonical UID-prefixed keys or root-level legacy objects whose storage `owner` UUID is the caller. Mutable `bank_statements.file_path` never grants access. New/changed statement paths (trigger + `create_bank_statement_with_items`) must be canonical owner keys; unchanged verified legacy paths are preserved.
- `20260627000004_backfill_user_id.sql` requires the explicit `fintrack.legacy_owner_id` setting whenever NULL owner rows exist and aborts (reporting counts) when it is absent, malformed or unknown. A read-only audit lives in `supabase/audits/legacy-owner-audit.sql`.
- `refresh_portfolio_snapshot(uuid)` and `recalculate_holding_avg_price(uuid)` keep signatures/returns, use `search_path = ''`, reject NULL or non-self authenticated callers, require vault membership and resolve the holding owner under `FOR UPDATE`. SQL cron uses `private.refresh_portfolio_snapshot_internal(uuid)` through the locked-down `refresh_all_portfolio_snapshots()`; the redundant HTTP refresh cron is unscheduled.
- `investment_holdings` and `investment_transactions` use composite `(account_id, user_id)` / `(holding_id, user_id)` foreign keys against new `UNIQUE (id, user_id)` parent keys (ON DELETE CASCADE preserved). Frontend transaction routes fetch the transaction with `findTransactionById` before mutating and validate move destinations.
- Bibit synthetic holdings are valued only from their owner-scoped `investment_holdings.metadata.market_value` (nonnegative finite number, zero allowed) with cost fallback; the SQL function, the shared frontend valuation helper and every API reader agree. Prior `source = 'bibit'` price rows and contaminated portfolio snapshot history for Bibit holders are moved to operator-only `private.quarantined_*` tables; a CHECK constraint blocks new shared `source = 'bibit'` rows.

### Membership and authentication

- `private.vault_members(user_id)` is the administrator-controlled allowlist. `private.is_vault_member()` is exposed only via `public.is_fintrack_vault_member()` (authenticated) and `public.is_fintrack_vault_member_for_user(uuid)` (service_role). Restrictive authenticated RLS policies require membership on financial tables, financial buckets, and `api_keys`; authenticated SECURITY DEFINER RPCs check membership explicitly. API keys cannot be owned by non-members and are deactivated when a member is removed.
- `isAuthorizedEmail()` is the single case-insensitive `AUTHORIZED_EMAIL` comparison (fail closed). `requireVaultSession()` / `requireVaultMemberForUser()` are the only trusted-principal resolvers (401/403/503), used by every API handler and investment server action.
- Local password login requires `NODE_ENV === 'development'`, `FINTRACK_LOCAL_PASSWORD_LOGIN === 'true'` and a loopback Supabase URL. `LoginForm` has no default email; `loginWithCredentials` signs in once, never signs up, and returns a generic failure. `supabase/config.toml` disables open email signup and enables confirmation. `scripts/seed_user.js` requires explicit environment-supplied values and only targets loopback.
- API keys keep the existing PBKDF2 parameters/pepper but hash asynchronously, require `^ft_sync_[0-9a-f]{64}$`, look up the indexed prefix + scope before hashing, cap in-process hashing at four concurrent calls (429 + `Retry-After`), consume a shared per-prefix DB rate limit (30/min, service_role only) and finish with `verify_and_use_api_key`.

### Privileged jobs and OCR

- Edge Functions share `supabase/functions/_shared/job-auth.ts`: POST only, timing-safe comparison against `PRICE_INGESTION_JOB_SECRET` (>= 32 chars, fail closed 503), never accepts user or service-role JWTs. All five handlers acquire a DB job lease (`acquire_job_lease` / `release_job_lease`, 10-minute expiry, random run id, 409 when held). The GitHub workflow uses the dedicated secret with `curl --fail-with-body` and a non-cancelling concurrency group.
- OCR actions require membership, validate size/type/magic, cap prompts at 240000 chars (reject, never truncate) and extractor output at 200000 chars, enforce a 120s abortable provider timeout, acquire the atomic per-user OCR lease/quota (`acquire_ocr_lease`: 20/hour/user, 1/user and 4 globally) and bind reparse to the original scan with an HMAC-signed `scanToken` (user UUID, SHA-256 of raw OCR text, 30-minute expiry, `OCR_SCAN_TOKEN_SECRET`). Errors log only operation/provider/code/request id; users see stable generic messages.
- `backend/document-reader-service` authenticates first, limits Request bodies (5 MiB including multipart, 4 MiB upload) at the ASGI layer, validates magic, preflights PDF (max 20 pages, scale 2, 4096x4096/page, 40M aggregate pixels) and image (single frame, max 4096 side, 16M pixels, decompression bomb as error) metadata before prediction, and serializes GPU inference.

### MCP, deployment, extension

- MCP requires a valid `FINTRACK_USER_ID` at startup; `resolveTargetUserId` always returns it and rejects differing overrides. All tools are audited for tenant filtering. Storage signing/deletion/attachment goes through `mcp-server/src/utils/storage-ownership.ts` (canonical key, same-owner lookup, shared-reference aware deletion, compensating uploads only for newly uploaded keys). Local reads are confined to the configured root via `image-path.ts` (realpath containment, no symlink escape, 10 MiB cap, magic check).
- GHCR login in both `scripts/deploy-vps.ps1` and `mcp-server/scripts/deploy-vps.ps1` pipes the PAT to `docker login --password-stdin` over a separate SSH command; credentials are all-or-nothing and a failed login stops deployment.
- The browser extension treats page messages as untrusted capture only. The background validates sender/origin, stores a bounded capture in `chrome.storage.session` (5-minute expiry), and the popup confirms an immutable displayed capture by ID only. No credential ever reaches the content script; cookie extraction and `x-refresh-token` handling are removed.
- The optional Impeccable live capability is removed from `.agents/skills/impeccable/` (no re-enable switch). Static critique and the detector CLI remain.

## Alternatives Considered

- **Per-user RLS only (no membership table).** Rejected: the single-vault policy (ADR-006) allows one authorized email; a verified session from another account must not reach financial rows if Auth settings are misconfigured. Membership is explicit, operator-provisioned and immediate.
- **Automatic membership from `AUTHORIZED_EMAIL` on first login.** Rejected: it would re-create implicit provisioning and cannot detect a wrong email configuration.
- **New Bibit valuation history table.** Rejected: owner-scoped `investment_holdings.metadata` already carries the private amount; a new table duplicates state and adds drift.
- **Rewriting historical migrations.** Rejected except for the unsafe upgrade-time owner backfill; forward migrations keep deployed history intact and are verified on a fresh disposable database.
- **Reinstating the Impeccable live helper behind a flag.** Rejected: it was an unauthenticated browser-to-agent protocol; removal is safer than a new privileged design.

## Consequences

- Migrations fail closed when legacy ownership is ambiguous (NULL owner rows without `fintrack.legacy_owner_id`, or investment child/parent owner mismatches) instead of guessing. Operators reconcile from a verified backup before retrying.
- `private.vault_members` starts empty: the operator must insert the independently verified UUID matching `AUTHORIZED_EMAIL` before the UI is usable, and re-create/deactivate API keys and review `supabase/audits/legacy-owner-audit.sql` output.
- Bibit users lose pre-fix portfolio history from the public table (quarantined in `private.quarantined_portfolio_snapshots`); day change resets to 0 until an uncontaminated predecessor snapshot exists.
- Operators must configure matching `PRICE_INGESTION_JOB_SECRET` in Supabase Functions and GitHub, `OCR_SCAN_TOKEN_SECRET`, rotate any seeded local passwords/registry PATs/API keys exposed previously, and verify production Supabase Auth disables public email signup while keeping GitHub OAuth.
- Local verification requires a disposable database and stubbed services; it does not prove production remediation. Deployments, credential rotations and historical reconciliation remain operator actions.

## Related Notes

- Migrations: `supabase/migrations/20261007000001_*` through `20261007000009_*`, plus the explicit-owner backfill `supabase/migrations/20260627000004_backfill_user_id.sql`.
- Tests: `supabase/tests/security_remediation.test.sql`, `frontend/lib/auth/__tests__/membership.test.ts`, `frontend/app/api/investments/__tests__/security.test.ts`, `frontend/features/receipts/__tests__/ocr-security.test.ts`, `supabase/functions/_shared/job-auth.test.ts`, `mcp-server/tests/security.test.ts`, `packages/browser-extension/src/background/security.test.ts`, `backend/document-reader-service/test_security.py`, `scripts/test-deploy-registry-security.ps1`.
- Audit: `supabase/audits/legacy-owner-audit.sql`.
