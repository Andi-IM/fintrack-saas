import type {
  LegKey,
  MappingKind,
  Overrides,
  PreviewCounts,
  PreviewLeg,
  PreviewOutcome,
  PreviewWarningCode,
  RawRow,
  WalletImportDisposition,
  WalletImportStatus,
} from '@/features/wallet-import/types'
import { formatCurrency } from '@/lib/utils/transaction'
import { jakartaDateTimeInputToIso, toJakartaDateTimeInput } from '@/lib/utils/date'

export const JAKARTA_TIME_ZONE = 'Asia/Jakarta'

export const OUTCOME_ORDER: PreviewOutcome[] = [
  'post',
  'evidence_only',
  'needs_review',
  'already_imported',
  'conflict',
  'invalid',
]

export const OUTCOME_LABELS: Record<PreviewOutcome, string> = {
  post: 'Dibukukan',
  evidence_only: 'Bukti saja',
  needs_review: 'Perlu ditinjau',
  already_imported: 'Sudah tercatat',
  conflict: 'Konflik',
  invalid: 'Tidak valid',
}

export const OUTCOME_BADGE_CLASSES: Record<PreviewOutcome, string> = {
  post: 'border-emerald-200 bg-emerald-50 text-emerald-800',
  evidence_only: 'border-sky-200 bg-sky-50 text-sky-800',
  needs_review: 'border-amber-200 bg-amber-50 text-amber-900',
  already_imported: 'border-slate-200 bg-slate-100 text-slate-700',
  conflict: 'border-rose-200 bg-rose-50 text-rose-800',
  invalid: 'border-rose-200 bg-rose-50 text-rose-800',
}

export const STATUS_LABELS: Record<WalletImportStatus, string> = {
  posted: 'Dibukukan',
  evidence_only: 'Bukti saja',
  needs_review: 'Perlu ditinjau',
}

export const STATUS_BADGE_CLASSES: Record<WalletImportStatus, string> = {
  posted: 'border-emerald-200 bg-emerald-50 text-emerald-800',
  evidence_only: 'border-sky-200 bg-sky-50 text-sky-800',
  needs_review: 'border-amber-200 bg-amber-50 text-amber-900',
}

export const COUNT_LABELS: Record<keyof PreviewCounts, string> = {
  post: 'Dibukukan',
  evidenceOnly: 'Bukti saja',
  needsReview: 'Perlu ditinjau',
  alreadyImported: 'Sudah tercatat',
  conflict: 'Konflik',
  invalid: 'Tidak valid',
}

export const COUNT_TO_OUTCOME: Record<keyof PreviewCounts, PreviewOutcome> = {
  post: 'post',
  evidenceOnly: 'evidence_only',
  needsReview: 'needs_review',
  alreadyImported: 'already_imported',
  conflict: 'conflict',
  invalid: 'invalid',
}

export const REASON_LABELS: Record<string, string> = {
  missing_method: 'Keterangan metode pembayaran belum ada.',
  missing_file: 'Screenshot belum dipilih.',
  missing_date: 'Tanggal transaksi belum ada.',
  missing_amount: 'Nominal transaksi belum ada.',
  flagged_review: 'Bukti ditandai PERLU-TINJAU; pilih akun untuk membukukan.',
  unmapped_account: 'Akun sumber belum dipetakan.',
  unmapped_cash_account: 'Akun tujuan atau akun Kas belum dipetakan.',
  coins_split_unknown: 'Porsi Rupiah dari gabungan Coins belum diketahui.',
  ambiguous_match: 'Pencocokan mutasi ambigu; pilih mutasi secara manual.',
  same_account_transfer: 'Akun sumber dan akun tujuan sama.',
  withdrawal_total_exceeds_debit: 'Total penarikan tunai melebihi nominal yang didebit.',
}

export const WARNING_TITLES: Record<PreviewWarningCode, string> = {
  history_changes_balance: 'Riwayat mengubah saldo',
  negative_balance: 'Saldo bisa negatif',
}

export const DISPOSITION_LABELS: Record<WalletImportDisposition, string> = {
  spend: 'Pengeluaran',
  income: 'Pemasukan',
  transfer: 'Transfer antar akun',
  evidence_only: 'Bukti saja',
}

export const LEG_LABELS: Record<LegKey, string> = {
  'spend:1': 'Belanja 1',
  'spend:2': 'Belanja 2',
  income: 'Pemasukan',
  refund: 'Pengembalian dana',
  transfer_out: 'Transfer keluar',
  transfer_in: 'Transfer masuk',
  fee: 'Biaya',
  coins: 'GoPay Coins',
}

export const ACCOUNT_MAPPING_KEYS = [
  { key: 'gopay_saldo', label: 'GoPay Saldo' },
  { key: 'jago', label: 'Jago' },
  { key: 'tabungan_by_jago', label: 'Tabungan by Jago' },
  { key: 'kas', label: 'Kas' },
] as const

export const CATEGORY_OPTIONS = [
  'Kebutuhan (Needs)',
  'Keinginan (Wants)',
  'Tabungan & Investasi',
  'Pendapatan (Income)',
]

export const MAPPING_KIND_LABELS: Record<MappingKind, string> = {
  account: 'Akun',
  topup_source: 'Sumber top up',
  merchant_category: 'Kategori merchant',
}

/** Coin amounts are whole units and never rendered as Rupiah. */
export function formatCoinAmount(amount: number): string {
  return `${new Intl.NumberFormat('id-ID').format(amount)} coin`
}

export function formatLegAmount(amount: number, unit?: 'IDR' | 'GOPAY_COIN'): string {
  return unit === 'GOPAY_COIN' ? formatCoinAmount(amount) : formatCurrency(amount)
}

function isCoinsOnlyLegs(legs: PreviewLeg[]): boolean {
  const hasCoinLeg = legs.some((leg) => leg.unit === 'GOPAY_COIN' || leg.key === 'coins')
  const hasRupiahLeg = legs.some((leg) => leg.unit !== 'GOPAY_COIN' && leg.key !== 'coins')
  return hasCoinLeg && !hasRupiahLeg
}

/**
 * Cancelled or still-unclassified coins-only proofs have no legs yet; the
 * raw method text still identifies them as pure coin rows.
 */
export function rawIsCoinOnly(raw: RawRow): boolean {
  const method = raw.method ?? ''
  if (/\+|\brp\b/i.test(method)) return false
  if (/gopay\s+coins/i.test(method)) return true
  return (
    raw.portions.length > 0 && raw.portions.every((portion) => /coins/i.test(portion.method))
  )
}

function previewIsCoinsOnly(raw: RawRow, legs: PreviewLeg[]): boolean {
  if (legs.length === 0) return rawIsCoinOnly(raw)
  return isCoinsOnlyLegs(legs)
}

/**
 * A coins-only proof stores its coin count in `raw.nominal`, so it must never
 * be labelled as Rupiah. Split proofs keep the Rupiah total in `raw.nominal`.
 */
export function formatPreviewNominal(raw: RawRow, legs: PreviewLeg[]): string {
  return previewIsCoinsOnly(raw, legs)
    ? formatCoinAmount(Math.abs(raw.nominal))
    : formatCurrency(Math.abs(raw.nominal))
}

export function formatPreviewTotal(raw: RawRow, legs: PreviewLeg[]): string | null {
  if (raw.total === null) return null
  return previewIsCoinsOnly(raw, legs)
    ? formatCoinAmount(Math.abs(raw.total))
    : formatCurrency(raw.total)
}

export function formatPaymentPortion(portion: { method: string; amount: number }): string {
  return /coins/i.test(portion.method)
    ? `${portion.method} ${formatCoinAmount(portion.amount)}`
    : `${portion.method} ${formatCurrency(portion.amount)}`
}

export function formatOccurredAt(value: string | null | undefined): string {
  if (!value) return 'Tanpa tanggal'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return new Intl.DateTimeFormat('id-ID', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: JAKARTA_TIME_ZONE,
  }).format(date)
}

export function formatDateOnly(value: string | null | undefined): string {
  if (!value) return '-'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return new Intl.DateTimeFormat('id-ID', {
    dateStyle: 'medium',
    timeZone: JAKARTA_TIME_ZONE,
  }).format(date)
}

export function occurredAtToJakartaInput(value: string | null | undefined): string {
  return toJakartaDateTimeInput(value)
}

export function jakartaInputToIso(value: string): string | undefined {
  return jakartaDateTimeInputToIso(value)
}

export function formatLegDate(date: string | null | undefined): string {
  if (!date) return 'Tanggal belum ada'
  return formatOccurredAt(date)
}

export function hasAnyOverride(overrides: Overrides | undefined): boolean {
  if (!overrides) return false
  return Object.keys(overrides).some((key) => {
    const value = overrides[key as keyof Overrides]
    if (value === undefined || value === null) return false
    if (typeof value === 'string') return value.length > 0
    if (typeof value === 'object') return Object.keys(value).length > 0
    return true
  })
}

export function cleanOverrides(overrides: Overrides): Overrides {
  const cleaned: Overrides = {}
  if (overrides.disposition) cleaned.disposition = overrides.disposition
  if (overrides.accountId) cleaned.accountId = overrides.accountId
  if (overrides.counterpartAccountId !== undefined) {
    cleaned.counterpartAccountId = overrides.counterpartAccountId
  }
  if (overrides.viaSource !== undefined) cleaned.viaSource = overrides.viaSource
  if (typeof overrides.rupiahAmount === 'number' && Number.isFinite(overrides.rupiahAmount)) {
    cleaned.rupiahAmount = overrides.rupiahAmount
  }
  if (typeof overrides.coinAmount === 'number' && Number.isFinite(overrides.coinAmount)) {
    cleaned.coinAmount = overrides.coinAmount
  }
  if (overrides.occurredAt) cleaned.occurredAt = overrides.occurredAt
  if (overrides.mainCategory) cleaned.mainCategory = overrides.mainCategory
  if (overrides.subCategory) cleaned.subCategory = overrides.subCategory
  if (overrides.links) {
    const links = Object.fromEntries(
      Object.entries(overrides.links).filter(([key, value]) => key !== 'coins' && value !== undefined)
    ) as Overrides['links']
    if (links && Object.keys(links).length > 0) {
      cleaned.links = links
    }
  }
  return cleaned
}
