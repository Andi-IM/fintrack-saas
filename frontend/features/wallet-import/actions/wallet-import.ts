'use server'

import { createHash } from 'node:crypto'
import { logError } from '@/lib/logging/log-error'
import { z } from '@/lib/zod'
import { invalidateCache } from '@/lib/cache'
import type { ActionResponse } from '@/lib/actions/types'
import { createClient } from '@/lib/supabase/server'
import { isE2EMode } from '@/lib/e2e-mode'
import { getAccountRepository } from '@/lib/repositories/accounts'
import { getCashFlowRepository } from '@/lib/repositories/cash_flow'
import type { Tables } from '@/lib/database.types'
import { MOCK_USER_ID } from '@/lib/repositories/fs-mock-db'
import {
  getWalletImportRepository,
  type WalletImportLinkRow,
  type WalletImportRecordRow,
  type WalletImportRpcResponse,
  type WalletImportUnitEntryRow,
} from '@/lib/repositories/wallet-import'
import { isRolledBack } from '@/lib/repositories/scan-idempotency'
import type {
  ChangeWalletMappingInput,
  ChangeWalletMappingResult,
  CommitWalletImportPayload,
  CommitWalletImportResult,
  LegKey,
  ListUnitLedgerInput,
  ListUnitLedgerResult,
  ListWalletImportRecordsInput,
  ListWalletImportRecordsResult,
  Mapping,
  MappingKind,
  MatchCandidate,
  Overrides,
  PreviewCounts,
  PreviewItem,
  PreviewResult,
  PreviewWalletImportInput,
  SaveWalletMappingsResult,
  UnitAccountBalance,
  UnitLedgerEntryItem,
  UpdateWalletImportRecordInput,
  UpdateWalletImportRecordResult,
  WalletImportEvidence,
  WalletImportEvidenceInput,
  WalletImportRecordItem,
  WalletImportRpcLeg,
  WalletImportRpcRecord,
  WalletImportRpcUnitEntry,
} from '@/features/wallet-import/types'
import {
  WALLET_EVIDENCE_MAX_BYTES,
  WALLET_EVIDENCE_MIME_TYPES,
  WALLET_IMPORT_ERROR_CODES,
  WALLET_IMPORT_LIST_PAGE_SIZE,
  WALLET_IMPORT_MAX_ROWS,
  WALLET_IMPORT_MAX_TSV_BYTES,
  jakartaDateKey,
  normalizeMappingKey,
} from '@/lib/wallet-import/constants'
import { classifyGopayRow, type ClassifyResult } from '@/lib/wallet-import/classify'
import { mergeGopayRows, parseGopayIndexTsv, parseGopayMethodTsv } from '@/lib/wallet-import/parse-gopay'
import { collectLegCandidates, type MatchableCashFlow } from '@/lib/wallet-import/match'
import {
  balanceAccountFromRow,
  evaluateBalanceImpact,
  type BalanceAccountInfo,
  type UnitBalanceAccountInfo,
} from '@/lib/wallet-import/balance-impact'
import {
  changeMappingInputSchema,
  commitPayloadSchema,
  evidenceInputSchema,
  linkIdsSchema,
  listRecordsInputSchema,
  mappingListSchema,
  previewInputSchema,
  unitLedgerInputSchema,
  updateRecordInputSchema,
} from '@/lib/wallet-import/schema'

const CACHE_PATHS = ['/', '/accounts', '/transactions', '/import', '/add']
const FETCH_PAGE_SIZE = 500
const UNIT_LEDGER_PAGE_SIZE = 100
const MAX_COMMIT_PAYLOAD_CHARS = 1_000_000
const CASH_FLOW_READ_BATCH = 50

const deleteMappingInputSchema = z
  .object({
    kind: z.enum(['account', 'topup_source', 'merchant_category']),
    key: z.string().trim().min(1).max(200),
  })
  .strict()

function validationError(error: z.ZodError): ActionResponse<never> {
  return {
    success: false,
    error: 'Validation failed',
    fieldErrors: error.flatten().fieldErrors as Record<string, string[]>,
  }
}

async function resolveUserId(): Promise<string | null | undefined> {
  if (isE2EMode()) return null
  const supabase = await createClient()
  const { data } = await supabase.auth.getUser()
  return data.user?.id
}

function sessionError(): ActionResponse<never> {
  return { success: false, error: 'Sesi tidak ditemukan' }
}

function errorCode(error: unknown): string | undefined {
  if (error && typeof error === 'object' && 'code' in error) {
    const code = error.code
    return typeof code === 'string' ? code : undefined
  }
  return undefined
}

function mapRpcError(error: unknown): { message: string; rolledBack: boolean } {
  const message = error instanceof Error ? error.message : ''
  const code = errorCode(error)
  const rolledBack = isRolledBack({ code })
  if (message.includes(WALLET_IMPORT_ERROR_CODES.conflict)) {
    return { message: WALLET_IMPORT_ERROR_CODES.conflict, rolledBack }
  }
  if (message.includes(WALLET_IMPORT_ERROR_CODES.stale)) {
    return { message: WALLET_IMPORT_ERROR_CODES.stale, rolledBack }
  }
  if (message.includes(WALLET_IMPORT_ERROR_CODES.linkInvalid)) {
    return { message: WALLET_IMPORT_ERROR_CODES.linkInvalid, rolledBack }
  }
  if (message.includes(WALLET_IMPORT_ERROR_CODES.transferManagedByImport)) {
    return { message: WALLET_IMPORT_ERROR_CODES.transferManagedByImport, rolledBack }
  }
  return { message: message || 'Gagal menyimpan catatan impor', rolledBack }
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  const record = value as Record<string, unknown>
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`)
    .join(',')}}`
}

function normalizeMappings(mappings: Mapping[]): Mapping[] {
  const deduped = new Map<string, Mapping>()
  for (const mapping of mappings) {
    const key = normalizeMappingKey(mapping.key)
    if (!key) continue
    deduped.set(`${mapping.kind}:${key}`, {
      ...mapping,
      source: mapping.source ?? 'gopay',
      key,
      accountId: mapping.accountId ?? null,
      mainCategory: mapping.mainCategory?.trim() || null,
      subCategory: mapping.subCategory?.trim() || null,
    })
  }
  return [...deduped.values()]
}

function canonicalDate(value: string | null | undefined): string | null {
  if (!value) return null
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date.toISOString()
}

function rawConflicts(existingRaw: PreviewItem['raw'], incomingRaw: PreviewItem['raw']): boolean {
  if (
    existingRaw.cancelled !== incomingRaw.cancelled &&
    existingRaw.cancelled !== undefined &&
    incomingRaw.cancelled !== undefined
  ) {
    return true
  }
  for (const field of ['occurredAt', 'title', 'method'] as const) {
    const a = String(existingRaw[field] ?? '').trim()
    const b = String(incomingRaw[field] ?? '').trim()
    if (a && b && a !== b) return true
  }
  for (const field of ['nominal', 'total'] as const) {
    const a = existingRaw[field]
    const b = incomingRaw[field]
    if (a !== null && a !== undefined && b !== null && b !== undefined && Number(a) !== Number(b)) {
      return true
    }
  }
  return false
}

function hasOwn<T extends object>(value: T, key: PropertyKey): boolean {
  return Object.prototype.hasOwnProperty.call(value, key)
}

/**
 * An exact re-commit of an owned record must reach the RPC so it reports
 * `replayed` even when statement candidates now exist. Changed content stays
 * behind the statement-match guard.
 */
async function isExactReplay(
  userId: string | null,
  raw: PreviewItem['raw'],
  overrides: Overrides,
  fileSha256: string | null
): Promise<boolean> {
  const externalId = raw.externalId?.trim() || null
  const sha = fileSha256?.trim().toLowerCase() || null
  if (!externalId && !sha) return false
  const records = await getWalletImportRepository().listAllRecords(userId)
  const matches = records.filter(
    (record) =>
      (externalId !== null && record.externalId === externalId) ||
      (sha !== null && record.fileSha256 === sha)
  )
  if (matches.length !== 1) return false
  const existing = matches[0]
  return (
    existing.status === 'posted' &&
    stableStringify(existing.raw) === stableStringify(raw) &&
    stableStringify(existing.overrides) === stableStringify(overrides)
  )
}

/**
 * A posted row that matches an existing bank statement row must decide each
 * unmatched IDR leg: an explicit link choice (null or id, validated by the RPC)
 * or an unchanged import-created leg needs no resolution; a retained inherited
 * statement link arrives in `links`. Otherwise a matching candidate stays
 * unresolved and must not post as a duplicate through a stale or direct call.
 */
function hasUnresolvedStatementMatch(
  classification: ClassifyResult,
  links: Overrides['links'] | Partial<Record<string, string | null>> | undefined,
  statementRows: MatchableCashFlow[],
  existingLinks: WalletImportLinkRow[] = [],
  previousClassification?: ClassifyResult
): boolean {
  if (classification.status !== 'posted') return false
  const candidatesByLeg = collectLegCandidates(classification.legs, statementRows)
  for (const leg of classification.legs) {
    if (leg.key === 'coins' || leg.unit !== 'IDR') continue
    if (links && hasOwn(links, leg.key)) continue
    if (
      existingLinks.some((link) => link.legKey === leg.key && !link.linkedExisting) &&
      legMatchUnchanged(leg.key, previousClassification, classification)
    ) {
      continue
    }
    if ((candidatesByLeg[leg.key]?.length ?? 0) > 0) return true
  }
  return false
}

function buildRpcLegs(classification: ClassifyResult, overridesLinks: Overrides['links']): WalletImportRpcLeg[] {
  if (classification.status !== 'posted') return []
  const result: WalletImportRpcLeg[] = []
  for (const leg of classification.legs) {
    if (leg.key === 'coins' || leg.unit !== 'IDR') continue
    if (!leg.accountId) {
      throw new Error('unmapped_account')
    }
    const rpcLeg: WalletImportRpcLeg = {
      key: leg.key,
      kind: leg.kind,
      accountId: leg.accountId,
      direction: leg.direction,
      amount: leg.amount,
      date: leg.date,
      description: leg.description,
    }
    if (leg.mainCategoryExplicit) rpcLeg.mainCategory = leg.mainCategory
    if (leg.subCategoryExplicit) rpcLeg.subCategory = leg.subCategory
    if (overridesLinks && hasOwn(overridesLinks, leg.key)) {
      rpcLeg.linkCashFlowId = overridesLinks[leg.key] ?? null
    }
    result.push(rpcLeg)
  }
  return result
}

function buildRpcUnitEntry(classification: ClassifyResult): WalletImportRpcUnitEntry | null {
  if (classification.status !== 'posted' || !classification.unitEntry) return null
  if (!classification.unitEntry.unitAccountId) {
    throw new Error('unit_account_required')
  }
  return {
    unitAccountId: classification.unitEntry.unitAccountId,
    amount: classification.unitEntry.amount,
    occurredAt: classification.unitEntry.occurredAt,
    description: classification.unitEntry.description,
  }
}

function classificationDate(overrides: Overrides, raw: PreviewItem['raw']): string | null {
  return canonicalDate(overrides.occurredAt) ?? canonicalDate(raw.occurredAt)
}

function legMatchUnchanged(
  key: LegKey,
  previousClassification: ClassifyResult | undefined,
  nextClassification: ClassifyResult
): boolean {
  if (!previousClassification) return false
  const previousLeg = previousClassification.legs.find((leg) => leg.key === key)
  const nextLeg = nextClassification.legs.find((leg) => leg.key === key)
  if (!previousLeg || !nextLeg || nextLeg.kind === 'refund') return false
  if (!previousLeg.accountId || previousLeg.accountId !== nextLeg.accountId) return false
  if (previousLeg.direction !== nextLeg.direction || previousLeg.amount !== nextLeg.amount) return false
  if (!previousLeg.date || !nextLeg.date) return false
  // The linked statement row was within one Jakarta day of the previous leg.
  // Only the same Jakarta day guarantees the RPC still accepts it for the next leg.
  const previousDay = jakartaDateKey(previousLeg.date)
  const nextDay = jakartaDateKey(nextLeg.date)
  return previousDay !== null && nextDay !== null && previousDay === nextDay
}

function balanceLinksForLegs(
  links: Overrides['links'],
  existingLinks?: WalletImportLinkRow[],
  previousClassification?: ClassifyResult,
  nextClassification?: ClassifyResult
): Partial<Record<string, string | null>> {
  const result: Partial<Record<string, string | null>> = {}
  for (const key of ['spend:1', 'spend:2', 'income', 'refund', 'transfer_out', 'transfer_in', 'fee'] as const) {
    if (links && hasOwn(links, key)) {
      result[key] = links[key] ?? null
    } else if (existingLinks && nextClassification) {
      const existing = existingLinks.find((link) => link.legKey === key)
      if (
        existing?.linkedExisting &&
        legMatchUnchanged(key, previousClassification, nextClassification)
      ) {
        result[key] = existing.cashFlowId
      }
    }
  }
  return result
}

async function loadLinkedCashFlows(
  links: WalletImportLinkRow[]
): Promise<Map<string, Tables<'cash_flow'>>> {
  const repo = getCashFlowRepository()
  const rows = new Map<string, Tables<'cash_flow'>>()
  for (let offset = 0; offset < links.length; offset += CASH_FLOW_READ_BATCH) {
    const batch = await Promise.all(
      links.slice(offset, offset + CASH_FLOW_READ_BATCH).map((link) => repo.findById(link.cashFlowId))
    )
    for (const row of batch) {
      if (row) rows.set(row.id, row)
    }
  }
  return rows
}

/**
 * Saved mappings can be ahead of what a record has posted, so the accounts of
 * already-posted legs come from their cash flow rows, not from the mappings.
 */
function withPostedAccounts(
  classification: ClassifyResult,
  recordLinks: WalletImportLinkRow[],
  rows: Map<string, Tables<'cash_flow'>>
): ClassifyResult {
  return {
    ...classification,
    legs: classification.legs.map((leg) => {
      const link = recordLinks.find((item) => item.legKey === leg.key)
      return link ? { ...leg, accountId: rows.get(link.cashFlowId)?.account_id ?? null } : leg
    }),
  }
}

function postedStateDiffers(
  record: WalletImportRecordRow,
  target: ClassifyResult,
  recordLinks: WalletImportLinkRow[],
  rows: Map<string, Tables<'cash_flow'>>
): boolean {
  if (record.status !== target.status) return true
  if (target.status !== 'posted') {
    return stableStringify([...record.reviewReasons].sort()) !== stableStringify([...target.reasons].sort())
  }
  const legs = target.legs.filter((leg) => leg.unit === 'IDR')
  if (legs.length !== recordLinks.length) return true
  return legs.some((leg) => {
    const link = recordLinks.find((item) => item.legKey === leg.key)
    const row = link ? rows.get(link.cashFlowId) : undefined
    return (
      !row ||
      row.account_id !== leg.accountId ||
      (leg.mainCategoryExplicit && row.main_category !== leg.mainCategory) ||
      (leg.subCategoryExplicit && row.sub_category !== leg.subCategory)
    )
  })
}

async function classifyWithUnitAccount(
  userId: string | null,
  raw: PreviewItem['raw'],
  overrides: Overrides,
  mappings: Mapping[],
  options: { allowCreate: boolean }
): Promise<{ classification: ClassifyResult; unitAccount: UnitAccountBalance | null }> {
  const repo = getWalletImportRepository()
  const units = await repo.listUnitAccounts(userId)
  let unitAccount = units.find((unit) => unit.unitCode === 'GOPAY_COIN') ?? null
  let classification = classifyGopayRow(raw, {
    mappings,
    overrides,
    unitAccountId: unitAccount?.id ?? null,
  })
  if (
    options.allowCreate &&
    classification.status === 'posted' &&
    classification.unitEntry &&
    !classification.unitEntry.unitAccountId
  ) {
    const ensured = await repo.ensureUnitAccount(userId)
    const refreshed = await repo.listUnitAccounts(userId)
    unitAccount =
      refreshed.find((unit) => unit.id === ensured.id) ??
      ({
        id: ensured.id,
        unitCode: 'GOPAY_COIN',
        displayName: 'GoPay Coins',
        openingBalance: 0,
        openingBalanceAt: ensured.openingBalanceAt,
        currentBalance: 0,
      } satisfies UnitAccountBalance)
    classification = classifyGopayRow(raw, {
      mappings,
      overrides,
      unitAccountId: ensured.id,
    })
  }
  return { classification, unitAccount }
}

async function isHistoryBlocked(
  classification: ClassifyResult,
  links: Partial<Record<string, string | null>>,
  unitAccount: UnitAccountBalance | null,
  preloadedAccounts?: BalanceAccountInfo[]
): Promise<boolean> {
  const balanceAccounts =
    preloadedAccounts ??
    (await getAccountRepository().findAllWithBalance({ status: 'all' })).map((account) =>
      balanceAccountFromRow({
        id: account.id,
        displayName: account.display_name,
        balanceAsOf: account.balance_as_of ?? account.opening_balance_at,
        openingBalanceAt: account.opening_balance_at,
        currentBalance: Number(account.current_balance ?? account.opening_balance),
      })
    )
  const unitInfo: UnitBalanceAccountInfo | null = unitAccount
    ? {
        id: unitAccount.id,
        name: unitAccount.displayName,
        openingBalanceAt: unitAccount.openingBalanceAt,
        currentBalance: unitAccount.currentBalance,
      }
    : null
  const result = evaluateBalanceImpact({
    items: [
      {
        outcome: classification.status === 'posted' ? 'post' : classification.outcome,
        legs: classification.legs.filter((leg) => leg.unit === 'IDR'),
        unitEntry: classification.unitEntry,
        links,
      },
    ],
    accounts: balanceAccounts,
    unitAccount: unitInfo,
  })
  return result.historyBlocked
}

function detectImageMime(bytes: Buffer): 'image/png' | 'image/jpeg' | 'image/webp' | null {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png'
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg'
  }
  if (
    bytes.length >= 12 &&
    bytes.subarray(0, 4).toString('ascii') === 'RIFF' &&
    bytes.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp'
  }
  return null
}

function extensionForMime(mime: 'image/png' | 'image/jpeg' | 'image/webp'): string {
  if (mime === 'image/png') return 'png'
  if (mime === 'image/jpeg') return 'jpg'
  return 'webp'
}

// Probing a mapping's value shows whether a record reads that key, even when
// the saved value is a cleared topup_source that plans the same as an absent one.
const MAPPING_PROBE_ACCOUNT_ID = '00000000-0000-4000-8000-000000000000'
const MAPPING_PROBE_CATEGORY = '__wallet_import_probe__'

function probeMapping(mapping: Mapping): Mapping {
  if (mapping.kind === 'merchant_category') {
    const probe = (value: string | null | undefined) =>
      value === MAPPING_PROBE_CATEGORY ? `${MAPPING_PROBE_CATEGORY}_` : MAPPING_PROBE_CATEGORY
    return {
      ...mapping,
      mainCategory: probe(mapping.mainCategory),
      subCategory: probe(mapping.subCategory),
    }
  }
  return {
    ...mapping,
    accountId:
      mapping.accountId === MAPPING_PROBE_ACCOUNT_ID
        ? `${MAPPING_PROBE_ACCOUNT_ID}_`
        : MAPPING_PROBE_ACCOUNT_ID,
  }
}

function classificationPlanKey(classification: ClassifyResult): string {
  return stableStringify({
    status: classification.status,
    reasons: classification.reasons,
    legs: classification.legs
      .map((leg) => ({
        key: leg.key,
        kind: leg.kind,
        accountId: leg.accountId,
        direction: leg.direction,
        amount: leg.amount,
        date: leg.date,
        unit: leg.unit,
        mainCategory: leg.mainCategory,
        subCategory: leg.subCategory,
        description: leg.description,
        mainCategoryExplicit: leg.mainCategoryExplicit,
        subCategoryExplicit: leg.subCategoryExplicit,
      }))
      .sort((a, b) => a.key.localeCompare(b.key)),
    unitEntry: classification.unitEntry
      ? {
          amount: classification.unitEntry.amount,
          occurredAt: classification.unitEntry.occurredAt,
          description: classification.unitEntry.description,
        }
      : null,
  })
}

function buildRpcRecord(
  existing: WalletImportRecordRow | null,
  raw: PreviewItem['raw'],
  overrides: Overrides,
  classification: ClassifyResult,
  fileSha256: string | null,
  evidencePath: string | null
): WalletImportRpcRecord {
  return {
    source: 'gopay',
    externalId: raw.externalId ?? existing?.externalId ?? null,
    fileSha256: fileSha256 ?? existing?.fileSha256 ?? null,
    evidencePath: evidencePath ?? existing?.evidencePath ?? null,
    raw,
    overrides,
    occurredAt: classificationDate(overrides, raw) ?? existing?.occurredAt ?? null,
    status: classification.status,
    reviewReasons: classification.reasons,
  }
}

function toCommitResult(response: WalletImportRpcResponse): CommitWalletImportResult {
  return {
    recordId: response.recordId,
    status: response.status,
    result: response.result,
    revision: response.revision,
  }
}

function buildRecordItem(
  record: WalletImportRecordRow,
  links: WalletImportLinkRow[],
  unitEntry: WalletImportUnitEntryRow | undefined,
  classification: ClassifyResult,
  statementRows: MatchableCashFlow[]
): WalletImportRecordItem {
  return {
    id: record.id,
    source: record.source,
    externalId: record.externalId,
    fileSha256: record.fileSha256,
    evidencePath: record.evidencePath,
    raw: record.raw,
    overrides: record.overrides,
    occurredAt: record.occurredAt,
    status: record.status,
    reviewReasons: record.reviewReasons,
    revision: record.revision,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    links: links
      .filter((link) => link.recordId === record.id)
      .map((link) => ({
        legKey: link.legKey,
        cashFlowId: link.cashFlowId,
        linkedExisting: link.linkedExisting,
      }))
      .sort((a, b) => a.legKey.localeCompare(b.legKey)),
    unitEntry: unitEntry
      ? { id: unitEntry.id, amount: unitEntry.amount, occurredAt: unitEntry.occurredAt }
      : null,
    candidates: collectLegCandidates(classification.legs, statementRows),
  }
}

export async function previewWalletImport(
  input: PreviewWalletImportInput
): Promise<ActionResponse<PreviewResult>> {
  const parsed = previewInputSchema.safeParse(input)
  if (!parsed.success) return validationError(parsed.error)
  const data = parsed.data
  if (
    Buffer.byteLength(data.indexTsv, 'utf8') > WALLET_IMPORT_MAX_TSV_BYTES ||
    Buffer.byteLength(data.methodTsv, 'utf8') > WALLET_IMPORT_MAX_TSV_BYTES
  ) {
    return { success: false, error: 'Ukuran file TSV melebihi 1 MB' }
  }
  if (Object.keys(data.overrides ?? {}).length > WALLET_IMPORT_MAX_ROWS) {
    return { success: false, error: 'Jumlah override melebihi 2000 baris' }
  }

  const userId = await resolveUserId()
  if (userId === undefined) return sessionError()
  const repo = getWalletImportRepository()

  try {
    const indexRows = parseGopayIndexTsv(data.indexTsv)
    const methodRows = parseGopayMethodTsv(data.methodTsv)
    if (indexRows.length > WALLET_IMPORT_MAX_ROWS || methodRows.size > WALLET_IMPORT_MAX_ROWS) {
      return { success: false, error: 'Jumlah baris TSV melebihi 2000 baris' }
    }
    if (indexRows.length === 0) {
      return { success: false, error: 'File index TSV tidak berisi baris data' }
    }
    const rawRows = mergeGopayRows(indexRows, methodRows)
    const filesByName = new Map(data.files.map((file) => [file.name, file]))
    const referencedNames = new Set(
      rawRows.map((row) => row.fileName).filter((name): name is string => Boolean(name))
    )
    const unmatchedFiles = data.files
      .map((file) => file.name)
      .filter((name) => !referencedNames.has(name))

    const savedMappings = await repo.listMappings(userId)
    const mappings = normalizeMappings([
      ...savedMappings,
      ...(data.mappings ?? []),
    ])
    const [records, units, statementRows, accounts] = await Promise.all([
      repo.listAllRecords(userId),
      repo.listUnitAccounts(userId),
      repo.listStatementCashFlows(userId),
      getAccountRepository().findAllWithBalance({ status: 'all' }),
    ])
    const unitAccount = units.find((unit) => unit.unitCode === 'GOPAY_COIN') ?? null
    const recordsByExternalId = new Map<string, WalletImportRecordRow>()
    const recordsBySha = new Map<string, WalletImportRecordRow>()
    for (const record of records) {
      if (record.externalId) recordsByExternalId.set(record.externalId, record)
      if (record.fileSha256) recordsBySha.set(record.fileSha256, record)
    }

    interface ItemContext {
      item: PreviewItem
      classification: ClassifyResult
      explicitLinks: Overrides['links']
      candidates: Partial<Record<PreviewItem['legs'][number]['key'], MatchCandidate[]>>
    }
    const contexts: ItemContext[] = []

    for (const raw of rawRows) {
      const rowKey = String(raw.rowNo)
      const fileMeta = raw.fileName ? filesByName.get(raw.fileName) ?? null : null
      const sha = fileMeta?.sha256 ?? null
      const overrides = data.overrides?.[rowKey] ?? {}
      const externalMatch = raw.externalId ? recordsByExternalId.get(raw.externalId) : undefined
      const shaMatch = sha ? recordsBySha.get(sha) : undefined
      let existing: WalletImportRecordRow | undefined = externalMatch ?? shaMatch
      let conflict = false
      if (externalMatch && shaMatch && externalMatch.id !== shaMatch.id) conflict = true
      if (existing) {
        if (raw.externalId && existing.externalId && raw.externalId !== existing.externalId) {
          conflict = true
        }
        if (sha && existing.fileSha256 && sha !== existing.fileSha256) conflict = true
        if (rawConflicts(existing.raw, raw)) conflict = true
      }
      if (conflict) {
        const emptyClassification: ClassifyResult = {
          status: 'needs_review',
          outcome: 'needs_review',
          reasons: [],
          legs: [],
          unitEntry: null,
        }
        contexts.push({
          item: {
            rowKey,
            raw,
            file: fileMeta,
            outcome: 'conflict',
            reasons: ['wallet_import_conflict'],
            recordId: existing?.id,
            revision: existing?.revision,
            legs: [],
            candidates: {},
            suggestedLinks: {},
          },
          classification: emptyClassification,
          explicitLinks: undefined,
          candidates: {},
        })
        continue
      }

      const classification = classifyGopayRow(raw, {
        mappings,
        overrides,
        unitAccountId: unitAccount?.id ?? null,
      })

      if (!existing && !raw.externalId && !sha) {
        contexts.push({
          item: {
            rowKey,
            raw,
            file: fileMeta,
            outcome: 'invalid',
            reasons: ['missing_file'],
            legs: [],
            candidates: {},
            suggestedLinks: {},
          },
          classification,
          explicitLinks: undefined,
          candidates: {},
        })
        continue
      }

      if (existing) {
        if (existing.status === 'needs_review') {
          const resolved = classification.status === 'posted'
          contexts.push({
            item: {
              rowKey,
              raw,
              file: fileMeta,
              outcome: resolved ? 'post' : classification.outcome,
              reasons: resolved ? [] : classification.reasons,
              recordId: existing.id,
              revision: existing.revision,
              legs: classification.legs,
              candidates: {},
              suggestedLinks: {},
            },
            classification,
            explicitLinks: overrides.links,
            candidates: {},
          })
        } else {
          contexts.push({
            item: {
              rowKey,
              raw,
              file: fileMeta,
              outcome: 'already_imported',
              reasons: [],
              recordId: existing.id,
              revision: existing.revision,
              legs: classification.legs,
              candidates: {},
              suggestedLinks: {},
            },
            classification,
            explicitLinks: undefined,
            candidates: {},
          })
        }
        continue
      }

      contexts.push({
        item: {
          rowKey,
          raw,
          file: fileMeta,
          outcome: classification.outcome,
          reasons: classification.reasons,
          legs: classification.legs,
          candidates: {},
          suggestedLinks: {},
        },
        classification,
        explicitLinks: overrides.links,
        candidates: {},
      })
    }

    // Match candidates across all open items and detect ambiguous matches.
    const occurrences = new Map<string, number>()
    const explicitChoices = new Map<string, number>()
    for (const context of contexts) {
      if (context.item.outcome !== 'post' && context.item.outcome !== 'needs_review') continue
      const candidates = collectLegCandidates(context.classification.legs, statementRows)
      context.candidates = candidates
      for (const list of Object.values(candidates)) {
        for (const candidate of list ?? []) {
          occurrences.set(
            candidate.cashFlowId,
            (occurrences.get(candidate.cashFlowId) ?? 0) + 1
          )
        }
      }
      if (context.explicitLinks) {
        for (const leg of context.classification.legs) {
          if (leg.key === 'coins') continue
          const chosen = context.explicitLinks[leg.key]
          if (chosen) {
            explicitChoices.set(chosen, (explicitChoices.get(chosen) ?? 0) + 1)
          }
        }
      }
    }

    for (const context of contexts) {
      if (context.item.outcome !== 'post' && context.item.outcome !== 'needs_review') continue
      const suggested: Record<string, string> = {}
      let ambiguous = false
      for (const leg of context.classification.legs) {
        if (leg.key === 'coins' || leg.unit !== 'IDR') continue
        const candidates = context.candidates[leg.key] ?? []
        if (candidates.length === 0) {
          if (context.explicitLinks && context.explicitLinks[leg.key]) ambiguous = true
          continue
        }
        const explicitPresent =
          context.explicitLinks !== undefined && hasOwn(context.explicitLinks, leg.key)
        const explicit = explicitPresent ? context.explicitLinks?.[leg.key] : undefined
        if (explicitPresent) {
          if (explicit === null) continue
          if (
            !explicit ||
            !candidates.some((candidate) => candidate.cashFlowId === explicit) ||
            (explicitChoices.get(explicit) ?? 0) > 1
          ) {
            ambiguous = true
            continue
          }
          suggested[leg.key] = explicit
          continue
        }
        if (candidates.length === 1) {
          const candidateId = candidates[0].cashFlowId
          if ((occurrences.get(candidateId) ?? 0) > 1) {
            ambiguous = true
          } else {
            suggested[leg.key] = candidateId
          }
        } else if (candidates.length > 1) {
          ambiguous = true
        }
      }
      context.item.candidates = context.candidates
      context.item.suggestedLinks = suggested
      if (ambiguous) {
        if (context.item.outcome === 'post') context.item.outcome = 'needs_review'
        if (!context.item.reasons.includes('ambiguous_match')) {
          context.item.reasons = [...context.item.reasons, 'ambiguous_match']
        }
      }
    }

    const counts: PreviewCounts = {
      post: 0,
      evidenceOnly: 0,
      needsReview: 0,
      alreadyImported: 0,
      conflict: 0,
      invalid: 0,
    }
    for (const context of contexts) {
      switch (context.item.outcome) {
        case 'post':
          counts.post += 1
          break
        case 'evidence_only':
          counts.evidenceOnly += 1
          break
        case 'needs_review':
          counts.needsReview += 1
          break
        case 'already_imported':
          counts.alreadyImported += 1
          break
        case 'conflict':
          counts.conflict += 1
          break
        case 'invalid':
          counts.invalid += 1
          break
      }
    }

    const balanceInputs = contexts
      .filter((context) => context.item.outcome === 'post')
      .map((context) => ({
        outcome: 'post',
        legs: context.classification.legs,
        unitEntry: context.classification.unitEntry,
        links: {
          ...(context.item.suggestedLinks as Partial<Record<string, string | null>>),
          ...(context.explicitLinks ?? {}),
        },
      }))
    const balance = evaluateBalanceImpact({
      items: balanceInputs,
      accounts: accounts.map((account) =>
        balanceAccountFromRow({
          id: account.id,
          displayName: account.display_name,
          balanceAsOf: account.balance_as_of ?? account.opening_balance_at,
          openingBalanceAt: account.opening_balance_at,
          currentBalance: Number(account.current_balance ?? account.opening_balance),
        })
      ),
      unitAccount: unitAccount
        ? {
            id: unitAccount.id,
            name: unitAccount.displayName,
            openingBalanceAt: unitAccount.openingBalanceAt,
            currentBalance: unitAccount.currentBalance,
          }
        : null,
    })

    return {
      success: true,
      data: {
        items: contexts.map((context) => context.item),
        counts,
        unmatchedFiles,
        warnings: balance.warnings,
        balanceImpact: balance.balanceImpact,
      },
    }
  } catch (error) {
    logError('Error building wallet import preview:', error)
    return { success: false, error: 'Gagal membuat pratinjau impor' }
  }
}

export async function listWalletMappings(): Promise<ActionResponse<Mapping[]>> {
  const userId = await resolveUserId()
  if (userId === undefined) return sessionError()
  try {
    const mappings = await getWalletImportRepository().listMappings(userId)
    return { success: true, data: mappings }
  } catch (error) {
    logError('Error fetching wallet import mappings:', error)
    return { success: false, error: 'Gagal memuat pemetaan' }
  }
}

export async function deleteWalletMapping(input: {
  kind: MappingKind
  key: string
}): Promise<ActionResponse<void>> {
  const parsed = deleteMappingInputSchema.safeParse(input)
  if (!parsed.success) return validationError(parsed.error)
  const userId = await resolveUserId()
  if (userId === undefined) return sessionError()
  try {
    await getWalletImportRepository().deleteMapping(userId, parsed.data)
    return { success: true }
  } catch (error) {
    logError('Error deleting wallet import mapping:', error)
    return { success: false, error: 'Gagal menghapus pemetaan' }
  }
}

export async function saveWalletMappings(
  mappings: Mapping[]
): Promise<ActionResponse<SaveWalletMappingsResult>> {
  const parsed = mappingListSchema.safeParse(mappings)
  if (!parsed.success) return validationError(parsed.error)
  const userId = await resolveUserId()
  if (userId === undefined) return sessionError()
  try {
    const saved = await getWalletImportRepository().saveMappings(
      userId,
      normalizeMappings(parsed.data as Mapping[])
    )
    return { success: true, data: saved }
  } catch (error) {
    logError('Error saving wallet import mappings:', error)
    return { success: false, error: error instanceof Error ? error.message : 'Gagal menyimpan pemetaan' }
  }
}

export async function commitWalletImportRecord(
  formData: FormData
): Promise<ActionResponse<CommitWalletImportResult>> {
  const payloadText = formData.get('payload')
  if (typeof payloadText !== 'string' || payloadText.length === 0) {
    return { success: false, error: 'Payload impor tidak ditemukan' }
  }
  if (payloadText.length > MAX_COMMIT_PAYLOAD_CHARS) {
    return { success: false, error: 'Payload impor terlalu besar' }
  }
  let payloadJson: unknown
  try {
    payloadJson = JSON.parse(payloadText)
  } catch {
    return { success: false, error: 'Payload impor tidak valid' }
  }
  const parsed = commitPayloadSchema.safeParse(payloadJson)
  if (!parsed.success) return validationError(parsed.error)
  const payload = parsed.data as CommitWalletImportPayload
  const fileField = formData.get('file')
  let file: File | null = null
  if (fileField !== null) {
    if (typeof fileField === 'string') {
      return { success: false, error: 'File bukti tidak valid' }
    }
    file = fileField
  }

  let fileBytes: Buffer | null = null
  let detectedMime: 'image/png' | 'image/jpeg' | 'image/webp' | null = null
  let computedSha: string | null = null
  if (file) {
    if (file.size <= 0 || file.size > WALLET_EVIDENCE_MAX_BYTES) {
      return { success: false, error: 'Ukuran file bukti harus maksimal 4 MB' }
    }
    fileBytes = Buffer.from(await file.arrayBuffer())
    detectedMime = detectImageMime(fileBytes)
    if (!detectedMime) {
      return { success: false, error: 'Format file bukti harus PNG, JPEG, atau WebP' }
    }
    if (
      file.type &&
      file.type !== detectedMime &&
      !(file.type === 'image/jpg' && detectedMime === 'image/jpeg') &&
      !(WALLET_EVIDENCE_MIME_TYPES as readonly string[]).includes(file.type)
    ) {
      return { success: false, error: 'Tipe file bukti tidak didukung' }
    }
    computedSha = createHash('sha256').update(fileBytes).digest('hex')
    if (payload.fileSha256 && payload.fileSha256 !== computedSha) {
      return {
        success: false,
        error: 'Sidik jari file tidak cocok dengan isi file yang diunggah',
      }
    }
  }

  if (!file && payload.fileSha256) {
    return {
      success: false,
      error: 'File bukti wajib disertakan untuk memverifikasi sidik jari',
    }
  }
  const fileSha256 = computedSha
  const raw = payload.raw
  if (!raw.externalId && !fileSha256) {
    return { success: false, error: 'Bukti tidak memiliki ID transaksi atau file screenshot' }
  }

  const userId = await resolveUserId()
  if (userId === undefined) return sessionError()
  const ownerId = userId ?? MOCK_USER_ID
  const repo = getWalletImportRepository()

  try {
    const [savedMappings, statementRows] = await Promise.all([
      repo.listMappings(userId),
      repo.listStatementCashFlows(userId),
    ])
    const mappings = normalizeMappings(savedMappings)
    const overridesLinks = payload.overrides.links
    const effectiveLinks: Overrides['links'] = {
      ...(payload.links ?? {}),
      ...(overridesLinks ?? {}),
    }
    const effectiveOverrides: Overrides =
      Object.keys(effectiveLinks).length > 0
        ? { ...payload.overrides, links: effectiveLinks }
        : payload.overrides

    const { classification, unitAccount } = await classifyWithUnitAccount(
      userId,
      raw,
      effectiveOverrides,
      mappings,
      { allowCreate: true }
    )

    if (
      classification.status === 'posted' &&
      classification.legs.some((leg) => leg.unit === 'IDR' && !leg.accountId)
    ) {
      return { success: false, error: 'unmapped_account' }
    }

    if (
      hasUnresolvedStatementMatch(classification, effectiveLinks, statementRows) &&
      !(await isExactReplay(userId, raw, effectiveOverrides, fileSha256))
    ) {
      return { success: false, error: 'ambiguous_match' }
    }

    const balanceLinks = balanceLinksForLegs(effectiveLinks)
    if (await isHistoryBlocked(classification, balanceLinks, unitAccount)) {
      return { success: false, error: WALLET_IMPORT_ERROR_CODES.historyChangesBalance }
    }

    const rpcLegs = buildRpcLegs(classification, effectiveLinks)
    const rpcUnitEntry = buildRpcUnitEntry(classification)

    let evidencePath: string | null = null
    let uploadedCreated = false
    if (file && fileBytes && detectedMime && computedSha) {
      evidencePath = `${ownerId}/gopay/${computedSha}.${extensionForMime(detectedMime)}`
      const upload = await repo.uploadEvidence(
        userId,
        evidencePath,
        fileBytes,
        detectedMime
      )
      uploadedCreated = upload.created
    }

    const rpcRecord = buildRpcRecord(
      null,
      raw,
      effectiveOverrides,
      classification,
      fileSha256,
      evidencePath
    )

    let response: WalletImportRpcResponse
    try {
      response = await repo.postRecord(userId, rpcRecord, rpcLegs, rpcUnitEntry, null)
    } catch (error) {
      const mapped = mapRpcError(error)
      if (mapped.rolledBack && uploadedCreated && evidencePath) {
        try {
          const referenced = await repo.countRecordsByEvidencePath(userId, evidencePath)
          if (referenced === 0) await repo.removeEvidence(userId, evidencePath)
        } catch (cleanupError) {
          logError('Error cleaning up wallet evidence after failed commit:', cleanupError)
        }
      }
      if (!mapped.rolledBack) {
        return {
          success: false,
          error: 'Hasil penyimpanan belum pasti. Coba lanjutkan impor; file bukti dibiarkan.',
          unknownOutcome: true,
        }
      }
      return { success: false, error: mapped.message }
    }

    invalidateCache(CACHE_PATHS)
    return { success: true, data: toCommitResult(response) }
  } catch (error) {
    if (error instanceof Error && error.message === 'unmapped_account') {
      return { success: false, error: 'unmapped_account' }
    }
    logError('Error committing wallet import record:', error)
    return { success: false, error: 'Gagal menyimpan bukti impor' }
  }
}

export async function listWalletImportRecords(
  input?: ListWalletImportRecordsInput
): Promise<ActionResponse<ListWalletImportRecordsResult>> {
  const parsed = listRecordsInputSchema.safeParse(input ?? {})
  if (!parsed.success) return validationError(parsed.error)
  const options = parsed.data
  const userId = await resolveUserId()
  if (userId === undefined) return sessionError()
  const repo = getWalletImportRepository()

  try {
    const [mappings, units, statementRows] = await Promise.all([
      repo.listMappings(userId),
      repo.listUnitAccounts(userId),
      repo.listStatementCashFlows(userId),
    ])
    const unitAccountId = units.find((unit) => unit.unitCode === 'GOPAY_COIN')?.id ?? null
    const buildItem = (
      record: WalletImportRecordRow,
      links: WalletImportLinkRow[],
      entries: WalletImportUnitEntryRow[]
    ) => {
      const classification = classifyGopayRow(record.raw, {
        mappings,
        overrides: record.overrides,
        unitAccountId,
      })
      return buildRecordItem(
        record,
        links,
        entries.find((entry) => entry.recordId === record.id),
        classification,
        statementRows
      )
    }

    if (options.recordId) {
      const record = await repo.getRecordById(userId, options.recordId)
      if (!record) return { success: false, error: 'Catatan impor tidak ditemukan' }
      const [links, entries] = await Promise.all([
        repo.listLinksForRecords(userId, [record.id]),
        repo.listUnitEntriesForRecords(userId, [record.id]),
      ])
      return {
        success: true,
        data: { items: [buildItem(record, links, entries)], nextCursor: null },
      }
    }

    const records: WalletImportRecordRow[] = []
    for (let offset = 0; ; offset += FETCH_PAGE_SIZE) {
      const page = await repo.listRecordsPage(userId, {
        status: options.status,
        offset,
        limit: FETCH_PAGE_SIZE,
      })
      records.push(...page)
      if (page.length < FETCH_PAGE_SIZE) break
    }
    const ids = records.map((record) => record.id)
    const [links, entries] = await Promise.all([
      repo.listLinksForRecords(userId, ids),
      repo.listUnitEntriesForRecords(userId, ids),
    ])
    let items = records.map((record) => buildItem(record, links, entries))
    if (options.hasMatchCandidate) {
      items = items.filter((item) => Object.keys(item.candidates).length > 0)
    }
    const offset = options.cursor ? Number(options.cursor) : 0
    const pageItems = items.slice(offset, offset + WALLET_IMPORT_LIST_PAGE_SIZE)
    const nextCursor =
      offset + WALLET_IMPORT_LIST_PAGE_SIZE < items.length
        ? String(offset + WALLET_IMPORT_LIST_PAGE_SIZE)
        : null
    return { success: true, data: { items: pageItems, nextCursor } }
  } catch (error) {
    logError('Error listing wallet import records:', error)
    return { success: false, error: 'Gagal memuat catatan impor' }
  }
}

export async function updateWalletImportRecord(
  input: UpdateWalletImportRecordInput
): Promise<ActionResponse<UpdateWalletImportRecordResult>> {
  const parsed = updateRecordInputSchema.safeParse(input)
  if (!parsed.success) return validationError(parsed.error)
  const { recordId, expectedRevision, overrides } = parsed.data
  const userId = await resolveUserId()
  if (userId === undefined) return sessionError()
  const repo = getWalletImportRepository()

  try {
    const record = await repo.getRecordById(userId, recordId)
    if (!record) return { success: false, error: 'Catatan impor tidak ditemukan' }
    const [savedMappings, statementRows, existingLinks] = await Promise.all([
      repo.listMappings(userId),
      repo.listStatementCashFlows(userId),
      repo.listLinksForRecords(userId, [recordId]),
    ])
    const mappings = normalizeMappings(savedMappings)
    const { classification, unitAccount } = await classifyWithUnitAccount(
      userId,
      record.raw,
      overrides,
      mappings,
      { allowCreate: true }
    )
    if (
      classification.status === 'posted' &&
      classification.legs.some((leg) => leg.unit === 'IDR' && !leg.accountId)
    ) {
      return { success: false, error: 'unmapped_account' }
    }
    const previousClassification = withPostedAccounts(
      classifyGopayRow(record.raw, {
        mappings,
        overrides: record.overrides,
        unitAccountId: unitAccount?.id ?? null,
      }),
      existingLinks,
      await loadLinkedCashFlows(existingLinks)
    )
    const balanceLinks = balanceLinksForLegs(
      overrides.links,
      existingLinks,
      previousClassification,
      classification
    )
    if (
      hasUnresolvedStatementMatch(
        classification,
        balanceLinks,
        statementRows,
        existingLinks,
        previousClassification
      )
    ) {
      return { success: false, error: 'ambiguous_match' }
    }
    if (await isHistoryBlocked(classification, balanceLinks, unitAccount)) {
      return { success: false, error: WALLET_IMPORT_ERROR_CODES.historyChangesBalance }
    }
    const rpcLegs = buildRpcLegs(classification, overrides.links)
    const rpcUnitEntry = buildRpcUnitEntry(classification)
    const rpcRecord = buildRpcRecord(
      record,
      record.raw,
      overrides,
      classification,
      record.fileSha256,
      record.evidencePath
    )
    let response: WalletImportRpcResponse
    try {
      response = await repo.postRecord(
        userId,
        rpcRecord,
        rpcLegs,
        rpcUnitEntry,
        expectedRevision
      )
    } catch (error) {
      const mapped = mapRpcError(error)
      if (!mapped.rolledBack) {
        return {
          success: false,
          error: 'Hasil penyimpanan belum pasti. Muat ulang catatan sebelum mencoba lagi.',
          unknownOutcome: true,
        }
      }
      return { success: false, error: mapped.message }
    }
    invalidateCache(CACHE_PATHS)
    return { success: true, data: toCommitResult(response) }
  } catch (error) {
    if (error instanceof Error && error.message === 'unmapped_account') {
      return { success: false, error: 'unmapped_account' }
    }
    logError('Error updating wallet import record:', error)
    return { success: false, error: 'Gagal memperbarui catatan impor' }
  }
}

export async function changeWalletMapping(
  input: ChangeWalletMappingInput
): Promise<ActionResponse<ChangeWalletMappingResult>> {
  const parsed = changeMappingInputSchema.safeParse(input)
  if (!parsed.success) return validationError(parsed.error)
  const userId = await resolveUserId()
  if (userId === undefined) return sessionError()
  const repo = getWalletImportRepository()

  try {
    const incoming =
      'mapping' in parsed.data ? [parsed.data.mapping as Mapping] : (parsed.data.mappings as Mapping[])
    const incomingMappings = normalizeMappings(incoming)
    const oldMappings = normalizeMappings(await repo.listMappings(userId))
    const newMappings = normalizeMappings([...oldMappings, ...incomingMappings])
    const records = await repo.listAllRecords(userId)
    const ids = records.map((record) => record.id)
    const [links, units, accounts, statementRows] = await Promise.all([
      repo.listLinksForRecords(userId, ids),
      repo.listUnitAccounts(userId),
      getAccountRepository().findAllWithBalance({ status: 'all' }),
      repo.listStatementCashFlows(userId),
    ])
    const accountIds = new Set(accounts.map((account) => account.id))
    if (incomingMappings.some((mapping) => mapping.accountId && !accountIds.has(mapping.accountId))) {
      throw new Error('wallet import mapping account must belong to the mapping user')
    }
    const mappedAccounts = accounts.map((account) =>
      balanceAccountFromRow({
        id: account.id,
        displayName: account.display_name,
        balanceAsOf: account.balance_as_of ?? account.opening_balance_at,
        openingBalanceAt: account.opening_balance_at,
        currentBalance: Number(account.current_balance ?? account.opening_balance),
      })
    )
    const existingUnit = units.find((unit) => unit.unitCode === 'GOPAY_COIN') ?? null
    const result: ChangeWalletMappingResult = { affected: 0, updated: 0, failed: [] }

    // A record depends on this change when the old mappings or the new ones
    // without the incoming keys plan it differently, when a value probe shows it
    // reads an incoming key, or when it is an unlinked needs_review record whose
    // stored reasons may be stale. The probe still finds records after the key
    // was saved as a cleared topup_source, which plans the same as an absent one.
    const incomingKeys = new Set(incomingMappings.map((mapping) => `${mapping.kind}:${mapping.key}`))
    const otherMappings = newMappings.filter(
      (mapping) => !incomingKeys.has(`${mapping.kind}:${mapping.key}`)
    )
    const probes = incomingMappings.map((incomingMapping) =>
      newMappings.map((mapping) =>
        mapping.kind === incomingMapping.kind && mapping.key === incomingMapping.key
          ? probeMapping(mapping)
          : mapping
      )
    )
    const candidates = records.flatMap((record) => {
      const recordLinks = links.filter((link) => link.recordId === record.id)
      const classify = (mappings: Mapping[]) =>
        classifyGopayRow(record.raw, {
          mappings,
          overrides: record.overrides,
          unitAccountId: existingUnit?.id ?? null,
        })
      const after = classify(newMappings)
      const afterKey = classificationPlanKey(after)
      // Unlinked needs_review rows only hold derived review reasons, and
      // postedStateDiffers skips the ones whose reasons are already current.
      const depends =
        (record.status === 'needs_review' && recordLinks.length === 0) ||
        classificationPlanKey(classify(oldMappings)) !== afterKey ||
        classificationPlanKey(classify(otherMappings)) !== afterKey ||
        probes.some(
          (probedMappings) => classificationPlanKey(classify(probedMappings)) !== afterKey
        )
      return depends ? [{ record, after, recordLinks }] : []
    })
    const postedRows = await loadLinkedCashFlows(candidates.flatMap((item) => item.recordLinks))
    // Saved before applying so later edits use the new mappings; records that fail
    // below stay behind their posted state and are picked up by a re-run.
    if (incomingMappings.length > 0) await repo.saveMappings(userId, incomingMappings)

    for (const { record, after, recordLinks } of candidates) {
      if (!postedStateDiffers(record, after, recordLinks, postedRows)) continue
      result.affected += 1
      try {
        if (
          after.status === 'posted' &&
          after.legs.some((leg) => leg.unit === 'IDR' && !leg.accountId)
        ) {
          result.failed.push({ recordId: record.id, error: 'unmapped_account' })
          continue
        }
        const before = withPostedAccounts(after, recordLinks, postedRows)
        const balanceLinks = balanceLinksForLegs(
          record.overrides.links,
          recordLinks,
          before,
          after
        )
        if (
          hasUnresolvedStatementMatch(
            after,
            balanceLinks,
            statementRows,
            recordLinks,
            before
          )
        ) {
          result.failed.push({ recordId: record.id, error: 'ambiguous_match' })
          continue
        }
        const blocked = await isHistoryBlocked(
          after,
          balanceLinks,
          existingUnit,
          mappedAccounts
        )
        if (blocked) {
          result.failed.push({
            recordId: record.id,
            error: WALLET_IMPORT_ERROR_CODES.historyChangesBalance,
          })
          continue
        }
        const rpcRecord = buildRpcRecord(
          record,
          record.raw,
          record.overrides,
          after,
          record.fileSha256,
          record.evidencePath
        )
        await repo.postRecord(
          userId,
          rpcRecord,
          buildRpcLegs(after, record.overrides.links),
          buildRpcUnitEntry(after),
          record.revision
        )
        result.updated += 1
      } catch (error) {
        const mapped = mapRpcError(error)
        result.failed.push({ recordId: record.id, error: mapped.message })
      }
    }
    if (result.updated > 0) invalidateCache(CACHE_PATHS)
    return { success: true, data: result }
  } catch (error) {
    logError('Error applying wallet import mapping change:', error)
    return { success: false, error: 'Gagal menerapkan perubahan pemetaan' }
  }
}

export async function getWalletEvidenceUrl(
  input: WalletImportEvidenceInput
): Promise<ActionResponse<WalletImportEvidence>> {
  const parsed = evidenceInputSchema.safeParse(input)
  if (!parsed.success) return validationError(parsed.error)
  const userId = await resolveUserId()
  if (userId === undefined) return sessionError()
  const repo = getWalletImportRepository()
  try {
    let evidencePath: string | null = null
    if ('recordId' in parsed.data) {
      const record = await repo.getRecordById(userId, parsed.data.recordId)
      if (!record) return { success: false, error: 'Catatan impor tidak ditemukan' }
      evidencePath = record.evidencePath
    } else {
      evidencePath = await repo.getEvidencePathForCashFlow(userId, parsed.data.cashFlowId)
    }
    if (!evidencePath) {
      return { success: false, error: 'Bukti tidak tersedia untuk transaksi ini' }
    }
    const url = await repo.createEvidenceSignedUrl(userId, evidencePath)
    return { success: true, data: { url } }
  } catch (error) {
    logError('Error creating wallet evidence URL:', error)
    return { success: false, error: 'Gagal memuat tautan bukti' }
  }
}

export async function getUnitAccounts(): Promise<ActionResponse<UnitAccountBalance[]>> {
  const userId = await resolveUserId()
  if (userId === undefined) return sessionError()
  try {
    const units = await getWalletImportRepository().listUnitAccounts(userId)
    return { success: true, data: units }
  } catch (error) {
    logError('Error fetching unit accounts:', error)
    return { success: false, error: 'Gagal memuat akun coin' }
  }
}

export async function listUnitLedger(
  input: ListUnitLedgerInput
): Promise<ActionResponse<ListUnitLedgerResult>> {
  const parsed = unitLedgerInputSchema.safeParse(input)
  if (!parsed.success) return validationError(parsed.error)
  const userId = await resolveUserId()
  if (userId === undefined) return sessionError()
  const offset = parsed.data.cursor ? Number(parsed.data.cursor) : 0
  try {
    const page = await getWalletImportRepository().listUnitLedger(
      userId,
      parsed.data.unitAccountId,
      offset,
      UNIT_LEDGER_PAGE_SIZE
    )
    const items: UnitLedgerEntryItem[] = page.items
    return {
      success: true,
      data: {
        items,
        nextCursor: page.hasMore ? String(offset + UNIT_LEDGER_PAGE_SIZE) : null,
      },
    }
  } catch (error) {
    logError('Error fetching unit ledger:', error)
    return { success: false, error: 'Gagal memuat riwayat coin' }
  }
}

export async function getWalletImportLinksForCashFlows(
  ids: string[]
): Promise<ActionResponse<Record<string, string>>> {
  if (ids.length === 0) return { success: true, data: {} }
  const parsed = linkIdsSchema.safeParse(ids)
  if (!parsed.success) return validationError(parsed.error)
  const userId = await resolveUserId()
  if (userId === undefined) return sessionError()
  try {
    const links = await getWalletImportRepository().findLinksForCashFlows(
      userId,
      parsed.data
    )
    const map: Record<string, string> = {}
    for (const link of links) {
      map[link.cashFlowId] = link.recordId
    }
    return { success: true, data: map }
  } catch (error) {
    logError('Error fetching wallet import links:', error)
    return { success: false, error: 'Gagal memuat tautan impor' }
  }
}

