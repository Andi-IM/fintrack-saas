# ADR-095: Unified Accounts Entity for Cash, Bank, and E-Wallet Positions

## Status

Accepted

## Supersedes

- The generalized-accounts alternative rejected for that iteration in ADR-087.
- ADR-090's proposed `cash_flow.wallet_id` link, replaced by `cash_flow.account_id`.

ADR-087's cash-wallet feature remains supported during the transition; this ADR
supersedes only its decision to defer a generalized account model.

## Context

FinTrack represents money positions through three disconnected mechanisms:

- `bank_statements.bank_name` is free text, so a statement does not identify a
  durable bank account, its currency, ownership, or which of several accounts
  at the same institution it belongs to.
- `cash_flow.payment_method` is free text. Statement synchronization copies
  `bank_name` into it.
- `cash_wallets` was designed for physical cash (ADR-087), but is also used for
  bank positions such as BNI, Jenius Rupiah, Jenius USD, and BSI Dana Amanah.
  Its derived balance only moves when `payment_method` exactly equals the
  wallet name, so a statement named `Jenius` does not connect to a wallet named
  `Jenius (Rupiah)`.

Existing statement names already encode sub-accounts, for example
`Bank JAGO - Kantong Utama` and `Bank JAGO - Kartu Bayar Online`. The tracked
unit is therefore an account or pocket, not merely an institution.

The BSI statements and the BSI Dana Amanah wallet are the same account. That
account holds custodial funds and must be excluded from personal net worth.

## Decision

Introduce one `accounts` table for cash, bank, and e-wallet positions.

- `accounts.type` is one of `cash`, `bank`, or `ewallet`. E-wallet accounts are
  included in phase 1.
- An account has an institution name where applicable, a user-facing display
  name, currency, opening balance and opening-balance timestamp, status,
  default/sort metadata, ownership (`own`, `custodial`, or `shared`), an
  optional owner label, and `include_in_net_worth`.
- Only `account_last4` may be stored for account identification. Full account
  numbers are never stored or displayed.
- `bank_statements.account_id`, `cash_flow.account_id`, and
  `receipts.account_id` are nullable foreign keys during phase 1.
- `cash_flow.transfer_group_id` and `cash_flow.counterpart_account_id` are
  added in phase 1 so the later inter-account transfer feature does not need
  another schema migration. The transfer feature and its analytics treatment
  are explicitly deferred to a later phase.
- Account ownership is validated against the related row's `user_id` in the
  database. `accounts` uses owner RLS plus the restrictive vault-member policy
  pattern used by other user-owned tables.
- Legacy `bank_name` and `payment_method` remain as display snapshots during
  the transition. New writes populate them from the selected account where an
  account is known; legacy callers that only provide text continue to work.
- Statement-item synchronization copies `account_id` from the parent statement
  and uses the account display name as the `payment_method` snapshot, falling
  back to `bank_name` for unmapped statements.
- Existing `cash_wallets` rows are migrated idempotently into `accounts`
  without deleting `cash_wallets`. Known statement names are backfilled through
  an explicit mapping. Ambiguous legacy `payment_method` values are not guessed.
- BSI statements and the BSI Dana Amanah wallet map to one custodial BSI
  account with `include_in_net_worth = false`. Its authoritative balance comes
  from the latest statement, not the legacy wallet baseline.
- Investment positions remain in `investment_accounts` in phase 1.

## Alternatives Considered

- **Keep free-text bank/payment names**: zero migration, but preserves rename
  orphaning, exact-string balance failures, and inability to distinguish
  accounts, currencies, or custodial funds. Rejected.
- **Add only `cash_flow.wallet_id` (ADR-090)**: fixes cash-wallet linkage but
  leaves bank statements and e-wallets without a durable account entity, and
  would require a second migration to `account_id` later. Rejected.
- **Separate `bank_accounts`, `cash_wallets`, and `ewallet_accounts` tables**:
  duplicates identity, ownership, currency, status, and balance semantics and
  makes cash-flow references polymorphic. Rejected.
- **Store full account numbers for matching**: unnecessary risk; institution,
  last four characters, and currency are sufficient for statement matching.
  Rejected.

## Consequences

- Bank, cash, and e-wallet positions become first-class, rename-safe entities.
- Statement upload and manual entry can select an account instead of relying on
  typed names. OCR may suggest an account but must not silently create one.
- Dashboard and statement analytics can group by `account_id`, fall back to
  legacy `bank_name`, and exclude custodial accounts from personal net worth.
- Migration is additive and phased: schema and backfill first, dual-write and
  readers next, legacy cleanup only after compatibility is proven.
- Two linkage representations coexist during the transition, so write paths
  must keep `account_id` and text snapshots consistent.
- Backfill quality depends on explicit mappings. Ambiguous historical payment
  methods remain unmapped rather than being assigned to the wrong account.
- Inter-account transfers still appear as expense/income pairs until the later
  transfer phase, although their supporting columns already exist.

## Related Notes

- ADR-087 (cash wallet tracking), ADR-089 (cash wallet MCP tools),
  ADR-090 (proposed wallet link, superseded by this ADR)
- Approved design: `rancangan-entitas-akun-fintrack.md` (24 December 2026)
