import { z } from '@/lib/zod'
import type { OCRResult } from './types'

/**
 * ADR-094 statement-reader pilot: shared pure helpers.
 *
 * The allowlist is server-only configuration. An empty/unset allowlist means
 * the pilot is off for everyone (fail closed); the synchronous docTR path is
 * then the only scanner behaviour.
 */

export type StatementReaderJobStatus = 'pending' | 'processing' | 'done' | 'failed'

export interface StatementReaderJobView {
  jobId: string
  status: StatementReaderJobStatus
  result?: OCRResult
  warnings?: string[]
  errorCode?: string
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Parse the comma-separated STATEMENT_READER_PILOT_USER_IDS env value. */
export function parsePilotAllowlist(raw: string | undefined | null): string[] {
  if (!raw) return []
  return raw
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => UUID_PATTERN.test(entry))
}

export function isPilotUser(userId: string, rawAllowlist: string | undefined | null): boolean {
  if (!userId) return false
  return parsePilotAllowlist(rawAllowlist).includes(userId.toLowerCase())
}

export function isStatementReaderJobStatus(value: unknown): value is StatementReaderJobStatus {
  return value === 'pending' || value === 'processing' || value === 'done' || value === 'failed'
}

/** Allowed job status transitions (mirrors the DB claim/complete/fail RPCs). */
export function canTransitionJobStatus(
  from: StatementReaderJobStatus,
  to: StatementReaderJobStatus
): boolean {
  if (from === to) return from === 'processing' // lease re-claim after expiry
  switch (from) {
    case 'pending':
      return to === 'processing'
    case 'processing':
      return to === 'done' || to === 'failed'
    case 'done':
    case 'failed':
      return false
  }
}

const bankTransactionSchema = z.object({
  date: z.string().min(1),
  name: z.string().min(1),
  amount: z.number().finite().positive(),
  type: z.enum(['income', 'expense']),
  category: z.string().min(1),
  bank: z.string().min(1),
}).strict()

/**
 * Result written back by the statement-reader worker. Same bank-statement
 * shape as OCRResult, plus optional machine-generated warnings (for example
 * a balance mismatch the reviewer must check). rawText is intentionally not
 * accepted: the pilot result must not carry a full text dump of the statement.
 */
export const statementReaderResultSchema = z.object({
  bank: z.string().min(1),
  statementPeriod: z.string().min(1),
  openingBalance: z.number().finite(),
  closingBalance: z.number().finite(),
  items: z.array(bankTransactionSchema),
  // Last 4 digits only; the worker must never send a full account number.
  accountLast4: z.string().regex(/^\d{4}$/).nullable().optional(),
  currency: z.string().regex(/^[A-Z]{3}$/).nullable().optional(),
  totalItems: z.number().int().nonnegative().optional(),
  warnings: z.array(z.string().max(500)).max(20).optional(),
}).strict()

export type StatementReaderResult = z.infer<typeof statementReaderResultSchema>

export interface BalanceCheck {
  ok: boolean
  computedClosingBalance: number
  difference: number
}

/** Deterministic balance identity: opening + income - expense = closing. */
export function checkStatementBalance(
  result: Pick<StatementReaderResult, 'openingBalance' | 'closingBalance' | 'items'>,
  tolerance = 0.01
): BalanceCheck {
  const net = result.items.reduce(
    (sum, item) => sum + (item.type === 'income' ? item.amount : -item.amount),
    0
  )
  const computedClosingBalance = result.openingBalance + net
  const difference = computedClosingBalance - result.closingBalance
  return {
    ok: Math.abs(difference) <= tolerance,
    computedClosingBalance,
    difference,
  }
}

export type ValidatedStatementReaderResult =
  | { ok: true; result: OCRResult; warnings: string[] }
  | { ok: false; error: string }

/**
 * Validate a job result coming back from the database before it reaches the
 * intermediate review form. A balance mismatch does not discard the result;
 * it becomes a warning the reviewer sees.
 */
export function validateStatementReaderResult(input: unknown): ValidatedStatementReaderResult {
  const parsed = statementReaderResultSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, error: 'Statement reader returned an invalid result.' }
  }

  const { warnings = [], ...rest } = parsed.data
  const allWarnings = [...warnings]
  const balance = checkStatementBalance(parsed.data)
  if (!balance.ok) {
    allWarnings.push(
      `Balance mismatch: opening + income - expense = ${balance.computedClosingBalance}, ` +
        `but the statement closing balance is ${parsed.data.closingBalance} ` +
        `(difference ${balance.difference}). Please review every transaction.`
    )
  }

  return {
    ok: true,
    result: { ...rest, totalItems: parsed.data.items.length },
    warnings: allWarnings,
  }
}
