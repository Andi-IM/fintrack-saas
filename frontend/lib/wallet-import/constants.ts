import type { LegKey, LegUnit, MappingKind } from '@/features/wallet-import/types'

/** End of 31 Dec 2026 in Jakarta (UTC+7). Balances are measured from this instant. */
export const GOPAY_HISTORY_CUTOFF = '2027-01-01T00:00:00+07:00'
export const GOPAY_HISTORY_CUTOFF_ISO = '2026-12-31T17:00:00.000Z'

export const GOPAY_UNIT_CODE = 'GOPAY_COIN' as const
export const GOPAY_COIN_DISPLAY_NAME = 'GoPay Coins'

export const WALLET_EVIDENCE_BUCKET = 'wallet-evidence'
export const WALLET_EVIDENCE_MAX_BYTES = 4 * 1024 * 1024
export const WALLET_EVIDENCE_SIGNED_URL_SECONDS = 300
export const WALLET_EVIDENCE_MIME_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const

export const WALLET_IMPORT_MAX_TSV_BYTES = 1_000_000
export const WALLET_IMPORT_MAX_ROWS = 2000
export const WALLET_IMPORT_LIST_PAGE_SIZE = 100

export const DEFAULT_ACCOUNT_MAPPING_KEYS = [
  'gopay_saldo',
  'jago',
  'tabungan_by_jago',
  'kas',
] as const

export const DEFAULT_OWN_SOURCE_KEYS = [
  'jago',
  'tabungan by jago',
  'bni',
  'flip',
] as const

export const MAPPING_KINDS: MappingKind[] = ['account', 'topup_source', 'merchant_category']

export const TRANSFER_MAIN_CATEGORY = 'Transfer Antar Akun'
export const TRANSFER_OUT_SUB_CATEGORY = 'Transfer Keluar'
export const TRANSFER_IN_SUB_CATEGORY = 'Transfer Masuk'
export const FEE_MAIN_CATEGORY = 'Kebutuhan (Needs)'
export const FEE_SUB_CATEGORY = 'Biaya Transfer'
export const DEFAULT_EXPENSE_CATEGORY = 'Kebutuhan (Needs)'
export const DEFAULT_INCOME_CATEGORY = 'Pendapatan (Income)'
export const DEFAULT_SUB_CATEGORY = 'Lainnya'

export const LEG_KEYS: LegKey[] = [
  'spend:1',
  'spend:2',
  'income',
  'refund',
  'transfer_out',
  'transfer_in',
  'fee',
]

export const LEG_UNITS: Record<LegKey, LegUnit> = {
  'spend:1': 'IDR',
  'spend:2': 'IDR',
  income: 'IDR',
  refund: 'IDR',
  transfer_out: 'IDR',
  transfer_in: 'IDR',
  fee: 'IDR',
  coins: 'GOPAY_COIN',
}

export const RPC_LEG_KEYS = LEG_KEYS.filter((key) => key !== 'coins') as Exclude<LegKey, 'coins'>[]

export const WALLET_IMPORT_ERROR_CODES = {
  conflict: 'wallet_import_conflict',
  stale: 'wallet_import_stale',
  linkInvalid: 'wallet_import_link_invalid',
  historyChangesBalance: 'history_changes_balance',
  transferManagedByImport: 'transfer_managed_by_import',
} as const

export function normalizeMappingKey(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ')
}

export function canonicalAccountKeyForMethod(method: string): string | null {
  const normalized = normalizeMappingKey(method)
  switch (normalized) {
    case 'gopay saldo':
    case 'gopay_saldo':
    case 'saldo gopay':
      return 'gopay_saldo'
    case 'jago':
      return 'jago'
    case 'tabungan by jago':
    case 'tabungan_by_jago':
      return 'tabungan_by_jago'
    case 'kas':
      return 'kas'
    default:
      return null
  }
}

/** Calendar date (YYYY-MM-DD) for an instant in Asia/Jakarta (fixed UTC+7, no DST). */
export function jakartaDateKey(value: string | Date): string | null {
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) return null
  const shifted = new Date(date.getTime() + 7 * 60 * 60 * 1000)
  return shifted.toISOString().slice(0, 10)
}
