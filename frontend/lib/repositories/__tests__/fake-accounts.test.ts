import { beforeEach, describe, expect, it, vi } from 'vitest'

const mockDb = vi.hoisted(() => ({
  current: null as any,
}))

vi.mock('@/lib/repositories/fs-mock-db', () => ({
  MOCK_USER_ID: 'mock-user',
  readDB: () => mockDb.current,
  writeDB: (db: any) => {
    mockDb.current = db
  },
}))

import { FakeAccountRepository } from '@/lib/repositories/fake-accounts'

describe('FakeAccountRepository', () => {
  beforeEach(() => {
    mockDb.current = {
      cashFlows: [],
      statements: [],
      statementItems: [],
      receipts: [],
      cashWallets: [],
      accounts: [],
    }
  })

  it('creates bank, e-wallet, and cash accounts with custodial net-worth default', async () => {
    const repo = new FakeAccountRepository()

    const bsi = await repo.create({
      type: 'bank',
      institution_name: 'BSI',
      display_name: 'BSI Dana Amanah',
      ownership: 'custodial',
      owner_label: 'Bunda',
    })
    const gopay = await repo.create({
      type: 'ewallet',
      institution_name: 'GoPay',
      display_name: 'GoPay Utama',
    })
    const cash = await repo.create({
      type: 'cash',
      institution_name: 'Ignored',
      display_name: 'Dompet Utama',
    })

    expect(bsi.include_in_net_worth).toBe(false)
    expect(gopay.type).toBe('ewallet')
    expect(cash.institution_name).toBeNull()
    await expect(repo.findAll({ status: 'active' })).resolves.toHaveLength(3)
  })

  it('keeps one default per currency and archives without deleting', async () => {
    const repo = new FakeAccountRepository()
    const first = await repo.create({
      type: 'bank',
      institution_name: 'BNI',
      display_name: 'BNI',
      is_default: true,
    })
    const second = await repo.create({
      type: 'bank',
      institution_name: 'Jenius',
      display_name: 'Jenius Rupiah',
      is_default: true,
    })

    await expect(repo.findById(first.id)).resolves.toMatchObject({ is_default: false })
    await expect(repo.archive(second.id)).resolves.toMatchObject({
      status: 'closed',
      is_default: false,
    })
    await expect(repo.findAll({ status: 'all' })).resolves.toHaveLength(2)
  })

  it('rejects full account numbers and bank accounts without institutions', async () => {
    const repo = new FakeAccountRepository()

    await expect(repo.create({
      type: 'bank',
      institution_name: 'Jenius',
      display_name: 'Jenius Rupiah',
      account_last4: '1234567890',
    })).rejects.toThrow('account_last4')

    await expect(repo.create({
      type: 'bank',
      display_name: 'Rekening Baru',
    })).rejects.toThrow('institusi bank')
  })
})
