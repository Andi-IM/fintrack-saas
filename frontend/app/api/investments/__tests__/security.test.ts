import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { verifyApiKey } from '@/lib/auth/api-keys'
import { PATCH as patchTransaction, DELETE as deleteTransactionRoute } from '@/app/api/investments/transactions/[id]/route'
import { GET as getTransactions } from '@/app/api/investments/transactions/route'
import { GET as getOverviewRoute } from '@/app/api/investments/overview/route'
import { GET as getAccountRoute } from '@/app/api/investments/accounts/[id]/route'
import { POST as syncPost, OPTIONS as syncOptions } from '@/app/api/investments/sync/bibit/route'
import {
  getInvestmentOverview as getOverviewAction,
  getAccountWithHoldings,
  updateTransaction as updateTransactionAction,
  deleteTransaction as deleteTransactionAction,
} from '@/features/investments/actions/investments'
import { valueHolding } from '@/lib/investments/valuation'

vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: vi.fn(),
  createAnonClient: vi.fn(),
}))

vi.mock('@/lib/auth/api-keys', () => ({
  verifyApiKey: vi.fn(),
}))

const AUTHORIZED_EMAIL = 'owner@example.com'

type Row = Record<string, unknown>

interface TestUser {
  id: string
  email: string
  email_confirmed_at: string
}

interface QueryResult {
  data: unknown
  error: { code?: string; message: string } | null
}

interface TestState {
  users: Record<string, TestUser>
  members: Set<string>
  accounts: Row[]
  holdings: Row[]
  transactions: Row[]
  prices: Row[]
  snapshots: Row[]
  sessionUserId: string | null
  recalcCalls: string[]
  priceQueries: string[]
  zeroRowUpdate: boolean
  zeroRowDelete: boolean
}

const USER_A = '11111111-1111-4111-8111-111111111111'
const USER_B = '22222222-2222-4222-8222-222222222222'
const ACC_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const ACC_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const HOLD_A1 = 'aaaaaaaa-0000-4000-8000-000000000001'
const HOLD_A2 = 'aaaaaaaa-0000-4000-8000-000000000002'
const HOLD_B1 = 'bbbbbbbb-0000-4000-8000-000000000001'
const TX_A = 'aaaaaaaa-1111-4111-8111-000000000001'
const TX_B = 'bbbbbbbb-1111-4111-8111-000000000001'
const SYNC_URL = 'https://localhost/api/investments/sync/bibit'

class FakeQuery implements PromiseLike<QueryResult> {
  private readonly state: TestState
  private readonly table: string
  private op: 'select' | 'update' | 'delete' | 'insert' | 'upsert' = 'select'
  private cols = '*'
  private filters: Array<(row: Row) => boolean> = []
  private orderBy: { col: string; ascending: boolean } | null = null
  private limitCount: number | null = null
  private offsetCount = 0
  private payload: Row | null = null
  private singleMode: 'single' | 'maybeSingle' | null = null

  constructor(state: TestState, table: string) {
    this.state = state
    this.table = table
  }

  private rowsForTable(): Row[] {
    switch (this.table) {
      case 'investment_accounts':
        return this.state.accounts
      case 'investment_holdings':
        return this.state.holdings
      case 'investment_transactions':
        return this.state.transactions
      case 'investment_price_snapshots':
        return this.state.prices
      case 'portfolio_snapshots':
        return this.state.snapshots
      default:
        return []
    }
  }

  select(cols = '*') {
    if (this.op === 'select') this.cols = cols
    return this
  }

  eq(col: string, value: unknown) {
    if (this.table === 'investment_price_snapshots' && col === 'symbol' && typeof value === 'string') {
      this.state.priceQueries.push(value)
    }
    this.filters.push((row) => row[col] === value)
    return this
  }

  in(col: string, values: unknown[]) {
    if (this.table === 'investment_price_snapshots' && col === 'symbol') {
      for (const value of values) {
        if (typeof value === 'string') this.state.priceQueries.push(value)
      }
    }
    this.filters.push((row) => values.includes(row[col]))
    return this
  }

  order(col: string, options?: { ascending?: boolean }) {
    this.orderBy = { col, ascending: options?.ascending ?? true }
    return this
  }

  limit(count: number) {
    this.limitCount = count
    return this
  }

  range(from: number, to: number) {
    this.offsetCount = from
    this.limitCount = to - from + 1
    return this
  }

  single(): Promise<QueryResult> {
    this.singleMode = 'single'
    return this.execute()
  }

  maybeSingle(): Promise<QueryResult> {
    this.singleMode = 'maybeSingle'
    return this.execute()
  }

  insert(data: Row | Row[]) {
    this.op = 'insert'
    this.payload = Array.isArray(data) ? data[0] : data
    return this
  }

  update(data: Row) {
    this.op = 'update'
    this.payload = data
    return this
  }

  delete() {
    this.op = 'delete'
    return this
  }

  upsert(data: Row | Row[]) {
    this.op = 'upsert'
    this.payload = Array.isArray(data) ? data[0] : data
    return this
  }

  then<TResult1 = QueryResult, TResult2 = never>(
    onFulfilled?: ((value: QueryResult) => TResult1 | PromiseLike<TResult1>) | null,
    onRejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null
  ): PromiseLike<TResult1 | TResult2> {
    return this.execute().then(onFulfilled ?? undefined, onRejected ?? undefined)
  }

  private shape(rows: Row[]): QueryResult {
    if (this.singleMode === 'maybeSingle') {
      if (rows.length === 0) return { data: null, error: null }
      if (rows.length === 1) return { data: rows[0], error: null }
      return { data: null, error: { code: 'PGRST116', message: 'Multiple rows returned' } }
    }
    if (this.singleMode === 'single') {
      if (rows.length === 1) return { data: rows[0], error: null }
      return { data: null, error: { code: 'PGRST116', message: 'Expected one row' } }
    }
    return { data: rows, error: null }
  }

  private async execute(): Promise<QueryResult> {
    if (this.op === 'select') {
      let rows = this.rowsForTable().filter((row) => this.filters.every((filter) => filter(row)))
      if (this.table === 'investment_accounts' && this.cols.includes('investment_holdings')) {
        rows = rows
          .map((account) => ({
            ...account,
            investment_holdings: this.state.holdings.filter(
              (holding) => holding.account_id === account.id && holding.user_id === account.user_id
            ),
          }))
          .filter((account) => (account.investment_holdings as Row[]).length > 0)
      }
      if (this.orderBy) {
        const { col, ascending } = this.orderBy
        rows = [...rows].sort((a, b) => {
          const av = a[col]
          const bv = b[col]
          const cmp =
            typeof av === 'number' && typeof bv === 'number'
              ? av - bv
              : String(av ?? '').localeCompare(String(bv ?? ''))
          return ascending ? cmp : -cmp
        })
      }
      if (this.limitCount !== null || this.offsetCount > 0) {
        const end = this.limitCount === null ? undefined : this.offsetCount + this.limitCount
        rows = rows.slice(this.offsetCount, end)
      }
      return this.shape(rows)
    }

    if (this.op === 'update') {
      const tableRows = this.rowsForTable()
      const updated: Row[] = []
      if (!this.state.zeroRowUpdate) {
        for (const row of tableRows) {
          if (this.filters.every((filter) => filter(row)) && this.payload) {
            Object.assign(row, this.payload)
            updated.push({ ...row })
          }
        }
      }
      return this.shape(updated)
    }

    if (this.op === 'delete') {
      const tableRows = this.rowsForTable()
      const deleted = tableRows.filter((row) => this.filters.every((filter) => filter(row)))
      if (!this.state.zeroRowDelete) {
        const remaining = tableRows.filter((row) => !deleted.includes(row))
        if (this.table === 'investment_transactions') this.state.transactions = remaining
        if (this.table === 'investment_holdings') this.state.holdings = remaining
        if (this.table === 'investment_accounts') this.state.accounts = remaining
        if (this.table === 'portfolio_snapshots') this.state.snapshots = remaining
        if (this.table === 'investment_price_snapshots') this.state.prices = remaining
      }
      return this.shape(this.state.zeroRowDelete ? [] : deleted)
    }

    if ((this.op === 'insert' || this.op === 'upsert') && this.payload) {
      const row = { id: crypto.randomUUID(), created_at: new Date().toISOString(), ...this.payload }
      this.rowsForTable().push(row)
      return this.shape([row])
    }

    return { data: null, error: null }
  }
}

function createServerClientFake(state: TestState) {
  return {
    auth: {
      getUser: async () => {
        const user = state.sessionUserId ? state.users[state.sessionUserId] : null
        return user
          ? { data: { user }, error: null }
          : { data: { user: null }, error: { message: 'Auth session missing!' } }
      },
    },
    rpc: async (fn: string, params?: Record<string, unknown>) => {
      if (fn === 'is_fintrack_vault_member') {
        return {
          data: state.sessionUserId !== null && state.members.has(state.sessionUserId),
          error: null,
        }
      }
      if (fn === 'recalculate_holding_avg_price') {
        state.recalcCalls.push(String(params?.p_holding_id))
        return { data: 0, error: null }
      }
      return { data: null, error: null }
    },
    from: (table: string) => new FakeQuery(state, table),
  }
}

function createAdminClientFake(state: TestState) {
  return {
    auth: {
      admin: {
        getUserById: async (id: string) => {
          const user = state.users[id]
          return user
            ? { data: { user }, error: null }
            : { data: { user: null }, error: { message: 'User not found' } }
        },
      },
    },
    rpc: async (fn: string, params?: Record<string, unknown>) => {
      if (fn === 'is_fintrack_vault_member_for_user') {
        const userId = typeof params?.p_user_id === 'string' ? params.p_user_id : ''
        return { data: state.members.has(userId), error: null }
      }
      return { data: null, error: null }
    },
    from: (table: string) => new FakeQuery(state, table),
  }
}

let state: TestState

function addUser(target: TestState, id: string, email = AUTHORIZED_EMAIL): TestUser {
  const user = { id, email, email_confirmed_at: '2026-01-01T00:00:00.000Z' }
  target.users[id] = user
  return user
}

function createBaseState(): TestState {
  const now = '2026-01-02T00:00:00.000Z'
  const target: TestState = {
    users: {},
    members: new Set(),
    accounts: [],
    holdings: [],
    transactions: [],
    prices: [],
    snapshots: [],
    sessionUserId: null,
    recalcCalls: [],
    priceQueries: [],
    zeroRowUpdate: false,
    zeroRowDelete: false,
  }
  addUser(target, USER_A)
  addUser(target, USER_B)
  target.members.add(USER_A)
  target.members.add(USER_B)

  target.accounts.push(
    { id: ACC_A, user_id: USER_A, name: 'Account A', type: 'stock', broker: 'X', currency: 'IDR', created_at: now, updated_at: now },
    { id: ACC_B, user_id: USER_B, name: 'Account B', type: 'stock', broker: 'X', currency: 'IDR', created_at: now, updated_at: now }
  )
  target.holdings.push(
    { id: HOLD_A1, account_id: ACC_A, user_id: USER_A, symbol: 'BBCA', name: 'Bank Central Asia', asset_class: 'equity', quantity: 2, avg_buy_price: 1000, currency: 'IDR', metadata: {}, created_at: now, updated_at: now },
    { id: HOLD_A2, account_id: ACC_A, user_id: USER_A, symbol: 'BBRI', name: 'Bank Rakyat', asset_class: 'equity', quantity: 1, avg_buy_price: 500, currency: 'IDR', metadata: {}, created_at: now, updated_at: now },
    { id: HOLD_B1, account_id: ACC_B, user_id: USER_B, symbol: 'TLKM', name: 'Telkom', asset_class: 'equity', quantity: 1, avg_buy_price: 300, currency: 'IDR', metadata: {}, created_at: now, updated_at: now }
  )
  target.transactions.push(
    { id: TX_A, holding_id: HOLD_A1, user_id: USER_A, type: 'buy', quantity: 1, price: 1000, fees: 0, taxes: 0, total_amount: 1000, transaction_date: '2026-01-01T00:00:00.000Z', settlement_date: null, notes: null, external_id: null, created_at: now, updated_at: now },
    { id: TX_B, holding_id: HOLD_B1, user_id: USER_B, type: 'buy', quantity: 1, price: 300, fees: 0, taxes: 0, total_amount: 300, transaction_date: '2026-01-01T00:00:00.000Z', settlement_date: null, notes: null, external_id: null, created_at: now, updated_at: now }
  )
  return target
}

function setupBibitState(): TestState {
  const target = createBaseState()
  const now = '2026-01-02T00:00:00.000Z'
  target.transactions = []
  target.holdings = [
    { id: 'aaaaaaaa-0000-4000-8000-000000000100', account_id: ACC_A, user_id: USER_A, symbol: 'BBCA', name: 'Bank Central Asia', asset_class: 'equity', quantity: 10, avg_buy_price: 9000, currency: 'IDR', metadata: {}, created_at: now, updated_at: now },
  ]
  target.holdings.push(
    { id: 'aaaaaaaa-0000-4000-8000-000000000101', account_id: ACC_A, user_id: USER_A, symbol: 'BIBIT-GROWTH', name: 'Bibit Growth', asset_class: 'fixed_income', quantity: 1, avg_buy_price: 50, currency: 'IDR', metadata: { market_value: 100, bibit_id: 1, last_synced_at: now }, created_at: now, updated_at: now },
    { id: 'aaaaaaaa-0000-4000-8000-000000000102', account_id: ACC_A, user_id: USER_A, symbol: 'BIBIT-RDN', name: 'RDN', asset_class: 'cash', quantity: 500000, avg_buy_price: 1, currency: 'IDR', metadata: { last_synced_at: now }, created_at: now, updated_at: now },
    { id: 'bbbbbbbb-0000-4000-8000-000000000101', account_id: ACC_B, user_id: USER_B, symbol: 'BIBIT-GROWTH', name: 'Bibit Growth', asset_class: 'fixed_income', quantity: 1, avg_buy_price: 200, currency: 'IDR', metadata: { market_value: 250, bibit_id: 1, last_synced_at: now }, created_at: now, updated_at: now }
  )
  // Shared quote rows deliberately exist for Bibit symbols; valuation must ignore them.
  target.prices.push(
    { id: 'p1', symbol: 'BIBIT-GROWTH', asset_class: 'fixed_income', price: 9999, currency: 'IDR', source: 'yahoo', timestamp: now },
    { id: 'p2', symbol: 'BIBIT-RDN', asset_class: 'cash', price: 7, currency: 'IDR', source: 'yahoo', timestamp: now },
    { id: 'p3', symbol: 'BBCA', asset_class: 'equity', price: 9500, currency: 'IDR', source: 'yahoo', timestamp: now }
  )
  return target
}

function jsonRequest(url: string, method: string, body?: unknown, headers: Record<string, string> = {}): Request {
  return new Request(url, {
    method,
    headers: body === undefined ? headers : { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

interface HoldingValueJson {
  symbol: string
  marketValue: number
  currentPrice: number | null
  costBasis: number
  gainLoss: number
  gainLossPct: number
}

interface OverviewJson {
  success: boolean
  error?: string
  data?: {
    totalValue: number
    totalCost: number
    topHoldings: HoldingValueJson[]
    accounts: Array<{ id: string; totalValue: number }>
  }
}

interface AccountDetailJson {
  success: boolean
  error?: string
  data?: { holdings: HoldingValueJson[]; totalValue: number }
}

async function readJson<T>(response: Response): Promise<T> {
  return (await response.json()) as T
}

beforeEach(() => {
  process.env.AUTHORIZED_EMAIL = AUTHORIZED_EMAIL
  state = createBaseState()
  vi.mocked(createClient).mockImplementation(async () => {
    return createServerClientFake(state) as unknown as SupabaseClient
  })
  vi.mocked(createAdminClient).mockImplementation(() => {
    return createAdminClientFake(state) as unknown as SupabaseClient
  })
  vi.mocked(verifyApiKey).mockReset()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('investment transaction route authorization and integrity', () => {
  const patchBody = (holdingId: string) => ({
    holdingId,
    type: 'buy',
    quantity: 1,
    price: 1000,
    fees: 0,
    taxes: 0,
    transactionDate: '2026-01-01T00:00:00.000Z',
  })

  it('rejects a missing principal with 401 Unauthorized', async () => {
    const res = await patchTransaction(
      jsonRequest(`http://localhost/api/investments/transactions/${TX_A}`, 'PATCH', patchBody(HOLD_A1)),
      { params: Promise.resolve({ id: TX_A }) }
    )
    expect(res.status).toBe(401)
    expect(await readJson(res)).toEqual({ success: false, error: 'Unauthorized' })
  })

  it('rejects an authenticated nonmember with 403 Forbidden', async () => {
    state.sessionUserId = USER_A
    state.members.delete(USER_A)
    const res = await deleteTransactionRoute(
      jsonRequest(`http://localhost/api/investments/transactions/${TX_A}`, 'DELETE'),
      { params: Promise.resolve({ id: TX_A }) }
    )
    expect(res.status).toBe(403)
    expect(await readJson(res)).toEqual({ success: false, error: 'Forbidden' })
  })

  it('denies cross-user transaction read, update, and delete without side effects', async () => {
    state.sessionUserId = USER_B

    const listRes = await getTransactions(
      jsonRequest(`http://localhost/api/investments/transactions?holdingId=${HOLD_A1}`, 'GET')
    )
    expect(listRes.status).toBe(200)
    expect(await readJson(listRes)).toEqual({ success: true, data: [] })

    const patchRes = await patchTransaction(
      jsonRequest(`http://localhost/api/investments/transactions/${TX_A}`, 'PATCH', patchBody(HOLD_A2)),
      { params: Promise.resolve({ id: TX_A }) }
    )
    expect(patchRes.status).toBe(404)
    expect(await readJson(patchRes)).toEqual({ success: false, error: 'Transaction not found' })

    const deleteRes = await deleteTransactionRoute(
      jsonRequest(`http://localhost/api/investments/transactions/${TX_A}`, 'DELETE'),
      { params: Promise.resolve({ id: TX_A }) }
    )
    expect(deleteRes.status).toBe(404)
    expect(await readJson(deleteRes)).toEqual({ success: false, error: 'Transaction not found' })

    expect(state.recalcCalls).toEqual([])
    expect(state.transactions.find((tx) => tx.id === TX_A)?.holding_id).toBe(HOLD_A1)
  })

  it('recalculates original and destination once each when moving, once when unchanged', async () => {
    state.sessionUserId = USER_A

    const moved = await patchTransaction(
      jsonRequest(`http://localhost/api/investments/transactions/${TX_A}`, 'PATCH', patchBody(HOLD_A2)),
      { params: Promise.resolve({ id: TX_A }) }
    )
    expect(moved.status).toBe(200)
    expect(await readJson(moved)).toEqual({ success: true })
    expect(state.transactions.find((tx) => tx.id === TX_A)?.holding_id).toBe(HOLD_A2)
    expect(state.recalcCalls).toEqual([HOLD_A1, HOLD_A2])

    state.recalcCalls = []
    const unchanged = await patchTransaction(
      jsonRequest(`http://localhost/api/investments/transactions/${TX_A}`, 'PATCH', patchBody(HOLD_A2)),
      { params: Promise.resolve({ id: TX_A }) }
    )
    expect(unchanged.status).toBe(200)
    expect(state.recalcCalls).toEqual([HOLD_A2])
  })

  it('rejects moving a transaction to a holding owned by another user before mutating', async () => {
    state.sessionUserId = USER_A
    const res = await patchTransaction(
      jsonRequest(`http://localhost/api/investments/transactions/${TX_A}`, 'PATCH', patchBody(HOLD_B1)),
      { params: Promise.resolve({ id: TX_A }) }
    )
    expect(res.status).toBe(404)
    expect(await readJson(res)).toEqual({ success: false, error: 'Holding not found' })
    expect(state.transactions.find((tx) => tx.id === TX_A)?.holding_id).toBe(HOLD_A1)
    expect(state.recalcCalls).toEqual([])
  })

  it('derives DELETE holding from the stored transaction and ignores a holdingId query', async () => {
    state.sessionUserId = USER_A
    const res = await deleteTransactionRoute(
      jsonRequest(`http://localhost/api/investments/transactions/${TX_A}?holdingId=${HOLD_B1}`, 'DELETE'),
      { params: Promise.resolve({ id: TX_A }) }
    )
    expect(res.status).toBe(200)
    expect(await readJson(res)).toEqual({ success: true })
    expect(state.transactions.some((tx) => tx.id === TX_A)).toBe(false)
    expect(state.transactions.some((tx) => tx.id === TX_B)).toBe(true)
    expect(state.recalcCalls).toEqual([HOLD_A1])
  })

  it('skips recalculation when update or delete affects zero rows', async () => {
    state.sessionUserId = USER_A
    state.zeroRowUpdate = true
    const patchRes = await patchTransaction(
      jsonRequest(`http://localhost/api/investments/transactions/${TX_A}`, 'PATCH', patchBody(HOLD_A2)),
      { params: Promise.resolve({ id: TX_A }) }
    )
    expect(patchRes.status).toBe(404)
    expect(state.recalcCalls).toEqual([])
    expect(state.transactions.find((tx) => tx.id === TX_A)?.holding_id).toBe(HOLD_A1)

    state.zeroRowUpdate = false
    state.zeroRowDelete = true
    const deleteRes = await deleteTransactionRoute(
      jsonRequest(`http://localhost/api/investments/transactions/${TX_A}`, 'DELETE'),
      { params: Promise.resolve({ id: TX_A }) }
    )
    expect(deleteRes.status).toBe(404)
    expect(state.recalcCalls).toEqual([])
    expect(state.transactions.some((tx) => tx.id === TX_A)).toBe(true)
  })
})

describe('investment transaction server actions', () => {
  const actionInput = (holdingId: string) => ({
    holdingId,
    type: 'buy' as const,
    quantity: 1,
    price: 1000,
    fees: 0,
    taxes: 0,
    transactionDate: '2026-01-01T00:00:00.000Z',
  })

  it('returns the failure envelope for missing principal and nonmember before repo work', async () => {
    const unauth = await updateTransactionAction(TX_A, actionInput(HOLD_A2))
    expect(unauth).toEqual({ success: false, error: 'Unauthorized' })
    expect(state.recalcCalls).toEqual([])

    state.sessionUserId = USER_B
    state.members.delete(USER_B)
    const forbidden = await deleteTransactionAction(TX_A)
    expect(forbidden).toEqual({ success: false, error: 'Forbidden' })
    expect(state.recalcCalls).toEqual([])
  })

  it('validates destination ownership and recalculates once per affected holding', async () => {
    state.sessionUserId = USER_A

    const foreign = await updateTransactionAction(TX_A, actionInput(HOLD_B1))
    expect(foreign).toEqual({ success: false, error: 'Holding not found' })
    expect(state.recalcCalls).toEqual([])

    const moved = await updateTransactionAction(TX_A, actionInput(HOLD_A2))
    expect(moved).toEqual({ success: true })
    expect(state.recalcCalls).toEqual([HOLD_A1, HOLD_A2])

    state.recalcCalls = []
    const unchanged = await updateTransactionAction(TX_A, actionInput(HOLD_A2))
    expect(unchanged).toEqual({ success: true })
    expect(state.recalcCalls).toEqual([HOLD_A2])
  })

  it('derives action delete holding from the fetched transaction and denies foreign ids', async () => {
    state.sessionUserId = USER_A

    const foreign = await deleteTransactionAction(TX_B)
    expect(foreign).toEqual({ success: false, error: 'Transaction not found' })
    expect(state.recalcCalls).toEqual([])
    expect(state.transactions.some((tx) => tx.id === TX_B)).toBe(true)

    const deleted = await deleteTransactionAction(TX_A)
    expect(deleted).toEqual({ success: true })
    expect(state.recalcCalls).toEqual([HOLD_A1])
    expect(state.transactions.some((tx) => tx.id === TX_A)).toBe(false)
  })
})

describe('Bibit private valuation', () => {
  beforeEach(() => {
    state = setupBibitState()
  })

  it('values each user from owner-scoped metadata and never shared Bibit quotes', async () => {
    state.sessionUserId = USER_B
    state.priceQueries = []
    const bOverviewRes = await getOverviewRoute(jsonRequest('http://localhost/api/investments/overview', 'GET'))
    expect(bOverviewRes.status).toBe(200)
    const bOverview = await readJson<OverviewJson>(bOverviewRes)
    expect(bOverview.success).toBe(true)
    expect(bOverview.data?.topHoldings).toHaveLength(1)
    expect(bOverview.data?.topHoldings[0]).toMatchObject({
      symbol: 'BIBIT-GROWTH',
      marketValue: 250,
      currentPrice: 250,
    })
    expect(bOverview.data?.totalValue).toBe(250)
    expect(state.priceQueries).toEqual([])

    state.sessionUserId = USER_A
    state.priceQueries = []
    const aOverviewRes = await getOverviewRoute(jsonRequest('http://localhost/api/investments/overview', 'GET'))
    expect(aOverviewRes.status).toBe(200)
    const aOverview = await readJson<OverviewJson>(aOverviewRes)
    expect(aOverview.success).toBe(true)
    const bySymbol = new Map((aOverview.data?.topHoldings ?? []).map((holding) => [holding.symbol, holding]))
    expect(bySymbol.get('BIBIT-GROWTH')).toMatchObject({ marketValue: 100, currentPrice: 100 })
    expect(bySymbol.get('BIBIT-RDN')).toMatchObject({ marketValue: 500000, currentPrice: 1 })
    expect(bySymbol.get('BBCA')).toMatchObject({ marketValue: 95000, currentPrice: 9500 })
    expect(aOverview.data?.totalValue).toBe(595100)
    expect(state.priceQueries.every((symbol) => !symbol.startsWith('BIBIT-'))).toBe(true)
  })

  it('uses the same valuation in account detail routes and action helpers', async () => {
    state.sessionUserId = USER_A
    state.priceQueries = []
    const aDetailRes = await getAccountRoute(
      jsonRequest(`http://localhost/api/investments/accounts/${ACC_A}`, 'GET'),
      { params: Promise.resolve({ id: ACC_A }) }
    )
    expect(aDetailRes.status).toBe(200)
    const aDetail = await readJson<AccountDetailJson>(aDetailRes)
    const aHoldings = new Map((aDetail.data?.holdings ?? []).map((holding) => [holding.symbol, holding]))
    expect(aHoldings.get('BIBIT-GROWTH')).toMatchObject({ marketValue: 100, currentPrice: 100 })
    expect(aHoldings.get('BIBIT-RDN')).toMatchObject({ marketValue: 500000, currentPrice: 1 })
    expect(aHoldings.get('BBCA')).toMatchObject({ marketValue: 95000, currentPrice: 9500 })
    expect(state.priceQueries.every((symbol) => !symbol.startsWith('BIBIT-'))).toBe(true)

    const foreignAccountRes = await getAccountRoute(
      jsonRequest(`http://localhost/api/investments/accounts/${ACC_B}`, 'GET'),
      { params: Promise.resolve({ id: ACC_B }) }
    )
    expect(foreignAccountRes.status).toBe(404)
    expect(await readJson(foreignAccountRes)).toEqual({ success: false, error: 'Account not found' })

    const aAction = await getAccountWithHoldings(ACC_A)
    expect(aAction.success).toBe(true)
    if (aAction.success && aAction.data) {
      const actionHoldings = new Map(aAction.data.holdings.map((holding) => [holding.symbol, holding]))
      expect(actionHoldings.get('BIBIT-GROWTH')).toMatchObject({ marketValue: 100, currentPrice: 100 })
      expect(actionHoldings.get('BIBIT-RDN')).toMatchObject({ marketValue: 500000, currentPrice: 1 })
      expect(actionHoldings.get('BBCA')).toMatchObject({ marketValue: 95000, currentPrice: 9500 })
    } else {
      throw new Error('expected action success')
    }

    const aOverviewAction = await getOverviewAction()
    expect(aOverviewAction.success).toBe(true)
    if (aOverviewAction.success && aOverviewAction.data) {
      const overviewHoldings = new Map(aOverviewAction.data.topHoldings.map((holding) => [holding.symbol, holding]))
      expect(overviewHoldings.get('BIBIT-GROWTH')).toMatchObject({ marketValue: 100, currentPrice: 100 })
    } else {
      throw new Error('expected overview action success')
    }

    state.sessionUserId = USER_B
    const bAction = await getAccountWithHoldings(ACC_B)
    expect(bAction.success).toBe(true)
    if (bAction.success && bAction.data) {
      expect(bAction.data.holdings).toHaveLength(1)
      expect(bAction.data.holdings[0]).toMatchObject({
        symbol: 'BIBIT-GROWTH',
        marketValue: 250,
        currentPrice: 250,
      })
    } else {
      throw new Error('expected B action success')
    }

    const crossAction = await getAccountWithHoldings(ACC_A)
    expect(crossAction).toEqual({ success: false, error: 'Account not found' })
  })

  it('falls back to cost for missing/invalid metadata, accepts zero, and keeps RDN/shared semantics', () => {
    expect(
      valueHolding({ symbol: 'BIBIT-X', quantity: 2, avg_buy_price: 30, metadata: {} }, 999)
    ).toMatchObject({ marketValue: 60, currentPrice: 30, costBasis: 60, gainLoss: 0 })

    expect(
      valueHolding({ symbol: 'BIBIT-X', quantity: 2, avg_buy_price: 30, metadata: { market_value: 0 } }, 999)
    ).toMatchObject({ marketValue: 0, currentPrice: 0 })

    expect(
      valueHolding({ symbol: 'BIBIT-X', quantity: 2, avg_buy_price: 30, metadata: { market_value: -5 } }, 999)
    ).toMatchObject({ marketValue: 60, currentPrice: 30 })

    expect(
      valueHolding({ symbol: 'BIBIT-RDN', quantity: 1234, avg_buy_price: 1, metadata: {} }, 999)
    ).toMatchObject({ marketValue: 1234, currentPrice: 1 })

    expect(
      valueHolding({ symbol: 'BBCA', quantity: 10, avg_buy_price: 9000, metadata: {} }, 9500)
    ).toMatchObject({ marketValue: 95000, currentPrice: 9500 })

    expect(
      valueHolding({ symbol: 'BBCA', quantity: 10, avg_buy_price: 9000, metadata: {} }, null)
    ).toMatchObject({ marketValue: 90000, currentPrice: null })
  })
})

describe('Bibit sync route authorization', () => {
  it('keeps OPTIONS unauthenticated and drops x-refresh-token from CORS headers', async () => {
    const res = await syncOptions(
      jsonRequest(SYNC_URL, 'OPTIONS', undefined, { origin: 'https://app.bibit.id' })
    )
    expect(res.status).toBe(204)
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('https://app.bibit.id')
    expect(res.headers.get('Access-Control-Allow-Headers') ?? '').not.toContain('x-refresh-token')
    expect(verifyApiKey).not.toHaveBeenCalled()
  })

  it('rejects a missing principal with 401 and never honors x-refresh-token', async () => {
    const res = await syncPost(
      jsonRequest(SYNC_URL, 'POST', {}, { origin: 'https://app.bibit.id', 'x-refresh-token': 'stale-token' })
    )
    expect(res.status).toBe(401)
    expect(await readJson(res)).toEqual({ success: false, error: 'Unauthorized' })
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('https://app.bibit.id')
    expect(verifyApiKey).not.toHaveBeenCalled()
  })

  it('denies an API key whose owner is not a vault member with 403', async () => {
    addUser(state, 'api-user')
    vi.mocked(verifyApiKey).mockResolvedValue({ valid: true, userId: 'api-user' })

    const res = await syncPost(
      jsonRequest(SYNC_URL, 'POST', {}, { origin: 'https://app.bibit.id', 'x-api-key': 'ft_sync_raw' })
    )
    expect(res.status).toBe(403)
    expect(await readJson(res)).toEqual({ success: false, error: 'Forbidden' })
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('https://app.bibit.id')
    expect(verifyApiKey).toHaveBeenCalledWith('ft_sync_raw', 'investments:sync')
  })

  it('maps API key rate limits, lookup failures, and invalid keys to their envelopes', async () => {
    vi.mocked(verifyApiKey).mockResolvedValue({
      valid: false,
      error: 'Too many attempts',
      status: 429,
      retryAfterSeconds: 12,
    })
    const limited = await syncPost(
      jsonRequest(SYNC_URL, 'POST', {}, { 'x-api-key': 'ft_sync_raw' })
    )
    expect(limited.status).toBe(429)
    expect(limited.headers.get('Retry-After')).toBe('12')
    expect(await readJson(limited)).toEqual({ success: false, error: 'Too many attempts' })

    vi.mocked(verifyApiKey).mockResolvedValue({ valid: false, error: 'Too many attempts', status: 429 })
    const limitedDefault = await syncPost(
      jsonRequest(SYNC_URL, 'POST', {}, { 'x-api-key': 'ft_sync_raw' })
    )
    expect(limitedDefault.status).toBe(429)
    expect(limitedDefault.headers.get('Retry-After')).toBe('1')

    vi.mocked(verifyApiKey).mockResolvedValue({
      valid: false,
      error: 'Authorization service unavailable',
      status: 503,
    })
    const unavailable = await syncPost(
      jsonRequest(SYNC_URL, 'POST', {}, { 'x-api-key': 'ft_sync_raw' })
    )
    expect(unavailable.status).toBe(503)
    expect(await readJson(unavailable)).toEqual({ success: false, error: 'Authorization service unavailable' })

    vi.mocked(verifyApiKey).mockResolvedValue({ valid: false, error: 'Invalid API key', status: 401 })
    const invalid = await syncPost(
      jsonRequest(SYNC_URL, 'POST', {}, { 'x-api-key': 'ft_sync_raw' })
    )
    expect(invalid.status).toBe(401)
    expect(await readJson(invalid)).toEqual({ success: false, error: 'Invalid API key' })
  })
})
