import type {
  LegKey,
  LegUnit,
  Mapping,
  Overrides,
  PreviewLeg,
  RawRow,
  WalletImportStatus,
} from '@/features/wallet-import/types'
import {
  DEFAULT_EXPENSE_CATEGORY,
  DEFAULT_INCOME_CATEGORY,
  DEFAULT_OWN_SOURCE_KEYS,
  DEFAULT_SUB_CATEGORY,
  canonicalAccountKeyForMethod,
  normalizeMappingKey,
} from './constants'
import { parsePaymentMethod } from './parse-gopay'

export type ReviewReason =
  | 'flagged_review'
  | 'missing_date'
  | 'missing_method'
  | 'missing_amount'
  | 'unmapped_account'
  | 'unmapped_cash_account'
  | 'coins_split_unknown'
  | 'same_account_transfer'
  | 'withdrawal_total_exceeds_debit'

export type ClassifyOutcome = 'post' | 'evidence_only' | 'needs_review'

export type ClassifiedLeg = PreviewLeg & {
  kind: 'spend' | 'income' | 'refund' | 'transfer' | 'fee'
  accountId: string | null
  direction: 'in' | 'out'
  amount: number
  date: string
  unit: LegUnit
  mainCategory: string
  subCategory: string
  description: string
  mainCategoryExplicit: boolean
  subCategoryExplicit: boolean
}

export type ClassifyUnitEntry = {
  unitAccountId: string | null
  amount: number
  occurredAt: string
  description: string
}

export interface ClassifyContext {
  mappings?: Mapping[]
  overrides?: Overrides
  unitAccountId?: string | null
}

export interface ClassifyResult {
  status: WalletImportStatus
  outcome: ClassifyOutcome
  reasons: ReviewReason[]
  legs: ClassifiedLeg[]
  unitEntry: ClassifyUnitEntry | null
}

function canonicalDate(value: string | null | undefined): string | null {
  if (!value) return null
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date.toISOString()
}

function findMapping(mappings: Mapping[], kind: Mapping['kind'], key: string): Mapping | undefined {
  const normalized = normalizeMappingKey(key)
  return mappings.find((mapping) => mapping.kind === kind && normalizeMappingKey(mapping.key) === normalized)
}

function findAccountMapping(mappings: Mapping[], keyOrName: string): string | null {
  const normalized = normalizeMappingKey(keyOrName)
  const canonical = canonicalAccountKeyForMethod(keyOrName)
  const keys = canonical && canonical !== normalized ? [canonical, normalized] : [normalized]
  for (const key of keys) {
    const mapping = mappings.find(
      (item) => item.kind === 'account' && normalizeMappingKey(item.key) === key && Boolean(item.accountId)
    )
    if (mapping?.accountId) return mapping.accountId
  }
  return null
}

function resolveAccount(
  mappings: Mapping[],
  overrides: Overrides | undefined,
  methodName: string | null | undefined
): string | null {
  if (overrides?.accountId) return overrides.accountId
  if (!methodName) return null
  return findAccountMapping(mappings, methodName)
}

function resolveOwnAccount(
  mappings: Mapping[],
  name: string
): { isOwn: boolean; accountId: string | null } {
  const normalized = normalizeMappingKey(name)
  const topupSource = findMapping(mappings, 'topup_source', normalized)
  if (topupSource) {
    return { isOwn: true, accountId: topupSource.accountId ?? null }
  }
  const accountId = findAccountMapping(mappings, name)
  if (accountId) {
    return { isOwn: true, accountId }
  }
  if ((DEFAULT_OWN_SOURCE_KEYS as readonly string[]).includes(normalized)) {
    return { isOwn: true, accountId: null }
  }
  return { isOwn: false, accountId: null }
}

function resolveTopupSourceAccount(mappings: Mapping[], via: string | null | undefined): string | null {
  const trimmed = (via ?? '').trim()
  if (!trimmed) return null
  const normalized = normalizeMappingKey(trimmed)
  const mapping = findMapping(mappings, 'topup_source', normalized)
  if (mapping) return mapping.accountId ?? null
  return findAccountMapping(mappings, trimmed)
}

function categoriesFor(
  title: string,
  overrides: Overrides | undefined,
  mappings: Mapping[],
  defaultMain: string,
  defaultSub: string = DEFAULT_SUB_CATEGORY
): {
  mainCategory: string
  subCategory: string
  mainCategoryExplicit: boolean
  subCategoryExplicit: boolean
} {
  const merchant = findMapping(mappings, 'merchant_category', title)
  const overrideMain = overrides?.mainCategory?.trim() || null
  const overrideSub = overrides?.subCategory?.trim() || null
  const mappingMain = merchant?.mainCategory?.trim() || null
  const mappingSub = merchant?.subCategory?.trim() || null
  return {
    mainCategory: overrideMain ?? mappingMain ?? defaultMain,
    subCategory: overrideSub ?? mappingSub ?? defaultSub,
    mainCategoryExplicit: Boolean(overrideMain ?? mappingMain),
    subCategoryExplicit: Boolean(overrideSub ?? mappingSub),
  }
}

function isCoinsPortion(portion: { method: string }): boolean {
  return /^gopay\s+coins$/i.test(portion.method.trim())
}

function makeLeg(
  key: LegKey,
  kind: ClassifiedLeg['kind'],
  accountId: string | null,
  direction: 'in' | 'out',
  amount: number,
  date: string,
  unit: LegUnit,
  mainCategory: string,
  subCategory: string,
  description: string,
  mainCategoryExplicit = false,
  subCategoryExplicit = false
): ClassifiedLeg {
  return {
    key,
    kind,
    accountId,
    direction,
    amount,
    date,
    unit,
    mainCategory,
    subCategory,
    description,
    mainCategoryExplicit,
    subCategoryExplicit,
  }
}

function evidenceOnly(): ClassifyResult {
  return { status: 'evidence_only', outcome: 'evidence_only', reasons: [], legs: [], unitEntry: null }
}

function needsReview(
  reasons: ReviewReason[],
  legs: ClassifiedLeg[] = [],
  unitEntry: ClassifyUnitEntry | null = null
): ClassifyResult {
  const unique = [...new Set(reasons)]
  return { status: 'needs_review', outcome: 'needs_review', reasons: unique, legs, unitEntry }
}

function posted(legs: ClassifiedLeg[], unitEntry: ClassifyUnitEntry | null): ClassifyResult {
  return { status: 'posted', outcome: 'post', reasons: [], legs, unitEntry }
}

function transferCategoryFor(direction: 'in' | 'out'): { main: string; sub: string } {
  return {
    main: 'Transfer Antar Akun',
    sub: direction === 'out' ? 'Transfer Keluar' : 'Transfer Masuk',
  }
}

function transferLeg(
  key: 'transfer_out' | 'transfer_in',
  accountId: string | null,
  amount: number,
  date: string,
  description: string
): ClassifiedLeg {
  const direction = key === 'transfer_out' ? 'out' : 'in'
  const category = transferCategoryFor(direction)
  return makeLeg(
    key,
    'transfer',
    accountId,
    direction,
    amount,
    date,
    'IDR',
    category.main,
    category.sub,
    description
  )
}

/**
 * Pure classification of one GoPay proof row. Server actions always call this
 * again at commit time; the client only previews it.
 */
export function classifyGopayRow(raw: RawRow, context: ClassifyContext = {}): ClassifyResult {
  const mappings = context.mappings ?? []
  const overrides = context.overrides
  const parsed = parsePaymentMethod(raw.method)
  const title = (raw.title ?? '').trim()
  const description = title || 'Transaksi GoPay'
  const date = canonicalDate(overrides?.occurredAt) ?? canonicalDate(raw.occurredAt)

  if (raw.cancelled || parsed.cancelled) {
    return evidenceOnly()
  }
  if (!date) {
    return needsReview(['missing_date'])
  }
  if (overrides?.disposition === 'evidence_only') {
    return evidenceOnly()
  }
  if (parsed.flaggedReview && !overrides?.accountId) {
    return needsReview(['flagged_review'])
  }

  const portions = parsed.portions.length > 0 ? parsed.portions : raw.portions
  const isSplit =
    parsed.isSplit ||
    (portions.length > 1 && portions.some(isCoinsPortion))
  const coinOnly =
    !isSplit &&
    (parsed.isCoins ||
      /^gopay\s+coins$/i.test(parsed.method ?? '') ||
      (portions.length === 1 && isCoinsPortion(portions[0])))

  if (coinOnly) {
    if (!Number.isFinite(raw.nominal) || raw.nominal === 0) {
      return needsReview(['missing_amount'])
    }
    const amount = raw.nominal
    const direction = amount > 0 ? 'in' : 'out'
    const coinLeg = makeLeg(
      'coins',
      direction === 'in' ? 'income' : 'spend',
      context.unitAccountId ?? null,
      direction,
      Math.abs(amount),
      date,
      'GOPAY_COIN',
      '',
      '',
      description
    )
    return posted([coinLeg], {
      unitAccountId: context.unitAccountId ?? null,
      amount,
      occurredAt: date,
      description,
    })
  }

  if (isSplit) {
    const coinPortion = portions.find(isCoinsPortion)
    const rupiahPortion = portions.find((portion) => !isCoinsPortion(portion))
    const totalAbs = Math.abs(raw.nominal)
    const rupiahAmount =
      typeof overrides?.rupiahAmount === 'number' && Number.isFinite(overrides.rupiahAmount)
        ? overrides.rupiahAmount
        : rupiahPortion?.amount ?? 0
    const coinAmount =
      typeof overrides?.coinAmount === 'number' && Number.isFinite(overrides.coinAmount)
        ? overrides.coinAmount
        : typeof overrides?.rupiahAmount === 'number'
          ? totalAbs - rupiahAmount
          : coinPortion?.amount ?? 0

    if (
      !(rupiahAmount > 0) ||
      !(coinAmount > 0) ||
      rupiahAmount > totalAbs + 0.0001 ||
      Math.abs(rupiahAmount + coinAmount - totalAbs) > 0.0001
    ) {
      return needsReview(['coins_split_unknown'])
    }

    const accountId = resolveAccount(mappings, overrides, rupiahPortion?.method ?? null)
    const reasons: ReviewReason[] = []
    if (!accountId) reasons.push('unmapped_account')
    const category = categoriesFor(
      title,
      overrides,
      mappings,
      DEFAULT_EXPENSE_CATEGORY,
      DEFAULT_SUB_CATEGORY
    )
    const rupiahLeg = makeLeg(
      'spend:1',
      'spend',
      accountId,
      'out',
      rupiahAmount,
      date,
      'IDR',
      category.mainCategory,
      category.subCategory,
      description,
      category.mainCategoryExplicit,
      category.subCategoryExplicit
    )
    const coinLeg = makeLeg(
      'coins',
      'spend',
      context.unitAccountId ?? null,
      'out',
      coinAmount,
      date,
      'GOPAY_COIN',
      '',
      '',
      description
    )
    if (reasons.length > 0) {
      return needsReview(reasons, [rupiahLeg, coinLeg])
    }
    return posted([rupiahLeg, coinLeg], {
      unitAccountId: context.unitAccountId ?? null,
      amount: -coinAmount,
      occurredAt: date,
      description,
    })
  }

  const amountAbs = Math.abs(raw.nominal)
  const primaryAccount = resolveAccount(mappings, overrides, parsed.method)
  const forcedDisposition = overrides?.disposition

  if (forcedDisposition === 'spend' || forcedDisposition === 'income' || forcedDisposition === 'transfer') {
    if (!(amountAbs > 0)) return needsReview(['missing_amount'])
    if (forcedDisposition === 'spend' || forcedDisposition === 'income') {
      if (!primaryAccount) {
        const reason: ReviewReason = parsed.method || overrides?.accountId ? 'unmapped_account' : 'missing_method'
        return needsReview([reason])
      }
      const isIncome = forcedDisposition === 'income'
      const category = categoriesFor(
        title,
        overrides,
        mappings,
        isIncome ? DEFAULT_INCOME_CATEGORY : DEFAULT_EXPENSE_CATEGORY,
        DEFAULT_SUB_CATEGORY
      )
      const leg = makeLeg(
        isIncome ? 'income' : 'spend:1',
        isIncome ? 'income' : 'spend',
        primaryAccount,
        isIncome ? 'in' : 'out',
        amountAbs,
        date,
        'IDR',
        category.mainCategory,
        category.subCategory,
        description,
        category.mainCategoryExplicit,
        category.subCategoryExplicit
      )
      return posted([leg], null)
    }

    if (!primaryAccount) {
      const reason: ReviewReason = parsed.method || overrides?.accountId ? 'unmapped_account' : 'missing_method'
      return needsReview([reason])
    }
    const incoming = raw.nominal > 0 || /^diterima\s+dari\s+/i.test(title)
    const titleName = /^(?:ditransfer\s+ke|diterima\s+dari)\s+(.+)$/i.exec(title)?.[1]?.trim()
    const own = titleName ? resolveOwnAccount(mappings, titleName) : { isOwn: false, accountId: null }
    const hasCounterpartOverride =
      overrides !== undefined && Object.prototype.hasOwnProperty.call(overrides, 'counterpartAccountId')
    const counterpart = hasCounterpartOverride
      ? overrides?.counterpartAccountId ?? null
      : own.accountId
    if (counterpart && counterpart === primaryAccount) {
      return needsReview(['same_account_transfer'])
    }
    if (counterpart && counterpart !== primaryAccount) {
      const legs = incoming
        ? [
            transferLeg('transfer_out', counterpart, amountAbs, date, description),
            transferLeg('transfer_in', primaryAccount, amountAbs, date, description),
          ]
        : [
            transferLeg('transfer_out', primaryAccount, amountAbs, date, description),
            transferLeg('transfer_in', counterpart, amountAbs, date, description),
          ]
      return posted(legs, null)
    }
    const single = incoming
      ? transferLeg('transfer_in', primaryAccount, amountAbs, date, description)
      : transferLeg('transfer_out', primaryAccount, amountAbs, date, description)
    return posted([single], null)
  }

  // 7. Tarik tunai: GoPay -> Kas at total, fee = |nominal| - total
  if (/^tarik\s+tunai$/i.test(title)) {
    if (!(amountAbs > 0)) return needsReview(['missing_amount'])
    const reasons: ReviewReason[] = []
    let sourceAccount = primaryAccount
    if (!sourceAccount) {
      reasons.push(parsed.method || overrides?.accountId ? 'unmapped_account' : 'missing_method')
    }
    let cashAccount: string | null = findAccountMapping(mappings, 'kas')
    if (overrides && Object.prototype.hasOwnProperty.call(overrides, 'counterpartAccountId')) {
      cashAccount = overrides.counterpartAccountId ?? null
    }
    if (!cashAccount || cashAccount === sourceAccount) {
      reasons.push('unmapped_cash_account')
      if (cashAccount === sourceAccount) cashAccount = null
    }
    const principal = raw.total !== null && raw.total > 0 ? Math.abs(raw.total) : amountAbs
    if (principal > amountAbs + 0.0001) {
      return needsReview(['withdrawal_total_exceeds_debit'])
    }
    const fee = Math.max(0, amountAbs - principal)
    const legs: ClassifiedLeg[] = []
    if (sourceAccount || reasons.length === 0) {
      legs.push(transferLeg('transfer_out', sourceAccount, principal, date, description))
      legs.push(transferLeg('transfer_in', cashAccount, principal, date, description))
      if (fee > 0) {
        legs.push(
          makeLeg(
            'fee',
            'fee',
            sourceAccount,
            'out',
            fee,
            date,
            'IDR',
            'Kebutuhan (Needs)',
            'Biaya Transfer',
            description
          )
        )
      }
    }
    if (reasons.length > 0) return needsReview(reasons, legs)
    return posted(legs, null)
  }

  // 8. Top up: never income. Destination from "Ditambahkan ke:" (or title),
  // source from override.viaSource and its topup_source/account mapping.
  if (/^(?:gopay|tabungan)\s+top\s*up$/i.test(title) || /^tabungan\s+by\s+jago\s+top\s*up$/i.test(title)) {
    if (!(amountAbs > 0)) return needsReview(['missing_amount'])
    const isTabunganTitle = /^tabungan/i.test(title)
    let destinationKey = parsed.method ? canonicalAccountKeyForMethod(parsed.method) : null
    if (destinationKey !== 'gopay_saldo' && destinationKey !== 'tabungan_by_jago') {
      destinationKey = isTabunganTitle ? 'tabungan_by_jago' : 'gopay_saldo'
    }
    const destinationAccount =
      overrides?.accountId ?? findAccountMapping(mappings, destinationKey)
    const reasons: ReviewReason[] = []
    if (!destinationAccount) reasons.push('unmapped_account')
    const via = overrides?.viaSource?.trim() || null
    const sourceAccount = resolveTopupSourceAccount(mappings, via)
    const legDescription = via ? `${title} via ${via}` : description
    const sameAccount =
      Boolean(sourceAccount) && sourceAccount === destinationAccount
    if (sameAccount) reasons.push('same_account_transfer')

    const legs: ClassifiedLeg[] = []
    if (sourceAccount && sourceAccount !== destinationAccount) {
      legs.push(transferLeg('transfer_out', sourceAccount, amountAbs, date, legDescription))
      legs.push(transferLeg('transfer_in', destinationAccount, amountAbs, date, legDescription))
    } else if (!sameAccount) {
      legs.push(transferLeg('transfer_in', destinationAccount, amountAbs, date, legDescription))
    }
    if (reasons.length > 0) return needsReview(reasons, legs)
    return posted(legs, null)
  }

  // 9. Rupiah refund: expense = -amount, income = 0.
  if (/^pengembalian\s+dana$/i.test(title)) {
    if (!(amountAbs > 0)) return needsReview(['missing_amount'])
    if (!primaryAccount) {
      return needsReview([parsed.method || overrides?.accountId ? 'unmapped_account' : 'missing_method'])
    }
    const category = categoriesFor(
      title,
      overrides,
      mappings,
      DEFAULT_EXPENSE_CATEGORY,
      DEFAULT_SUB_CATEGORY
    )
    return posted(
      [
        makeLeg(
          'refund',
          'refund',
          primaryAccount,
          'in',
          amountAbs,
          date,
          'IDR',
          category.mainCategory,
          category.subCategory,
          description,
          category.mainCategoryExplicit,
          category.subCategoryExplicit
        ),
      ],
      null
    )
  }

  // 10. "Ditransfer ke X" / "Diterima dari X": transfer only when X is owned.
  const transferTitle = /^(ditransfer\s+ke|diterima\s+dari)\s+(.+)$/i.exec(title)
  if (transferTitle) {
    if (!(amountAbs > 0)) return needsReview(['missing_amount'])
    const outgoing = /^ditransfer/i.test(transferTitle[1])
    const counterpartName = transferTitle[2].trim()
    const own = resolveOwnAccount(mappings, counterpartName)
    const hasCounterpartOverride =
      overrides !== undefined && Object.prototype.hasOwnProperty.call(overrides, 'counterpartAccountId')
    const counterpartAccount = hasCounterpartOverride
      ? overrides?.counterpartAccountId ?? null
      : own.accountId
    const isOwnTransfer = own.isOwn || Boolean(counterpartAccount)

    const reasons: ReviewReason[] = []
    if (!primaryAccount) {
      reasons.push(parsed.method || overrides?.accountId ? 'unmapped_account' : 'missing_method')
    }

    if (isOwnTransfer) {
      const sameAccount =
        Boolean(counterpartAccount) &&
        Boolean(primaryAccount) &&
        counterpartAccount === primaryAccount
      if (sameAccount) reasons.push('same_account_transfer')
      const legs: ClassifiedLeg[] = []
      if (counterpartAccount && primaryAccount && counterpartAccount !== primaryAccount) {
        if (outgoing) {
          legs.push(transferLeg('transfer_out', primaryAccount, amountAbs, date, description))
          legs.push(transferLeg('transfer_in', counterpartAccount, amountAbs, date, description))
        } else {
          legs.push(transferLeg('transfer_out', counterpartAccount, amountAbs, date, description))
          legs.push(transferLeg('transfer_in', primaryAccount, amountAbs, date, description))
        }
      } else if (!sameAccount) {
        legs.push(
          outgoing
            ? transferLeg('transfer_out', primaryAccount, amountAbs, date, description)
            : transferLeg('transfer_in', primaryAccount, amountAbs, date, description)
        )
      }
      if (reasons.length > 0) return needsReview(reasons, legs)
      return posted(legs, null)
    }

    const category = categoriesFor(
      title,
      overrides,
      mappings,
      outgoing ? DEFAULT_EXPENSE_CATEGORY : DEFAULT_INCOME_CATEGORY,
      DEFAULT_SUB_CATEGORY
    )
    const leg = makeLeg(
      outgoing ? 'spend:1' : 'income',
      outgoing ? 'spend' : 'income',
      primaryAccount,
      outgoing ? 'out' : 'in',
      amountAbs,
      date,
      'IDR',
      category.mainCategory,
      category.subCategory,
      description,
      category.mainCategoryExplicit,
      category.subCategoryExplicit
    )
    if (reasons.length > 0) return needsReview(reasons, [leg])
    return posted([leg], null)
  }

  // 11. Remaining: expense (negative) or income (positive) by sign.
  if (!(amountAbs > 0)) {
    return needsReview(['missing_amount'])
  }
  const reasons: ReviewReason[] = []
  if (!primaryAccount) {
    reasons.push(parsed.method || overrides?.accountId ? 'unmapped_account' : 'missing_method')
  }
  const isIncome = raw.nominal > 0
  const category = categoriesFor(
    title,
    overrides,
    mappings,
    isIncome ? DEFAULT_INCOME_CATEGORY : DEFAULT_EXPENSE_CATEGORY,
    DEFAULT_SUB_CATEGORY
  )
  const leg = makeLeg(
    isIncome ? 'income' : 'spend:1',
    isIncome ? 'income' : 'spend',
    primaryAccount,
    isIncome ? 'in' : 'out',
    amountAbs,
    date,
    'IDR',
    category.mainCategory,
    category.subCategory,
    description,
    category.mainCategoryExplicit,
    category.subCategoryExplicit
  )
  if (reasons.length > 0) return needsReview(reasons, [leg])
  return posted([leg], null)
}
