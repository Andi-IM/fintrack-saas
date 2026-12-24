---
name: antislop
description: Use when writing, reviewing, refactoring, or cleaning up FinTrack code to prevent AI slop: overengineering, invented abstractions or fields, dead code, duplicated logic, placeholder implementations, shallow tests, noisy comments, and changes larger than the task. Also use when the user says antislop, anti-slop, jangan slop, bersihkan kode, or asks whether generated code is production-ready.
version: 1.0.0
---

# Antislop

Write the smallest correct change that fits the existing FinTrack codebase.
Prefer deleting, reusing, and simplifying over adding another layer.

## Before coding

1. Read `AGENTS.md` and the ADRs in `docs/decisions/` that touch the task.
2. Inspect the existing implementation, callers, tests, schema, and types before
   proposing a new file, helper, abstraction, dependency, endpoint, table, or
   column.
3. State the concrete outcome and the files that must change. If a detail is
   not in the request, code, schema, or tests, do not invent it.
4. Verify every file, field, endpoint, and command you plan to cite actually
   exists. Copy identifiers exactly.

## Hard rules

- **No invented contract.** Never fabricate tables, columns, payload fields,
  enum values, API responses, business rules, or completion states. When the
  contract is unknown, inspect the other side or stop and ask.
- **No placeholder work.** Do not ship `TODO`, stub returns, fake success,
  mock-only behavior, commented-out code, or a UI control that does nothing,
  unless the task explicitly asks for a prototype and labels it as one.
- **No speculative abstraction.** Add a helper, hook, repository, service,
  factory, or generic utility only when at least two real callers need it now,
  or when it isolates a security, transaction, or external-service boundary.
- **No duplicate source of truth.** Reuse existing types, schemas, constants,
  repositories, and components. Do not copy validation, formatting, balance,
  ownership, or date logic into a second place.
- **No drive-by rewrite.** Keep the diff scoped to the request. Do not rename,
  reformat, reorganize, or upgrade unrelated code while fixing one behavior.
- **No dependency by reflex.** Use the platform and installed libraries first.
  A new dependency needs a concrete capability gap and a maintenance reason.
- **No silent failure.** Do not swallow errors, return empty data for a failed
  query, log and continue past a broken invariant, or claim success before
  read-back verification.
- **No secret leakage.** Never put tokens, passwords, service-role keys,
  account numbers, or private financial rows in code, fixtures, logs, prompts,
  summaries, or commit messages.

## FinTrack invariants

- Money movement must preserve ownership: every account, statement, cash-flow,
  receipt, wallet, and investment row belongs to exactly one user, and linked
  rows must belong to the same user.
- Statement-derived cash flow must not be double-counted with the statement
  balance. Check the trigger/RPC contract before changing either side.
- Legacy compatibility fields such as `bank_name` and `payment_method` are
  snapshots during migration, not relationship keys. New relationships use IDs.
- Custodial money is not personal net worth. Preserve
  `include_in_net_worth=false` semantics wherever balances are aggregated.
- Never store a full bank account number; `account_last4` is the maximum.
- Ambiguous legacy values stay unmapped until the user confirms the mapping.
  Do not guess an account from labels such as Cash, Tunai, QRIS, Debit, or
  Transfer.
- A migration must be additive or explicitly approved, idempotent where it
  seeds/backfills, and tested in a rollback transaction before production when
  no disposable database is available.

## Implementation shape

- Follow the existing feature/repository/action layout instead of creating a
  parallel architecture.
- Keep server validation authoritative. Client validation is for feedback, not
  security or data integrity.
- Prefer explicit names over clever names. A reader should know what a
  function owns, what it returns, and what it may mutate.
- Comments explain why, constraints, or non-obvious invariants. Delete comments
  that merely restate the next line.
- Handle the real states: loading, empty, error, unauthorized, duplicate,
  stale selection, and retry. Do not add states the product cannot reach.
- Keep functions focused, but do not split code only to satisfy a line count.

## Tests that prove something

- Test behavior and contracts, not implementation trivia or mock call counts.
- For frontend/backend changes, include at least one test using the real
  payload and response shape when the contract is the risky part.
- For migrations, test ownership, RLS, triggers, backfill mapping, ambiguous
  values left unmapped, and rollback/idempotency where feasible.
- A green status is not enough: read coverage detail and failing non-gate
  checks. Name uncovered changed lines instead of calling the change clean.
- Do not weaken, skip, or delete a failing test to make a change pass. Fix the
  cause or report why the test itself is wrong.

## Self-review before finishing

Run this pass on the diff and remove anything that fails:

1. **Necessity:** Can any file, function, branch, prop, state, or dependency be
   deleted without losing the requested behavior?
2. **Reuse:** Did this duplicate an existing helper, type, schema, component,
   query, or business rule?
3. **Truth:** Is every field, endpoint, status, and claim backed by code,
   schema, tests, or a verified read-back?
4. **Scope:** Does every changed line serve the task? Move unrelated cleanup
   out of the diff.
5. **Failure:** What happens on invalid input, another user's ID, duplicate
   submission, network failure, and partial write?
6. **Money:** Could this double-count, mix currencies, include custodial funds,
   or attach a row to the wrong account?
7. **Evidence:** Which exact test/build/check proves the change, and what
   remains unverified?

## Reporting

Report only what changed, what was verified, and what remains open. Name exact
files, commands, check names, and counts when they matter. Do not pad the
report with generic praise, repeated summaries, or claims such as "robust",
"seamless", or "production-ready" unless the evidence in the same report proves
them.
