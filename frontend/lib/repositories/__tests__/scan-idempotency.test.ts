import { describe, it, expect, vi, beforeEach } from 'vitest'

const mocks = vi.hoisted(() => {
  const rpc = vi.fn()
  const upload = vi.fn(
    async (
      _path: string,
      _buffer: Buffer,
      _options: Record<string, unknown>
    ): Promise<{ error: { message: string } | null }> => ({ error: null })
  )
  const download = vi.fn(
    async (
      _path: string
    ): Promise<{ data: Blob | null; error: { message: string } | null }> => ({
      data: null,
      error: { message: 'not found' },
    })
  )
  const remove = vi.fn(
    async (_paths: string[]): Promise<{ error: { message: string } | null }> => ({ error: null })
  )
  const storageFrom = vi.fn((_bucket: string) => ({ upload, download, remove }))
  const mockDb = {
    receipts: [] as unknown[],
    statements: [] as unknown[],
    statementItems: [] as unknown[],
  }
  return { rpc, upload, download, remove, storageFrom, mockDb }
})

const USER_ID = '5c64ceab-d7af-424c-a16d-f7de6e5ace04'
const REQUEST_ID = '11111111-1111-4111-8111-111111111111'
const OTHER_REQUEST_ID = '22222222-2222-4222-8222-222222222222'
const ACCOUNT_ID = '33333333-3333-4333-8333-333333333333'
const RECEIPT_BYTES = 'receipt-bytes'
const STATEMENT_BYTES = 'statement-bytes'

vi.mock('@/lib/repositories/fs-mock-db', () => ({
  MOCK_USER_ID: '00000000-0000-4000-8000-000000000001',
  readDB: () => mocks.mockDb,
  writeDB: () => undefined,
}))

vi.mock('@/lib/supabase/server', () => ({
  createClient: vi.fn(async () => ({
    auth: {
      getUser: vi.fn(async () => ({
        data: { user: { id: USER_ID } },
        error: null,
      })),
    },
    storage: { from: mocks.storageFrom },
    rpc: mocks.rpc,
  })),
}))

import { FakeReceiptRepository } from '@/lib/repositories/fake-receipts'
import { FakeStatementRepository } from '@/lib/repositories/fake-statements'
import { SupabaseReceiptsRepository } from '@/lib/repositories/receipts'
import { SupabaseStatementsRepository } from '@/lib/repositories/statements'
import {
  AmbiguousSaveError,
  IDEMPOTENCY_CONFLICT_ERROR,
  IDEMPOTENCY_REMOVED_ERROR,
  ScanRequestRemovedError,
} from '@/lib/repositories/scan-idempotency'

function makeReceiptInput(requestId: string) {
  return {
    userId: USER_ID,
    requestId,
    type: 'shopping',
    storeName: 'Warung Makan',
    storeAddress: null,
    date: '2026-12-20T10:00:00Z',
    totalPrice: 15000,
    paymentMethod: 'Cash',
    accountId: null,
    amountPaid: 15000,
    change: 0,
    atmId: null,
    transactionType: null,
    fee: 0,
    bankStatementItemId: null,
    file: new File([RECEIPT_BYTES], 'receipt.jpg', { type: 'image/jpeg' }),
    items: [{ productName: 'Nasi', quantity: 1, price: 15000 }],
  }
}

function makeStatementInput(requestId: string) {
  return {
    accountId: ACCOUNT_ID,
    bankName: 'BNI',
    statementPeriod: '2026-11-01' as never,
    openingBalance: 100,
    closingBalance: 150,
    items: [{
      date: '2026-11-02T00:00:00Z',
      name: 'Salary',
      amount: 50,
      type: 'income',
      category: 'Income',
    }],
    file: new File([STATEMENT_BYTES], 'statement.pdf', { type: 'application/pdf' }),
    requestId,
  }
}

function existingObject(bytes: string) {
  return { data: new Blob([bytes]), error: null }
}

describe('scan save idempotency (fake repositories)', () => {
  beforeEach(() => {
    mocks.mockDb.receipts = []
    mocks.mockDb.statements = []
    mocks.mockDb.statementItems = []
  })

  it('returns the committed receipt for a repeated requestId without inserting twice', async () => {
    const repo = new FakeReceiptRepository()

    const first = await repo.save(makeReceiptInput(REQUEST_ID))
    const second = await repo.save(makeReceiptInput(REQUEST_ID))

    expect(second.id).toBe(first.id)
    expect(mocks.mockDb.receipts).toHaveLength(1)
  })

  it('rejects a reused receipt requestId with a different payload', async () => {
    const repo = new FakeReceiptRepository()
    await repo.save(makeReceiptInput(REQUEST_ID))

    await expect(
      repo.save({ ...makeReceiptInput(REQUEST_ID), storeName: 'Other Store' })
    ).rejects.toThrow(IDEMPOTENCY_CONFLICT_ERROR)
    expect(mocks.mockDb.receipts).toHaveLength(1)
  })

  it('returns the committed statement for a repeated requestId without inserting items twice', async () => {
    const repo = new FakeStatementRepository()

    const first = await repo.save(makeStatementInput(REQUEST_ID))
    const second = await repo.save(makeStatementInput(REQUEST_ID))

    expect(second.id).toBe(first.id)
    expect(mocks.mockDb.statements).toHaveLength(1)
    expect(mocks.mockDb.statementItems).toHaveLength(1)
  })

  it('rejects a reused statement requestId with a different payload without writing', async () => {
    const repo = new FakeStatementRepository()
    await repo.save(makeStatementInput(REQUEST_ID))

    const conflict = await repo
      .save({ ...makeStatementInput(REQUEST_ID), closingBalance: 999 })
      .catch((error: Error) => error)
    expect((conflict as Error).message).toBe(IDEMPOTENCY_CONFLICT_ERROR)
    expect(mocks.mockDb.statements).toHaveLength(1)

    // A distinct key with the same account/period still hits the period guard.
    await expect(
      repo.save(makeStatementInput(OTHER_REQUEST_ID))
    ).rejects.toThrow('sudah ada')
  })
})

describe('Supabase receipt save: staging key and outcome', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.upload.mockResolvedValue({ error: null })
    mocks.download.mockResolvedValue({ data: null, error: { message: 'not found' } })
    mocks.remove.mockResolvedValue({ error: null })
  })

  it('stages the file at the owner and request key without overwrite', async () => {
    mocks.rpc.mockResolvedValue({ data: { receipt: { id: 'rec-1' } }, error: null })
    const repo = new SupabaseReceiptsRepository()

    await repo.save(makeReceiptInput(REQUEST_ID))

    expect(mocks.upload).toHaveBeenCalledWith(
      `${USER_ID}/${REQUEST_ID}`,
      expect.any(Buffer),
      expect.objectContaining({ upsert: false })
    )
    expect(mocks.rpc).toHaveBeenCalledWith(
      'save_receipt_with_items',
      expect.objectContaining({
        p_request_id: REQUEST_ID,
        p_receipt: expect.objectContaining({ file_path: `${USER_ID}/${REQUEST_ID}` }),
      })
    )
    expect(mocks.remove).not.toHaveBeenCalled()
  })

  it('persists header and items in one RPC call and returns the committed receipt', async () => {
    const receipt = { id: 'rec-1', store_name: 'Warung Makan', total_price: 15000 }
    mocks.rpc.mockResolvedValue({ data: { receipt }, error: null })
    const repo = new SupabaseReceiptsRepository()

    const result = await repo.save(makeReceiptInput(REQUEST_ID))

    expect(result.id).toBe('rec-1')
    expect(mocks.rpc).toHaveBeenCalledWith(
      'save_receipt_with_items',
      expect.objectContaining({
        p_user_id: USER_ID,
        p_request_id: REQUEST_ID,
        p_request_fingerprint: expect.stringMatching(/^[0-9a-f]{64}$/),
        p_items: [{ product_name: 'Nasi', quantity: 1, price: 15000 }],
      })
    )
  })

  it('removes the object it created when the RPC fails definitively', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: 'insert failed', code: '23514' } })
    const repo = new SupabaseReceiptsRepository()

    await expect(repo.save(makeReceiptInput(REQUEST_ID))).rejects.toThrow('Failed to save receipt')

    expect(mocks.remove).toHaveBeenCalledWith([`${USER_ID}/${REQUEST_ID}`])
  })

  it('keeps the object and reports an unknown outcome when the RPC fails without a SQLSTATE', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: 'fetch failed' } })
    const repo = new SupabaseReceiptsRepository()

    await expect(repo.save(makeReceiptInput(REQUEST_ID))).rejects.toBeInstanceOf(AmbiguousSaveError)

    expect(mocks.remove).not.toHaveBeenCalled()
  })

  it('reuses an identical staged object on retry and keeps it when the RPC fails definitively', async () => {
    mocks.upload.mockResolvedValue({ error: { message: 'The resource already exists' } })
    mocks.download.mockResolvedValue(existingObject(RECEIPT_BYTES))
    mocks.rpc.mockResolvedValue({ data: null, error: { message: 'insert failed', code: '23514' } })
    const repo = new SupabaseReceiptsRepository()

    await expect(repo.save(makeReceiptInput(REQUEST_ID))).rejects.toThrow('Failed to save receipt')

    expect(mocks.remove).not.toHaveBeenCalled()
  })

  it('rejects different bytes under the same request key before any RPC write', async () => {
    mocks.upload.mockResolvedValue({ error: { message: 'The resource already exists' } })
    mocks.download.mockResolvedValue(existingObject('other-bytes'))
    const repo = new SupabaseReceiptsRepository()

    await expect(repo.save(makeReceiptInput(REQUEST_ID))).rejects.toThrow(IDEMPOTENCY_CONFLICT_ERROR)

    expect(mocks.rpc).not.toHaveBeenCalled()
  })

  it('maps a tombstoned request to the removed-request message', async () => {
    mocks.rpc.mockResolvedValue({
      data: null,
      error: { message: 'request_id was already committed and its receipt was removed', code: '23505' },
    })
    const repo = new SupabaseReceiptsRepository()

    await expect(repo.save(makeReceiptInput(REQUEST_ID))).rejects.toBeInstanceOf(ScanRequestRemovedError)
  })
})

describe('Supabase statement save: staging key and outcome', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.upload.mockResolvedValue({ error: null })
    mocks.download.mockResolvedValue({ data: null, error: { message: 'not found' } })
    mocks.remove.mockResolvedValue({ error: null })
  })

  it('removes the object it created when the RPC fails definitively', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: 'rpc failed', code: '23514' } })
    const repo = new SupabaseStatementsRepository()

    await expect(repo.save(makeStatementInput(REQUEST_ID))).rejects.toThrow(
      'Failed to save statement records'
    )

    expect(mocks.upload.mock.calls[0][0]).toBe(`${USER_ID}/${REQUEST_ID}`)
    expect(mocks.remove).toHaveBeenCalledWith([`${USER_ID}/${REQUEST_ID}`])
  })


  it('maps a tombstoned statement request to the typed removed-request error', async () => {
    mocks.rpc.mockResolvedValue({
      data: null,
      error: { message: 'request_id was already committed and its statement was removed', code: '23505' },
    })
    const repo = new SupabaseStatementsRepository()

    await expect(repo.save(makeStatementInput(REQUEST_ID))).rejects.toBeInstanceOf(ScanRequestRemovedError)
  })
  it('keeps the object when the RPC outcome is unknown', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: 'timeout' } })
    const repo = new SupabaseStatementsRepository()

    await expect(repo.save(makeStatementInput(REQUEST_ID))).rejects.toBeInstanceOf(AmbiguousSaveError)

    expect(mocks.remove).not.toHaveBeenCalled()
  })

  it('keeps a reused identical object when the RPC replays the committed statement', async () => {
    mocks.upload.mockResolvedValue({ error: { message: 'The resource already exists' } })
    mocks.download.mockResolvedValue(existingObject(STATEMENT_BYTES))
    mocks.rpc.mockResolvedValue({ data: { statement_id: 'stmt-existing', created: false }, error: null })
    const repo = new SupabaseStatementsRepository()

    const result = await repo.save(makeStatementInput(REQUEST_ID))

    expect(result.id).toBe('stmt-existing')
    expect(mocks.remove).not.toHaveBeenCalled()
  })
})
