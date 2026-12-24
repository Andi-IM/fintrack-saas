import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  archiveAccount,
  createTransfer,
  deleteTransfer,
  getAccountById,
  getAccounts,
  getAccountsWithBalance,
  getAccountTransfer,
  insertAccount,
  updateAccount,
  updateTransfer,
} from '@/features/accounts/actions/accounts'
import { setAccountRepository } from '@/lib/repositories/accounts'
import { Account } from '@/lib/repositories/types'
import type { AccountRepositoryWithBalance, AccountWithBalance } from '@/features/accounts/types'

vi.mock('@/lib/cache', () => ({
  invalidateCache: vi.fn(),
}))

vi.mock('@/lib/supabase/server', () => ({
  createClient: vi.fn().mockResolvedValue({
    auth: {
      getUser: vi.fn().mockResolvedValue({ data: { user: { id: 'user-1' } } }),
    },
  }),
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

const bsiWithBalance: AccountWithBalance = {
  ...bsiAccount,
  current_balance: 500_000,
  balance_source: 'latest_statement',
  balance_as_of: '2026-02-01T00:00:00.000Z',
}

const transferGroupId = '33333333-3333-4333-8333-333333333333'
const validTransfer = {
  from_account_id: '11111111-1111-4111-8111-111111111111',
  to_account_id: '22222222-2222-4222-8222-222222222222',
  amount: 100_000,
  date: '2026-01-05T00:00:00.000Z',
  fee: 2_500,
}

describe('accounts server actions', () => {
  let mockRepo: AccountRepositoryWithBalance

  beforeEach(() => {
    vi.clearAllMocks()
    mockRepo = {
      findAll: vi.fn().mockResolvedValue([bsiAccount]),
      findAllWithBalance: vi.fn().mockResolvedValue([bsiWithBalance]),
      findById: vi.fn().mockResolvedValue(bsiAccount),
      create: vi.fn().mockResolvedValue(bsiAccount),
      update: vi.fn().mockResolvedValue(bsiAccount),
      archive: vi.fn().mockResolvedValue({ ...bsiAccount, status: 'closed' }),
      findTransferLegs: vi.fn().mockResolvedValue([]),
      createTransfer: vi.fn().mockResolvedValue({ transfer_group_id: transferGroupId }),
      updateTransfer: vi.fn().mockResolvedValue({ transfer_group_id: transferGroupId }),
      deleteTransfer: vi.fn().mockResolvedValue({ transfer_group_id: transferGroupId, deleted_rows: 3 }),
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

  it('lists accounts with running balance', async () => {
    await expect(getAccountsWithBalance({ status: 'all' })).resolves.toEqual([bsiWithBalance])
    expect(mockRepo.findAllWithBalance).toHaveBeenCalledWith({ status: 'all' })
  })

  it('creates a transfer with the session user id', async () => {
    const result = await createTransfer(validTransfer)
    expect(result).toMatchObject({ success: true, data: { transfer_group_id: transferGroupId } })
    expect(mockRepo.createTransfer).toHaveBeenCalledWith(
      'user-1',
      expect.objectContaining({
        from_account_id: validTransfer.from_account_id,
        to_account_id: validTransfer.to_account_id,
        amount: 100_000,
        fee: 2_500,
      })
    )
  })

  it('rejects invalid transfer input before calling the repository', async () => {
    const cases = [
      { ...validTransfer, amount: 0 },
      { ...validTransfer, amount: -1 },
      { ...validTransfer, fee: -1 },
      { ...validTransfer, to_account_id: validTransfer.from_account_id },
      { ...validTransfer, date: 'bukan-tanggal' },
      { ...validTransfer, from_account_id: 'bukan-uuid' },
    ]
    for (const input of cases) {
      const result = await createTransfer(input)
      expect(result.success).toBe(false)
    }
    expect(mockRepo.createTransfer).not.toHaveBeenCalled()
  })

  it('updates and deletes a transfer group with the session user id', async () => {
    await expect(updateTransfer(transferGroupId, validTransfer)).resolves.toMatchObject({
      success: true,
    })
    expect(mockRepo.updateTransfer).toHaveBeenCalledWith(
      'user-1',
      transferGroupId,
      expect.objectContaining({ amount: 100_000 })
    )

    await expect(deleteTransfer(transferGroupId)).resolves.toMatchObject({
      success: true,
      data: { deleted_rows: 3 },
    })
    expect(mockRepo.deleteTransfer).toHaveBeenCalledWith('user-1', transferGroupId)

    await expect(deleteTransfer('bukan-uuid')).resolves.toMatchObject({ success: false })
  })

  it('reconstructs an editable transfer from its legs including the fee leg', async () => {
    const leg = (overrides: Record<string, unknown>) => ({
      id: 'leg',
      account_id: validTransfer.from_account_id,
      counterpart_account_id: validTransfer.to_account_id,
      transfer_group_id: transferGroupId,
      date: '2026-01-05T00:00:00.000Z',
      income: 0,
      expense: 0,
      main_category: 'Transfer Antar Akun',
      sub_category: null,
      description: 'Pindah dana',
      ...overrides,
    })
    mockRepo.findTransferLegs = vi.fn().mockResolvedValue([
      leg({ sub_category: 'Transfer Keluar', expense: 100_000 }),
      leg({
        account_id: validTransfer.to_account_id,
        counterpart_account_id: validTransfer.from_account_id,
        sub_category: 'Transfer Masuk',
        income: 100_000,
      }),
      leg({
        main_category: 'Kebutuhan (Needs)',
        sub_category: 'Biaya Transfer',
        expense: 2_500,
        description: 'Biaya transfer',
      }),
    ])

    await expect(getAccountTransfer(transferGroupId)).resolves.toEqual({
      transfer_group_id: transferGroupId,
      from_account_id: validTransfer.from_account_id,
      to_account_id: validTransfer.to_account_id,
      amount: 100_000,
      date: '2026-01-05T00:00:00.000Z',
      description: 'Pindah dana',
      fee: 2_500,
    })
  })

  describe('repository failures', () => {
    const validAccount = {
      type: 'bank' as const,
      institution_name: 'BSI',
      display_name: 'BSI Dana Amanah',
      ownership: 'custodial' as const,
      owner_label: 'Bunda',
    }

    it('returns an empty list when listing accounts fails', async () => {
      vi.mocked(mockRepo.findAll).mockRejectedValueOnce(new Error('db down'))
      await expect(getAccounts()).resolves.toEqual([])
    })

    it('returns null when fetching an account by id fails', async () => {
      vi.mocked(mockRepo.findById).mockRejectedValueOnce(new Error('db down'))
      await expect(getAccountById(bsiAccount.id)).resolves.toBeNull()
    })

    it('returns an error when creating an account fails', async () => {
      vi.mocked(mockRepo.create).mockRejectedValueOnce(new Error('db down'))
      await expect(insertAccount(validAccount)).resolves.toEqual({
        success: false,
        error: 'db down',
      })
    })

    it('returns an error when updating an account fails', async () => {
      vi.mocked(mockRepo.update).mockRejectedValueOnce(new Error('db down'))
      await expect(updateAccount(bsiAccount.id, validAccount)).resolves.toEqual({
        success: false,
        error: 'db down',
      })
    })

    it('returns an error when archiving an account fails', async () => {
      vi.mocked(mockRepo.archive).mockRejectedValueOnce(new Error('db down'))
      await expect(archiveAccount(bsiAccount.id)).resolves.toEqual({
        success: false,
        error: 'db down',
      })
    })

    it('returns an empty list when listing accounts with balance fails', async () => {
      vi.mocked(mockRepo.findAllWithBalance).mockRejectedValueOnce(new Error('db down'))
      await expect(getAccountsWithBalance()).resolves.toEqual([])
    })

    it('returns null when fetching a transfer fails', async () => {
      vi.mocked(mockRepo.findTransferLegs).mockRejectedValueOnce(new Error('db down'))
      await expect(getAccountTransfer(transferGroupId)).resolves.toBeNull()
    })

    it('returns an error when creating a transfer fails', async () => {
      vi.mocked(mockRepo.createTransfer).mockRejectedValueOnce(new Error('db down'))
      await expect(createTransfer(validTransfer)).resolves.toEqual({
        success: false,
        error: 'db down',
      })
    })

    it('returns an error when updating a transfer fails', async () => {
      vi.mocked(mockRepo.updateTransfer).mockRejectedValueOnce(new Error('db down'))
      await expect(updateTransfer(transferGroupId, validTransfer)).resolves.toEqual({
        success: false,
        error: 'db down',
      })
    })

    it('returns an error when deleting a transfer fails', async () => {
      vi.mocked(mockRepo.deleteTransfer).mockRejectedValueOnce(new Error('db down'))
      await expect(deleteTransfer(transferGroupId)).resolves.toEqual({
        success: false,
        error: 'db down',
      })
    })
  })
})
