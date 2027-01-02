import type { ActionResponse } from '@/lib/actions/types'

export type WalletImportSource = 'gopay'
export type WalletImportStatus = 'posted' | 'evidence_only' | 'needs_review'
export type WalletImportDisposition = 'spend' | 'income' | 'transfer' | 'evidence_only'

export type LegKey =
  | 'spend:1'
  | 'spend:2'
  | 'income'
  | 'refund'
  | 'transfer_out'
  | 'transfer_in'
  | 'fee'
  | 'coins'

export type LegKind = 'spend' | 'income' | 'refund' | 'transfer' | 'fee'

export type UnitCode = 'GOPAY_COIN'
export type LegUnit = 'IDR' | 'GOPAY_COIN'

export type PaymentPortion = {
  method: string
  /** Rupiah amount or coin count; 0 when the screenshot/TSV did not expose it. */
  amount: number
}

export type RawRow = {
  rowNo: number
  externalId: string | null
  fileName: string | null
  occurredAt: string | null
  title: string
  nominal: number
  total: number | null
  method: string | null
  portions: PaymentPortion[]
  cancelled: boolean
}

export type FileMeta = {
  name: string
  sha256: string
  size: number
  mime: 'image/png' | 'image/jpeg' | 'image/webp'
}

export type Overrides = {
  disposition?: WalletImportDisposition
  accountId?: string
  counterpartAccountId?: string | null
  viaSource?: string | null
  rupiahAmount?: number
  coinAmount?: number
  occurredAt?: string
  mainCategory?: string
  subCategory?: string
  links?: Partial<Record<LegKey, string | null>>
}

export type MappingKind = 'account' | 'topup_source' | 'merchant_category'

export type Mapping = {
  source?: WalletImportSource
  kind: MappingKind
  key: string
  accountId?: string | null
  mainCategory?: string | null
  subCategory?: string | null
}

export type PreviewLeg = {
  key: LegKey
  kind?: LegKind
  accountId: string | null
  direction: 'in' | 'out'
  amount: number
  date: string | null
  unit: LegUnit
  mainCategory?: string
  subCategory?: string
  description?: string
}

export type MatchCandidate = {
  cashFlowId: string
  date: string
  description: string
}

export type SuggestedLinks = Partial<Record<LegKey, string>>

export type PreviewOutcome =
  | 'post'
  | 'evidence_only'
  | 'needs_review'
  | 'already_imported'
  | 'conflict'
  | 'invalid'

export type PreviewItem = {
  rowKey: string
  raw: RawRow
  file: FileMeta | null
  outcome: PreviewOutcome
  reasons: string[]
  recordId?: string
  revision?: number
  legs: PreviewLeg[]
  candidates: Partial<Record<LegKey, MatchCandidate[]>>
  suggestedLinks: SuggestedLinks
}

export type PreviewWarningCode = 'history_changes_balance' | 'negative_balance'

export type PreviewWarning = {
  code: PreviewWarningCode
  message: string
}

export type BalanceImpactItem = {
  accountId: string | null
  unit: LegUnit
  name: string
  current: number
  delta: number
  projected: number
}

export type PreviewCounts = {
  post: number
  evidenceOnly: number
  needsReview: number
  alreadyImported: number
  conflict: number
  invalid: number
}

export type PreviewResult = {
  items: PreviewItem[]
  counts: PreviewCounts
  unmatchedFiles: string[]
  warnings: PreviewWarning[]
  balanceImpact: BalanceImpactItem[]
}

export type PreviewWalletImportInput = {
  indexTsv: string
  methodTsv: string
  files: FileMeta[]
  mappings?: Mapping[]
  overrides?: Record<string, Overrides>
}

export type WalletImportRpcLeg = {
  key: Exclude<LegKey, 'coins'>
  kind: LegKind
  accountId: string
  direction: 'in' | 'out'
  amount: number
  date: string
  mainCategory?: string
  subCategory?: string
  description: string
  /** Present with null to explicitly detach a previously linked statement row. */
  linkCashFlowId?: string | null
}

export type WalletImportRpcUnitEntry = {
  unitAccountId: string
  amount: number
  occurredAt: string
  description: string
}

export type WalletImportRpcRecord = {
  source: WalletImportSource
  externalId: string | null
  fileSha256: string | null
  evidencePath: string | null
  raw: RawRow
  overrides: Overrides
  occurredAt: string | null
  status: WalletImportStatus
  reviewReasons: string[]
}

export type WalletImportRpcResult = 'created' | 'enriched' | 'resolved' | 'replayed' | 'replaced'

export type WalletImportLink = {
  legKey: LegKey
  cashFlowId: string
  linkedExisting: boolean
}

export type CommitWalletImportPayload = {
  raw: RawRow
  overrides: Overrides
  fileSha256: string | null
  /** Optional classification hints accepted from the preview; the server reclassifies. */
  links?: Partial<Record<LegKey, string | null>>
}

export type CommitWalletImportResult = {
  recordId: string
  status: WalletImportStatus
  result: WalletImportRpcResult
  revision: number
}

export type WalletImportUnitEntry = {
  id: string
  amount: number
  occurredAt: string
}

export type WalletImportRecordItem = {
  id: string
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
  links: WalletImportLink[]
  unitEntry: WalletImportUnitEntry | null
  candidates: Partial<Record<LegKey, MatchCandidate[]>>
}

export type ListWalletImportRecordsInput = {
  status?: WalletImportStatus
  hasMatchCandidate?: boolean
  cursor?: string
  /** Fetch one owned record by id (record detail page). */
  recordId?: string
}

export type ListWalletImportRecordsResult = {
  items: WalletImportRecordItem[]
  nextCursor: string | null
}

export type UpdateWalletImportRecordInput = {
  recordId: string
  expectedRevision: number
  overrides: Overrides
}

export type UpdateWalletImportRecordResult = CommitWalletImportResult

export type ChangeWalletMappingInput =
  | { mapping: Mapping }
  | { mappings: Mapping[] }

export type ChangeWalletMappingResult = {
  affected: number
  updated: number
  failed: { recordId: string; error: string }[]
}

export type WalletImportEvidence = {
  url: string
}

export type WalletImportEvidenceInput =
  | { recordId: string }
  | { cashFlowId: string }

export type SaveWalletMappingsResult = Mapping[]

export type UnitAccountBalance = {
  id: string
  unitCode: UnitCode
  displayName: string
  openingBalance: number
  openingBalanceAt: string
  currentBalance: number
}

export type UnitLedgerEntryItem = {
  id: string
  unitAccountId: string
  amount: number
  occurredAt: string
  description: string | null
  recordId: string
  evidencePath: string | null
  createdAt: string
}

export type ListUnitLedgerInput = {
  unitAccountId: string
  cursor?: string
}

export type ListUnitLedgerResult = {
  items: UnitLedgerEntryItem[]
  nextCursor: string | null
}

export type WalletImportActionResponse<T> = ActionResponse<T>
