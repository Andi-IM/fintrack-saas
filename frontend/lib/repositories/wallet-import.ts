import { createClient } from '@/lib/supabase/server'
import { isE2EMode } from '@/lib/e2e-mode'
import { logError } from '@/lib/logging/log-error'
import type { Tables } from '@/lib/database.types'
import type {
  LegKey,
  Mapping,
  MappingKind,
  Overrides,
  RawRow,
  UnitAccountBalance,
  UnitLedgerEntryItem,
  WalletImportLink,
  WalletImportRpcLeg,
  WalletImportRpcRecord,
  WalletImportRpcResult,
  WalletImportRpcUnitEntry,
  WalletImportSource,
  WalletImportStatus,
} from '@/features/wallet-import/types'
import {
  GOPAY_COIN_DISPLAY_NAME,
  GOPAY_HISTORY_CUTOFF_ISO,
  GOPAY_UNIT_CODE,
  WALLET_EVIDENCE_BUCKET,
  WALLET_EVIDENCE_SIGNED_URL_SECONDS,
  normalizeMappingKey,
} from '@/lib/wallet-import/constants'
import type { MatchableCashFlow } from '@/lib/wallet-import/match'
import { FakeWalletImportRepository } from './fake-wallet-import'

export class WalletImportRpcError extends Error {
  code?: string
  constructor(message: string, code?: string) {
    super(message)
    this.name = 'WalletImportRpcError'
    this.code = code
  }
}

export type WalletImportErrorCode =
  | 'wallet_import_conflict'
  | 'wallet_import_stale'
  | 'wallet_import_link_invalid'

export interface WalletImportRecordRow {
  id: string
  userId: string
  source: WalletImportSource
  externalId: string | null
  fileSha256: string | null
  evidencePath: string | null
  raw: RawRow
  overrides: Overrides
  occurredAt: string | null
  status: WalletImportStatus
  reviewReasons: string[]
  revision: number
  createdAt: string
  updatedAt: string
}

export interface WalletImportLinkRow extends WalletImportLink {
  recordId: string
  userId: string
}

export interface WalletImportUnitEntryRow {
  id: string
  recordId: string
  unitAccountId: string
  amount: number
  occurredAt: string
  description: string | null
  createdAt: string
}

export interface WalletImportRpcResponse {
  recordId: string
  revision: number
  result: WalletImportRpcResult
  status: WalletImportStatus
  links: WalletImportLink[]
  unitEntryId: string | null
}

export interface WalletImportRepository {
  listMappings(userId: string | null): Promise<Mapping[]>
  saveMappings(userId: string | null, mappings: Mapping[]): Promise<Mapping[]>
  deleteMapping(
    userId: string | null,
    target: { kind: MappingKind; key: string }
  ): Promise<void>
  listAllRecords(userId: string | null): Promise<WalletImportRecordRow[]>
  listRecordsPage(
    userId: string | null,
    options: { status?: WalletImportStatus; offset: number; limit: number }
  ): Promise<WalletImportRecordRow[]>
  getRecordById(userId: string | null, recordId: string): Promise<WalletImportRecordRow | null>
  listLinksForRecords(userId: string | null, recordIds: string[]): Promise<WalletImportLinkRow[]>
  listUnitEntriesForRecords(
    userId: string | null,
    recordIds: string[]
  ): Promise<WalletImportUnitEntryRow[]>
  findLinksForCashFlows(
    userId: string | null,
    cashFlowIds: string[]
  ): Promise<{ cashFlowId: string; recordId: string }[]>
  getEvidencePathForCashFlow(userId: string | null, cashFlowId: string): Promise<string | null>
  listStatementCashFlows(userId: string | null): Promise<MatchableCashFlow[]>
  listUnitAccounts(userId: string | null): Promise<UnitAccountBalance[]>
  ensureUnitAccount(
    userId: string | null
  ): Promise<{ id: string; openingBalanceAt: string }>
  listUnitLedger(
    userId: string | null,
    unitAccountId: string,
    offset: number,
    limit: number
  ): Promise<{ items: UnitLedgerEntryItem[]; hasMore: boolean }>
  postRecord(
    userId: string | null,
    record: WalletImportRpcRecord,
    legs: WalletImportRpcLeg[],
    unitEntry: WalletImportRpcUnitEntry | null,
    expectedRevision?: number | null
  ): Promise<WalletImportRpcResponse>
  uploadEvidence(
    userId: string | null,
    path: string,
    bytes: Buffer,
    contentType: string
  ): Promise<{ created: boolean }>
  removeEvidence(userId: string | null, path: string): Promise<void>
  countRecordsByEvidencePath(userId: string | null, path: string): Promise<number>
  createEvidenceSignedUrl(userId: string | null, path: string): Promise<string>
}

function mapRecordRow(row: Tables<'wallet_import_records'>): WalletImportRecordRow {
  return {
    id: row.id,
    userId: row.user_id,
    source: row.source as WalletImportSource,
    externalId: row.external_id ?? null,
    fileSha256: row.file_sha256 ?? null,
    evidencePath: row.evidence_path ?? null,
    raw: row.raw as unknown as RawRow,
    overrides: row.overrides as unknown as Overrides,
    occurredAt: row.occurred_at ?? null,
    status: row.status as WalletImportStatus,
    reviewReasons: row.review_reasons ?? [],
    revision: row.revision,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

type MappingRowSubset = Pick<
  Tables<'wallet_import_mappings'>,
  'source' | 'kind' | 'key' | 'account_id' | 'main_category' | 'sub_category'
>

function mapMappingRow(row: MappingRowSubset): Mapping {
  return {
    source: row.source as WalletImportSource,
    kind: row.kind as MappingKind,
    key: row.key,
    accountId: row.account_id ?? null,
    mainCategory: row.main_category ?? null,
    subCategory: row.sub_category ?? null,
  }
}

function chunk<T>(items: T[], size = 200): T[][] {
  const result: T[][] = []
  for (let index = 0; index < items.length; index += size) {
    result.push(items.slice(index, index + size))
  }
  return result
}

export class SupabaseWalletImportRepository implements WalletImportRepository {
  private requireUserId(userId: string | null): string {
    if (!userId) throw new Error('Unauthorized')
    return userId
  }

  async listMappings(userId: string | null): Promise<Mapping[]> {
    const ownerId = this.requireUserId(userId)
    const supabase = await createClient()
    const { data, error } = await supabase
      .from('wallet_import_mappings')
      .select('source, kind, key, account_id, main_category, sub_category')
      .eq('user_id', ownerId)
      .order('kind', { ascending: true })
      .order('key', { ascending: true })
    if (error) throw new Error(error.message)
    return (data ?? []).map(mapMappingRow)
  }

  async saveMappings(userId: string | null, mappings: Mapping[]): Promise<Mapping[]> {
    const ownerId = this.requireUserId(userId)
    if (mappings.length === 0) return []
    const deduped = new Map<string, Mapping>()
    for (const mapping of mappings) {
      const key = normalizeMappingKey(mapping.key)
      if (!key) continue
      deduped.set(`${mapping.kind}:${key}`, { ...mapping, key })
    }
    const rows = [...deduped.values()].map((mapping) => ({
      user_id: ownerId,
      source: mapping.source ?? 'gopay',
      kind: mapping.kind,
      key: mapping.key,
      account_id: mapping.accountId ?? null,
      main_category: mapping.mainCategory?.trim() || null,
      sub_category: mapping.subCategory?.trim() || null,
    }))
    if (rows.length === 0) return []
    const supabase = await createClient()
    const { data, error } = await supabase
      .from('wallet_import_mappings')
      .upsert(rows, { onConflict: 'user_id,source,kind,key' })
      .select('source, kind, key, account_id, main_category, sub_category')
    if (error) throw new Error(error.message)
    return (data ?? []).map(mapMappingRow)
  }

  async deleteMapping(
    userId: string | null,
    target: { kind: MappingKind; key: string }
  ): Promise<void> {
    const ownerId = this.requireUserId(userId)
    const key = normalizeMappingKey(target.key)
    if (!key) return
    const supabase = await createClient()
    const { error } = await supabase
      .from('wallet_import_mappings')
      .delete()
      .eq('user_id', ownerId)
      .eq('kind', target.kind)
      .eq('key', key)
    if (error) throw new Error(error.message)
  }

  async listAllRecords(userId: string | null): Promise<WalletImportRecordRow[]> {
    const ownerId = this.requireUserId(userId)
    const supabase = await createClient()
    const rows: Tables<'wallet_import_records'>[] = []
    const pageSize = 1000
    for (let offset = 0; ; offset += pageSize) {
      const { data, error } = await supabase
        .from('wallet_import_records')
        .select('*')
        .eq('user_id', ownerId)
        .order('created_at', { ascending: true })
        .order('id', { ascending: true })
        .range(offset, offset + pageSize - 1)
      if (error) throw new Error(error.message)
      const chunkRows = data ?? []
      rows.push(...chunkRows)
      if (chunkRows.length < pageSize) break
    }
    return rows.map(mapRecordRow)
  }

  async listRecordsPage(
    userId: string | null,
    options: { status?: WalletImportStatus; offset: number; limit: number }
  ): Promise<WalletImportRecordRow[]> {
    const ownerId = this.requireUserId(userId)
    const supabase = await createClient()
    let query = supabase
      .from('wallet_import_records')
      .select('*')
      .eq('user_id', ownerId)
      .order('occurred_at', { ascending: false, nullsFirst: false })
      .order('id', { ascending: false })
    if (options.status) query = query.eq('status', options.status)
    const { data, error } = await query.range(
      options.offset,
      options.offset + options.limit - 1
    )
    if (error) throw new Error(error.message)
    return (data ?? []).map(mapRecordRow)
  }

  async getRecordById(userId: string | null, recordId: string): Promise<WalletImportRecordRow | null> {
    const ownerId = this.requireUserId(userId)
    const supabase = await createClient()
    const { data, error } = await supabase
      .from('wallet_import_records')
      .select('*')
      .eq('id', recordId)
      .eq('user_id', ownerId)
      .maybeSingle()
    if (error) throw new Error(error.message)
    return data ? mapRecordRow(data) : null
  }

  async listLinksForRecords(
    userId: string | null,
    recordIds: string[]
  ): Promise<WalletImportLinkRow[]> {
    const ownerId = this.requireUserId(userId)
    if (recordIds.length === 0) return []
    const supabase = await createClient()
    const rows: WalletImportLinkRow[] = []
    for (const ids of chunk(recordIds)) {
      const { data, error } = await supabase
        .from('wallet_import_links')
        .select('record_id, user_id, cash_flow_id, leg_key, linked_existing')
        .eq('user_id', ownerId)
        .in('record_id', ids)
      if (error) throw new Error(error.message)
      for (const row of data ?? []) {
        rows.push({
          recordId: row.record_id,
          userId: row.user_id,
          legKey: row.leg_key as LegKey,
          cashFlowId: row.cash_flow_id,
          linkedExisting: row.linked_existing,
        })
      }
    }
    return rows
  }

  async listUnitEntriesForRecords(
    userId: string | null,
    recordIds: string[]
  ): Promise<WalletImportUnitEntryRow[]> {
    const ownerId = this.requireUserId(userId)
    if (recordIds.length === 0) return []
    const supabase = await createClient()
    const rows: WalletImportUnitEntryRow[] = []
    for (const ids of chunk(recordIds)) {
      const { data, error } = await supabase
        .from('unit_ledger_entries')
        .select('id, record_id, unit_account_id, amount, occurred_at, description, created_at')
        .eq('user_id', ownerId)
        .in('record_id', ids)
      if (error) throw new Error(error.message)
      for (const row of data ?? []) {
        rows.push({
          id: row.id,
          recordId: row.record_id,
          unitAccountId: row.unit_account_id,
          amount: Number(row.amount),
          occurredAt: row.occurred_at,
          description: row.description,
          createdAt: row.created_at,
        })
      }
    }
    return rows
  }

  async findLinksForCashFlows(
    userId: string | null,
    cashFlowIds: string[]
  ): Promise<{ cashFlowId: string; recordId: string }[]> {
    const ownerId = this.requireUserId(userId)
    if (cashFlowIds.length === 0) return []
    const supabase = await createClient()
    const result: { cashFlowId: string; recordId: string }[] = []
    for (const ids of chunk(cashFlowIds)) {
      const { data, error } = await supabase
        .from('wallet_import_links')
        .select('cash_flow_id, record_id')
        .eq('user_id', ownerId)
        .in('cash_flow_id', ids)
      if (error) throw new Error(error.message)
      for (const row of data ?? []) {
        result.push({ cashFlowId: row.cash_flow_id, recordId: row.record_id })
      }
    }
    return result
  }

  async getEvidencePathForCashFlow(
    userId: string | null,
    cashFlowId: string
  ): Promise<string | null> {
    const ownerId = this.requireUserId(userId)
    const supabase = await createClient()
    const { data: link, error: linkError } = await supabase
      .from('wallet_import_links')
      .select('record_id')
      .eq('user_id', ownerId)
      .eq('cash_flow_id', cashFlowId)
      .maybeSingle()
    if (linkError) throw new Error(linkError.message)
    if (!link?.record_id) return null
    const { data: record, error: recordError } = await supabase
      .from('wallet_import_records')
      .select('evidence_path')
      .eq('user_id', ownerId)
      .eq('id', link.record_id)
      .maybeSingle()
    if (recordError) throw new Error(recordError.message)
    return record?.evidence_path ?? null
  }

  async listStatementCashFlows(userId: string | null): Promise<MatchableCashFlow[]> {
    const ownerId = this.requireUserId(userId)
    const supabase = await createClient()
    // Rows already linked to an import record are occupied and cannot be linked again.
    const linkedCashFlowIds = new Set<string>()
    const linkPageSize = 1000
    for (let offset = 0; ; offset += linkPageSize) {
      const { data, error } = await supabase
        .from('wallet_import_links')
        .select('cash_flow_id')
        .eq('user_id', ownerId)
        .order('cash_flow_id', { ascending: true })
        .range(offset, offset + linkPageSize - 1)
      if (error) throw new Error(error.message)
      const chunkRows = data ?? []
      for (const row of chunkRows) linkedCashFlowIds.add(row.cash_flow_id)
      if (chunkRows.length < linkPageSize) break
    }
    const rows: MatchableCashFlow[] = []
    const pageSize = 1000
    for (let offset = 0; ; offset += pageSize) {
      const { data, error } = await supabase
        .from('cash_flow')
        .select('id, account_id, income, expense, date, description, source_item_id')
        .eq('user_id', ownerId)
        .not('source_item_id', 'is', null)
        .order('date', { ascending: false })
        .order('id', { ascending: true })
        .range(offset, offset + pageSize - 1)
      if (error) throw new Error(error.message)
      const chunkRows = data ?? []
      rows.push(
        ...chunkRows
          .filter((row) => !linkedCashFlowIds.has(row.id))
          .map((row) => ({
            id: row.id,
            account_id: row.account_id,
            income: row.income === null ? null : Number(row.income),
            expense: row.expense === null ? null : Number(row.expense),
            date: row.date,
            description: row.description,
            source_item_id: row.source_item_id,
          }))
      )
      if (chunkRows.length < pageSize) break
    }
    return rows
  }

  async listUnitAccounts(userId: string | null): Promise<UnitAccountBalance[]> {
    const ownerId = this.requireUserId(userId)
    const supabase = await createClient()
    const { data, error } = await supabase
      .from('unit_account_balances')
      .select('*')
      .eq('user_id', ownerId)
      .order('display_name', { ascending: true })
    if (error) throw new Error(error.message)
    return (data ?? []).map((row) => ({
      id: row.unit_account_id as string,
      unitCode: row.unit_code as UnitAccountBalance['unitCode'],
      displayName: row.display_name ?? GOPAY_COIN_DISPLAY_NAME,
      openingBalance: Number(row.opening_balance ?? 0),
      openingBalanceAt: row.opening_balance_at ?? GOPAY_HISTORY_CUTOFF_ISO,
      currentBalance: Number(row.current_balance ?? 0),
    }))
  }

  async ensureUnitAccount(
    userId: string | null
  ): Promise<{ id: string; openingBalanceAt: string }> {
    const ownerId = this.requireUserId(userId)
    const supabase = await createClient()
    const findExisting = async () => {
      const { data, error } = await supabase
        .from('unit_accounts')
        .select('id, opening_balance_at')
        .eq('user_id', ownerId)
        .eq('unit_code', GOPAY_UNIT_CODE)
        .maybeSingle()
      if (error) throw new Error(error.message)
      return data
    }
    const existing = await findExisting()
    if (existing) return { id: existing.id, openingBalanceAt: existing.opening_balance_at }
    const { data, error } = await supabase
      .from('unit_accounts')
      .insert({
        user_id: ownerId,
        unit_code: GOPAY_UNIT_CODE,
        display_name: GOPAY_COIN_DISPLAY_NAME,
        opening_balance: 0,
        opening_balance_at: GOPAY_HISTORY_CUTOFF_ISO,
      })
      .select('id, opening_balance_at')
      .single()
    if (error) {
      if (error.code === '23505') {
        const raced = await findExisting()
        if (raced) return { id: raced.id, openingBalanceAt: raced.opening_balance_at }
      }
      throw new Error(error.message)
    }
    return { id: data.id, openingBalanceAt: data.opening_balance_at }
  }

  async listUnitLedger(
    userId: string | null,
    unitAccountId: string,
    offset: number,
    limit: number
  ): Promise<{ items: UnitLedgerEntryItem[]; hasMore: boolean }> {
    const ownerId = this.requireUserId(userId)
    const supabase = await createClient()
    const { data, error } = await supabase
      .from('unit_ledger_entries')
      .select('id, unit_account_id, record_id, amount, occurred_at, description, created_at')
      .eq('user_id', ownerId)
      .eq('unit_account_id', unitAccountId)
      .order('occurred_at', { ascending: false })
      .order('id', { ascending: false })
      .range(offset, offset + limit)
    if (error) throw new Error(error.message)
    const rows = data ?? []
    const hasMore = rows.length > limit
    const pageRows = hasMore ? rows.slice(0, limit) : rows
    const recordIds = [...new Set(pageRows.map((row) => row.record_id))]
    const evidenceByRecord = new Map<string, string | null>()
    for (const ids of chunk(recordIds)) {
      const { data: records, error: recordError } = await supabase
        .from('wallet_import_records')
        .select('id, evidence_path')
        .eq('user_id', ownerId)
        .in('id', ids)
      if (recordError) throw new Error(recordError.message)
      for (const record of records ?? []) {
        evidenceByRecord.set(record.id, record.evidence_path)
      }
    }
    return {
      items: pageRows.map((row) => ({
        id: row.id,
        unitAccountId: row.unit_account_id,
        amount: Number(row.amount),
        occurredAt: row.occurred_at,
        description: row.description,
        recordId: row.record_id,
        evidencePath: evidenceByRecord.get(row.record_id) ?? null,
        createdAt: row.created_at,
      })),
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
    const ownerId = this.requireUserId(userId)
    const supabase = await createClient()
    const { data, error } = await supabase.rpc('post_wallet_import_record', {
      p_user_id: ownerId,
      p_record: record,
      p_legs: legs,
      p_unit_entry: unitEntry,
      p_expected_revision: expectedRevision ?? null,
    })
    if (error) {
      throw new WalletImportRpcError(error.message, error.code)
    }
    return data as unknown as WalletImportRpcResponse
  }

  async uploadEvidence(
    userId: string | null,
    path: string,
    bytes: Buffer,
    contentType: string
  ): Promise<{ created: boolean }> {
    this.requireUserId(userId)
    const supabase = await createClient()
    const { error } = await supabase.storage
      .from(WALLET_EVIDENCE_BUCKET)
      .upload(path, bytes, { contentType, upsert: false, duplex: 'half' })
    if (!error) return { created: true }
    const statusCode = (error as unknown as { statusCode?: string | number }).statusCode
    const alreadyExists =
      statusCode === '409' ||
      statusCode === 409 ||
      /already exists|duplicate/i.test(error.message ?? '')
    if (alreadyExists) return { created: false }
    logError('Error uploading wallet evidence:', error)
    throw new Error(`Failed to upload evidence: ${error.message}`)
  }

  async removeEvidence(userId: string | null, path: string): Promise<void> {
    this.requireUserId(userId)
    const supabase = await createClient()
    const { error } = await supabase.storage.from(WALLET_EVIDENCE_BUCKET).remove([path])
    if (error) throw new Error(`Failed to remove evidence: ${error.message}`)
  }

  async countRecordsByEvidencePath(userId: string | null, path: string): Promise<number> {
    const ownerId = this.requireUserId(userId)
    const supabase = await createClient()
    const { count, error } = await supabase
      .from('wallet_import_records')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', ownerId)
      .eq('evidence_path', path)
    if (error) throw new Error(error.message)
    return count ?? 0
  }

  async createEvidenceSignedUrl(userId: string | null, path: string): Promise<string> {
    this.requireUserId(userId)
    const supabase = await createClient()
    const { data, error } = await supabase.storage
      .from(WALLET_EVIDENCE_BUCKET)
      .createSignedUrl(path, WALLET_EVIDENCE_SIGNED_URL_SECONDS)
    if (error || !data?.signedUrl) {
      throw new Error(error?.message || 'Failed to create evidence URL')
    }
    return data.signedUrl
  }
}

const globalForWalletImport = globalThis as unknown as {
  walletImportRepositoryInstance: WalletImportRepository | undefined
}

export function getWalletImportRepository(): WalletImportRepository {
  if (globalForWalletImport.walletImportRepositoryInstance) {
    return globalForWalletImport.walletImportRepositoryInstance
  }
  globalForWalletImport.walletImportRepositoryInstance = isE2EMode()
    ? new FakeWalletImportRepository()
    : new SupabaseWalletImportRepository()
  return globalForWalletImport.walletImportRepositoryInstance
}

export function setWalletImportRepository(repository: WalletImportRepository): void {
  globalForWalletImport.walletImportRepositoryInstance = repository
}

