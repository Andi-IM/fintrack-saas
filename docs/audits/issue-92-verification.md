# Issue #92 — Modern web audit: verification of 20 findings

Evidence is code-level (file:line in the working tree). "Runtime" means a check that needs a browser, a production build, or live Supabase; none of those were run for this table.

Status: **Done** (code evidence present), **Partial** (code sites still open), **Open**.

Summary: 17 findings done in code (1–8, 10, 12–16, 18–20), 7b done in code, 3 partial (9, 11, 17). Issue #92 checkboxes 9, 11, 17 stay unchecked; the runtime checklist stays open.

PRs: #96 merged to `dev` as `0e4c6cdc`; #97 (review findings for #96) merged to `dev` as `b1590b9`.

| # | Finding | Status | Code evidence | Runtime check still needed |
|---|---------|--------|---------------|----------------------------|
| 1 | No security headers | Done | `frontend/lib/csp.ts` (enforce only when `FINTRACK_CSP_ENFORCE === 'true'`, `:43`), `frontend/proxy.ts`; ADR-098 | Production response headers; CSP report-only observation, then enforce |
| 2 | E2E fake-auth flags and reset endpoint reachable in production | Done | `frontend/lib/e2e-mode.ts` `assertNoE2EFlagsInProduction` throws when flags are set; called from `frontend/instrumentation.ts:5` and `frontend/next.config.ts:8`. `app/api/e2e/reset/route.ts` returns 404/401 without secret; ADR-097. PR #97 notes: Vercel Preview rejected when flags were set, flags removed from Preview | Production build and server start with flags set (expect failure) |
| 3 | Toaster not mounted | Done | `frontend/app/layout.tsx:28` `<Toaster richColors />` | Visual toast |
| 4 | Errors shown as empty state; no error boundary | Done | `frontend/app/error.tsx`, `frontend/app/global-error.tsx`; `isError`/refetch handling in investments and bank-statement views | Forced error in browser |
| 5 | Scan save failure discards review form | Done | `saveError` in `frontend/features/receipts/hooks/use-submit-scanned-data.ts`; review forms keep state on error | Forced save failure |
| 6 | Click-only `div`s | Done | No `<div onClick>` left in `CashFlowList.tsx`, `FinancialInsights.tsx`, `ReceiptList.tsx` (grep) | Keyboard walk-through |
| 7 | Low text contrast | Done | Emerald white-text buttons raised to `emerald-700` (5.48:1 with white; `emerald-600` is 3.77:1): `BankStatementReviewForm.tsx:265,397`, `ReceiptReviewForm.tsx:323`, `DashboardCashCard.tsx:85`. `--ring` darkened (`app/globals.css:69`, `oklch(0.50)`). `text-slate-400` replaced by `text-muted-foreground` in 19 files; 0 left in `app`, `components`, `features`, `lib`. `#737373` is 4.74:1 on white, 4.53:1 on slate-50 | Contrast sweep of rendered pages |
| 7b | System dark theme, no toggle | Done | `frontend/app/globals.css`: `@custom-variant dark` on `prefers-color-scheme` (`:6`); `color-scheme: light dark` (`:53`); dark token block under `@media (prefers-color-scheme: dark)` (`:88`); `--ring` dark `oklch(0.75)` (`:107`); `--sidebar-ring` (`:83`, `:120`); forced-colors focus fallback (`:138`). No ThemeProvider or next-themes in `frontend/` (grep: 0 matches) | Contrast sweep of rendered pages in both themes |
| 8 | Double submit / no pending guard | Done | `disabled={saving}` in `ReceiptReviewForm.tsx:325`, `BankStatementReviewForm.tsx:399`; server idempotency via `requestId` (commit `4993ab6`). **Correction, not a gap:** `use-bank-statement-rescan.ts` calls `reparseBankStatementWithAI` (`frontend/features/receipts/actions/ocr.ts:286`), which writes nothing; the write path `saveBankStatement` (`frontend/features/bank-statements/actions/statements.ts:332`) is idempotent | Double-click test |
| 9 | Money input accepts float/NaN and coerces to 0 | **Partial** | `MoneyInput` (`frontend/components/ui/money-input.tsx`): invalid input does not emit `''`; more than 15 significant digits rejected; `onErrorChange` blocks save. Done in `bce6d26701` for `ReceiptReviewForm` and `BankStatementReviewForm`: blank is `null`, never `0`; save blocked while the receipt total is blank, any money field is invalid, or a bank transaction amount is blank. `ReceiptReviewForm.tsx` rejects non-positive quantity instead of `\|\| 0` (`75afdf2d`). Quantity inputs stay `type="number"` by decision | See open list below |
| 10 | Investments settings endpoints missing | Done | `frontend/app/api/investments/{import,data,export,refresh-prices}/route.ts`; delete needs `{confirmation:"DELETE"}`; commit `e642fdc`. Backup numbers are exact decimal strings (ADR-103): export selects `::text`, import checks digits and scale as text | Live export and import round trip on a disposable project (PostgREST `::text` select, RPC string-to-NUMERIC input) |
| 11 | Client boundary too high | **Partial** | 48 of 101 `.tsx` files under `app`, `components`, `features` declare `'use client'` (was 43 of 82). Removed from `components/layout/Topbar.tsx` (`97427630`). Kept by design: `DynamicCharts.tsx` and `DynamicStatementComponents.tsx` (`ssr: false` requires client), `Telemetry.tsx` (passes `beforeSend` functions). **Investments pages are still client components**, not server shells: `app/(dashboard)/investments/accounts/AccountsPageClient.tsx`, `accounts/new/page.tsx`, `holdings/HoldingsPageClient.tsx`, `transactions/TransactionsPageClient.tsx`, `settings/page.tsx` | Bundle size per route, after the investments split |
| 12 | Analytics sends sensitive data | Done | `frontend/components/providers/Telemetry.tsx:18-19` `beforeSend` sanitizers | Captured analytics payload |
| 13 | Upload rejection silent | Done | `onDropRejected` at `frontend/features/receipts/components/ScanDialog.tsx:124` | Reject a bad file in browser |
| 14 | Icon-only buttons without accessible names | Done (sampled) | `aria-label` in `AccountsPageClient.tsx` (2), `HoldingsPageClient.tsx` (3), `TransactionsPageClient.tsx` (3). Other pages not swept | Accessibility tree scan |
| 15 | `lang`, skip link, landmarks | Done | `lang="id"` `frontend/app/layout.tsx:19`; skip link `href="#main-content"` `frontend/app/(dashboard)/layout.tsx:38` | Heading order not re-audited |
| 16 | Touch targets below 44px | Done (class-level) | `frontend/components/ui/button.tsx`: every size has `min-h-11` or larger (`default`, `xs`, `sm` `h-11 min-h-11`; `lg` `h-12 min-h-12`; icon sizes `size-11`/`size-12`) | Non-button custom controls not swept |
| 17 | Fixed widths break reflow | **Partial** | Table wrapper `BankStatementListView.tsx:204-207` has `overflow-x-auto`, `role="region"`, `tabIndex={0}`. Investments filters: `w-full` base with `sm:w-64` / `sm:max-w-72` (`HoldingsPageClient.tsx:240,273`, `TransactionsPageClient.tsx:290`). Remaining fixed widths: `ReceiptList.tsx:323` `max-w-[200px]`, `CashFlowList.tsx:310` `min-w-[300px] max-w-md` | 320px and 200% zoom in a browser (not run) |
| 18 | Receipt images unoptimized, remote host list | Done | Unused `picsum.photos` `remotePatterns` removed (`49205d07`; no caller in any tracked file). Receipt images stay `unoptimized` at `frontend/components/receipts/ReceiptList.tsx:534,780` on purpose: private signed URLs must not go through the shared optimizer cache (owner approved). Signed URL fetched on selection (`handleSelectReceipt`) | Mobile LHCI image weight |
| 19 | Charts and tables lack text alternative | Done | `role="img"` in `components/dashboard/TransactionChart.tsx` and `components/statements/StatementAnalytics.tsx`. Table primitives: `TableHead` defaults to `scope="col"` (`components/ui/table.tsx:68-73`); `TableCaption` (`:99-102`) | Screen reader pass |
| 20 | Fonts, skeletons, CWV gate | Done in code | Poppins weights `['700','800']`, `display: 'swap'` (`app/layout.tsx:10`); Inter `display: swap`; 12 `loading.tsx` under `app/(dashboard)`; `frontend/.lighthouserc.json` and `.lighthouserc.mobile.json`, 7 URLs each | Authenticated LHCI run needs `LHCI_EMAIL`/`LHCI_PASSWORD` and `next build` |

## Open items

### Finding 9 — raw `type="number"` on money fields

Money (should use MoneyInput):
- `features/accounts/components/TransferForm.tsx:223` amount, `:241` fee
- `features/accounts/components/AccountList.tsx:389` opening balance
- `components/receipts/ReceiptEditDialog.tsx:400` amount paid, `:412` change, `:474` unit price, `:547` total, `:559` admin fee
- `components/statements/ItemEditDialog.tsx:128` amount, `:141` balance
- `app/(dashboard)/investments/holdings/HoldingsPageClient.tsx:614` average buy price
- `app/(dashboard)/investments/transactions/TransactionsPageClient.tsx:613` price, `:628` fees, `:641` taxes

Quantity (stays `type="number"` by decision):
- `ReceiptReviewForm.tsx:275` QTY, `ReceiptEditDialog.tsx:461` quantity, `HoldingsPageClient.tsx:601`, `TransactionsPageClient.tsx:600`

Cash-flow income/expense check is done: `features/cash-flow/actions/cash_flow.ts:25` requires exactly one of income or expense > 0.

## Not verified

- Supabase migrations `20261225000001_scan_idempotency_and_atomic_writes.sql` and `20261225000002_investment_rpcs_and_rate_limit.sql` were applied to linked project `untdclrirwhtuepulqaz` (`supabase db push --linked`; a dry run then reported up to date). Whether that project is production is not confirmed.
- `frontend/lib/database.types.ts` is not regenerated: `supabase gen types --linked` needs an `sbp_` access token, which was not available.
- Decimal-string backup: no live check. The CLI SQL check and an anon-key PostgREST check both need a token or key that was not available.
- `package.json` `test:perf` still runs `lhci autorun`; `frontend/scripts/lhci-production.js` is not wired into CI.
- `FINTRACK_CSP_ENFORCE` production value not verified.
- No full test suite and no `next build` were run for this document.

## Checks behind the code evidence

- `npx tsc --noEmit` (frontend): exit 0, after the last code commit.
- `npx oxlint` on touched areas: exit 0.
- `npx vitest run` on investments, receipts, bank-statements, repositories, login: 29 files, 376 tests passed.
- After the emerald class change: `oxlint` on the three edited files exit 0; `vitest run` on `BankStatementReviewForm.test.tsx` and `ReceiptReviewForm.test.tsx`: 26 of 26 passed.
- Contrast (MCP `check_contrast`): `#ffffff` on `#059669` = 3.77 (fails 4.5 normal text); `#ffffff` on `#047857` = 5.48 (passes).
- Decimal-string backup (ADR-103): `npx tsc --noEmit -p tsconfig.json` exit 0; `npx vitest run` on `export.test.ts`, `data-routes.test.ts`, `security.test.ts`: 43 of 43 passed; `npx oxlint` on the four changed route and test files exit 0.
- Recounted for this revision (grep and node, no build): 101 `.tsx` files, 48 with `'use client'`, 12 `loading.tsx` under `app/(dashboard)`, 7 URLs in each LHCI config.
