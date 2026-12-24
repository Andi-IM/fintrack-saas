import { beforeEach, describe, expect, it, vi } from 'vitest'

const mockDb = vi.hoisted(() => ({
  statements: [] as any[],
  statementItems: [] as any[],
}))

vi.mock('@/lib/repositories/fs-mock-db', () => ({
  MOCK_USER_ID: '00000000-0000-4000-8000-000000000001',
  readDB: () => mockDb,
  writeDB: () => undefined,
}))

const mockStatementRepo = vi.hoisted(() => ({
  checkExistingForAccount: vi.fn(),
  checkExistingForBank: vi.fn(),
  save: vi.fn(),
  delete: vi.fn(),
  removeFile: vi.fn(),
}))
const mockAccountRepo = vi.hoisted(() => ({ findById: vi.fn() }))

vi.mock('@/lib/repositories/statements', () => ({
  getStatementRepository: () => mockStatementRepo,
}))
vi.mock('@/lib/repositories/accounts', () => ({
  getAccountRepository: () => mockAccountRepo,
}))
vi.mock('@/lib/cache', () => ({ invalidateCache: vi.fn() }))

import { FakeStatementRepository } from '@/lib/repositories/fake-statements'
import { saveBankStatement } from '@/features/bank-statements/actions/statements'

const ACCOUNT_ID = '5c64ceab-d7af-424c-a16d-f7de6e5ace04'
const file = () => new File(['statement'], 'statement.pdf', { type: 'application/pdf' })

describe('FakeStatementRepository.save guards', () => {
  beforeEach(() => {
    mockDb.statements = []
    mockDb.statementItems = []
  })

  it('rejects a statement without an account', async () => {
    const repository = new FakeStatementRepository()
    await expect(
      repository.save({
        accountId: null,
        bankName: 'BNI',
        statementPeriod: '2026-06-01' as never,
        openingBalance: 0,
        closingBalance: 0,
        items: [],
        file: file(),
      })
    ).rejects.toThrow('Akun bank wajib dipilih')
    expect(mockDb.statements).toHaveLength(0)
  })

  it('rejects a second statement for the same account and period', async () => {
    const repository = new FakeStatementRepository()
    const input = {
      accountId: ACCOUNT_ID,
      bankName: 'BNI',
      statementPeriod: '2026-06-01' as never,
      openingBalance: 0,
      closingBalance: 0,
      items: [],
      file: file(),
    }
    await repository.save(input)
    await expect(repository.save(input)).rejects.toThrow('sudah ada')
    expect(mockDb.statements).toHaveLength(1)
  })

  it('allows the same period for a different account', async () => {
    const repository = new FakeStatementRepository()
    const base = {
      bankName: 'BNI',
      statementPeriod: '2026-06-01' as never,
      openingBalance: 0,
      closingBalance: 0,
      items: [],
      file: file(),
    }
    await repository.save({ ...base, accountId: ACCOUNT_ID })
    await repository.save({ ...base, accountId: 'other-account' })
    expect(mockDb.statements).toHaveLength(2)
  })
})

describe('saveBankStatement guards', () => {
  const validSave = {
    requestId: '11111111-1111-4111-8111-111111111111',
    accountId: ACCOUNT_ID,
    bankName: 'BNI',
    statementPeriod: 'Jun 2026',
    openingBalance: 100,
    closingBalance: 200,
    items: [{ date: '2026-06-01', name: 'Salary', amount: 100, type: 'income' as const }],
    file: file(),
  }

  beforeEach(() => {
    vi.clearAllMocks()
    mockAccountRepo.findById.mockResolvedValue({
      id: ACCOUNT_ID,
      type: 'bank',
      status: 'active',
      display_name: 'BNI',
    })
    mockStatementRepo.checkExistingForAccount.mockResolvedValue([])
    mockStatementRepo.save.mockResolvedValue({ id: 'stmt-new' })
  })

  it('rejects a missing accountId with a clear message', async () => {
    const result = await saveBankStatement({ ...validSave, accountId: undefined as never })
    expect(result.success).toBe(false)
    if (!result.success) expect(result.error).toContain('Akun bank wajib dipilih')
    expect(mockStatementRepo.save).not.toHaveBeenCalled()
  })

  it('rejects an empty accountId', async () => {
    const result = await saveBankStatement({ ...validSave, accountId: '' })
    expect(result.success).toBe(false)
    expect(mockStatementRepo.save).not.toHaveBeenCalled()
  })

  it('rejects the same period for the same account', async () => {
    mockStatementRepo.checkExistingForAccount.mockResolvedValue([
      { id: 'existing', statement_period: '2026-06-01', file_path: 'old.pdf' },
    ])
    const result = await saveBankStatement(validSave)
    expect(result.success).toBe(false)
    if (!result.success) expect(result.error).toContain('sudah ada untuk akun ini')
    expect(mockStatementRepo.save).not.toHaveBeenCalled()
    expect(mockStatementRepo.delete).not.toHaveBeenCalled()
  })

  it('saves with the account id when the period is new', async () => {
    const result = await saveBankStatement(validSave)
    expect(result.success).toBe(true)
    expect(mockStatementRepo.save).toHaveBeenCalledWith(
      expect.objectContaining({ accountId: ACCOUNT_ID, statementPeriod: '2026-06-01' })
    )
  })
})
