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

  it('computes running balance as opening plus ledger at/after opening date', async () => {
    const repo = new FakeAccountRepository()
    const cash = await repo.create({
      type: 'cash',
      display_name: 'Dompet Utama',
      opening_balance: 100_000,
      opening_balance_at: '2026-01-01T00:00:00.000Z',
    })
    const bank = await repo.create({
      type: 'bank',
      institution_name: 'BNI',
      display_name: 'BNI',
      opening_balance: 1_000_000,
      opening_balance_at: '2026-01-01T00:00:00.000Z',
    })

    const leg = (overrides: Record<string, unknown>) => ({
      id: `cf-${Math.random()}`,
      created_at: '2026-01-02T00:00:00.000Z',
      date: '2026-01-02T00:00:00.000Z',
      transaction_time: '2026-01-02T00:00:00.000Z',
      income: 0,
      expense: 0,
      main_category: 'Kebutuhan (Needs)',
      sub_category: null,
      description: 'x',
      payment_method: 'Tunai',
      account_id: cash.id,
      counterpart_account_id: null,
      transfer_group_id: null,
      receipt_id: null,
      source_item_id: null,
      user_id: 'mock-user',
      ...overrides,
    })
    mockDb.current.cashFlows = [
      leg({ expense: 30_000 }),
      leg({ income: 50_000, date: '2026-01-03T00:00:00.000Z' }),
      // Before opening_balance_at: excluded.
      leg({ expense: 999_000, date: '2025-12-31T00:00:00.000Z' }),
      // Legacy unmapped row: belongs to no account.
      leg({ expense: 777_000, account_id: null }),
      // Other account's row.
      leg({ expense: 200_000, account_id: bank.id }),
    ]

    const withBalance = await repo.findAllWithBalance({ status: 'all' })
    const cashBalance = withBalance.find((a) => a.id === cash.id)
    const bankBalance = withBalance.find((a) => a.id === bank.id)
    expect(cashBalance?.current_balance).toBe(120_000)
    expect(cashBalance?.balance_source).toBe('opening_plus_ledger')
    expect(cashBalance?.balance_as_of).toBe('2026-01-01T00:00:00.000Z')
    // Fake bank accounts use opening + ledger (no statement logic in fake).
    expect(bankBalance?.current_balance).toBe(800_000)
  })

  it('creates, updates, and deletes a transfer with fee as one group', async () => {
    const repo = new FakeAccountRepository()
    const from = await repo.create({
      type: 'bank',
      institution_name: 'BNI',
      display_name: 'BNI',
      opening_balance: 1_000_000,
      opening_balance_at: '2026-01-01T00:00:00.000Z',
    })
    const to = await repo.create({
      type: 'cash',
      display_name: 'Dompet Utama',
      opening_balance: 0,
      opening_balance_at: '2026-01-01T00:00:00.000Z',
    })

    const created = await repo.createTransfer(null, {
      from_account_id: from.id,
      to_account_id: to.id,
      amount: 250_000,
      date: '2026-01-05T00:00:00.000Z',
      fee: 2_500,
    })
    expect(created.transfer_group_id).toBeTruthy()

    let legs = await repo.findTransferLegs(created.transfer_group_id)
    expect(legs).toHaveLength(3)
    expect(legs.find((l) => l.sub_category === 'Transfer Keluar')?.expense).toBe(250_000)
    expect(legs.find((l) => l.sub_category === 'Transfer Masuk')?.income).toBe(250_000)
    expect(legs.find((l) => l.sub_category === 'Biaya Transfer')?.expense).toBe(2_500)

    let balances = await repo.findAllWithBalance({ status: 'all' })
    expect(balances.find((a) => a.id === from.id)?.current_balance).toBe(747_500)
    expect(balances.find((a) => a.id === to.id)?.current_balance).toBe(250_000)

    await repo.updateTransfer(null, created.transfer_group_id, {
      from_account_id: from.id,
      to_account_id: to.id,
      amount: 100_000,
      date: '2026-01-06T00:00:00.000Z',
      fee: 0,
    })
    legs = await repo.findTransferLegs(created.transfer_group_id)
    expect(legs).toHaveLength(2)
    balances = await repo.findAllWithBalance({ status: 'all' })
    expect(balances.find((a) => a.id === from.id)?.current_balance).toBe(900_000)
    expect(balances.find((a) => a.id === to.id)?.current_balance).toBe(100_000)

    const deleted = await repo.deleteTransfer(null, created.transfer_group_id)
    expect(deleted.deleted_rows).toBe(2)
    await expect(repo.findTransferLegs(created.transfer_group_id)).resolves.toHaveLength(0)
    await expect(repo.deleteTransfer(null, created.transfer_group_id)).rejects.toThrow(
      'transfer group not found'
    )
  })

  it('rejects invalid transfers in the fake repository', async () => {
    const repo = new FakeAccountRepository()
    const idr = await repo.create({ type: 'cash', display_name: 'Dompet IDR' })
    const usd = await repo.create({ type: 'cash', display_name: 'Dompet USD', currency: 'USD' })
    const closed = await repo.create({ type: 'cash', display_name: 'Arsip', status: 'closed' })
    const base = { amount: 10_000, date: '2026-01-05T00:00:00.000Z' }

    await expect(
      repo.createTransfer(null, { ...base, from_account_id: idr.id, to_account_id: idr.id })
    ).rejects.toThrow('must differ')
    await expect(
      repo.createTransfer(null, { ...base, from_account_id: idr.id, to_account_id: usd.id })
    ).rejects.toThrow('share a currency')
    await expect(
      repo.createTransfer(null, { ...base, from_account_id: idr.id, to_account_id: closed.id })
    ).rejects.toThrow('must be active')
    await expect(
      repo.createTransfer(null, { ...base, amount: 0, from_account_id: idr.id, to_account_id: usd.id })
    ).rejects.toThrow('greater than zero')
    await expect(
      repo.createTransfer('other-user', { ...base, from_account_id: idr.id, to_account_id: usd.id })
    ).rejects.toThrow('owned by the transfer user')
  })
})
