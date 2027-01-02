import { createHash } from 'node:crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const USER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const OTHER_USER_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'

const mockState = vi.hoisted(() => ({
  db: null as Record<string, unknown> | null,
  authUserId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
}))

vi.mock('@/lib/repositories/fs-mock-db', () => ({
  MOCK_USER_ID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  readDB: () => mockState.db,
  writeDB: (db: Record<string, unknown>) => {
    mockState.db = db
  },
  resetDB: vi.fn(),
}))

vi.mock('@/lib/cache', () => ({
  invalidateCache: vi.fn(),
}))

vi.mock('@/lib/e2e-mode', () => ({
  isE2EMode: vi.fn(() => false),
}))

vi.mock('@/lib/supabase/server', () => ({
  createClient: vi.fn(async () => ({
    auth: {
      getUser: vi.fn(async () => ({
        data: { user: mockState.authUserId ? { id: mockState.authUserId } : null },
        error: null,
      })),
    },
  })),
}))

import {
  changeWalletMapping,
  commitWalletImportRecord,
  deleteWalletMapping,
  getUnitAccounts,
  getWalletEvidenceUrl,
  getWalletImportLinksForCashFlows,
  listUnitLedger,
  listWalletImportRecords,
  listWalletMappings,
  previewWalletImport,
  saveWalletMappings,
  updateWalletImportRecord,
} from '@/features/wallet-import/actions/wallet-import'
import { setWalletImportRepository } from '@/lib/repositories/wallet-import'
import { FakeWalletImportRepository } from '@/lib/repositories/fake-wallet-import'
import { setAccountRepository } from '@/lib/repositories/accounts'
import { FakeAccountRepository } from '@/lib/repositories/fake-accounts'
import { setCashFlowRepository } from '@/lib/repositories/cash_flow'
import { FakeCashFlowRepository } from '@/lib/repositories/fake-cash-flow'
import {
  deleteTransfer,
  insertAccount,
  updateAccount,
  updateTransfer,
} from '@/features/accounts/actions/accounts'
import {
  buildGopayFixture,
  testMappings,
  TEST_ACCOUNT_IDS,
} from '@/lib/wallet-import/__tests__/fixtures'
import { mergeGopayRows, parseGopayIndexTsv, parseGopayMethodTsv } from '@/lib/wallet-import/parse-gopay'
import { GOPAY_HISTORY_CUTOFF_ISO } from '@/lib/wallet-import/constants'
import type { RawRow } from '@/features/wallet-import/types'

const fixture = buildGopayFixture()
const rawRows = mergeGopayRows(
  parseGopayIndexTsv(fixture.indexTsv),
  parseGopayMethodTsv(fixture.methodTsv)
)
const rawByNo = new Map(rawRows.map((row) => [row.rowNo, row]))

const PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
])
const PNG_SHA = createHash('sha256').update(PNG_BYTES).digest('hex')

function makeAccount(id: string, displayName: string, openingBalanceAt: string, openingBalance = 0) {
  return {
    id,
    user_id: USER_ID,
    type: 'ewallet',
    institution_name: 'Test',
    display_name: displayName,
    account_last4: null,
    currency: 'IDR',
    ownership: 'own',
    owner_label: null,
    include_in_net_worth: true,
    opening_balance: openingBalance,
    opening_balance_at: openingBalanceAt,
    status: 'active',
    is_default: false,
    sort_order: 0,
    metadata: {},
    created_at: openingBalanceAt,
    updated_at: openingBalanceAt,
  }
}

function seedDb(overrides: Partial<Record<string, unknown>> = {}) {
  mockState.db = {
    cashFlows: [],
    statements: [],
    statementItems: [],
    receipts: [],
    accounts: [
      makeAccount(TEST_ACCOUNT_IDS.gopay, 'GoPay Saldo', GOPAY_HISTORY_CUTOFF_ISO, 1193),
      makeAccount(TEST_ACCOUNT_IDS.jago, 'Jago', GOPAY_HISTORY_CUTOFF_ISO, 0),
      makeAccount(TEST_ACCOUNT_IDS.tabungan, 'Tabungan by Jago', GOPAY_HISTORY_CUTOFF_ISO, 0),
      makeAccount(TEST_ACCOUNT_IDS.kas, 'Kas', GOPAY_HISTORY_CUTOFF_ISO, 0),
      makeAccount(TEST_ACCOUNT_IDS.flip, 'Flip', GOPAY_HISTORY_CUTOFF_ISO, 0),
      makeAccount(TEST_ACCOUNT_IDS.visa, 'VISA', GOPAY_HISTORY_CUTOFF_ISO, 0),
      makeAccount(TEST_ACCOUNT_IDS.bni, 'BNI', GOPAY_HISTORY_CUTOFF_ISO, 0),
    ],
    walletImportRecords: [],
    walletImportLinks: [],
    walletImportMappings: [],
    unitAccounts: [],
    unitLedgerEntries: [],
    walletEvidenceObjects: {},
    ...overrides,
  }
}

function makeFile() {
  return new File([new Uint8Array(PNG_BYTES)], 'evidence.png', { type: 'image/png' })
}

function makeCommitForm(raw: RawRow, overrides = {}, links?: Record<string, string | null>) {
  const form = new FormData()
  const payload: Record<string, unknown> = {
    raw,
    overrides,
    fileSha256: PNG_SHA,
  }
  if (links) payload.links = links
  form.set('payload', JSON.stringify(payload))
  form.set('file', makeFile())
  return form
}

function makeStatementRow(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    created_at: '2024-08-05T05:00:00.000Z',
    date: '2024-08-05T05:00:00.000Z',
    transaction_time: '2024-08-05T05:00:00.000Z',
    income: 0,
    expense: 30_950,
    main_category: 'Kebutuhan (Needs)',
    sub_category: 'Lainnya',
    description: 'Transfer Jago',
    payment_method: 'Jago',
    account_id: TEST_ACCOUNT_IDS.jago,
    counterpart_account_id: null,
    transfer_group_id: null,
    receipt_id: null,
    source_item_id: 'item-1',
    user_id: USER_ID,
    ...overrides,
  }
}

const db = () => mockState.db as Record<string, unknown> & {
  cashFlows: Record<string, unknown>[]
  walletImportRecords: Record<string, unknown>[]
  walletImportLinks: Record<string, unknown>[]
  walletImportMappings: Record<string, unknown>[]
  unitAccounts: Record<string, unknown>[]
  unitLedgerEntries: Record<string, unknown>[]
  walletEvidenceObjects: Record<string, unknown>
}

describe('wallet import server actions', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockState.authUserId = USER_ID
    seedDb()
    setWalletImportRepository(new FakeWalletImportRepository())
    setAccountRepository(new FakeAccountRepository())
    setCashFlowRepository(new FakeCashFlowRepository())
  })

  it('previews the 342-row package without writing anything', async () => {
    const result = await previewWalletImport({
      indexTsv: fixture.indexTsv,
      methodTsv: fixture.methodTsv,
      files: fixture.files,
      mappings: testMappings(),
    })
    expect(result.success).toBe(true)
    if (!result.success) return
    expect(result.data.counts).toEqual({
      post: 328,
      evidenceOnly: 11,
      needsReview: 3,
      alreadyImported: 0,
      conflict: 0,
      invalid: 0,
    })
    expect(result.data.items).toHaveLength(342)
    expect(result.data.unmatchedFiles).toEqual([])
    expect(result.data.balanceImpact).toEqual([])
    expect(result.data.warnings).toEqual([])
    expect(result.data.items.find((item) => item.rowKey === '39')?.reasons).toEqual([
      'coins_split_unknown',
    ])
    expect(result.data.items.find((item) => item.rowKey === '189')?.reasons).toEqual([
      'flagged_review',
    ])
    expect(result.data.items.find((item) => item.rowKey === '327')?.reasons).toEqual([
      'missing_date',
    ])
    expect(db().walletImportRecords).toHaveLength(0)
    expect(db().unitAccounts).toHaveLength(0)
    expect(db().walletEvidenceObjects).toEqual({})
  })

  it('marks a row invalid when it has neither id nor file, and reports unmatched files', async () => {
    const files = fixture.files.filter((file) => !file.name.startsWith('327_'))
    const result = await previewWalletImport({
      indexTsv: fixture.indexTsv,
      methodTsv: fixture.methodTsv,
      files: [...files, { name: 'unrelated.png', sha256: 'f'.repeat(64), size: 10, mime: 'image/png' }],
      mappings: testMappings(),
    })
    expect(result.success).toBe(true)
    if (!result.success) return
    expect(result.data.counts.invalid).toBe(1)
    expect(result.data.items.find((item) => item.rowKey === '327')?.outcome).toBe('invalid')
    expect(result.data.unmatchedFiles).toEqual(['unrelated.png'])
  })

  it('suggests a unique mutation candidate and flags two candidates as ambiguous', async () => {
    const statementRow = {
      id: 'cf-statement-1',
      created_at: '2024-08-05T05:00:00.000Z',
      date: '2024-08-05T05:00:00.000Z',
      transaction_time: '2024-08-05T05:00:00.000Z',
      income: 0,
      expense: 30_950,
      main_category: 'Kebutuhan (Needs)',
      sub_category: 'Lainnya',
      description: 'Transfer Jago',
      payment_method: 'Jago',
      account_id: TEST_ACCOUNT_IDS.jago,
      counterpart_account_id: null,
      transfer_group_id: null,
      receipt_id: null,
      source_item_id: 'item-1',
      user_id: USER_ID,
    }
    seedDb({ cashFlows: [statementRow] })
    const single = await previewWalletImport({
      indexTsv: fixture.indexTsv,
      methodTsv: fixture.methodTsv,
      files: fixture.files,
      mappings: testMappings(),
    })
    expect(single.success).toBe(true)
    if (!single.success) return
    const item105 = single.data.items.find((item) => item.rowKey === '105')
    expect(item105?.candidates['spend:1']?.[0]?.cashFlowId).toBe('cf-statement-1')
    expect(item105?.suggestedLinks['spend:1']).toBe('cf-statement-1')
    expect(item105?.outcome).toBe('post')

    db().cashFlows.push({ ...statementRow, id: 'cf-statement-2', source_item_id: 'item-2' })
    const ambiguous = await previewWalletImport({
      indexTsv: fixture.indexTsv,
      methodTsv: fixture.methodTsv,
      files: fixture.files,
      mappings: testMappings(),
    })
    expect(ambiguous.success).toBe(true)
    if (!ambiguous.success) return
    const ambiguousItem = ambiguous.data.items.find((item) => item.rowKey === '105')
    expect(ambiguousItem?.outcome).toBe('needs_review')
    expect(ambiguousItem?.reasons).toContain('ambiguous_match')
    expect(ambiguousItem?.suggestedLinks['spend:1']).toBeUndefined()
  })

  it('detects an existing record as already_imported and a different raw payload as conflict', async () => {
    await saveWalletMappings(testMappings())
    const raw73 = rawByNo.get(73)!
    const first = await commitWalletImportRecord(makeCommitForm(raw73))
    expect(first.success).toBe(true)
    expect(db().walletImportRecords).toHaveLength(1)

    const filesWithActualSha = fixture.files.map((file) =>
      file.name === '073_evidence.png' ? { ...file, sha256: PNG_SHA } : file
    )
    const again = await previewWalletImport({
      indexTsv: fixture.indexTsv,
      methodTsv: fixture.methodTsv,
      files: filesWithActualSha,
      mappings: testMappings(),
    })
    expect(again.success).toBe(true)
    if (!again.success) return
    expect(again.data.counts.alreadyImported).toBe(1)
    expect(again.data.items.find((item) => item.rowKey === '73')?.outcome).toBe('already_imported')

    const conflictCommit = await commitWalletImportRecord(
      makeCommitForm({ ...raw73, title: 'Different Merchant' })
    )
    expect(conflictCommit.success).toBe(false)
    if (!conflictCommit.success) expect(conflictCommit.error).toBe('wallet_import_conflict')

    const conflictingFilePreview = await previewWalletImport({
      indexTsv: fixture.indexTsv,
      methodTsv: fixture.methodTsv,
      files: fixture.files,
      mappings: testMappings(),
    })
    expect(conflictingFilePreview.success).toBe(true)
    if (!conflictingFilePreview.success) return
    expect(conflictingFilePreview.data.items.find((item) => item.rowKey === '73')?.outcome).toBe(
      'conflict'
    )
  })

  it('commits once, stores evidence, and replays without duplicates', async () => {
    const saved = await saveWalletMappings(testMappings())
    expect(saved.success).toBe(true)
    const raw73 = rawByNo.get(73)!
    const first = await commitWalletImportRecord(makeCommitForm(raw73))
    expect(first.success).toBe(true)
    if (!first.success) return
    expect(first.data).toMatchObject({ result: 'created', status: 'posted', revision: 1 })
    expect(db().walletImportRecords).toHaveLength(1)
    expect(db().cashFlows).toHaveLength(1)
    expect(db().cashFlows[0]).toMatchObject({
      account_id: TEST_ACCOUNT_IDS.gopay,
      expense: 605,
      income: 0,
    })
    expect(Object.keys(db().walletEvidenceObjects)).toEqual([
      `${USER_ID}/gopay/${PNG_SHA}.png`,
    ])

    const replay = await commitWalletImportRecord(makeCommitForm(raw73))
    expect(replay.success).toBe(true)
    if (!replay.success) return
    expect(replay.data).toMatchObject({ result: 'replayed', revision: 1 })
    expect(db().walletImportRecords).toHaveLength(1)
    expect(db().cashFlows).toHaveLength(1)
  })

  it('does not treat a needs_review re-commit as a replay once a statement row matches', async () => {
    const raw73 = rawByNo.get(73)!
    const first = await commitWalletImportRecord(makeCommitForm(raw73))
    expect(first.success).toBe(true)
    if (!first.success) return
    expect(first.data.status).toBe('needs_review')

    await saveWalletMappings(testMappings())
    db().cashFlows.push(
      makeStatementRow('cf-statement-73', {
        date: '2024-06-30T05:35:00.000Z',
        transaction_time: '2024-06-30T05:35:00.000Z',
        expense: 605,
        account_id: TEST_ACCOUNT_IDS.gopay,
      })
    )

    const again = await commitWalletImportRecord(makeCommitForm(raw73))
    expect(again.success).toBe(false)
    if (!again.success) expect(again.error).toBe('ambiguous_match')
    expect(db().cashFlows.map((row) => row.id)).toEqual(['cf-statement-73'])
    expect(db().walletImportRecords).toHaveLength(1)
    expect(db().walletImportRecords[0]).toMatchObject({ status: 'needs_review', revision: 1 })
  })

  it('commits a split proof with a separate coin unit entry, then reports coin balance and history', async () => {
    await saveWalletMappings(testMappings())
    const raw105 = rawByNo.get(105)!
    const result = await commitWalletImportRecord(makeCommitForm(raw105))
    expect(result.success).toBe(true)
    expect(db().cashFlows).toHaveLength(1)
    expect(db().cashFlows[0]).toMatchObject({
      account_id: TEST_ACCOUNT_IDS.jago,
      expense: 30_950,
    })
    expect(db().unitAccounts).toHaveLength(1)
    expect(db().unitAccounts[0]).toMatchObject({
      unit_code: 'GOPAY_COIN',
      opening_balance_at: GOPAY_HISTORY_CUTOFF_ISO,
    })
    expect(db().unitLedgerEntries).toHaveLength(1)
    expect(db().unitLedgerEntries[0]).toMatchObject({ amount: -50 })

    const accounts = await getUnitAccounts()
    expect(accounts.success).toBe(true)
    if (!accounts.success) return
    expect(accounts.data).toHaveLength(1)
    expect(accounts.data[0].currentBalance).toBe(0)

    const ledger = await listUnitLedger({ unitAccountId: accounts.data[0].id })
    expect(ledger.success).toBe(true)
    if (!ledger.success) return
    expect(ledger.data.items).toHaveLength(1)
    expect(ledger.data.items[0]).toMatchObject({
      amount: -50,
      recordId: (result.success ? result.data.recordId : ''),
    })
    expect(ledger.data.items[0].evidencePath).toBe(`${USER_ID}/gopay/${PNG_SHA}.png`)
  })

  it('keeps the uploaded object after a rolled-back RPC error and on unknown outcome', async () => {
    await saveWalletMappings(testMappings())
    const repo = new FakeWalletImportRepository()
    setWalletImportRepository(repo)
    const raw73 = rawByNo.get(73)!
    const postSpy = vi.spyOn(repo, 'postRecord')
    postSpy.mockRejectedValueOnce(
      Object.assign(new Error('wallet_import_link_invalid'), { code: 'P0001' })
    )
    const failed = await commitWalletImportRecord(makeCommitForm(raw73))
    expect(failed.success).toBe(false)
    if (!failed.success) expect(failed.error).toBe('wallet_import_link_invalid')
    expect(Object.keys(db().walletEvidenceObjects)).toEqual([`${USER_ID}/gopay/${PNG_SHA}.png`])

    postSpy.mockRejectedValueOnce(new Error('network down'))
    const unknown = await commitWalletImportRecord(makeCommitForm(raw73))
    expect(unknown.success).toBe(false)
    if (!unknown.success) expect(unknown.unknownOutcome).toBe(true)
    expect(Object.keys(db().walletEvidenceObjects)).toHaveLength(1)
  })

  it('keeps the shared object when one of two concurrent commits of a file rolls back', async () => {
    await saveWalletMappings(testMappings())
    const repo = new FakeWalletImportRepository()
    setWalletImportRepository(repo)
    const raw73 = rawByNo.get(73)!
    const aAtPost = Promise.withResolvers<void>()
    const bAtPost = Promise.withResolvers<void>()
    const failA = Promise.withResolvers<void>()
    const releaseB = Promise.withResolvers<void>()
    const realPost = repo.postRecord.bind(repo)
    vi.spyOn(repo, 'postRecord')
      .mockImplementationOnce(async () => {
        aAtPost.resolve()
        await failA.promise
        throw Object.assign(new Error('wallet_import_link_invalid'), { code: 'P0001' })
      })
      .mockImplementationOnce(async (...args) => {
        bAtPost.resolve()
        await releaseB.promise
        return realPost(...args)
      })

    const commitA = commitWalletImportRecord(makeCommitForm(raw73))
    await aAtPost.promise
    const commitB = commitWalletImportRecord(makeCommitForm(raw73))
    await bAtPost.promise
    failA.resolve()
    const a = await commitA
    releaseB.resolve()
    const b = await commitB

    expect(a.success).toBe(false)
    expect(b.success).toBe(true)
    expect(db().walletImportRecords).toHaveLength(1)
    const evidencePath = `${USER_ID}/gopay/${PNG_SHA}.png`
    expect(db().walletImportRecords[0].evidence_path).toBe(evidencePath)
    expect(Object.keys(db().walletEvidenceObjects)).toContain(evidencePath)
  })

  it('rejects bad file magic bytes, sha mismatch and history-changing commits', async () => {
    await saveWalletMappings(testMappings())
    const raw73 = rawByNo.get(73)!
    const badMagicForm = new FormData()
    badMagicForm.set(
      'payload',
      JSON.stringify({ raw: raw73, overrides: {}, fileSha256: PNG_SHA })
    )
    badMagicForm.set('file', new File(['not an image'], 'bad.png', { type: 'image/png' }))
    const badMagic = await commitWalletImportRecord(badMagicForm)
    expect(badMagic.success).toBe(false)

    const mismatchForm = new FormData()
    mismatchForm.set(
      'payload',
      JSON.stringify({ raw: raw73, overrides: {}, fileSha256: '0'.repeat(64) })
    )
    mismatchForm.set('file', makeFile())
    const mismatch = await commitWalletImportRecord(mismatchForm)
    expect(mismatch.success).toBe(false)

    seedDb({
      accounts: [
        makeAccount(TEST_ACCOUNT_IDS.gopay, 'GoPay Saldo', '2024-01-01T00:00:00.000Z', 1000),
        makeAccount(TEST_ACCOUNT_IDS.jago, 'Jago', GOPAY_HISTORY_CUTOFF_ISO, 0),
        makeAccount(TEST_ACCOUNT_IDS.tabungan, 'Tabungan by Jago', GOPAY_HISTORY_CUTOFF_ISO, 0),
        makeAccount(TEST_ACCOUNT_IDS.kas, 'Kas', GOPAY_HISTORY_CUTOFF_ISO, 0),
      ],
    })
    setWalletImportRepository(new FakeWalletImportRepository())
    await saveWalletMappings(testMappings())
    const blocked = await commitWalletImportRecord(makeCommitForm(raw73))
    expect(blocked.success).toBe(false)
    if (!blocked.success) expect(blocked.error).toBe('history_changes_balance')
    expect(db().walletImportRecords).toHaveLength(0)
    expect(db().walletEvidenceObjects).toEqual({})
  })

  it('resolves 039 via update with optimistic revision and rejects stale revisions', async () => {
    await saveWalletMappings(testMappings())
    const raw39 = rawByNo.get(39)!
    const created = await commitWalletImportRecord(makeCommitForm(raw39))
    expect(created.success).toBe(true)
    if (!created.success) return
    expect(created.data.status).toBe('needs_review')
    expect(db().cashFlows).toHaveLength(0)
    expect(db().unitLedgerEntries).toHaveLength(0)

    const updated = await updateWalletImportRecord({
      recordId: created.data.recordId,
      expectedRevision: 1,
      overrides: { rupiahAmount: 100_000 },
    })
    expect(updated.success).toBe(true)
    if (!updated.success) return
    expect(updated.data).toMatchObject({ status: 'posted', revision: 2, result: 'replaced' })
    expect(db().cashFlows).toHaveLength(1)
    expect(db().cashFlows[0]).toMatchObject({ expense: 100_000, account_id: TEST_ACCOUNT_IDS.gopay })
    expect(db().unitLedgerEntries).toHaveLength(1)
    expect(db().unitLedgerEntries[0]).toMatchObject({ amount: -1_500 })

    const stale = await updateWalletImportRecord({
      recordId: created.data.recordId,
      expectedRevision: 1,
      overrides: { rupiahAmount: 90_000 },
    })
    expect(stale.success).toBe(false)
    if (!stale.success) expect(stale.error).toBe('wallet_import_stale')
  })

  it('links an existing statement row, preserves its date, and restores prior on unlink', async () => {
    const linkedCashFlowId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
    const statementRow = {
      id: linkedCashFlowId,
      created_at: '2024-08-05T05:00:00.000Z',
      date: '2024-08-05T05:00:00.000Z',
      transaction_time: '2024-08-05T05:00:00.000Z',
      income: 0,
      expense: 30_950,
      main_category: 'Kebutuhan (Needs)',
      sub_category: 'Lainnya',
      description: 'Statement row',
      payment_method: 'Jago',
      account_id: TEST_ACCOUNT_IDS.jago,
      counterpart_account_id: null,
      transfer_group_id: null,
      receipt_id: null,
      source_item_id: 'item-105',
      user_id: USER_ID,
    }
    seedDb({ cashFlows: [statementRow] })
    await saveWalletMappings([
      ...testMappings(),
      {
        kind: 'merchant_category',
        key: 'merchant 105',
        mainCategory: 'Keinginan (Wants)',
        subCategory: 'Hiburan',
      },
    ])
    const raw105 = rawByNo.get(105)!
    const committed = await commitWalletImportRecord(
      makeCommitForm(raw105, {}, { 'spend:1': linkedCashFlowId })
    )
    expect(committed.success).toBe(true)
    if (!committed.success) return
    expect(db().cashFlows).toHaveLength(1)
    expect(db().cashFlows[0]).toMatchObject({
      id: linkedCashFlowId,
      date: '2024-08-05T05:00:00.000Z',
      main_category: 'Keinginan (Wants)',
      sub_category: 'Hiburan',
    })
    expect(db().walletImportLinks.find((link) => link.leg_key === 'spend:1')).toMatchObject({
      linked_existing: true,
      cash_flow_id: linkedCashFlowId,
    })

    const unlinked = await updateWalletImportRecord({
      recordId: committed.data.recordId,
      expectedRevision: 1,
      overrides: { links: { 'spend:1': null } },
    })
    expect(unlinked.success).toBe(true)
    const original = db().cashFlows.find((row) => row.id === linkedCashFlowId)
    expect(original).toMatchObject({
      main_category: 'Kebutuhan (Needs)',
      sub_category: 'Lainnya',
    })
    expect(db().cashFlows).toHaveLength(2)
  })

  it('blocks committing a posted row when statement matches are ambiguous and unresolved', async () => {
    seedDb({
      cashFlows: [
        makeStatementRow('c1111111-1111-4111-8111-111111111111'),
        makeStatementRow('c2222222-2222-4222-8222-222222222222', {
          source_item_id: 'item-2',
        }),
      ],
    })
    await saveWalletMappings(testMappings())
    const raw105 = rawByNo.get(105)!

    const result = await commitWalletImportRecord(makeCommitForm(raw105))
    expect(result.success).toBe(false)
    if (!result.success) expect(result.error).toBe('ambiguous_match')
    expect(db().walletImportRecords).toHaveLength(0)
    expect(db().cashFlows).toHaveLength(2)
    expect(db().walletEvidenceObjects).toEqual({})
  })

  it('links the chosen candidate when multiple statement matches exist', async () => {
    const linkedId = 'c1111111-1111-4111-8111-111111111111'
    const otherId = 'c2222222-2222-4222-8222-222222222222'
    seedDb({
      cashFlows: [
        makeStatementRow(linkedId),
        makeStatementRow(otherId, { source_item_id: 'item-2' }),
      ],
    })
    await saveWalletMappings(testMappings())
    const raw105 = rawByNo.get(105)!

    const result = await commitWalletImportRecord(
      makeCommitForm(raw105, {}, { 'spend:1': linkedId })
    )
    expect(result.success).toBe(true)
    if (!result.success) return
    expect(result.data.status).toBe('posted')
    expect(db().cashFlows).toHaveLength(2)
    expect(db().cashFlows.every((row) => row.id === linkedId || row.id === otherId)).toBe(true)
    expect(db().walletImportLinks.find((link) => link.leg_key === 'spend:1')).toMatchObject({
      linked_existing: true,
      cash_flow_id: linkedId,
    })
  })

  it('creates a separate row when ambiguous matches are explicitly dismissed with null', async () => {
    const firstId = 'c1111111-1111-4111-8111-111111111111'
    const secondId = 'c2222222-2222-4222-8222-222222222222'
    seedDb({
      cashFlows: [
        makeStatementRow(firstId),
        makeStatementRow(secondId, { source_item_id: 'item-2' }),
      ],
    })
    await saveWalletMappings(testMappings())
    const raw105 = rawByNo.get(105)!

    const result = await commitWalletImportRecord(
      makeCommitForm(raw105, {}, { 'spend:1': null })
    )
    expect(result.success).toBe(true)
    if (!result.success) return
    expect(result.data.status).toBe('posted')
    expect(db().cashFlows).toHaveLength(3)
    const importedRow = db().cashFlows.find((row) => row.id !== firstId && row.id !== secondId)
    expect(importedRow).toMatchObject({
      account_id: TEST_ACCOUNT_IDS.jago,
      expense: 30_950,
    })
    expect(db().walletImportLinks.find((link) => link.leg_key === 'spend:1')).toMatchObject({
      linked_existing: false,
      cash_flow_id: importedRow?.id,
    })
  })

  it('updates an import-created row in place when statement candidates appear later', async () => {
    await saveWalletMappings(testMappings())
    const raw105 = rawByNo.get(105)!
    const created = await commitWalletImportRecord(makeCommitForm(raw105))
    expect(created.success).toBe(true)
    if (!created.success) return
    expect(db().cashFlows).toHaveLength(1)
    const importRowId = db().cashFlows[0].id as string

    const firstStatementId = 'c1111111-1111-4111-8111-111111111111'
    const secondStatementId = 'c2222222-2222-4222-8222-222222222222'
    db().cashFlows.push(
      makeStatementRow(firstStatementId),
      makeStatementRow(secondStatementId, { source_item_id: 'item-2' })
    )

    const updated = await updateWalletImportRecord({
      recordId: created.data.recordId,
      expectedRevision: 1,
      overrides: { mainCategory: 'Keinginan (Wants)', subCategory: 'Hiburan' },
    })
    expect(updated.success).toBe(true)
    if (!updated.success) return
    expect(updated.data).toMatchObject({ status: 'posted', revision: 2, result: 'replaced' })
    expect(db().cashFlows).toHaveLength(3)
    expect(db().cashFlows.find((row) => row.id === importRowId)).toMatchObject({
      account_id: TEST_ACCOUNT_IDS.jago,
      expense: 30_950,
      main_category: 'Keinginan (Wants)',
      sub_category: 'Hiburan',
    })
    expect(db().walletImportLinks.find((link) => link.leg_key === 'spend:1')).toMatchObject({
      linked_existing: false,
      cash_flow_id: importRowId,
    })
  })

  it('rejects changing an import-created leg account when a statement candidate exists there', async () => {
    await saveWalletMappings(testMappings())
    const raw105 = rawByNo.get(105)!
    const created = await commitWalletImportRecord(makeCommitForm(raw105))
    expect(created.success).toBe(true)
    if (!created.success) return
    expect(db().cashFlows).toHaveLength(1)
    const importRowId = db().cashFlows[0].id as string
    expect(db().cashFlows[0]).toMatchObject({ account_id: TEST_ACCOUNT_IDS.jago })

    const occurredAt = raw105.occurredAt ?? '2024-08-05T05:00:00.000Z'
    db().cashFlows.push(
      makeStatementRow('c4444444-4444-4444-8444-444444444444', {
        account_id: TEST_ACCOUNT_IDS.gopay,
        date: occurredAt,
        transaction_time: occurredAt,
        created_at: occurredAt,
        payment_method: 'GoPay Saldo',
        source_item_id: 'item-gopay',
      })
    )

    const updated = await updateWalletImportRecord({
      recordId: created.data.recordId,
      expectedRevision: 1,
      overrides: { accountId: TEST_ACCOUNT_IDS.gopay },
    })
    expect(updated.success).toBe(false)
    if (!updated.success) expect(updated.error).toBe('ambiguous_match')
    expect(db().walletImportRecords[0]).toMatchObject({ status: 'posted', revision: 1 })
    expect(db().cashFlows.find((row) => row.id === importRowId)).toMatchObject({
      account_id: TEST_ACCOUNT_IDS.jago,
    })
    expect(db().cashFlows).toHaveLength(2)
  })

  it('rejects posting a needs_review record when its resolved row matches a statement candidate', async () => {
    await saveWalletMappings(testMappings())
    const raw39 = rawByNo.get(39)!
    const created = await commitWalletImportRecord(makeCommitForm(raw39))
    expect(created.success).toBe(true)
    if (!created.success) return
    expect(created.data.status).toBe('needs_review')
    expect(db().cashFlows).toHaveLength(0)

    const occurredAt = raw39.occurredAt ?? '2024-05-17T13:24:00.000Z'
    db().cashFlows.push(
      makeStatementRow('c5555555-5555-4555-8555-555555555555', {
        account_id: TEST_ACCOUNT_IDS.gopay,
        expense: 100_000,
        income: 0,
        date: occurredAt,
        transaction_time: occurredAt,
        created_at: occurredAt,
        payment_method: 'GoPay Saldo',
        description: 'GoPulsa - Token',
        source_item_id: 'item-gopulsa',
      })
    )

    const updated = await updateWalletImportRecord({
      recordId: created.data.recordId,
      expectedRevision: 1,
      overrides: { rupiahAmount: 100_000 },
    })
    expect(updated.success).toBe(false)
    if (!updated.success) expect(updated.error).toBe('ambiguous_match')
    expect(db().walletImportRecords[0]).toMatchObject({ status: 'needs_review', revision: 1 })
    expect(db().cashFlows).toHaveLength(1)
  })

  it('replays an exact re-commit of a posted record even when candidates now exist', async () => {
    await saveWalletMappings(testMappings())
    const raw105 = rawByNo.get(105)!
    const created = await commitWalletImportRecord(makeCommitForm(raw105))
    expect(created.success).toBe(true)
    if (!created.success) return
    expect(db().cashFlows).toHaveLength(1)
    const importRowId = db().cashFlows[0].id as string

    db().cashFlows.push(
      makeStatementRow('c6666666-6666-4666-8666-666666666666'),
      makeStatementRow('c7777777-7777-4777-8777-777777777777', {
        source_item_id: 'item-2',
      })
    )

    const linkCount = db().walletImportLinks.length
    const unitEntryCount = db().unitLedgerEntries.length

    const recommitted = await commitWalletImportRecord(makeCommitForm(raw105))
    if (!recommitted.success) throw new Error(recommitted.error)
    expect(recommitted.data).toMatchObject({
      recordId: created.data.recordId,
      result: 'replayed',
      revision: 1,
    })
    expect(db().cashFlows).toHaveLength(3)
    expect(db().cashFlows.filter((row) => row.id === importRowId)).toHaveLength(1)
    expect(db().walletImportRecords).toHaveLength(1)
    expect(db().walletImportLinks).toHaveLength(linkCount)
    expect(db().unitLedgerEntries).toHaveLength(unitEntryCount)
  })

  it('stops applying a deleted mapping to preview and commit', async () => {
    await saveWalletMappings(testMappings())
    const preview = () =>
      previewWalletImport({
        indexTsv: fixture.indexTsv,
        methodTsv: fixture.methodTsv,
        files: fixture.files,
        mappings: [],
      })
    const before = await preview()
    if (!before.success) throw new Error(before.error)
    expect(before.data.items.find((item) => item.rowKey === '73')?.outcome).toBe('post')

    const deleted = await deleteWalletMapping({ kind: 'account', key: 'gopay_saldo' })
    expect(deleted.success).toBe(true)

    const listed = await listWalletMappings()
    if (!listed.success) throw new Error(listed.error)
    expect(listed.data.map((mapping) => mapping.key).sort()).toEqual([
      'jago',
      'kas',
      'tabungan_by_jago',
    ])

    const after = await preview()
    if (!after.success) throw new Error(after.error)
    expect(after.data.items.find((item) => item.rowKey === '73')).toMatchObject({
      outcome: 'needs_review',
      reasons: ['unmapped_account'],
    })

    const committed = await commitWalletImportRecord(makeCommitForm(rawByNo.get(73)!))
    if (!committed.success) throw new Error(committed.error)
    expect(committed.data.status).toBe('needs_review')
    expect(db().cashFlows).toHaveLength(0)
  })

  it('drops only the cash review reason when kas is mapped for an unmapped withdrawal', async () => {
    const committed = await commitWalletImportRecord(makeCommitForm(rawByNo.get(261)!))
    if (!committed.success) throw new Error(committed.error)
    expect(db().walletImportRecords[0].review_reasons).toEqual([
      'unmapped_account',
      'unmapped_cash_account',
    ])

    const changed = await changeWalletMapping({
      mapping: { kind: 'account', key: 'kas', accountId: TEST_ACCOUNT_IDS.kas },
    })
    if (!changed.success) throw new Error(changed.error)
    expect(changed.data.failed).toEqual([])

    const listed = await listWalletImportRecords({ status: 'needs_review' })
    if (!listed.success) throw new Error(listed.error)
    expect(listed.data.items.map((item) => item.reviewReasons)).toEqual([['unmapped_account']])
    expect(db().cashFlows).toHaveLength(0)
  })

  it('keeps a linked statement row when another matching candidate exists and links are resent', async () => {
    const linkedId = 'c1111111-1111-4111-8111-111111111111'
    const unlinkedCandidateId = 'c2222222-2222-4222-8222-222222222222'
    seedDb({
      cashFlows: [
        makeStatementRow(linkedId),
        makeStatementRow(unlinkedCandidateId, { source_item_id: 'item-2' }),
      ],
    })
    await saveWalletMappings(testMappings())
    const raw105 = rawByNo.get(105)!
    const committed = await commitWalletImportRecord(
      makeCommitForm(raw105, {}, { 'spend:1': linkedId })
    )
    expect(committed.success).toBe(true)
    if (!committed.success) return

    const updated = await updateWalletImportRecord({
      recordId: committed.data.recordId,
      expectedRevision: 1,
      overrides: { mainCategory: 'Keinginan (Wants)', subCategory: 'Hiburan' },
    })
    expect(updated.success).toBe(true)
    if (!updated.success) return
    expect(updated.data).toMatchObject({ status: 'posted', revision: 2, result: 'replaced' })
    expect(db().cashFlows).toHaveLength(2)
    expect(db().cashFlows.find((row) => row.id === linkedId)).toMatchObject({
      main_category: 'Keinginan (Wants)',
      sub_category: 'Hiburan',
    })
    expect(db().cashFlows.some((row) => row.id === unlinkedCandidateId)).toBe(true)
    expect(db().walletImportLinks.find((link) => link.leg_key === 'spend:1')).toMatchObject({
      linked_existing: true,
      cash_flow_id: linkedId,
    })

    const resent = await updateWalletImportRecord({
      recordId: committed.data.recordId,
      expectedRevision: 2,
      overrides: {
        mainCategory: 'Kebutuhan (Needs)',
        subCategory: 'Lainnya',
        links: { 'spend:1': linkedId },
      },
    })
    expect(resent.success).toBe(true)
    if (!resent.success) return
    expect(resent.data).toMatchObject({ status: 'posted', revision: 3, result: 'replaced' })
    expect(db().cashFlows).toHaveLength(2)
    expect(db().cashFlows.find((row) => row.id === linkedId)).toMatchObject({
      main_category: 'Kebutuhan (Needs)',
      sub_category: 'Lainnya',
    })
    expect(db().walletImportLinks.find((link) => link.leg_key === 'spend:1')).toMatchObject({
      linked_existing: true,
      cash_flow_id: linkedId,
    })
  })

  it('rejects a mapping change that would post an unresolved statement candidate', async () => {
    await saveWalletMappings(testMappings())
    const topup = rawRows.find((row) => row.title === 'GoPay Top Up')!
    const committed = await commitWalletImportRecord(
      makeCommitForm(topup, { viaSource: 'Flip' })
    )
    expect(committed.success).toBe(true)
    if (!committed.success) return
    expect(db().cashFlows).toHaveLength(1)

    const statementId = 'c3333333-3333-4333-8333-333333333333'
    const occurredAt = topup.occurredAt ?? '2024-02-01T01:00:00.000Z'
    db().cashFlows.push(
      makeStatementRow(statementId, {
        account_id: TEST_ACCOUNT_IDS.flip,
        expense: 10_000,
        income: 0,
        date: occurredAt,
        transaction_time: occurredAt,
        created_at: occurredAt,
        payment_method: 'Flip',
        description: 'Flip topup',
        source_item_id: 'item-topup',
      })
    )

    const changed = await changeWalletMapping({
      mapping: { kind: 'topup_source', key: 'Flip', accountId: TEST_ACCOUNT_IDS.flip },
    })
    expect(changed.success).toBe(true)
    if (!changed.success) return
    expect(changed.data.affected).toBe(1)
    expect(changed.data.updated).toBe(0)
    expect(changed.data.failed).toEqual([
      { recordId: committed.data.recordId, error: 'ambiguous_match' },
    ])
    expect(db().cashFlows).toHaveLength(2)
    expect(db().walletImportRecords[0]).toMatchObject({ status: 'posted', revision: 1 })
  })

  it('rejects a client-supplied evidence hash when no file is uploaded', async () => {
    await saveWalletMappings(testMappings())
    const raw73 = rawByNo.get(73)!

    const noExternalIdForm = new FormData()
    noExternalIdForm.set(
      'payload',
      JSON.stringify({
        raw: { ...raw73, externalId: null },
        overrides: {},
        fileSha256: PNG_SHA,
      })
    )
    const rejected = await commitWalletImportRecord(noExternalIdForm)
    expect(rejected.success).toBe(false)
    if (!rejected.success) {
      expect(rejected.error).toBe('File bukti wajib disertakan untuk memverifikasi sidik jari')
    }

    const fabricatedForm = new FormData()
    fabricatedForm.set(
      'payload',
      JSON.stringify({
        raw: raw73,
        overrides: {},
        fileSha256: 'f'.repeat(64),
      })
    )
    const fabricated = await commitWalletImportRecord(fabricatedForm)
    expect(fabricated.success).toBe(false)
    if (!fabricated.success) {
      expect(fabricated.error).toBe('File bukti wajib disertakan untuk memverifikasi sidik jari')
    }
    expect(db().walletImportRecords).toHaveLength(0)
    expect(db().cashFlows).toHaveLength(0)
    expect(db().walletEvidenceObjects).toEqual({})
  })

  it('commits proof without a screenshot when raw has externalId and no file hash', async () => {
    await saveWalletMappings(testMappings())
    const raw73 = rawByNo.get(73)!
    const form = new FormData()
    form.set(
      'payload',
      JSON.stringify({ raw: raw73, overrides: {}, fileSha256: null })
    )

    const result = await commitWalletImportRecord(form)
    expect(result.success).toBe(true)
    if (!result.success) return
    expect(db().walletImportRecords).toHaveLength(1)
    expect(db().walletImportRecords[0]).toMatchObject({
      file_sha256: null,
      evidence_path: null,
    })
    expect(db().walletEvidenceObjects).toEqual({})
  })

  it('changes a mapping from one-sided to two-sided transfer without duplicate rows', async () => {
    await saveWalletMappings(testMappings())
    const topup = rawRows.find((row) => row.title === 'GoPay Top Up')!
    const committed = await commitWalletImportRecord(
      makeCommitForm(topup, { viaSource: 'Flip' })
    )
    expect(committed.success).toBe(true)
    if (!committed.success) return
    expect(db().cashFlows).toHaveLength(1)
    const originalId = db().cashFlows[0].id

    const changed = await changeWalletMapping({
      mapping: { kind: 'topup_source', key: 'Flip', accountId: TEST_ACCOUNT_IDS.flip },
    })
    expect(changed.success).toBe(true)
    if (!changed.success) return
    expect(changed.data).toMatchObject({ affected: 1, updated: 1, failed: [] })
    expect(db().cashFlows).toHaveLength(2)
    expect(db().cashFlows.some((row) => row.id === originalId && row.account_id === TEST_ACCOUNT_IDS.gopay)).toBe(true)
    expect(db().cashFlows.some((row) => row.account_id === TEST_ACCOUNT_IDS.flip && row.expense === 10_000)).toBe(true)

    const repeat = await changeWalletMapping({
      mapping: { kind: 'topup_source', key: 'Flip', accountId: TEST_ACCOUNT_IDS.flip },
    })
    expect(repeat.success).toBe(true)
    if (!repeat.success) return
    expect(repeat.data).toMatchObject({ affected: 0, updated: 0, failed: [] })
    expect(db().cashFlows).toHaveLength(2)
  })

  it('keeps a partially applied mapping change on edit and retries the failed record', async () => {
    await saveWalletMappings(testMappings())
    const topup = rawRows.find((row) => row.title === 'GoPay Top Up')!
    const occurredAt = topup.occurredAt!
    const laterTopup: RawRow = {
      ...topup,
      externalId: `${topup.externalId}-later`,
      occurredAt: new Date(Date.parse(occurredAt) + 30 * 86_400_000).toISOString(),
    }
    const recordIds: string[] = []
    for (const raw of [topup, laterTopup]) {
      const form = new FormData()
      form.set(
        'payload',
        JSON.stringify({ raw, overrides: { viaSource: 'Flip' }, fileSha256: null })
      )
      const committed = await commitWalletImportRecord(form)
      if (!committed.success) throw new Error(committed.error)
      recordIds.push(committed.data.recordId)
    }
    const [blockedId, succeededId] = recordIds

    // An unlinked statement row matching only the first top-up makes its re-post ambiguous.
    const statementId = 'c3333333-3333-4333-8333-333333333333'
    db().cashFlows.push(
      makeStatementRow(statementId, {
        account_id: TEST_ACCOUNT_IDS.flip,
        expense: 10_000,
        date: occurredAt,
        transaction_time: occurredAt,
        created_at: occurredAt,
        payment_method: 'Flip',
        description: 'Flip topup',
        source_item_id: 'item-topup',
      })
    )
    const mapping = { kind: 'topup_source', key: 'Flip', accountId: TEST_ACCOUNT_IDS.flip } as const
    const importedFlipRows = () =>
      db().cashFlows.filter(
        (row) => row.account_id === TEST_ACCOUNT_IDS.flip && row.id !== statementId
      )

    const partial = await changeWalletMapping({ mapping })
    if (!partial.success) throw new Error(partial.error)
    expect(partial.data).toMatchObject({
      updated: 1,
      failed: [{ recordId: blockedId, error: 'ambiguous_match' }],
    })
    expect(importedFlipRows()).toHaveLength(1)

    const edited = await updateWalletImportRecord({
      recordId: succeededId,
      expectedRevision: 2,
      overrides: { viaSource: 'Flip' },
    })
    expect(edited.success).toBe(true)
    expect(importedFlipRows()).toEqual([expect.objectContaining({ expense: 10_000 })])

    db().cashFlows = db().cashFlows.filter((row) => row.id !== statementId)
    const retried = await changeWalletMapping({ mapping })
    if (!retried.success) throw new Error(retried.error)
    expect(retried.data).toMatchObject({ updated: 1, failed: [] })
    expect(importedFlipRows()).toHaveLength(2)
  })

  it('reprocesses a failed topup source removal into a one-sided record on re-run', async () => {
    const repo = new FakeWalletImportRepository()
    setWalletImportRepository(repo)
    const mapping = { kind: 'topup_source', key: 'Flip', accountId: TEST_ACCOUNT_IDS.flip } as const
    await saveWalletMappings([...testMappings(), mapping])
    const topup = rawRows.find((row) => row.title === 'GoPay Top Up')!
    const committed = await commitWalletImportRecord(
      makeCommitForm(topup, { viaSource: 'Flip' })
    )
    if (!committed.success) throw new Error(committed.error)
    expect(db().cashFlows).toHaveLength(2)

    const removal = { mapping: { ...mapping, accountId: null } }
    vi.spyOn(repo, 'postRecord').mockRejectedValueOnce(new Error('temporary failure'))
    const failed = await changeWalletMapping(removal)
    if (!failed.success) throw new Error(failed.error)
    expect(failed.data).toMatchObject({
      affected: 1,
      updated: 0,
      failed: [{ recordId: committed.data.recordId }],
    })
    expect(db().cashFlows).toHaveLength(2)

    const retried = await changeWalletMapping(removal)
    if (!retried.success) throw new Error(retried.error)
    expect(retried.data).toMatchObject({ affected: 1, updated: 1, failed: [] })
    expect(db().cashFlows).toEqual([
      expect.objectContaining({ account_id: TEST_ACCOUNT_IDS.gopay, income: 10_000 }),
    ])
    expect(db().walletImportRecords[0]).toMatchObject({ status: 'posted', revision: 2 })
  })

  it('stores opening-balance-unset in metadata and maps the import transfer guard', async () => {
    const created = await insertAccount({
      type: 'cash',
      display_name: 'Dompet Baru',
      openingBalanceUnset: true,
    })
    expect(created.success).toBe(true)
    if (!created.success) return
    expect(created.data.metadata).toMatchObject({ opening_balance_unset: true })

    const updated = await updateAccount(created.data.id, {
      type: 'cash',
      display_name: 'Dompet Baru',
      openingBalanceUnset: false,
    })
    expect(updated.success).toBe(true)
    if (!updated.success) return
    const metadata = updated.data.metadata as Record<string, unknown>
    expect(metadata.opening_balance_unset).toBeUndefined()

    const transferGroupId = '99999999-9999-4999-8999-999999999999'
    seedDb({
      accounts: [
        makeAccount(TEST_ACCOUNT_IDS.gopay, 'GoPay Saldo', GOPAY_HISTORY_CUTOFF_ISO, 1193),
        makeAccount(TEST_ACCOUNT_IDS.kas, 'Kas', GOPAY_HISTORY_CUTOFF_ISO, 0),
      ],
      cashFlows: [
        {
          id: 'cf-transfer-out',
          created_at: '2027-01-01T00:00:00.000Z',
          date: '2027-01-01T00:00:00.000Z',
          transaction_time: '2027-01-01T00:00:00.000Z',
          income: 0,
          expense: 10000,
          main_category: 'Transfer Antar Akun',
          sub_category: 'Transfer Keluar',
          description: 'Transfer',
          payment_method: 'GoPay Saldo',
          account_id: TEST_ACCOUNT_IDS.gopay,
          counterpart_account_id: TEST_ACCOUNT_IDS.kas,
          transfer_group_id: transferGroupId,
          receipt_id: null,
          source_item_id: null,
          user_id: USER_ID,
        },
      ],
      walletImportLinks: [
        {
          record_id: '90000000-0000-4000-8000-000000000009',
          user_id: USER_ID,
          cash_flow_id: 'cf-transfer-out',
          leg_key: 'transfer_out',
          linked_existing: true,
          prior: null,
          created_at: '2027-01-01T00:00:00.000Z',
        },
      ],
    })
    setWalletImportRepository(new FakeWalletImportRepository())
    setAccountRepository(new FakeAccountRepository())

    const updateBlocked = await updateTransfer(transferGroupId, {
      from_account_id: TEST_ACCOUNT_IDS.gopay,
      to_account_id: TEST_ACCOUNT_IDS.kas,
      amount: 10000,
      date: '2027-01-01T00:00:00.000Z',
      fee: 0,
    })
    expect(updateBlocked.success).toBe(false)
    if (!updateBlocked.success) expect(updateBlocked.error).toBe('transfer_managed_by_import')

    const deleteBlocked = await deleteTransfer(transferGroupId)
    expect(deleteBlocked.success).toBe(false)
    if (!deleteBlocked.success) expect(deleteBlocked.error).toBe('transfer_managed_by_import')
  })

  it('serves evidence URLs only to the owner, resolves cashFlow links, and lists queue records', async () => {
    await saveWalletMappings(testMappings())
    const raw73 = rawByNo.get(73)!
    const committed = await commitWalletImportRecord(makeCommitForm(raw73))
    expect(committed.success).toBe(true)
    if (!committed.success) return
    const cashFlowId = db().cashFlows[0].id as string

    const url = await getWalletEvidenceUrl({ recordId: committed.data.recordId })
    expect(url.success).toBe(true)
    if (url.success) expect(url.data.url).toContain(`${USER_ID}/gopay/`)
    const urlByCashFlow = await getWalletEvidenceUrl({ cashFlowId })
    expect(urlByCashFlow.success).toBe(true)

    const links = await getWalletImportLinksForCashFlows([cashFlowId])
    expect(links.success).toBe(true)
    if (links.success) expect(links.data).toEqual({ [cashFlowId]: committed.data.recordId })

    const listed = await listWalletImportRecords({ status: 'posted' })
    expect(listed.success).toBe(true)
    if (listed.success) {
      expect(listed.data.items).toHaveLength(1)
      expect(listed.data.items[0].evidencePath).toBe(`${USER_ID}/gopay/${PNG_SHA}.png`)
    }

    mockState.authUserId = OTHER_USER_ID
    setWalletImportRepository(new FakeWalletImportRepository())
    const stranger = await getWalletEvidenceUrl({ recordId: committed.data.recordId })
    expect(stranger.success).toBe(false)
  })
})
