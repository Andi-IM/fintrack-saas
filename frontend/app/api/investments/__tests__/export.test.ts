import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { InvestmentRepository, InvestmentTransaction, PortfolioSnapshot } from '@/lib/repositories/types'

const authorizeInvestmentRequest = vi.fn()

vi.mock('../_auth', () => ({
  authorizeInvestmentRequest: (...args: unknown[]) => authorizeInvestmentRequest(...args),
}))

import { GET } from '@/app/api/investments/export/route'
import { MAX_INVESTMENT_BACKUP_BYTES } from '@/lib/investments/backup-limits'

function makeTransactions(holdingId: string, count: number): InvestmentTransaction[] {
  return Array.from({ length: count }, (_, i) => ({ id: `${holdingId}-tx-${i}`, holding_id: holdingId }) as unknown as InvestmentTransaction)
}

function makeSnapshots(userId: string, count: number): PortfolioSnapshot[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `${userId}-snap-${i}`,
    user_id: userId,
    snapshot_date: `2024-01-${String(i + 1).padStart(2, '0')}`,
  }) as unknown as PortfolioSnapshot)
}

describe('GET /api/investments/export', () => {
  beforeEach(() => {
    authorizeInvestmentRequest.mockReset()
  })

  it('rejects unauthenticated requests with the vault guard status', async () => {
    authorizeInvestmentRequest.mockResolvedValue({
      ok: false,
      failure: { ok: false, status: 401, error: 'Unauthorized' },
    })

    const response = await GET(new Request('http://localhost/api/investments/export'))

    expect(response.status).toBe(401)
    expect(await response.json()).toEqual({ success: false, error: 'Unauthorized' })
  })

  it('exports every transaction and snapshot, not just the repository default page', async () => {
    const total = 2500
    const findTransactionsByHolding = vi.fn(async (holdingId: string, limit = 50, offset = 0) =>
      makeTransactions(holdingId, total).slice(offset, offset + limit)
    )
    const findPortfolioSnapshots = vi.fn(async (userId: string, limit = 365, offset = 0) =>
      makeSnapshots(userId, 1500).slice(offset, offset + limit)
    )
    const repo = {
      findAccounts: vi.fn(async () => [{ id: 'acc-1' }]),
      findHoldingsByAccount: vi.fn(async () => [{ id: 'hold-1', account_id: 'acc-1' }]),
      findTransactionsByHolding,
      findPortfolioSnapshots,
    } as unknown as InvestmentRepository
    authorizeInvestmentRequest.mockResolvedValue({ ok: true, userId: 'user-1', repo })

    const response = await GET(new Request('http://localhost/api/investments/export'))

    expect(response.status).toBe(200)
    expect(response.headers.get('Content-Disposition')).toMatch(/^attachment; filename="fintrack-investments-\d{4}-\d{2}-\d{2}\.json"$/)
    expect(response.headers.get('Cache-Control')).toBe('private, no-store')
    const body = await response.json()
    expect(body.version).toBe(1)
    expect(body.transactions).toHaveLength(total)
    expect(body.portfolioSnapshots).toHaveLength(1500)
    expect(findTransactionsByHolding.mock.calls.map(([, , offset]) => offset)).toEqual([0, 1000, 2000])
    expect(findPortfolioSnapshots.mock.calls.map(([, , offset]) => offset)).toEqual([0, 1000])
  })

  it('omits owner identifiers and computed columns from exported rows', async () => {
    const repo = {
      findAccounts: vi.fn(async () => [{ id: 'acc-1', user_id: 'user-1', name: 'Broker', type: 'stock' }]),
      findHoldingsByAccount: vi.fn(async () => [{ id: 'hold-1', account_id: 'acc-1', user_id: 'user-1', symbol: 'BBCA' }]),
      findTransactionsByHolding: vi.fn(async () => [
        { id: 'tx-1', holding_id: 'hold-1', user_id: 'user-1', quantity: 2, price: 100, total_amount: 200 },
      ]),
      findPortfolioSnapshots: vi.fn(async () => [
        { snapshot_date: '2024-01-01', user_id: 'user-1', total_gain_loss: 10 },
      ]),
    } as unknown as InvestmentRepository
    authorizeInvestmentRequest.mockResolvedValue({ ok: true, userId: 'user-1', repo })

    const body = await (await GET(new Request('http://localhost/api/investments/export'))).json()

    expect(body.accounts[0]).not.toHaveProperty('user_id')
    expect(body.holdings[0]).not.toHaveProperty('user_id')
    expect(body.transactions[0]).not.toHaveProperty('user_id')
    expect(body.transactions[0]).not.toHaveProperty('total_amount')
    expect(body.portfolioSnapshots[0]).not.toHaveProperty('user_id')
    expect(body.portfolioSnapshots[0]).not.toHaveProperty('total_gain_loss')
    expect(body.transactions[0].holding_id).toBe('hold-1')
    expect(body.holdings[0].account_id).toBe('acc-1')
  })

  it('returns a fixed error message instead of the raw exception', async () => {
    const repo = {
      findAccounts: vi.fn(async () => {
        throw new Error('relation "investment_accounts" leaked detail')
      }),
    } as unknown as InvestmentRepository
    authorizeInvestmentRequest.mockResolvedValue({ ok: true, userId: 'user-1', repo })

    const response = await GET(new Request('http://localhost/api/investments/export'))

    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({ success: false, error: 'Failed to export investments' })
  })

  it('pages through accounts and holdings past the repository default page', async () => {
    const accounts = Array.from({ length: 1001 }, (_, i) => ({ id: `acc-${i}` }))
    const holdings = Array.from({ length: 1001 }, (_, i) => ({ id: `hold-${i}`, account_id: 'acc-0' }))
    const findAccounts = vi.fn(async (limit = 50, offset = 0) => accounts.slice(offset, offset + limit))
    const findHoldingsByAccount = vi.fn(async (accountId: string, limit = 50, offset = 0) =>
      accountId === 'acc-0' ? holdings.slice(offset, offset + limit) : [],
    )
    const repo = {
      findAccounts,
      findHoldingsByAccount,
      findTransactionsByHolding: vi.fn(async () => []),
      findPortfolioSnapshots: vi.fn(async () => []),
    } as unknown as InvestmentRepository
    authorizeInvestmentRequest.mockResolvedValue({ ok: true, userId: 'user-1', repo })

    const body = await (await GET(new Request('http://localhost/api/investments/export'))).json()

    expect(body.accounts).toHaveLength(1001)
    expect(body.holdings).toHaveLength(1001)
    expect(findAccounts.mock.calls.map(([, offset]) => offset)).toEqual([0, 1000])
    const holdingOffsets = findHoldingsByAccount.mock.calls
      .filter(([accountId]) => accountId === 'acc-0')
      .map(([, , offset]) => offset)
    expect(holdingOffsets).toEqual([0, 1000])
  })

  it('refuses a backup over the import limit so every export can be restored', async () => {
    const repo = {
      findAccounts: vi.fn(async () => [{ id: 'acc-1', name: 'x'.repeat(MAX_INVESTMENT_BACKUP_BYTES) }]),
      findHoldingsByAccount: vi.fn(async () => []),
      findTransactionsByHolding: vi.fn(async () => []),
      findPortfolioSnapshots: vi.fn(async () => []),
    } as unknown as InvestmentRepository
    authorizeInvestmentRequest.mockResolvedValue({ ok: true, userId: 'user-1', repo })

    const response = await GET(new Request('http://localhost/api/investments/export'))

    expect(response.status).toBe(413)
    expect(await response.json()).toEqual({
      success: false,
      error: 'Investment backup is too large to export (maximum 4 MiB).',
    })
  })
})
