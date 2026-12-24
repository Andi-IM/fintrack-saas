# Issue #92 — Modern web audit: verification of 20 findings

Evidence is code-level (file:line from the working tree at `feat/issue-92-modern-web-audit`).
"Runtime" means a check that needs a browser, a production build, or live Supabase; none of those were run for this table.

Status: **Done** (code evidence present), **Partial** (some sites still open), **Open**.

| # | Finding | Status | Code evidence | Runtime check still needed |
|---|---------|--------|---------------|----------------------------|
| 1 | No security headers | Done | `frontend/lib/csp.ts`, `frontend/proxy.ts`; ADR-098 | Prod response headers |
| 2 | E2E fake-auth flags and reset endpoint reachable in production | Done | `frontend/lib/e2e-mode.ts` `assertNoE2EFlagsInProduction` throws when flags are set; called from `frontend/instrumentation.ts:5` (startup) and `frontend/next.config.ts:8` (build). `app/api/e2e/reset/route.ts` returns 404/401 without secret; ADR-097 | Production build and server start with flags set (expect failure) |
| 3 | Toaster not mounted | Done | `frontend/app/layout.tsx:28` `<Toaster richColors />` | Visual toast |
| 4 | Errors shown as empty state; no error boundary | Done | `frontend/app/error.tsx`, `frontend/app/global-error.tsx`; `isError`/refetch handling in investments and bank-statement views | Forced error in browser |
| 5 | Scan save failure discards review form | Done | `saveError` in `frontend/features/receipts/hooks/use-submit-scanned-data.ts`; review forms keep state on error | Forced save failure |
| 6 | Click-only `div`s | Done | No `<div onClick>` left in `CashFlowList.tsx`, `FinancialInsights.tsx`, `ReceiptList.tsx` (grep) | Keyboard walk-through |
| 7 | Low text contrast | **Done** (code) | Emerald white-text buttons raised to `emerald-700` (5.48:1 with white; `emerald-600` was 3.77:1): `BankStatementReviewForm.tsx:265,397`, `ReceiptReviewForm.tsx:323`, `DashboardCashCard.tsx:85` (`7366b59`). `--ring` darkened (`app/globals.css:69`, `oklch(0.50)`). `text-slate-400` replaced by `text-muted-foreground` in 19 files, 0 left in `app`, `components`, `features`, `lib` (`04418477`, `75afdf2d`); `#737373` = 4.74:1 on white, 4.53:1 on slate-50 | Contrast sweep of rendered pages, both themes |
| 8 | Double submit / no pending guard | Done | `disabled={saving}` in `ReceiptReviewForm.tsx:325`, `BankStatementReviewForm.tsx:399`; server idempotency via `requestId` (commit `4993ab6`). **Correction, not a gap:** `use-bank-statement-rescan.ts` calls `reparseBankStatementWithAI` (`frontend/features/receipts/actions/ocr.ts:286`), which writes nothing; `requestId` is optional there (`ocr.ts:85`, falls back to `randomUUID()`); the Rescan button is disabled while `isRescanning`. The write path is `saveBankStatement` (`frontend/features/bank-statements/actions/statements.ts:332`), which is idempotent. No code change | Double-click test |
| 9 | Money input accepts float/NaN and coerces to 0 | **Partial** (code) | `MoneyInput` (`frontend/components/ui/money-input.tsx`): invalid input no longer emits `''` to the parent; >15 significant digits rejected; `onErrorChange` blocks save. Done in `bce6d26701`: receipt total, admin fee, amount paid, cash paid, change, and bank balances and transaction amounts use `MoneyInput`; blank is `null` in the store (never `0`); save is blocked while the receipt total is blank, any money field is invalid, or a bank transaction amount is blank. Earlier: `ReceiptReviewForm.tsx` rejects non-positive quantity instead of `\|\| 0` (`75afdf2d`). Receipt item price: `MoneyInput`; blank price and amount stay `null` (no `0` written, mapper fallback never reached); save blocked while an item has neither price nor amount, or its price is invalid. Item quantity: blank or non-positive input writes nothing. `ItemEditDialog.tsx:131` turns blank into `0`, but `validate()` (`:58`) rejects `amount <= 0` before `onSave` (`:70`), so nothing is written; its raw `type="number"` remains a follow-up | Form submit with blank and invalid amounts in a browser (not run)
| 10 | Investments settings endpoints missing | Done | `frontend/app/api/investments/{import,data,export,refresh-prices}/route.ts`; delete needs `{confirmation:"DELETE"}`; commit `e642fdc` | Migrations not applied (see below) |
| 11 | Client boundary too high | **Partial** | 48 of 101 `.tsx` files under `app`, `components`, `features` declare `'use client'` (was 43 of 82). Removed from `components/layout/Topbar.tsx` (`97427630`), the only candidate imported from a server layout. Kept: `DynamicCharts.tsx`, `DynamicStatementComponents.tsx` (`ssr: false` requires client), `Telemetry.tsx` (passes `beforeSend` functions). Radix-wrapping `components/ui/*` and presentational components are imported only from client modules, so removing the directive changes no bundle. Investments holdings/transactions/accounts are server shells with client islands | Bundle size per route |
| 12 | Analytics sends sensitive data | Done | `frontend/components/providers/Telemetry.tsx:18-19` `beforeSend` sanitizers | Captured analytics payload |
| 13 | Upload rejection silent | Done | `onDropRejected` at `frontend/features/receipts/components/ScanDialog.tsx:124` | Reject a bad file in browser |
| 14 | Icon-only buttons without accessible names | Done (sampled) | `aria-label` in `AccountsPageClient.tsx` (2), `HoldingsPageClient.tsx` (3), `TransactionsPageClient.tsx` (3). Other pages not swept | Accessibility tree scan |
| 15 | `lang`, skip link, landmarks | Done | `lang="id"` `frontend/app/layout.tsx:19`; skip link `href="#main-content"` `frontend/app/(dashboard)/layout.tsx:38` | Heading order not re-audited |
| 16 | Touch targets below 44px | Done (class-level) | `frontend/components/ui/button.tsx`: `h-11 min-h-11` on default and size variants | Other custom controls not swept |
| 17 | Fixed widths break reflow | **Partial** (grep sweep) | `overflow-x-auto` on the table wrapper `BankStatementListView.tsx:204`. Grep of `app/(dashboard)/transactions`, `app/(dashboard)/investments`, `app/(dashboard)/statements` and related components: investments filter widths are `sm:w-64` / `sm:max-w-72` over base `w-full`; the only fixed width below 640px is `w-16` on the Actions header (`BankStatementListView.tsx:219`), inside the overflow wrapper. Not verified in a browser | 320px and 200% zoom (not run) |
| 18 | Receipt images unoptimized, remote host list | **Done** (owner approved private unoptimized design) | Unused `picsum.photos` `remotePatterns` removed (`49205d07`; no caller in any tracked file). Receipt images stay `unoptimized` at `frontend/components/receipts/ReceiptList.tsx:534,780` on purpose: private signed URLs must not go through the shared optimizer cache. Signed URL fetched on selection (`handleSelectReceipt`); parents have explicit heights (`h-64`, `h-[80vh]`) | Mobile LHCI image weight |
| 19 | Charts and tables lack text alternative | Done | `role="img"` in `components/dashboard/TransactionChart.tsx` and `components/statements/StatementAnalytics.tsx`; table scope/caption (Phase 3) | Screen reader pass |
| 20 | Fonts, skeletons, CWV gate | Done in code | Poppins weights `['700','800']`, `display: 'swap'` (`app/layout.tsx:10`); Inter `display: swap`; 12 `loading.tsx` under `app/(dashboard)`; `frontend/.lighthouserc.json` and `.lighthouserc.mobile.json` (7 routes, median budgets) | Authenticated LHCI run needs `LHCI_EMAIL`/`LHCI_PASSWORD` and `next build` |

## Not verified

- Supabase migrations `20261225000001_scan_idempotency_and_atomic_writes.sql` and `20261225000002_investment_rpcs_and_rate_limit.sql` are not applied to the linked project. `frontend/lib/database.types.ts` is not regenerated.
- `package.json` `test:perf` still runs `lhci autorun`; `frontend/scripts/lhci-production.js` is not wired into CI.
- No full test suite and no `next build` were run for this document.

## Checks behind the code evidence

- `npx tsc --noEmit` (frontend): exit 0, after the last code commit.
- `npx oxlint` on touched areas: exit 0.
- `npx vitest run` on investments, receipts, bank-statements, repositories, login: 29 files, 376 tests passed.
- After the emerald class change: `oxlint` on the three edited files exit 0; `vitest run` on `BankStatementReviewForm.test.tsx` and `ReceiptReviewForm.test.tsx`: 26 of 26 passed.
- Contrast (MCP `check_contrast`): `#ffffff` on `#059669` = 3.77 (fails 4.5 normal text); `#ffffff` on `#047857` = 5.48 (passes).
