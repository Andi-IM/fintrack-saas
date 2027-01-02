import type {
  BalanceImpactItem,
  LegUnit,
  PreviewWarning,
} from '@/features/wallet-import/types'
import { GOPAY_HISTORY_CUTOFF_ISO } from './constants'

export interface BalanceAccountInfo {
  id: string
  name: string
  /** Opening date, or the first month after the latest bank statement. */
  balanceAsOf: string
  currentBalance: number
}

export interface UnitBalanceAccountInfo {
  id: string | null
  name: string
  openingBalanceAt: string
  currentBalance: number
}

export interface BalanceLegInput {
  key: string
  accountId: string | null
  direction: 'in' | 'out'
  amount: number
  date: string | null
  unit: LegUnit
  linked?: boolean
}

export interface BalanceUnitEntryInput {
  amount: number
  occurredAt: string | null
}

export interface EvaluateBalanceImpactInput {
  items: {
    outcome: string
    legs: BalanceLegInput[]
    unitEntry: BalanceUnitEntryInput | null
    links?: Partial<Record<string, string | null>>
  }[]
  accounts: BalanceAccountInfo[]
  unitAccount: UnitBalanceAccountInfo | null
}

export interface EvaluateBalanceImpactResult {
  balanceImpact: BalanceImpactItem[]
  warnings: PreviewWarning[]
  historyBlocked: boolean
}

const CUTOFF_MS = new Date(GOPAY_HISTORY_CUTOFF_ISO).getTime()

function timestamp(value: string | null | undefined): number | null {
  if (!value) return null
  const ms = new Date(value).getTime()
  return Number.isNaN(ms) ? null : ms
}

export function evaluateBalanceImpact(input: EvaluateBalanceImpactInput): EvaluateBalanceImpactResult {
  const accountsById = new Map(input.accounts.map((account) => [account.id, account]))
  const unitAccount: UnitBalanceAccountInfo = input.unitAccount ?? {
    id: null,
    name: 'GoPay Coins',
    openingBalanceAt: GOPAY_HISTORY_CUTOFF_ISO,
    currentBalance: 0,
  }

  interface Accumulator {
    item: BalanceImpactItem
    openingBalanceAt?: string
  }
  const accumulators = new Map<string, Accumulator>()
  let historyBlocked = false

  const addDelta = (
    key: string,
    item: BalanceImpactItem,
    delta: number,
    openingBalanceAt: string
  ) => {
    const existing = accumulators.get(key)
    if (existing) {
      existing.item.delta += delta
      existing.item.projected = existing.item.current + existing.item.delta
    } else {
      accumulators.set(key, {
        item: { ...item, delta, projected: item.current + delta },
        openingBalanceAt,
      })
    }
  }

  for (const recordItem of input.items) {
    if (recordItem.outcome !== 'post') continue
    for (const leg of recordItem.legs) {
      if (leg.unit !== 'IDR' || !leg.accountId) continue
      const account = accountsById.get(leg.accountId)
      if (!account) continue
      const explicitLink = recordItem.links?.[leg.key]
      const linked = Boolean(explicitLink) || Boolean(leg.linked)
      if (linked) continue

      const dateMs = timestamp(leg.date)
      const openingMs = timestamp(account.balanceAsOf)
      if (dateMs === null || openingMs === null) continue
      if (dateMs < openingMs) continue

      const signed = leg.direction === 'in' ? leg.amount : -leg.amount
      addDelta(
        `IDR:${account.id}`,
        {
          accountId: account.id,
          unit: 'IDR',
          name: account.name,
          current: account.currentBalance,
          delta: 0,
          projected: account.currentBalance,
        },
        signed,
        account.balanceAsOf
      )
      if (dateMs < CUTOFF_MS) historyBlocked = true
    }

    const unitEntry = recordItem.unitEntry
    if (unitEntry) {
      const dateMs = timestamp(unitEntry.occurredAt)
      const openingMs = timestamp(unitAccount.openingBalanceAt)
      if (dateMs !== null && openingMs !== null && dateMs >= openingMs) {
        addDelta(
          `GOPAY_COIN:${unitAccount.id ?? 'unit'}`,
          {
            accountId: unitAccount.id,
            unit: 'GOPAY_COIN',
            name: unitAccount.name,
            current: unitAccount.currentBalance,
            delta: 0,
            projected: unitAccount.currentBalance,
          },
          unitEntry.amount,
          unitAccount.openingBalanceAt
        )
        if (dateMs < CUTOFF_MS) historyBlocked = true
      }
    }
  }

  const balanceImpact = [...accumulators.values()]
    .map((entry) => entry.item)
    .filter((entry) => entry.delta !== 0)
    .sort((a, b) => {
      if (a.unit !== b.unit) return a.unit === 'IDR' ? -1 : 1
      return a.name.localeCompare(b.name)
    })

  const warnings: PreviewWarning[] = []
  if (historyBlocked) {
    warnings.push({
      code: 'history_changes_balance',
      message:
        'Ada transaksi sebelum 1 Januari 2027 yang mengubah saldo saat ini. Perbaiki tanggal saldo awal atau unggah mutasi terbaru sebelum menyimpan.',
    })
  }
  const negative = balanceImpact.filter((entry) => entry.projected < 0)
  if (negative.length > 0) {
    warnings.push({
      code: 'negative_balance',
      message: `Saldo proyeksi negatif: ${negative.map((entry) => entry.name).join(', ')}.`,
    })
  }

  return { balanceImpact, warnings, historyBlocked }
}

export function balanceAccountFromRow(account: {
  id: string
  displayName: string
  balanceAsOf: string | null
  openingBalanceAt: string
  currentBalance: number
}): BalanceAccountInfo {
  return {
    id: account.id,
    name: account.displayName,
    balanceAsOf: account.balanceAsOf ?? account.openingBalanceAt,
    currentBalance: account.currentBalance,
  }
}

