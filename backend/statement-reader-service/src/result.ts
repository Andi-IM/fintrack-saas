import { z } from 'zod'

/**
 * Result contract for the statement-reader pilot (ADR-094).
 * Keep in sync with frontend/lib/ocr/statement-reader-pilot.ts — the frontend
 * re-validates everything that comes back from the database.
 */

const bankTransactionSchema = z
  .object({
    date: z.string().min(1),
    name: z.string().min(1),
    amount: z.number().finite().positive(),
    type: z.enum(['income', 'expense']),
    category: z.string().min(1),
    bank: z.string().min(1),
  })
  .strict()

export const statementReaderResultSchema = z
  .object({
    bank: z.string().min(1),
    statementPeriod: z.string().min(1),
    openingBalance: z.number().finite(),
    closingBalance: z.number().finite(),
    items: z.array(bankTransactionSchema),
    totalItems: z.number().int().nonnegative().optional(),
    warnings: z.array(z.string().max(500)).max(20).optional(),
  })
  .strict()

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

export type ResultValidation =
  | { ok: true; result: StatementReaderResult; balance: BalanceCheck }
  | { ok: false; errors: string[] }

/**
 * Validate an agent-produced result before write-back.
 * Schema errors are always fatal. A balance mismatch is fatal unless
 * `allowBalanceMismatch` is set, in which case it is recorded as a warning
 * for the human reviewer instead of being silently accepted.
 */
export function validateResult(
  input: unknown,
  options: { allowBalanceMismatch?: boolean } = {}
): ResultValidation {
  const parsed = statementReaderResultSchema.safeParse(input)
  if (!parsed.success) {
    return {
      ok: false,
      errors: parsed.error.issues.map(
        (issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`
      ),
    }
  }

  const balance = checkStatementBalance(parsed.data)
  const warnings = [...(parsed.data.warnings ?? [])]

  if (!balance.ok) {
    const message =
      `Balance mismatch: opening + income - expense = ${balance.computedClosingBalance}, ` +
      `but the statement closing balance is ${parsed.data.closingBalance} ` +
      `(difference ${balance.difference}). Please review every transaction.`
    if (!options.allowBalanceMismatch) {
      return { ok: false, errors: [message] }
    }
    warnings.push(message)
  }

  return {
    ok: true,
    balance,
    result: {
      ...parsed.data,
      totalItems: parsed.data.items.length,
      ...(warnings.length > 0 ? { warnings } : {}),
    },
  }
}
