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
  const remove = vi.fn(
    async (_paths: string[]): Promise<{ error: { message: string } | null }> => ({ error: null })
  )
  const storageFrom = vi.fn((_bucket: string) => ({ upload, remove }))
  const mockDb = {
    receipts: [] as unknown[],
    statements: [] as unknown[],
    statementItems: [] as unknown[],
  }
  return { rpc, upload, remove, storageFrom, mockDb }
})

const USER_ID = '5c64ceab-d7af-424c-a16d-f7de6e5ace04'
const REQUEST_ID = '11111111-1111-4111-8111-111111111111'
const OTHER_REQUEST_ID = '22222222-2222-4222-8222-222222222222'
const ACCOUNT_ID = '33333333-3333-4333-8333-333333333333'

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
    file: new File(['receipt-bytes'], 'receipt.jpg', { type: 'image/jpeg' }),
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
    file: new File(['statement-bytes'], 'statement.pdf', { type: 'application/pdf' }),
    requestId,
  }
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
    ).rejects.toThrow('data yang berbeda')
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

  it('rejects a reused statement requestId with a different payload in a different request', async () => {
    const repo = new FakeStatementRepository()
    await repo.save(makeStatementInput(REQUEST_ID))

    const conflict = await repo
      .save({ ...makeStatementInput(REQUEST_ID), closingBalance: 999 })
      .catch((error: Error) => error)
    expect(conflict).toBeInstanceOf(Error)
    expect((conflict as Error).message).toContain('data yang berbeda')
    expect(mocks.mockDb.statements).toHaveLength(1)

    // A distinct key with the same account/period still hits the period guard.
    await expect(
      repo.save(makeStatementInput(OTHER_REQUEST_ID))
    ).rejects.toThrow('sudah ada')
  })
})

describe('Supabase receipt save atomic RPC + compensation', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.upload.mockResolvedValue({ error: null })
    mocks.remove.mockResolvedValue({ error: null })
  })

  it('removes the uploaded receipt object when the RPC fails', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: 'insert failed', code: '23514' } })
    const repo = new SupabaseReceiptsRepository()

    await expect(repo.save(makeReceiptInput(REQUEST_ID))).rejects.toThrow(
      'Failed to save receipt'
    )

    expect(mocks.upload).toHaveBeenCalledTimes(1)
    const uploadedPath = mocks.upload.mock.calls[0][0]
    expect(uploadedPath.startsWith(`${USER_ID}/`)).toBe(true)
    expect(mocks.remove).toHaveBeenCalledTimes(1)
    expect(mocks.remove).toHaveBeenCalledWith([uploadedPath])
  })

  it('persists header and items in one RPC call and returns the committed receipt', async () => {
    const receipt = {
      id: 'rec-1',
      store_name: 'Warung Makan',
      total_price: 15000,
    }
    mocks.rpc.mockResolvedValue({
      data: { receipt, created: true },
      error: null,
    })
    const repo = new SupabaseReceiptsRepository()

    const result = await repo.save(makeReceiptInput(REQUEST_ID))

    expect(result.id).toBe('rec-1')
    expect(mocks.rpc).toHaveBeenCalledWith(
      'save_receipt_with_items',
      expect.objectContaining({
        p_user_id: USER_ID,
        p_request_id: REQUEST_ID,
        p_request_fingerprint: expect.stringMatching(/^[0-9a-f]{64}$/),
        p_receipt: expect.objectContaining({
          store_name: 'Warung Makan',
          file_path: mocks.upload.mock.calls[0][0],
        }),
        p_items: [{ product_name: 'Nasi', quantity: 1, price: 15000 }],
      })
    )
    expect(mocks.remove).not.toHaveBeenCalled()
  })

  it('removes the duplicate upload when the RPC replays the committed receipt', async () => {
    mocks.rpc.mockResolvedValue({
      data: { receipt: { id: 'rec-existing' }, created: false },
      error: null,
    })
    const repo = new SupabaseReceiptsRepository()

    const result = await repo.save(makeReceiptInput(REQUEST_ID))

    expect(result.id).toBe('rec-existing')
    expect(mocks.remove).toHaveBeenCalledWith([mocks.upload.mock.calls[0][0]])
  })
})

describe('Supabase statement save compensation', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.upload.mockResolvedValue({ error: null })
    mocks.remove.mockResolvedValue({ error: null })
  })

  it('removes the uploaded statement object when the RPC fails', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: 'rpc failed', code: '23514' } })
    const repo = new SupabaseStatementsRepository()

    await expect(repo.save(makeStatementInput(REQUEST_ID))).rejects.toThrow(
      'Failed to save statement records'
    )

    const uploadedPath = mocks.upload.mock.calls[0][0]
    expect(uploadedPath.startsWith(`${USER_ID}/bni/`)).toBe(true)
    expect(mocks.remove).toHaveBeenCalledWith([uploadedPath])
  })
})
