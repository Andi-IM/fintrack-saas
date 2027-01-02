import type { Json, Tables } from '@/lib/database.types'
import type {
  LegKey,
  Mapping,
  MappingKind,
  Overrides,
  PreviewLeg,
  RawRow,
  UnitAccountBalance,
  UnitLedgerEntryItem,
  WalletImportRpcLeg,
  WalletImportRpcRecord,
  WalletImportRpcResult,
  WalletImportRpcUnitEntry,
  WalletImportStatus,
} from '@/features/wallet-import/types'
import {
  DEFAULT_EXPENSE_CATEGORY,
  DEFAULT_INCOME_CATEGORY,
  DEFAULT_SUB_CATEGORY,
  GOPAY_COIN_DISPLAY_NAME,
  GOPAY_HISTORY_CUTOFF_ISO,
  GOPAY_UNIT_CODE,
  normalizeMappingKey,
} from '@/lib/wallet-import/constants'
import type { MatchableCashFlow } from '@/lib/wallet-import/match'
import { MOCK_USER_ID, readDB, writeDB } from './fs-mock-db'
import type {
  WalletImportLinkRow,
  WalletImportRecordRow,
  WalletImportRepository,
  WalletImportRpcResponse,
  WalletImportUnitEntryRow,
} from './wallet-import'

type RecordDbRow = Tables<'wallet_import_records'>
type LinkDbRow = Tables<'wallet_import_links'>
type MappingDbRow = Tables<'wallet_import_mappings'>
type UnitAccountDbRow = Tables<'unit_accounts'>
type UnitEntryDbRow = Tables<'unit_ledger_entries'>
type CashFlowRow = Tables<'cash_flow'>
type AccountRow = Tables<'accounts'>

interface PriorShape {
  main_category: string | null
  sub_category: string | null
  transfer_group_id: string | null
  counterpart_account_id: string | null
}

interface PlanLeg extends PreviewLeg {
  kind: 'spend' | 'income' | 'refund' | 'transfer' | 'fee'
  accountId: string
  accountName: string
  direction: 'in' | 'out'
  amount: number
  date: string
  income: number
  expense: number
  mainCategory: string
  subCategory: string
  mainExplicit: boolean
  subExplicit: boolean
  forcedCategory: boolean
  description: string
  linkKeyPresent: boolean
  linkCashFlowId: string | null
  linkedExisting: boolean
  effectiveCfId: string | null
  reuseCfId: string | null
  counterpartAccountId: string | null
  groupId: string | null
}

function newId(): string {
  return globalThis.crypto?.randomUUID?.() || `id-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`
}

function rpcError(message: string, code = 'P0001'): Error {
  const error = new Error(message) as Error & { code?: string }
  error.code = code
  return error
}

function nowIso(): string {
  return new Date().toISOString()
}

function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  const record = value as Record<string, unknown>
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`)
    .join(',')}}`
}

function parseDateMs(value: string | null | undefined): number | null {
  if (!value) return null
  const ms = new Date(value).getTime()
  return Number.isNaN(ms) ? null : ms
}

function jakartaDay(value: string): number | null {
  const ms = parseDateMs(value)
  if (ms === null) return null
  return Math.floor((ms + 7 * 60 * 60 * 1000) / 86_400_000)
}

function legMatches(
  cf: CashFlowRow,
  accountId: string,
  direction: 'in' | 'out',
  amount: number,
  date: string
): boolean {
  if (!cf.source_item_id) return false
  if (cf.account_id !== accountId) return false
  const cfDay = jakartaDay(cf.date)
  const legDay = jakartaDay(date)
  if (cfDay === null || legDay === null || Math.abs(cfDay - legDay) > 1) return false
  const income = Number(cf.income ?? 0)
  const expense = Number(cf.expense ?? 0)
  if (direction === 'in') return Math.abs(income - amount) < 0.0001 && Math.abs(expense) < 0.0001
  return Math.abs(expense - amount) < 0.0001 && Math.abs(income) < 0.0001
}

function rawConflicts(existing: RawRow, incoming: RawRow): boolean {
  const existingCancelled: unknown = existing.cancelled
  const incomingCancelled: unknown = incoming.cancelled
  if (
    existingCancelled !== null &&
    existingCancelled !== undefined &&
    existingCancelled !== '' &&
    incomingCancelled !== null &&
    incomingCancelled !== undefined &&
    incomingCancelled !== '' &&
    Boolean(existingCancelled) !== Boolean(incomingCancelled)
  ) {
    return true
  }
  const stringFields: (keyof RawRow)[] = ['occurredAt', 'title', 'method']
  for (const field of stringFields) {
    const a = String(existing[field] ?? '').trim()
    const b = String(incoming[field] ?? '').trim()
    if (a && b && a !== b) return true
  }
  for (const field of ['nominal', 'total'] as const) {
    const a = existing[field]
    const b = incoming[field]
    if (a !== null && a !== undefined && b !== null && b !== undefined && Number(a) !== Number(b)) {
      return true
    }
  }
  return false
}

function mergeRaw(existing: RawRow, incoming: RawRow, overwrite: boolean): RawRow {
  const result: Record<string, unknown> = { ...(existing as unknown as Record<string, unknown>) }
  for (const [key, value] of Object.entries(incoming as unknown as Record<string, unknown>)) {
    if (value === null || value === undefined || value === '') continue
    if (Array.isArray(value) && value.length === 0) continue
    const current = result[key]
    const currentEmpty =
      current === null ||
      current === undefined ||
      current === '' ||
      (Array.isArray(current) && current.length === 0)
    if (overwrite || currentEmpty) {
      result[key] = value
    }
  }
  return result as unknown as RawRow
}

function mapRecord(row: RecordDbRow): WalletImportRecordRow {
  return {
    id: row.id,
    userId: row.user_id,
    source: row.source as WalletImportRecordRow['source'],
    externalId: row.external_id,
    fileSha256: row.file_sha256,
    evidencePath: row.evidence_path,
    raw: row.raw as unknown as RawRow,
    overrides: row.overrides as unknown as Overrides,
    occurredAt: row.occurred_at,
    status: row.status as WalletImportStatus,
    reviewReasons: row.review_reasons,
    revision: row.revision,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function mapLink(row: LinkDbRow): WalletImportLinkRow {
  return {
    recordId: row.record_id,
    userId: row.user_id,
    legKey: row.leg_key as LegKey,
    cashFlowId: row.cash_flow_id,
    linkedExisting: row.linked_existing,
  }
}

function mapMapping(row: MappingDbRow): Mapping {
  return {
    source: row.source as Mapping['source'],
    kind: row.kind as Mapping['kind'],
    key: row.key,
    accountId: row.account_id,
    mainCategory: row.main_category,
    subCategory: row.sub_category,
  }
}

function mapUnitEntry(row: UnitEntryDbRow): WalletImportUnitEntryRow {
  return {
    id: row.id,
    recordId: row.record_id,
    unitAccountId: row.unit_account_id,
    amount: Number(row.amount),
    occurredAt: row.occurred_at,
    description: row.description,
    createdAt: row.created_at,
  }
}

export class FakeWalletImportRepository implements WalletImportRepository {
  private owner(userId: string | null): string {
    return userId ?? MOCK_USER_ID
  }

  async listMappings(userId: string | null): Promise<Mapping[]> {
    const db = readDB()
    const ownerId = this.owner(userId)
    return (db.walletImportMappings ?? [])
      .filter((row) => row.user_id === ownerId)
      .map(mapMapping)
      .sort((a, b) => a.kind.localeCompare(b.kind) || a.key.localeCompare(b.key))
  }

  async saveMappings(userId: string | null, mappings: Mapping[]): Promise<Mapping[]> {
    const db = readDB()
    const ownerId = this.owner(userId)
    db.walletImportMappings ??= []
    db.accounts ??= []
    const saved: Mapping[] = []
    const now = nowIso()
    for (const input of mappings) {
      const key = normalizeMappingKey(input.key)
      if (!key) throw rpcError('wallet import mapping key cannot be empty', '23514')
      if (input.kind === 'account' && !input.accountId) {
        throw rpcError('account mapping requires account_id', '23502')
      }
      const main = input.mainCategory?.trim() || null
      const sub = input.subCategory?.trim() || null
      if (input.kind === 'merchant_category') {
        if (!main) throw rpcError('merchant_category mapping requires main_category', '23502')
        if (/transfer/i.test(main)) {
          throw rpcError('merchant_category main_category cannot be a transfer category', '23514')
        }
      }
      if (input.accountId) {
        const account = (db.accounts as AccountRow[]).find(
          (item) => item.id === input.accountId && item.user_id === ownerId
        )
        if (!account) {
          throw rpcError('wallet import mapping account must belong to the mapping user', '42501')
        }
      }
      const index = db.walletImportMappings.findIndex(
        (row) =>
          row.user_id === ownerId &&
          row.source === 'gopay' &&
          row.kind === input.kind &&
          row.key === key
      )
      const row: MappingDbRow = {
        id: index >= 0 ? db.walletImportMappings[index].id : newId(),
        user_id: ownerId,
        source: 'gopay',
        kind: input.kind,
        key,
        account_id: input.kind === 'merchant_category' ? null : input.accountId ?? null,
        main_category: input.kind === 'merchant_category' ? main : null,
        sub_category: input.kind === 'merchant_category' ? sub : null,
        created_at: index >= 0 ? db.walletImportMappings[index].created_at : now,
        updated_at: now,
      }
      if (index >= 0) db.walletImportMappings[index] = row
      else db.walletImportMappings.push(row)
      saved.push(mapMapping(row))
    }
    writeDB(db)
    return saved
  }

  async deleteMapping(
    userId: string | null,
    target: { kind: MappingKind; key: string }
  ): Promise<void> {
    if (!userId) throw new Error('Unauthorized')
    const key = normalizeMappingKey(target.key)
    if (!key) return
    const db = readDB()
    const mappings = db.walletImportMappings ?? []
    const remaining = mappings.filter(
      (row) => !(row.user_id === userId && row.kind === target.kind && row.key === key)
    )
    if (remaining.length === mappings.length) return
    db.walletImportMappings = remaining
    writeDB(db)
  }

  async listAllRecords(userId: string | null): Promise<WalletImportRecordRow[]> {
    const db = readDB()
    const ownerId = this.owner(userId)
    return (db.walletImportRecords ?? [])
      .filter((row) => row.user_id === ownerId)
      .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id))
      .map(mapRecord)
  }

  async listRecordsPage(
    userId: string | null,
    options: { status?: WalletImportStatus; offset: number; limit: number }
  ): Promise<WalletImportRecordRow[]> {
    const db = readDB()
    const ownerId = this.owner(userId)
    return (db.walletImportRecords ?? [])
      .filter((row) => row.user_id === ownerId)
      .filter((row) => !options.status || row.status === options.status)
      .sort((a, b) => {
        const dateA = a.occurred_at ? new Date(a.occurred_at).getTime() : -Infinity
        const dateB = b.occurred_at ? new Date(b.occurred_at).getTime() : -Infinity
        if (dateA !== dateB) return dateB - dateA
        return b.id.localeCompare(a.id)
      })
      .slice(options.offset, options.offset + options.limit)
      .map(mapRecord)
  }

  async getRecordById(userId: string | null, recordId: string): Promise<WalletImportRecordRow | null> {
    const db = readDB()
    const ownerId = this.owner(userId)
    const row = (db.walletImportRecords ?? []).find(
      (item) => item.id === recordId && item.user_id === ownerId
    )
    return row ? mapRecord(row) : null
  }

  async listLinksForRecords(
    userId: string | null,
    recordIds: string[]
  ): Promise<WalletImportLinkRow[]> {
    if (recordIds.length === 0) return []
    const db = readDB()
    const ownerId = this.owner(userId)
    const wanted = new Set(recordIds)
    return (db.walletImportLinks ?? [])
      .filter((row) => row.user_id === ownerId && wanted.has(row.record_id))
      .map(mapLink)
  }

  async listUnitEntriesForRecords(
    userId: string | null,
    recordIds: string[]
  ): Promise<WalletImportUnitEntryRow[]> {
    if (recordIds.length === 0) return []
    const db = readDB()
    const ownerId = this.owner(userId)
    const wanted = new Set(recordIds)
    return (db.unitLedgerEntries ?? [])
      .filter((row) => row.user_id === ownerId && wanted.has(row.record_id))
      .map(mapUnitEntry)
  }

  async findLinksForCashFlows(
    userId: string | null,
    cashFlowIds: string[]
  ): Promise<{ cashFlowId: string; recordId: string }[]> {
    if (cashFlowIds.length === 0) return []
    const db = readDB()
    const ownerId = this.owner(userId)
    const wanted = new Set(cashFlowIds)
    return (db.walletImportLinks ?? [])
      .filter((row) => row.user_id === ownerId && wanted.has(row.cash_flow_id))
      .map((row) => ({ cashFlowId: row.cash_flow_id, recordId: row.record_id }))
  }

  async getEvidencePathForCashFlow(
    userId: string | null,
    cashFlowId: string
  ): Promise<string | null> {
    const db = readDB()
    const ownerId = this.owner(userId)
    const link = (db.walletImportLinks ?? []).find(
      (row) => row.user_id === ownerId && row.cash_flow_id === cashFlowId
    )
    if (!link) return null
    const record = (db.walletImportRecords ?? []).find(
      (row) => row.id === link.record_id && row.user_id === ownerId
    )
    return record?.evidence_path ?? null
  }

  async listStatementCashFlows(userId: string | null): Promise<MatchableCashFlow[]> {
    const db = readDB()
    const ownerId = this.owner(userId)
    const linkedCashFlowIds = new Set(
      (db.walletImportLinks ?? [])
        .filter((row) => row.user_id === ownerId)
        .map((row) => row.cash_flow_id)
    )
    return (db.cashFlows ?? [])
      .filter(
        (row) =>
          row.user_id === ownerId &&
          Boolean(row.source_item_id) &&
          !linkedCashFlowIds.has(row.id)
      )
      .map((row) => ({
        id: row.id,
        account_id: row.account_id,
        income: row.income === null ? null : Number(row.income),
        expense: row.expense === null ? null : Number(row.expense),
        date: row.date,
        description: row.description,
        source_item_id: row.source_item_id,
      }))
  }

  async listUnitAccounts(userId: string | null): Promise<UnitAccountBalance[]> {
    const db = readDB()
    const ownerId = this.owner(userId)
    const entries = db.unitLedgerEntries ?? []
    return (db.unitAccounts ?? [])
      .filter((row) => row.user_id === ownerId)
      .map((row) => {
        const openingMs = new Date(row.opening_balance_at).getTime()
        const net = entries
          .filter(
            (entry) =>
              entry.unit_account_id === row.id &&
              entry.user_id === ownerId &&
              new Date(entry.occurred_at).getTime() >= openingMs
          )
          .reduce((sum, entry) => sum + Number(entry.amount), 0)
        return {
          id: row.id,
          unitCode: row.unit_code as UnitAccountBalance['unitCode'],
          displayName: row.display_name,
          openingBalance: Number(row.opening_balance),
          openingBalanceAt: row.opening_balance_at,
          currentBalance: Number(row.opening_balance) + net,
        }
      })
      .sort((a, b) => a.displayName.localeCompare(b.displayName))
  }

  async ensureUnitAccount(
    userId: string | null
  ): Promise<{ id: string; openingBalanceAt: string }> {
    const db = readDB()
    const ownerId = this.owner(userId)
    db.unitAccounts ??= []
    const existing = db.unitAccounts.find(
      (row) => row.user_id === ownerId && row.unit_code === GOPAY_UNIT_CODE
    )
    if (existing) return { id: existing.id, openingBalanceAt: existing.opening_balance_at }
    const now = nowIso()
    const row: UnitAccountDbRow = {
      id: newId(),
      user_id: ownerId,
      unit_code: GOPAY_UNIT_CODE,
      display_name: GOPAY_COIN_DISPLAY_NAME,
      opening_balance: 0,
      opening_balance_at: GOPAY_HISTORY_CUTOFF_ISO,
      created_at: now,
      updated_at: now,
    }
    db.unitAccounts.push(row)
    writeDB(db)
    return { id: row.id, openingBalanceAt: row.opening_balance_at }
  }

  async listUnitLedger(
    userId: string | null,
    unitAccountId: string,
    offset: number,
    limit: number
  ): Promise<{ items: UnitLedgerEntryItem[]; hasMore: boolean }> {
    const db = readDB()
    const ownerId = this.owner(userId)
    const sorted = (db.unitLedgerEntries ?? [])
      .filter((row) => row.user_id === ownerId && row.unit_account_id === unitAccountId)
      .sort((a, b) => {
        const diff = new Date(b.occurred_at).getTime() - new Date(a.occurred_at).getTime()
        return diff !== 0 ? diff : b.id.localeCompare(a.id)
      })
    const slice = sorted.slice(offset, offset + limit + 1)
    const hasMore = slice.length > limit
    const pageRows = hasMore ? slice.slice(0, limit) : slice
    const records = db.walletImportRecords ?? []
    return {
      items: pageRows.map((row) => {
        const record = records.find(
          (item) => item.id === row.record_id && item.user_id === ownerId
        )
        return {
          id: row.id,
          unitAccountId: row.unit_account_id,
          amount: Number(row.amount),
          occurredAt: row.occurred_at,
          description: row.description,
          recordId: row.record_id,
          evidencePath: record?.evidence_path ?? null,
          createdAt: row.created_at,
        }
      }),
      hasMore,
    }
  }

  async postRecord(
    userId: string | null,
    record: WalletImportRpcRecord,
    legs: WalletImportRpcLeg[],
    unitEntry: WalletImportRpcUnitEntry | null,
    expectedRevision?: number | null
  ): Promise<WalletImportRpcResponse> {
    const db = readDB()
    const ownerId = this.owner(userId)
    db.walletImportRecords ??= []
    db.walletImportLinks ??= []
    db.unitAccounts ??= []
    db.unitLedgerEntries ??= []
    db.cashFlows ??= []
    db.accounts ??= []
    const records = db.walletImportRecords as RecordDbRow[]
    const links = db.walletImportLinks as LinkDbRow[]
    const cashFlows = db.cashFlows as CashFlowRow[]
    const accounts = db.accounts as AccountRow[]
    const unitAccounts = db.unitAccounts as UnitAccountDbRow[]
    const unitEntries = db.unitLedgerEntries as UnitEntryDbRow[]
    const removeLink = (recordKey: string, legKey: string) => {
      const index = links.findIndex(
        (item) => item.record_id === recordKey && item.leg_key === legKey
      )
      if (index >= 0) links.splice(index, 1)
    }

    if (record.source !== 'gopay') {
      throw rpcError('wallet import source must be gopay', '22023')
    }
    if (record.status === 'needs_review' && record.reviewReasons.length === 0) {
      throw rpcError('needs_review requires at least one review reason', '23514')
    }
    if (record.status === 'posted' && legs.length === 0 && !unitEntry) {
      throw rpcError('posted wallet import requires at least one leg or a unit entry', '23514')
    }
    if (record.status !== 'posted' && (legs.length > 0 || unitEntry)) {
      throw rpcError('non-posted wallet import must not have legs or a unit entry', '23514')
    }
    if (!record.externalId && !record.fileSha256) {
      throw rpcError('wallet import record requires external_id or file_sha256', '23514')
    }
    if (record.evidencePath) {
      const prefix = `${ownerId}/gopay/`
      if (!record.evidencePath.startsWith(prefix) || !/[0-9a-f]{64}\.(png|jpe?g|webp)$/.test(record.evidencePath)) {
        throw rpcError('evidencePath must be a canonical wallet-evidence object key under the owner folder', '42501')
      }
    }

    const matches = records.filter(
      (row) =>
        row.user_id === ownerId &&
        row.source === record.source &&
        ((record.externalId && row.external_id === record.externalId) ||
          (record.fileSha256 && row.file_sha256 === record.fileSha256))
    )
    if (matches.length > 1) throw rpcError('wallet_import_conflict')
    const existing = matches[0] ?? null

    if (existing) {
      if (record.externalId && existing.external_id && record.externalId !== existing.external_id) {
        throw rpcError('wallet_import_conflict')
      }
      if (record.fileSha256 && existing.file_sha256 && record.fileSha256 !== existing.file_sha256) {
        throw rpcError('wallet_import_conflict')
      }
      const explicitReplace =
        expectedRevision !== null &&
        expectedRevision !== undefined &&
        expectedRevision === existing.revision
      if (!explicitReplace && rawConflicts(existing.raw as unknown as RawRow, record.raw)) {
        throw rpcError('wallet_import_conflict')
      }
    }

    const existingLinks = existing
      ? links.filter((link) => link.record_id === existing.id && link.user_id === ownerId)
      : []
    const existingUnit = existing
      ? unitEntries.find((entry) => entry.record_id === existing.id && entry.user_id === ownerId)
      : undefined

    // Validate and normalize legs.
    const transferCount = legs.filter((leg) => leg.kind === 'transfer').length
    if (transferCount > 2) throw rpcError('at most two transfer legs are allowed per record', '23514')
    const transferOut = legs.find((leg) => leg.key === 'transfer_out')
    const transferIn = legs.find((leg) => leg.key === 'transfer_in')
    if (transferCount === 2) {
      if (
        !transferOut ||
        !transferIn ||
        transferOut.accountId === transferIn.accountId
      ) {
        throw rpcError('transfer legs must use two different accounts', '23514')
      }
      if (transferOut.amount !== transferIn.amount) {
        throw rpcError('transfer legs must use the same amount', '23514')
      }
    }

    const groupId =
      existingLinks
        .map((link) => cashFlows.find((cf) => cf.id === link.cash_flow_id)?.transfer_group_id)
        .find((value) => Boolean(value)) ?? newId()

    const seenKeys = new Set<string>()
    const planLegs: PlanLeg[] = legs.map((leg) => {
      if (seenKeys.has(leg.key)) throw rpcError('duplicate wallet import leg key', '23505')
      seenKeys.add(leg.key)
      const expectedDirection =
        leg.key === 'income' || leg.key === 'refund' || leg.key === 'transfer_in' ? 'in' : 'out'
      const expectedKind =
        leg.key === 'spend:1' || leg.key === 'spend:2'
          ? 'spend'
          : leg.key === 'income'
            ? 'income'
            : leg.key === 'refund'
              ? 'refund'
              : leg.key === 'fee'
                ? 'fee'
                : 'transfer'
      if (leg.kind !== expectedKind || leg.direction !== expectedDirection) {
        throw rpcError('wallet import leg key, kind and direction do not match', '23514')
      }
      const account = accounts.find(
        (item) => item.id === leg.accountId && item.user_id === ownerId
      )
      if (!account) {
        throw rpcError('wallet import leg account must be owned by the record user', '42501')
      }
      if (account.status !== 'active' || account.currency !== 'IDR') {
        throw rpcError('wallet import leg account must be active and IDR', '23514')
      }
      if (!(leg.amount > 0)) {
        throw rpcError('wallet import leg amount must be greater than zero', '23514')
      }
      const legDate = leg.date || record.occurredAt
      if (!legDate) throw rpcError('wallet import leg date is required', '23502')

      let income = 0
      let expense = 0
      let defaultMain = DEFAULT_EXPENSE_CATEGORY
      let defaultSub = DEFAULT_SUB_CATEGORY
      let forcedCategory = false
      if (leg.kind === 'refund') {
        expense = -leg.amount
      } else if (leg.kind === 'transfer') {
        income = leg.direction === 'in' ? leg.amount : 0
        expense = leg.direction === 'out' ? leg.amount : 0
        defaultMain = 'Transfer Antar Akun'
        defaultSub = leg.direction === 'out' ? 'Transfer Keluar' : 'Transfer Masuk'
        forcedCategory = true
      } else if (leg.kind === 'fee') {
        expense = leg.amount
        defaultMain = 'Kebutuhan (Needs)'
        defaultSub = 'Biaya Transfer'
        forcedCategory = true
      } else if (leg.kind === 'income') {
        income = leg.amount
        defaultMain = DEFAULT_INCOME_CATEGORY
      } else {
        expense = leg.amount
      }

      const oldLink = existingLinks.find((link) => link.leg_key === leg.key)
      const oldCf = oldLink
        ? cashFlows.find((cf) => cf.id === oldLink.cash_flow_id)
        : undefined
      const explicitMain = Boolean(leg.mainCategory?.trim())
      const explicitSub = Boolean(leg.subCategory?.trim())
      let mainCategory = forcedCategory
        ? defaultMain
        : leg.mainCategory?.trim() || oldCf?.main_category || defaultMain
      let subCategory = forcedCategory
        ? defaultSub
        : leg.subCategory?.trim() || oldCf?.sub_category || defaultSub

      const linkKeyPresent = Object.prototype.hasOwnProperty.call(leg, 'linkCashFlowId')
      const linkCashFlowId = leg.linkCashFlowId ?? null
      let linkedExisting = false
      let effectiveCfId: string | null = null
      let reuseCfId: string | null = null

      if (linkCashFlowId) {
        if (leg.kind === 'refund') throw rpcError('wallet_import_link_invalid')
        const cf = cashFlows.find(
          (item) => item.id === linkCashFlowId && item.user_id === ownerId
        )
        if (!cf || !legMatches(cf, leg.accountId, leg.direction, leg.amount, legDate)) {
          throw rpcError('wallet_import_link_invalid')
        }
        if (
          links.some(
            (link) =>
              link.cash_flow_id === linkCashFlowId &&
              link.user_id === ownerId &&
              !(existing && link.record_id === existing.id && link.leg_key === leg.key)
          ) ||
          legs.some(
            (other) => other.key !== leg.key && other.linkCashFlowId === linkCashFlowId
          )
        ) {
          throw rpcError('wallet_import_link_invalid')
        }
        linkedExisting = true
        effectiveCfId = linkCashFlowId
        if (!forcedCategory) {
          if (!explicitMain) mainCategory = cf.main_category ?? defaultMain
          if (!explicitSub) subCategory = cf.sub_category ?? defaultSub
        }
      } else if (oldLink) {
        if (oldLink.linked_existing) {
          const cf = cashFlows.find((item) => item.id === oldLink.cash_flow_id)
          if (
            !linkKeyPresent &&
            leg.kind !== 'refund' &&
            cf &&
            legMatches(cf, leg.accountId, leg.direction, leg.amount, legDate)
          ) {
            linkedExisting = true
            effectiveCfId = cf.id
            if (!forcedCategory) {
              if (!explicitMain) mainCategory = cf.main_category ?? defaultMain
              if (!explicitSub) subCategory = cf.sub_category ?? defaultSub
            }
          }
        } else {
          reuseCfId = oldLink.cash_flow_id
        }
      }

      const counterpartAccountId =
        leg.kind === 'transfer' && transferCount === 2
          ? leg.direction === 'out'
            ? transferIn?.accountId ?? null
            : transferOut?.accountId ?? null
          : null

      return {
        key: leg.key,
        kind: leg.kind,
        accountId: leg.accountId,
        accountName: account.display_name,
        direction: leg.direction,
        amount: leg.amount,
        date: legDate,
        unit: 'IDR',
        income,
        expense,
        mainCategory,
        subCategory,
        mainExplicit: explicitMain,
        subExplicit: explicitSub,
        forcedCategory,
        description: leg.description?.trim() || record.raw.title?.trim() || 'Transaksi GoPay',
        linkKeyPresent,
        linkCashFlowId,
        linkedExisting,
        effectiveCfId,
        reuseCfId,
        counterpartAccountId,
        groupId:
          leg.kind === 'transfer' || leg.kind === 'fee' ? groupId : null,
      }
    })

    let unitPlan: {
      unitAccountId: string
      amount: number
      occurredAt: string
      description: string
    } | null = null
    if (unitEntry) {
      const unitAccount = unitAccounts.find(
        (row) =>
          row.id === unitEntry.unitAccountId &&
          row.user_id === ownerId &&
          row.unit_code === GOPAY_UNIT_CODE
      )
      if (!unitAccount) {
        throw rpcError('unit entry account must be an owned GOPAY_COIN unit account', '42501')
      }
      if (!Number.isInteger(unitEntry.amount) || unitEntry.amount === 0) {
        throw rpcError('unit entry amount must be a non-zero integer', '23514')
      }
      const occurredAt = unitEntry.occurredAt || record.occurredAt
      if (!occurredAt) throw rpcError('unit entry occurredAt is required', '23502')
      unitPlan = {
        unitAccountId: unitEntry.unitAccountId,
        amount: unitEntry.amount,
        occurredAt,
        description: unitEntry.description?.trim() || record.raw.title?.trim() || 'GoPay Coins',
      }
    }

    const planSig = canonical(
      planLegs
        .map((leg) => {
          if (leg.linkedExisting) {
            return {
              key: leg.key,
              linked_existing: true,
              link_target: leg.effectiveCfId,
              main_category: leg.mainCategory,
              sub_category: leg.subCategory,
              ...(leg.kind === 'transfer' || leg.kind === 'fee'
                ? {
                    group_id: leg.groupId,
                    counterpart_account_id: leg.counterpartAccountId,
                  }
                : {}),
            }
          }
          return {
            key: leg.key,
            linked_existing: false,
            account_id: leg.accountId,
            income: leg.income,
            expense: leg.expense,
            main_category: leg.mainCategory,
            sub_category: leg.subCategory,
            counterpart_account_id: leg.counterpartAccountId,
            group_id: leg.groupId,
            date: leg.date,
            description: leg.description,
          }
        })
        .sort((a, b) => a.key.localeCompare(b.key))
    )
    const planUnitSig = unitPlan
      ? canonical({
          unit_account_id: unitPlan.unitAccountId,
          amount: String(unitPlan.amount),
          occurred_at: new Date(unitPlan.occurredAt).toISOString(),
          description: unitPlan.description,
        })
      : null

    const existingLinksSig = canonical(
      existingLinks
        .map((link) => {
          const cf = cashFlows.find((item) => item.id === link.cash_flow_id)
          if (link.linked_existing) {
            return {
              key: link.leg_key,
              linked_existing: true,
              link_target: link.cash_flow_id,
              main_category: cf?.main_category,
              sub_category: cf?.sub_category,
              ...(['transfer_out', 'transfer_in', 'fee'].includes(link.leg_key)
                ? {
                    group_id: cf?.transfer_group_id ?? null,
                    counterpart_account_id: cf?.counterpart_account_id ?? null,
                  }
                : {}),
            }
          }
          return {
            key: link.leg_key,
            linked_existing: false,
            account_id: cf?.account_id,
            income: Number(cf?.income ?? 0),
            expense: Number(cf?.expense ?? 0),
            main_category: cf?.main_category,
            sub_category: cf?.sub_category,
            counterpart_account_id: cf?.counterpart_account_id ?? null,
            group_id: cf?.transfer_group_id ?? null,
            date: cf?.date,
            description: cf?.description,
          }
        })
        .sort((a, b) => a.key.localeCompare(b.key))
    )
    const existingUnitSig = existingUnit
      ? canonical({
          unit_account_id: existingUnit.unit_account_id,
          amount: String(existingUnit.amount),
          occurred_at: new Date(existingUnit.occurred_at).toISOString(),
          description: existingUnit.description,
        })
      : null

    const mergedRawNoOverwrite = existing
      ? mergeRaw(existing.raw as unknown as RawRow, record.raw, false)
      : record.raw
    const nextExternal = record.externalId ?? existing?.external_id ?? null
    const nextSha = record.fileSha256 ?? existing?.file_sha256 ?? null
    const nextEvidence = record.evidencePath ?? existing?.evidence_path ?? null
    const nextOccurred = record.occurredAt ?? existing?.occurred_at ?? null
    const enriched = existing
      ? canonical(mergedRawNoOverwrite) !== canonical(existing.raw) ||
        nextExternal !== existing.external_id ||
        nextSha !== existing.file_sha256 ||
        nextEvidence !== existing.evidence_path ||
        nextOccurred !== existing.occurred_at
      : false

    let result: WalletImportRpcResult
    let statusOut: WalletImportStatus
    let revision: number
    let doApply = false
    let updateOverrides = false
    let mergedRaw = mergedRawNoOverwrite

    if (!existing) {
      result = 'created'
      statusOut = record.status
      revision = 1
      doApply = true
      updateOverrides = true
    } else if (expectedRevision !== null && expectedRevision !== undefined) {
      if (expectedRevision !== existing.revision) {
        const samePlan =
          record.status === 'posted'
            ? existing.status === 'posted' &&
              existingLinksSig === planSig &&
              existingUnitSig === planUnitSig
            : existing.status === record.status &&
              existingLinks.length === 0 &&
              existingUnitSig === null &&
              canonical(existing.review_reasons) === canonical(record.reviewReasons) &&
              canonical(existing.overrides) === canonical(record.overrides)
        if (samePlan) {
          return {
            recordId: existing.id,
            revision: existing.revision,
            result: 'replayed',
            status: existing.status as WalletImportStatus,
            links: existingLinks.map((link) => ({
              legKey: link.leg_key as LegKey,
              cashFlowId: link.cash_flow_id,
              linkedExisting: link.linked_existing,
            })),
            unitEntryId: existingUnit?.id ?? null,
          }
        }
        throw rpcError('wallet_import_stale')
      }
      result = 'replaced'
      statusOut = record.status
      revision = existing.revision + 1
      doApply = true
      updateOverrides = true
      mergedRaw = mergeRaw(existing.raw as unknown as RawRow, record.raw, true)
    } else if (
      existing.status === 'needs_review' &&
      record.status === 'posted' &&
      existingLinks.length === 0 &&
      !existingUnit
    ) {
      result = 'resolved'
      statusOut = 'posted'
      revision = existing.revision + 1
      doApply = true
      updateOverrides = true
    } else if (existing.status === 'needs_review') {
      const changed =
        enriched ||
        canonical(existing.overrides) !== canonical(record.overrides) ||
        existing.status !== record.status ||
        canonical(existing.review_reasons) !== canonical(record.reviewReasons)
      if (!changed) {
        return {
          recordId: existing.id,
          revision: existing.revision,
          result: 'replayed',
          status: existing.status as WalletImportStatus,
          links: existingLinks.map((link) => ({
            legKey: link.leg_key as LegKey,
            cashFlowId: link.cash_flow_id,
            linkedExisting: link.linked_existing,
          })),
          unitEntryId: existingUnit?.id ?? null,
        }
      }
      result = 'enriched'
      statusOut = record.status
      revision = existing.revision + 1
      updateOverrides = true
    } else {
      if (enriched) {
        existing.raw = mergeRaw(existing.raw as unknown as RawRow, record.raw, false) as unknown as Json
        existing.external_id = nextExternal
        existing.file_sha256 = nextSha
        existing.evidence_path = nextEvidence
        existing.occurred_at = nextOccurred
        existing.revision += 1
        existing.updated_at = nowIso()
        writeDB(db)
        return {
          recordId: existing.id,
          revision: existing.revision,
          result: 'enriched',
          status: existing.status as WalletImportStatus,
          links: existingLinks.map((link) => ({
            legKey: link.leg_key as LegKey,
            cashFlowId: link.cash_flow_id,
            linkedExisting: link.linked_existing,
          })),
          unitEntryId: existingUnit?.id ?? null,
        }
      }
      return {
        recordId: existing.id,
        revision: existing.revision,
        result: 'replayed',
        status: existing.status as WalletImportStatus,
        links: existingLinks.map((link) => ({
          legKey: link.leg_key as LegKey,
          cashFlowId: link.cash_flow_id,
          linkedExisting: link.linked_existing,
        })),
        unitEntryId: existingUnit?.id ?? null,
      }
    }

    const now = nowIso()
    let recordId: string
    if (!existing) {
      recordId = newId()
      const row: RecordDbRow = {
        id: recordId,
        user_id: ownerId,
        source: record.source,
        external_id: record.externalId,
        file_sha256: record.fileSha256,
        evidence_path: record.evidencePath,
        raw: record.raw as unknown as Json,
        overrides: record.overrides as unknown as Json,
        occurred_at: record.occurredAt,
        status: record.status,
        review_reasons: record.reviewReasons,
        revision: 1,
        created_at: now,
        updated_at: now,
      }
      records.push(row)
    } else {
      recordId = existing.id
      existing.external_id = nextExternal
      existing.file_sha256 = nextSha
      existing.evidence_path = nextEvidence
      existing.raw = mergedRaw as unknown as Json
      if (updateOverrides) existing.overrides = record.overrides as unknown as Json
      existing.occurred_at = nextOccurred
      existing.status = statusOut
      existing.review_reasons = record.reviewReasons
      existing.revision = revision
      existing.updated_at = now
    }

    let unitEntryId = existingUnit?.id ?? null
    if (doApply) {
      const reuse = new Map<string, string>()
      for (const link of [...existingLinks]) {
        const cfIndex = cashFlows.findIndex((cf) => cf.id === link.cash_flow_id)
        if (link.linked_existing) {
          const cf = cfIndex >= 0 ? cashFlows[cfIndex] : undefined
          const prior = link.prior as unknown as PriorShape | null
          if (cf && prior) {
            cf.main_category = prior.main_category as unknown as string
            cf.sub_category = prior.sub_category
            cf.transfer_group_id = prior.transfer_group_id ?? null
            cf.counterpart_account_id = prior.counterpart_account_id ?? null
          }
          removeLink(link.record_id, link.leg_key)
        } else {
          const planLeg = planLegs.find((leg) => leg.key === link.leg_key)
          if (planLeg && !planLeg.linkedExisting) {
            reuse.set(link.leg_key, link.cash_flow_id)
            removeLink(link.record_id, link.leg_key)
          } else {
            if (cfIndex >= 0) cashFlows.splice(cfIndex, 1)
            removeLink(link.record_id, link.leg_key)
          }
        }
      }

      for (const leg of planLegs) {
        if (leg.linkedExisting && leg.effectiveCfId) {
          const cf = cashFlows.find((item) => item.id === leg.effectiveCfId)
          if (!cf) throw rpcError('wallet_import_link_invalid')
          const prior: PriorShape = {
            main_category: cf.main_category,
            sub_category: cf.sub_category,
            transfer_group_id: cf.transfer_group_id,
            counterpart_account_id: cf.counterpart_account_id,
          }
          links.push({
            record_id: recordId,
            user_id: ownerId,
            cash_flow_id: cf.id,
            leg_key: leg.key,
            linked_existing: true,
            prior: prior as unknown as Json,
            created_at: now,
          })
          cf.main_category = leg.mainCategory
          cf.sub_category = leg.subCategory
          if (leg.kind === 'transfer' || leg.kind === 'fee') cf.transfer_group_id = leg.groupId
          if (leg.kind === 'transfer') cf.counterpart_account_id = leg.counterpartAccountId
          else if (leg.kind === 'fee') cf.counterpart_account_id = null
          continue
        }

        const reusableId = reuse.get(leg.key)
        if (reusableId) {
          const cf = cashFlows.find((item) => item.id === reusableId)
          if (cf) {
            cf.account_id = leg.accountId
            cf.counterpart_account_id = leg.counterpartAccountId
            cf.transfer_group_id = leg.groupId
            cf.date = leg.date
            cf.transaction_time = leg.date
            cf.income = leg.income
            cf.expense = leg.expense
            cf.main_category = leg.mainCategory
            cf.sub_category = leg.subCategory
            cf.description = leg.description
            cf.payment_method = leg.accountName
          }
          links.push({
            record_id: recordId,
            user_id: ownerId,
            cash_flow_id: reusableId,
            leg_key: leg.key,
            linked_existing: false,
            prior: null,
            created_at: now,
          })
          continue
        }

        const cfId = newId()
        const row: CashFlowRow = {
          id: cfId,
          created_at: now,
          date: leg.date,
          transaction_time: leg.date,
          income: leg.income,
          expense: leg.expense,
          main_category: leg.mainCategory,
          sub_category: leg.subCategory,
          description: leg.description,
          payment_method: leg.accountName,
          account_id: leg.accountId,
          counterpart_account_id: leg.counterpartAccountId,
          transfer_group_id: leg.groupId,
          receipt_id: null,
          source_item_id: null,
          user_id: ownerId,
        }
        cashFlows.push(row)
        links.push({
          record_id: recordId,
          user_id: ownerId,
          cash_flow_id: cfId,
          leg_key: leg.key,
          linked_existing: false,
          prior: null,
          created_at: now,
        })
      }

      if (unitPlan) {
        const index = unitEntries.findIndex(
          (entry) => entry.record_id === recordId && entry.user_id === ownerId
        )
        if (index >= 0) {
          unitEntries[index] = {
            ...unitEntries[index],
            unit_account_id: unitPlan.unitAccountId,
            amount: unitPlan.amount,
            occurred_at: unitPlan.occurredAt,
            description: unitPlan.description,
            updated_at: now,
          }
          unitEntryId = unitEntries[index].id
        } else {
          const entryId = newId()
          unitEntries.push({
            id: entryId,
            user_id: ownerId,
            unit_account_id: unitPlan.unitAccountId,
            record_id: recordId,
            amount: unitPlan.amount,
            occurred_at: unitPlan.occurredAt,
            description: unitPlan.description,
            created_at: now,
            updated_at: now,
          })
          unitEntryId = entryId
        }
      } else {
        db.unitLedgerEntries = unitEntries.filter(
          (entry) => !(entry.record_id === recordId && entry.user_id === ownerId)
        )
        unitEntryId = null
      }
    }

    writeDB(db)
    const finalLinks = (db.walletImportLinks as LinkDbRow[])
      .filter((link) => link.record_id === recordId && link.user_id === ownerId)
      .sort((a, b) => a.leg_key.localeCompare(b.leg_key))
      .map((link) => ({
        legKey: link.leg_key as LegKey,
        cashFlowId: link.cash_flow_id,
        linkedExisting: link.linked_existing,
      }))
    return {
      recordId,
      revision,
      result,
      status: statusOut,
      links: finalLinks,
      unitEntryId,
    }
  }

  async uploadEvidence(
    userId: string | null,
    path: string,
    bytes: Buffer,
    contentType: string
  ): Promise<{ created: boolean }> {
    const ownerId = this.owner(userId)
    if (!path.startsWith(`${ownerId}/gopay/`)) {
      throw rpcError('evidencePath must be under the owner folder', '42501')
    }
    const db = readDB()
    db.walletEvidenceObjects ??= {}
    if (db.walletEvidenceObjects[path]) return { created: false }
    db.walletEvidenceObjects[path] = { contentType, size: bytes.length }
    writeDB(db)
    return { created: true }
  }

  async removeEvidence(userId: string | null, path: string): Promise<void> {
    this.owner(userId)
    const db = readDB()
    if (db.walletEvidenceObjects) {
      delete db.walletEvidenceObjects[path]
      writeDB(db)
    }
  }

  async countRecordsByEvidencePath(userId: string | null, path: string): Promise<number> {
    const db = readDB()
    const ownerId = this.owner(userId)
    return (db.walletImportRecords ?? []).filter(
      (row) => row.user_id === ownerId && row.evidence_path === path
    ).length
  }

  async createEvidenceSignedUrl(userId: string | null, path: string): Promise<string> {
    this.owner(userId)
    return `fake-wallet-evidence-url-for-${path}`
  }
}
