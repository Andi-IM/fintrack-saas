import { describe, it, expect, vi, beforeEach } from 'vitest'
import { deleteCashFlow, getCashFlow, getDashboardCashFlow, insertCashFlow, updateCashFlow } from '@/features/cash-flow/actions/cash_flow'
import { setCashFlowRepository } from '@/lib/repositories/cash_flow'
import { Account, AccountRepository, CashFlowRepository } from '@/lib/repositories/types'
import { setAccountRepository } from '@/lib/repositories/accounts'
import { Tables } from '@/lib/database.types'

// Mock next/cache
vi.mock('@/lib/cache', () => ({
  invalidateCache: vi.fn(),
}))

describe('cash_flow server actions', () => {
  let mockRepo: CashFlowRepository
  let mockAccountRepo: AccountRepository
  const jeniusAccount: Account = {
    id: '33333333-3333-4333-8333-333333333333',
    user_id: 'user-1',
    type: 'bank',
    institution_name: 'Jenius',
    display_name: 'Jenius Rupiah',
    account_last4: null,
    currency: 'IDR',
    ownership: 'own',
    owner_label: null,
    include_in_net_worth: true,
    opening_balance: 0,
    opening_balance_at: '2026-01-01T00:00:00.000Z',
    status: 'active',
    is_default: false,
    sort_order: 0,
    metadata: {},
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  }

  beforeEach(() => {
    vi.clearAllMocks()
    mockRepo = {
      findAll: vi.fn(),
      findDashboardEntries: vi.fn(),
      findById: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    }
    setCashFlowRepository(mockRepo)
    mockAccountRepo = {
      findAll: vi.fn().mockResolvedValue([jeniusAccount]),
      findById: vi.fn().mockResolvedValue(jeniusAccount),
      create: vi.fn(),
      update: vi.fn(),
      archive: vi.fn(),
    }
    setAccountRepository(mockAccountRepo)
  })

  describe('getCashFlow', () => {
    it('returns empty array on database error', async () => {
      mockRepo.findAll = vi.fn().mockRejectedValue(new Error('DB connection lost'))
      const result = await getCashFlow()
      expect(result).toEqual({ data: [], count: 0 })
    })

    it('returns data on success', async () => {
      const data = [{ id: '1', description: 'coffee' }] as Tables<'cash_flow'>[]
      mockRepo.findAll = vi.fn().mockResolvedValue({ data, count: 1 })
      const result = await getCashFlow()
      expect(result).toEqual({ data, count: 1 })
    })
  })

  describe('getDashboardCashFlow', () => {
    it('returns empty array on dashboard database error', async () => {
      mockRepo.findDashboardEntries = vi.fn().mockRejectedValue(new Error('DB connection lost'))
      const result = await getDashboardCashFlow({ range: '1M' })
      expect(result).toEqual([])
    })

    it('returns dashboard entries and forwards range', async () => {
      const data = [{ id: '1', date: '2026-07-01', description: 'coffee', main_category: 'Food', income: 0, expense: 10000, payment_method: 'Cash' }]
      mockRepo.findDashboardEntries = vi.fn().mockResolvedValue(data)
      const result = await getDashboardCashFlow({ range: 'YTD' })
      expect(mockRepo.findDashboardEntries).toHaveBeenCalledWith({ range: 'YTD' })
      expect(result).toEqual(data)
    })
  })

  describe('insertCashFlow', () => {
    const validArgs = {
      date: '2026-06-19',
      income: 0,
      expense: 25000,
      main_category: 'Food',
      sub_category: 'Lunch',
      description: 'Rice package',
      payment_method: 'Cash',
      receipt_id: null,
    }

    it('fails validation when mandatory parameters are missing', async () => {
      const result = await insertCashFlow({} as any)
      expect(result.success).toBe(false)
      expect((result as any).error).toBe('Validation failed')
    })

    it('returns success and data on successful insertion', async () => {
      const record = { id: 'inserted-id', ...validArgs } as Tables<'cash_flow'>
      mockRepo.create = vi.fn().mockResolvedValue(record)

      const result = await insertCashFlow(validArgs)
      expect(result.success).toBe(true)
      if (result.success) {
        expect(result.data).toEqual(record)
      }
    })



    it('stores account_id and snapshots payment_method from the account', async () => {
      mockRepo.create = vi.fn().mockResolvedValue({ id: 'inserted-id' })

      const result = await insertCashFlow({
        ...validArgs,
        payment_method: 'Jenius',
        account_id: jeniusAccount.id,
      })

      expect(result.success).toBe(true)
      expect(mockRepo.create).toHaveBeenCalledWith(expect.objectContaining({
        account_id: jeniusAccount.id,
        payment_method: 'Jenius Rupiah',
      }))
    })

    it('returns error on insertion database failure', async () => {
      mockRepo.create = vi.fn().mockRejectedValue(new Error('Foreign key violation'))
      const result = await insertCashFlow(validArgs)
      expect(result.success).toBe(false)
      expect((result as any).error).toBe('Foreign key violation')
    })

    it('uses fallback error message when error.message is falsy', async () => {
      mockRepo.create = vi.fn().mockRejectedValue({})
      const result = await insertCashFlow(validArgs)
      expect(result.success).toBe(false)
      expect((result as any).error).toBe('Database error occurred')
    })
  })

  describe('updateCashFlow', () => {
    const validArgs = {
      date: '2026-06-19',
      income: 100,
      expense: 0,
      main_category: 'Refund',
      sub_category: '',
      description: 'Refunded coffee',
      payment_method: 'Gopay',
      receipt_id: null,
    }

    it('fails validation on invalid options', async () => {
      const result = await updateCashFlow('tx-1', { date: '' } as any)
      expect(result.success).toBe(false)
    })

    it('updates cash flow successfully', async () => {
      mockRepo.update = vi.fn().mockResolvedValue(undefined)
      const result = await updateCashFlow('tx-1', validArgs)
      expect(result.success).toBe(true)
    })

    it('updates account_id and payment snapshot together', async () => {
      mockRepo.update = vi.fn().mockResolvedValue(undefined)

      const result = await updateCashFlow('tx-1', {
        ...validArgs,
        payment_method: 'Jenius',
        account_id: jeniusAccount.id,
      })

      expect(result.success).toBe(true)
      expect(mockRepo.update).toHaveBeenCalledWith('tx-1', expect.objectContaining({
        account_id: jeniusAccount.id,
        payment_method: 'Jenius Rupiah',
      }))
    })

    it('unlinks account_id while keeping the historical payment snapshot', async () => {
      mockRepo.update = vi.fn().mockResolvedValue(undefined)

      const result = await updateCashFlow('tx-1', {
        ...validArgs,
        payment_method: 'Jenius Rupiah',
        account_id: null,
      })

      expect(result.success).toBe(true)
      expect(mockRepo.update).toHaveBeenCalledWith('tx-1', expect.objectContaining({
        account_id: null,
        payment_method: 'Jenius Rupiah',
      }))
    })

    it('rejects archived accounts for new cash flow entries', async () => {
      mockAccountRepo.findById = vi.fn().mockResolvedValue({ ...jeniusAccount, status: 'closed' })
      mockRepo.create = vi.fn()

      const result = await insertCashFlow({
        date: '2026-06-19',
        income: 0,
        expense: 1000,
        main_category: 'Food',
        account_id: jeniusAccount.id,
      })

      expect(result.success).toBe(false)
      expect(mockRepo.create).not.toHaveBeenCalled()
    })

    it('returns error response on DB update failure', async () => {
      mockRepo.update = vi.fn().mockRejectedValue(new Error('Not Found'))
      const result = await updateCashFlow('tx-1', validArgs)
      expect(result.success).toBe(false)
      expect((result as any).error).toBe('Not Found')
    })

    it('uses fallback error message when error.message is falsy', async () => {
      mockRepo.update = vi.fn().mockRejectedValue({})
      const result = await updateCashFlow('tx-1', validArgs)
      expect(result.success).toBe(false)
      expect((result as any).error).toBe('Database error occurred')
    })
  })

  describe('deleteCashFlow', () => {
    it('deletes record successfully', async () => {
      mockRepo.delete = vi.fn().mockResolvedValue(undefined)
      const result = await deleteCashFlow('tx-1')
      expect(result.success).toBe(true)
    })

    it('returns error response on deletion failure', async () => {
      mockRepo.delete = vi.fn().mockRejectedValue(new Error('Permission Denied'))
      const result = await deleteCashFlow('tx-1')
      expect(result.success).toBe(false)
      expect((result as any).error).toBe('Permission Denied')
    })

    it('uses fallback error message when error.message is falsy', async () => {
      mockRepo.delete = vi.fn().mockRejectedValue({})
      const result = await deleteCashFlow('tx-1')
      expect(result.success).toBe(false)
      expect((result as any).error).toBe('Database error occurred')
    })
  })
})
