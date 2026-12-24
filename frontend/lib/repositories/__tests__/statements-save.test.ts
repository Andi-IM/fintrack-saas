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
  return { rpc, upload, remove, storageFrom }
})

const USER_ID = '5c64ceab-d7af-424c-a16d-f7de6e5ace04'
const REQUEST_ID = '11111111-1111-4111-8111-111111111111'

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

import { SupabaseStatementsRepository } from '@/lib/repositories/statements'

function makeFile(): File {
  return new File(['%PDF-1.4'], 'statement.pdf', { type: 'application/pdf' })
}

describe('SupabaseStatementsRepository.save', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.upload.mockResolvedValue({ error: null })
    mocks.remove.mockResolvedValue({ error: null })
    mocks.rpc.mockResolvedValue({
      data: { statement_id: 'stmt-1', created: true },
      error: null,
    })
  })

  it('uploads first, then persists header and items through one RPC call', async () => {
    const repo = new SupabaseStatementsRepository()

    const result = await repo.save({
      accountId: '21111111-1111-4111-8111-111111111111',
      bankName: 'BNI',
      statementPeriod: '2026-10-01' as never,
      openingBalance: 100,
      closingBalance: 90,
      items: [{
        date: '2026-10-02T00:00:00Z',
        name: 'Salary',
        amount: 500,
        type: 'income',
        category: 'Income',
      }],
      file: makeFile(),
      requestId: REQUEST_ID,
    })

    expect(result).toEqual({ id: 'stmt-1' })
    expect(mocks.upload).toHaveBeenCalledTimes(1)
    const uploadedPath = mocks.upload.mock.calls[0][0]
    expect(uploadedPath.startsWith(`${USER_ID}/bni/`)).toBe(true)

    expect(mocks.rpc).toHaveBeenCalledTimes(1)
    expect(mocks.rpc).toHaveBeenCalledWith(
      'save_bank_statement_with_items',
      expect.objectContaining({
        p_user_id: USER_ID,
        p_request_id: REQUEST_ID,
        p_request_fingerprint: expect.stringMatching(/^[0-9a-f]{64}$/),
        p_statement: expect.objectContaining({
          account_id: '21111111-1111-4111-8111-111111111111',
          file_path: uploadedPath,
          statement_period: '2026-10-01',
        }),
        p_items: [expect.objectContaining({
          description: 'Salary',
          amount: 500,
          type: 'income',
        })],
      })
    )
    expect(mocks.remove).not.toHaveBeenCalled()
  })

  it('removes the uploaded object when the RPC fails so no orphan file remains', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: 'insert failed', code: '23514' } })
    const repo = new SupabaseStatementsRepository()

    await expect(
      repo.save({
        accountId: '21111111-1111-4111-8111-111111111111',
        bankName: 'BNI',
        statementPeriod: '2026-10-01' as never,
        openingBalance: 100,
        closingBalance: 90,
        items: [],
        file: makeFile(),
        requestId: REQUEST_ID,
      })
    ).rejects.toThrow('Failed to save statement records')

    const uploadedPath = mocks.upload.mock.calls[0][0]
    expect(mocks.remove).toHaveBeenCalledTimes(1)
    expect(mocks.remove).toHaveBeenCalledWith([uploadedPath])
  })

  it('drops the newly uploaded duplicate object when the RPC returns the committed row', async () => {
    mocks.rpc.mockResolvedValue({
      data: { statement_id: 'stmt-existing', created: false },
      error: null,
    })
    const repo = new SupabaseStatementsRepository()

    const result = await repo.save({
      accountId: '21111111-1111-4111-8111-111111111111',
      bankName: 'BNI',
      statementPeriod: '2026-10-01' as never,
      openingBalance: 100,
      closingBalance: 90,
      items: [],
      file: makeFile(),
      requestId: REQUEST_ID,
    })

    expect(result).toEqual({ id: 'stmt-existing' })
    const uploadedPath = mocks.upload.mock.calls[0][0]
    expect(mocks.storageFrom).toHaveBeenCalledWith('statements')
    expect(mocks.remove).toHaveBeenCalledWith([uploadedPath])
  })

  it('maps an idempotency payload conflict to a clear error and removes the upload', async () => {
    mocks.rpc.mockResolvedValue({
      data: null,
      error: { message: 'request_id was already used with a different payload' },
    })
    const repo = new SupabaseStatementsRepository()

    await expect(
      repo.save({
        accountId: '21111111-1111-4111-8111-111111111111',
        bankName: 'BNI',
        statementPeriod: '2026-10-01' as never,
        openingBalance: 100,
        closingBalance: 90,
        items: [],
        file: makeFile(),
        requestId: REQUEST_ID,
      })
    ).rejects.toThrow('data yang berbeda')
    expect(mocks.remove).toHaveBeenCalledTimes(1)
  })
})
