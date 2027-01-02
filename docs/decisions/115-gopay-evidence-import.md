# ADR-115: GoPay Evidence Import with Atomic, Idempotent Posting

## Status

Proposed

## Supersedes

Parts of ADR-096 only:

- "One transfer is two legs": an import-created transfer group may have one leg.
- `update_account_transfer` and `delete_account_transfer` now refuse some
  import-owned groups.

## Context

342 GoPay payment proofs (TSV extraction plus screenshots) must be recorded
exactly once, and new batches must be importable routinely without OCR.

- `receipts` requires a store name, date and total, and has no external id or
  status.
- `create_account_transfer` accepts no idempotency key.
- GoPay Coins is a non-Rupiah unit with its own balance (49 history rows,
  about 1.48 million coins of volume).
- Most ledger readers never look at currency: `summarizeEntries`, dashboard
  charts, `get_cash_flow_summary`, `get_financial_analytics`, the MCP
  paginated fallbacks and the MCP list tools. Published MCP images may lag the
  web app.
- SQL and MCP exclude a transfer only when `transfer_group_id` is set and
  `main_category = 'Transfer Antar Akun'`.

## Decision

### 1. Per-proof import record

`wallet_import_records` holds one row per proof: source, external id, file
SHA-256, raw TSV fields, user overrides, evidence path, status
(`posted`, `evidence_only`, `needs_review`), review reasons and a revision.

`wallet_import_links` is a junction from a record to 0..N `cash_flow` rows,
keyed by leg. It also remembers the previous classification of a reused bank
row. "Linked to an existing transaction" is derived from the link, not a
status. `cash_flow` gets no new column.

`wallet_import_mappings` stores user-owned mappings (account aliases, own
top-up sources, merchant categories) that later imports reuse.

### 2. Coins live in a separate unit ledger

Coins are stored in `unit_accounts` and `unit_ledger_entries` (integer
amounts), never in `accounts` or `cash_flow`. Balances come from the
`unit_account_balances` view. No existing Rupiah reader can see a coin, and a
coin account cannot be chosen in any transfer or transaction form.

The unit account is created on the first coin posting, with opening balance 0
effective at the end of 31 December 2026 (Asia/Jakarta).

### 3. Atomic posting per proof

`post_wallet_import_record` (SECURITY DEFINER) writes the record, all of its
cash legs (both transfer sides, fee, both split portions) and its coin entry
in one database transaction. It does not call `create_account_transfer`.
There is no atomicity across proofs: an interrupted batch is resumed by
selecting the same package again.

### 4. Idempotency

- Unique `(user_id, source, external_id)` and `(user_id, source, file_sha256)`,
  each partial on non-null values.
- Date plus amount is never a key.
- A row with neither id nor file is reported as invalid and not stored.
- A value missing before and present now enriches the same record.
- A different non-null value is a conflict; nothing is overwritten.
- A replay never recreates rows the user deleted.
- Only `needs_review` records become posted without an explicit revision.

### 5. Ledger semantics

- Cancelled or refunded proofs: `evidence_only`.
- Coins-only proofs: one unit entry, no `cash_flow`.
- Rupiah plus Coins: Rupiah portion in `cash_flow`, coin portion in the unit
  ledger.
- Booked amount is `|nominal|`. Exceptions: a split uses the Rupiah portion;
  a cash withdrawal uses `total` as principal and `|nominal| - total` as fee.
- Rupiah refund (`Pengembalian Dana`): `income = 0`, `expense = -amount`.
  The balance rises, real expense falls, income is unchanged.
- One-sided transfer (top-up from an intermediary or unknown source): one row
  with its own `transfer_group_id`, category `Transfer Antar Akun` and a null
  counterpart. Mapping the source later adds the second leg and keeps the
  first row id.

### 6. Stateless preview

Preview writes nothing and uploads nothing; files are only hashed in the
browser. The server reclassifies on commit and never accepts legs from the
client. Preview reports the balance impact per account. A historical row
(before 1 January 2027, Asia/Jakarta) that would change a current balance
blocks the commit until the account's opening date or statements are fixed.

### 7. Private evidence

Private bucket `wallet-evidence`, path `<user_id>/gopay/<sha256>.<ext>`,
access limited to the owner who is also a vault member, 300-second signed
URLs. Wallet evidence is never deleted automatically: the path is
content-addressed, so another commit of the same file may depend on the
object, and a retry reuses it. The ADR-099 compensating delete does not apply
here; it still applies to receipts and statements, whose paths are per request.

### 8. Bank statement matching

A candidate has the same account, direction and amount and a calendar date
within one day (Asia/Jakarta). Linking always needs user confirmation. The
statement row becomes the single cash row and the import-created row is
removed. Replacing or deleting a statement detaches linked rows instead of
deleting them.

Replacement statement rows take the links over one-to-one (migration
`20270102000004`). A group is the same user, account, income, expense and
Asia/Jakarta calendar day. The old side is detached rows linked to an existing
transaction; the new side is unlinked rows from the same uploaded bank
statement only. Identical rows from other statements are never taken.
Identical descriptions pair first, the remainder pairs in time order, and ties
break on row id. The number of pairs is the smaller of the two sides: surplus
old rows stay detached and surplus new rows stay unlinked. A statement row
already linked to another import record is never taken. Each pair moves the
link, categories, transfer fields and receipt to the new row and removes the
old one.

Accepted trade-off: identical rows may swap categories or receipts among
themselves, and so may rows paired by time order when their descriptions
differ. Amounts, day and account match, so balances and daily totals do not
change.

## Alternatives Considered

- Coins as an `ewallet` account with a pseudo currency (for example `GPC`):
  passes the currency CHECK, but every reader would need a filter, and any
  missed reader or old MCP build mixes coins into Rupiah totals.
- A `unit` column on `accounts` and `cash_flow`: same filtering burden, plus
  changes to every view, RPC and tool.
- A kind or flag on `cash_flow`: same failure mode.
- Coins as evidence only: contradicts the product decision.
- Extending `receipts`: mandatory columns do not fit these proofs.
- A direct `cash_flow_id` column on the record: cannot express transfers, fees
  or splits.
- `p_request_id` on `create_account_transfer`: does not cover spend, fee,
  coins and the record in one transaction.
- A per-review request id (ADR-099) as the key: a re-import gets a new id.
- One RPC for the whole batch: storage cannot join the transaction and one bad
  row would fail everything.
- Server-side staging tables: store data before confirmation.
- One-sided transfers without a group: SQL and MCP would count them as income.

## Consequences

- Rupiah analytics and MCP need no change for coins.
- A second ledger exists: coins have their own history and balance UI, and no
  manual entry, transfer or MCP access.
- `cash_flow.expense` can be negative. Lists must render it and the manual
  form cannot edit it.
- One-leg groups cannot be edited with the transfer form.
- Two transfer RPCs and the statement sync trigger change and need regression
  tests.
- Resuming requires selecting the files again; unconfirmed edits are lost.
- A failed or interrupted commit can leave a screenshot with no record in the
  private bucket until someone removes it by hand; a retry reuses the
  content-addressed path.
- Trust boundary (ADR-091): TSV, files and client payloads are untrusted. The
  RPC validates ownership, vault membership, path and amounts itself.
  Screenshots and raw fields contain personal data and must never be logged.

## Related Notes

ADR-091, ADR-095, ADR-096, ADR-099, ADR-105.
