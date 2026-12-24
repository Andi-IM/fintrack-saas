# ADR-096: Accounts Completion — Transfers, Balances, Tightening, Legacy Cleanup

## Status

Accepted

## Supersedes

- ADR-095's deferral of the inter-account transfer feature and its analytics
  treatment.
- ADR-095's transition clause keeping `cash_wallets` as a table and statement
  `account_id` optional.

## Context

Phase 1 (ADR-095) introduced the unified `accounts` entity, backfilled
statements and most cash flow, and prepared transfer columns. Remaining gaps:
transfers still appeared as expense/income pairs, account balances were not
computed, OCR did not suggest an account, the dashboard cash card still read
legacy wallets, statements could be created without an account or overlap a
period, and `cash_wallets` remained a second source of truth.

Production backfill left 46 cash-flow rows unmapped (System Adjustment, empty,
Debit Card/Debit, RDN, Other, Bank JAGO, and other users' Cash rows). RDN is
an investment position (`Bibit - Saldo RDN (Cash)`) by the owner's decision
and must not become a separate `accounts` row, which would double-count net
worth. The rest are ambiguous and must not be guessed.

## Decision

- **Transfers** are created, edited, and deleted atomically through
  `create_account_transfer`, `update_account_transfer`, and
  `delete_account_transfer`. One transfer is two `cash_flow` legs sharing
  `transfer_group_id` with mutual `counterpart_account_id`, plus an optional
  separate fee expense leg in the same group. Accounts must be active, owned
  by the same user, different, and share a currency; cross-currency moves are
  recorded as separate entries with the applied rate because no FX contract
  exists. Single-leg edit is rejected; delete removes the whole group.
- **Analytics** exclude internal transfer legs by `transfer_group_id` and
  `main_category = 'Transfer Antar Akun'`, never by name heuristics alone.
  The fee leg (`sub_category = 'Biaya Transfer'`) remains a real expense.
- **Balances** come from the `account_balances` view. Bank accounts use the
  latest statement `closing_balance` plus manual cash flow after that
  statement month; statement-derived rows are never added on top, so money
  cannot be counted twice. Cash and e-wallet accounts use
  `opening_balance` plus ledger rows at/after `opening_balance_at`. The view
  also reports `balance_source` and `balance_as_of`. Totals are grouped per
  currency and respect `include_in_net_worth = false` for custodial money.
- **OCR suggestion**: statement review suggests an account from institution,
  `account_last4`, and currency when the match is unique. Only the last four
  characters are extracted or stored. No account is created silently; the
  user picks the suggestion, picks another account, or creates one inline.
  Saving a statement without an account is blocked.
- **Tightening**: `bank_statements.account_id` is `NOT NULL`, one statement
  per account per month is enforced by a unique index (`statement_period` is
  the first day of the statement month, so this is the no-overlap rule), and
  `create_bank_statement_with_items` requires `p_account_id`. MCP
  `create_bank_statement` likewise requires `account_id`, and unlinking a
  statement from its account is no longer allowed.
- **Ambiguous legacy rows** keep `account_id NULL` permanently until the
  owner maps them explicitly. They are excluded from account balances and
  handled explicitly as unmapped; this does not block completion. RDN stays
  in investment accounts.
- **Cleanup**: the `cash_wallets` table is replaced by a compatibility view
  over `accounts` (cash accounts plus migrated legacy positions under their
  legacy id). Writes through the view map to `accounts`; delete archives.
  The frontend cash-wallet surface is removed (`/cash-wallets` redirects to
  `/accounts`), the dashboard cash card reads cash accounts, and MCP
  cash-wallet tools remain as deprecated aliases over cash accounts.
  `bank_name` and `payment_method` stay as historical display snapshots
  because MCP and legacy callers still read them; they are no longer
  relationship keys and new writes derive them from the selected account.

## Alternatives Considered

- **Client-side transfer writes**: two inserts from the app can partially
  fail and split a pair. Rejected in favor of RPC transactions.
- **Derived balance from cash flow only for bank accounts**: disagrees with
  the authoritative statement closing balance when legacy rows are unmapped.
  Rejected; statement closing wins, manual rows after the period are added.
- **Guessing the 46 ambiguous rows** into plausible accounts: risks attaching
  money to the wrong account and double-counting RDN. Rejected.
- **Dropping `bank_name`/`payment_method` now**: breaks MCP/legacy readers
  that still consume the snapshots. Deferred until those readers move.
- **Hard-deleting through the cash_wallets view**: destroys history from a
  legacy call. Rejected; delete archives.

## Consequences

- Transfers no longer inflate income/expense analytics; balances move on both
  accounts and the fee is visible as its own expense.
- Statement import requires an explicit account choice, so a new bank's first
  statement prompts account creation during review instead of free text.
- Existing MCP callers that create statements with only `bank_name` now get a
  validation error and must send `account_id` (breaking, announced in the PR).
- The MCP CI workflow still only builds; adding its test step needs a token
  with `workflow` scope. The prepared patch lives in
  `docs/ci/mcp-ci-test-step.md` as the single external remainder.

## Related Notes

- ADR-087 (cash wallets), ADR-095 (accounts entity phase 1)
- Migration `20261224000002_accounts_completion.sql`
- Approved design: `rancangan-entitas-akun-fintrack.md` (24 December 2026)
