import { beforeEach, describe, expect, it, vi } from 'vitest'
import { archiveAccount, getAccounts, insertAccount, updateAccount } from '@/features/accounts/actions/accounts'
import { setAccountRepository } from '@/lib/repositories/accounts'
import { Account, AccountRepository } from '@/lib/repositories/types'

vi.mock('@/lib/cache', () => ({
  invalidateCache: vi.fn(),
}))

const bsiAccount: Account = {
  id: '11111111-1111-4111-8111-111111111111',
  user_id: 'user-1',
  type: 'bank',
  institution_name: 'BSI',
  display_name: 'BSI Dana Amanah',
  account_last4: null,
  currency: 'IDR',
  ownership: 'custodial',
  owner_label: 'Bunda',
  include_in_net_worth: false,
  opening_balance: 0,
  opening_balance_at: '2026-01-01T00:00:00.000Z',
  status: 'active',
  is_default: false,
  sort_order: 0,
  metadata: {},
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
}

describe('accounts server actions', () => {
  let mockRepo: AccountRepository

  beforeEach(() => {
    vi.clearAllMocks()
    mockRepo = {
      findAll: vi.fn().mockResolvedValue([bsiAccount]),
      findById: vi.fn().mockResolvedValue(bsiAccount),
      create: vi.fn().mockResolvedValue(bsiAccount),
      update: vi.fn().mockResolvedValue(bsiAccount),
      archive: vi.fn().mockResolvedValue({ ...bsiAccount, status: 'closed' }),
    }
    setAccountRepository(mockRepo)
  })

  it('lists accounts with filters', async () => {
    await expect(getAccounts({ status: 'all' })).resolves.toEqual([bsiAccount])
    expect(mockRepo.findAll).toHaveBeenCalledWith({ status: 'all' })
  })

  it('creates a custodial bank account excluded from net worth by default', async () => {
    const result = await insertAccount({
      type: 'bank',
      institution_name: 'BSI',
      display_name: 'BSI Dana Amanah',
      ownership: 'custodial',
      owner_label: 'Bunda',
    })

    expect(result.success).toBe(true)
    expect(mockRepo.create).toHaveBeenCalledWith(expect.objectContaining({
      type: 'bank',
      institution_name: 'BSI',
      currency: 'IDR',
      ownership: 'custodial',
      include_in_net_worth: false,
    }))
  })

  it('rejects a full account number in account_last4', async () => {
    const result = await insertAccount({
      type: 'bank',
      institution_name: 'Jenius',
      display_name: 'Jenius Rupiah',
      account_last4: '1234567890',
    })

    expect(result.success).toBe(false)
    expect(mockRepo.create).not.toHaveBeenCalled()
  })

  it('requires an institution for bank accounts', async () => {
    const result = await insertAccount({
      type: 'bank',
      display_name: 'Rekening Baru',
    })

    expect(result.success).toBe(false)
    expect(mockRepo.create).not.toHaveBeenCalled()
  })

  it('updates and archives accounts through the repository', async () => {
    await expect(updateAccount(bsiAccount.id, {
      type: 'bank',
      institution_name: 'BSI',
      display_name: 'BSI Dana Amanah',
      ownership: 'custodial',
      owner_label: 'Bunda',
      include_in_net_worth: false,
    })).resolves.toMatchObject({ success: true })

    await expect(archiveAccount(bsiAccount.id)).resolves.toMatchObject({
      success: true,
      data: { status: 'closed' },
    })
    expect(mockRepo.archive).toHaveBeenCalledWith(bsiAccount.id)
  })
})
