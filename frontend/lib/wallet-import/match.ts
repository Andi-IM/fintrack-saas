import type { LegKey, MatchCandidate, PreviewLeg } from '@/features/wallet-import/types'
import { jakartaDateKey } from './constants'

export interface MatchableCashFlow {
  id: string
  account_id: string | null
  income: number | null
  expense: number | null
  date: string
  description: string | null
  source_item_id: string | null
}

export interface MatchLegInput {
  key: LegKey
  kind?: string
  accountId: string | null
  direction: 'in' | 'out'
  amount: number
  date: string | null
  unit?: string
}

function jakartaDayNumber(value: string): number | null {
  const key = jakartaDateKey(value)
  if (!key) return null
  const ms = Date.parse(`${key}T00:00:00.000Z`)
  return Number.isNaN(ms) ? null : Math.round(ms / 86_400_000)
}

/** Candidates: same account, direction and amount, Asia/Jakarta date within one day. */
export function findMatchCandidates(
  leg: MatchLegInput,
  statementRows: MatchableCashFlow[]
): MatchCandidate[] {
  if (leg.key === 'coins' || leg.kind === 'refund' || leg.unit === 'GOPAY_COIN') return []
  if (!leg.accountId || !leg.date || !(leg.amount > 0)) return []
  const legDay = jakartaDayNumber(leg.date)
  if (legDay === null) return []

  const matches: MatchCandidate[] = []
  for (const row of statementRows) {
    if (!row.source_item_id) continue
    if (row.account_id !== leg.accountId) continue
    const income = Number(row.income ?? 0)
    const expense = Number(row.expense ?? 0)
    const directionMatches =
      leg.direction === 'in'
        ? Math.abs(income - leg.amount) < 0.0001 && Math.abs(expense) < 0.0001
        : Math.abs(expense - leg.amount) < 0.0001 && Math.abs(income) < 0.0001
    if (!directionMatches) continue
    const rowDay = jakartaDayNumber(row.date)
    if (rowDay === null || Math.abs(rowDay - legDay) > 1) continue
    matches.push({
      cashFlowId: row.id,
      date: row.date,
      description: row.description ?? '',
    })
  }
  return matches.sort(
    (a, b) => new Date(a.date).getTime() - new Date(b.date).getTime() || a.cashFlowId.localeCompare(b.cashFlowId)
  )
}

export function collectLegCandidates(
  legs: PreviewLeg[],
  statementRows: MatchableCashFlow[]
): Partial<Record<LegKey, MatchCandidate[]>> {
  const candidates: Partial<Record<LegKey, MatchCandidate[]>> = {}
  for (const leg of legs) {
    const list = findMatchCandidates(leg, statementRows)
    if (list.length > 0) candidates[leg.key] = list
  }
  return candidates
}
