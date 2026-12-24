import { describe, it, expect, vi, beforeEach } from 'vitest'

const authorizeInvestmentRequest = vi.fn()

vi.mock('../_auth', () => ({
  authorizeInvestmentRequest: (...args: unknown[]) => authorizeInvestmentRequest(...args),
}))

import { GET } from '@/app/api/investments/export/route'
import { MAX_INVESTMENT_BACKUP_BYTES } from '@/lib/investments/backup-limits'

type Row = Record<string, unknown>

/**
 * Minimal PostgREST-shaped client: each table answers `.range(from, to)` with the
 * matching slice. Records the select string and range calls for assertions.
 */
function fakeSupabase(tables: Record<string, Row[] | { error: string }>) {
  const selects: Record<string, string[]> = {}
  const ranges: Record<string, Array<[number, number]>> = {}
  const supabase = {
    from(table: string) {
      const source = tables[table] ?? []
      const query = {
        select(columns: string) {
          ;(selects[table] ??= []).push(columns)
          return query
        },
        eq: () => query,
        order: () => query,
        range(from: number, to: number) {
          ;(ranges[table] ??= []).push([from, to])
          if (!Array.isArray(source)) {
            return Promise.resolve({ data: null, error: { message: source.error } })
          }
          return Promise.resolve({ data: source.slice(from, to + 1), error: null })
        },
      }
      return query
    },
  }
  return { supabase, selects, ranges }
}

function authorizeWith(tables: Record<string, Row[] | { error: string }>) {
  const fake = fakeSupabase(tables)
  authorizeInvestmentRequest.mockResolvedValue({ ok: true, userId: 'user-1', supabase: fake.supabase })
  return fake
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

  it('reads numeric columns as text so Postgres keeps every digit', async () => {
    const { selects } = authorizeWith({
      investment_accounts: [],
      investment_holdings: [],
      investment_transactions: [],
      portfolio_snapshots: [],
    })

    await GET(new Request('http://localhost/api/investments/export'))

    expect(selects.investment_holdings[0]).toContain('quantity::text')
    expect(selects.investment_holdings[0]).toContain('avg_buy_price::text')
    expect(selects.investment_transactions[0]).toContain('quantity::text')
    expect(selects.investment_transactions[0]).toContain('price::text')
  })

  it('keeps exact decimal strings in the document', async () => {
    authorizeWith({
      investment_accounts: [],
      investment_holdings: [
        { id: 'hold-1', account_id: 'acc-1', symbol: 'BTC', quantity: '12345678.12345678', avg_buy_price: null },
      ],
      investment_transactions: [],
      portfolio_snapshots: [
        { snapshot_date: '2024-01-01', total_value: '1234567890123456.78', total_cost: '0.01', day_change: null, day_change_pct: '-0.0001' },
      ],
    })

    const body = await (await GET(new Request('http://localhost/api/investments/export'))).json()

    expect(body.holdings[0].quantity).toBe('12345678.12345678')
    expect(body.holdings[0].avg_buy_price).toBeNull()
    expect(body.portfolioSnapshots[0].total_value).toBe('1234567890123456.78')
    expect(body.portfolioSnapshots[0].day_change_pct).toBe('-0.0001')
  })

  it('exports every transaction and snapshot, not just the default page', async () => {
    const transactions = Array.from({ length: 2500 }, (_, i) => ({ id: `tx-${i}`, holding_id: 'hold-1' }))
    const snapshots = Array.from({ length: 1500 }, (_, i) => ({
      snapshot_date: `2024-01-${String((i % 28) + 1).padStart(2, '0')}-${i}`,
    }))
    const { ranges } = authorizeWith({
      investment_accounts: [],
      investment_holdings: [],
      investment_transactions: transactions,
      portfolio_snapshots: snapshots,
    })

    const response = await GET(new Request('http://localhost/api/investments/export'))

    expect(response.status).toBe(200)
    expect(response.headers.get('Content-Disposition')).toMatch(/^attachment; filename="fintrack-investments-\d{4}-\d{2}-\d{2}\.json"$/)
    expect(response.headers.get('Cache-Control')).toBe('private, no-store')
    const body = await response.json()
    expect(body.version).toBe(1)
    expect(body.transactions).toHaveLength(2500)
    expect(body.portfolioSnapshots).toHaveLength(1500)
    expect(ranges.investment_transactions).toEqual([[0, 999], [1000, 1999], [2000, 2999]])
    expect(ranges.portfolio_snapshots).toEqual([[0, 999], [1000, 1999]])
  })

  it('omits owner identifiers and computed columns from exported rows', async () => {
    authorizeWith({
      investment_accounts: [{ id: 'acc-1', user_id: 'user-1', name: 'Broker', type: 'stock' }],
      investment_holdings: [{ id: 'hold-1', account_id: 'acc-1', user_id: 'user-1', symbol: 'BBCA' }],
      investment_transactions: [
        { id: 'tx-1', holding_id: 'hold-1', user_id: 'user-1', quantity: '2', price: '100', total_amount: '200' },
      ],
      portfolio_snapshots: [{ snapshot_date: '2024-01-01', user_id: 'user-1', total_gain_loss: '10' }],
    })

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

  it('returns a fixed error message instead of the raw database error', async () => {
    authorizeWith({ investment_accounts: { error: 'relation "investment_accounts" leaked detail' } })

    const response = await GET(new Request('http://localhost/api/investments/export'))

    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({ success: false, error: 'Failed to export investments' })
  })

  it('refuses a backup over the import limit so every export can be restored', async () => {
    authorizeWith({
      investment_accounts: [{ id: 'acc-1', name: 'x'.repeat(MAX_INVESTMENT_BACKUP_BYTES) }],
      investment_holdings: [],
      investment_transactions: [],
      portfolio_snapshots: [],
    })

    const response = await GET(new Request('http://localhost/api/investments/export'))

    expect(response.status).toBe(413)
    expect(await response.json()).toEqual({
      success: false,
      error: 'Investment backup is too large to export (maximum 4 MiB).',
    })
  })
})
