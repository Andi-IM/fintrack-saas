import { describe, it, expect, vi, beforeEach } from 'vitest'

const authorizeInvestmentRequest = vi.fn()

vi.mock('../_auth', () => ({
  authorizeInvestmentRequest: (...args: unknown[]) => authorizeInvestmentRequest(...args),
}))

import { POST as importPost } from '@/app/api/investments/import/route'
import { DELETE as deleteAll } from '@/app/api/investments/data/route'

const USER_ID = '00000000-0000-4000-8000-000000000001'
const ACCOUNT_ID = '11111111-1111-4111-8111-111111111111'
const HOLDING_ID = '22222222-2222-4222-8222-222222222222'
const TRANSACTION_ID = '33333333-3333-4333-8333-333333333333'
const TIMESTAMP = '2026-01-02T00:00:00.000Z'

function validExport(): Record<string, unknown> {
  return {
    version: 1,
    exportedAt: TIMESTAMP,
    accounts: [
      {
        id: ACCOUNT_ID,
        name: 'Broker',
        type: 'stock',
        broker: null,
        currency: 'IDR',
        created_at: TIMESTAMP,
        updated_at: TIMESTAMP,
      },
    ],
    holdings: [
      {
        id: HOLDING_ID,
        account_id: ACCOUNT_ID,
        symbol: 'BBCA',
        name: 'Bank Central Asia',
        asset_class: 'equity',
        quantity: 2,
        avg_buy_price: 1000,
        currency: 'IDR',
        metadata: { bibit_id: 1, market_value: 2000 },
        created_at: TIMESTAMP,
        updated_at: TIMESTAMP,
      },
    ],
    transactions: [
      {
        id: TRANSACTION_ID,
        holding_id: HOLDING_ID,
        type: 'buy',
        quantity: 2,
        price: 1000,
        fees: 0,
        taxes: 0,
        transaction_date: TIMESTAMP,
        settlement_date: null,
        notes: null,
        external_id: null,
        created_at: TIMESTAMP,
        updated_at: TIMESTAMP,
      },
    ],
    portfolioSnapshots: [
      {
        snapshot_date: '2026-01-02',
        total_value: 2000,
        total_cost: 2000,
        day_change: 0,
        day_change_pct: 0,
        created_at: TIMESTAMP,
      },
    ],
  }
}

function jsonRequest(url: string, method: string, body: unknown): Request {
  return new Request(url, {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

function uploadRequest(payload: unknown): Request {
  // jsdom File is incompatible with undici's multipart parser, so emulate the
  // parsed form the route receives in the Node runtime.
  const text = JSON.stringify(payload)
  const file = { size: Buffer.byteLength(text, 'utf8'), text: async () => text }
  const form = { get: (name: string) => (name === 'file' ? file : null) }
  return {
    headers: new Headers({ 'content-type': 'multipart/form-data; boundary=test' }),
    formData: async () => form,
  } as unknown as Request
}

let rpc: ReturnType<typeof vi.fn>

function authorize() {
  rpc = vi.fn()
  authorizeInvestmentRequest.mockResolvedValue({
    ok: true,
    userId: USER_ID,
    repo: {},
    supabase: { rpc },
  })
}

describe('POST /api/investments/import', () => {
  beforeEach(() => {
    authorizeInvestmentRequest.mockReset()
  })

  it('rejects unauthenticated requests before parsing the body', async () => {
    authorizeInvestmentRequest.mockResolvedValue({
      ok: false,
      failure: { ok: false, status: 401, error: 'Unauthorized' },
    })
    const response = await importPost(uploadRequest(validExport()))
    expect(response.status).toBe(401)
    expect(await response.json()).toEqual({ success: false, error: 'Unauthorized' })
  })

  it('rejects an invalid or non-strict payload without calling the RPC', async () => {
    authorize()
    const invalid = { ...validExport(), unexpected: true }
    const response = await importPost(uploadRequest(invalid))
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ success: false, error: 'Invalid investment export file' })
    expect(rpc).not.toHaveBeenCalled()
  })

  it('rejects broken parent references before writing', async () => {
    authorize()
    const broken = validExport()
    broken.holdings = [
      { ...(broken.holdings as Record<string, unknown>[])[0], account_id: '99999999-9999-4999-8999-999999999999' },
    ]
    const response = await importPost(uploadRequest(broken))
    expect(response.status).toBe(400)
    expect(rpc).not.toHaveBeenCalled()
  })

  it('imports a valid multipart export through the owner-scoped RPC', async () => {
    authorize()
    rpc.mockResolvedValue({
      data: { accounts: 1, holdings: 1, transactions: 1, portfolioSnapshots: 1 },
      error: null,
    })
    const response = await importPost(uploadRequest(validExport()))
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      success: true,
      data: { accounts: 1, holdings: 1, transactions: 1, portfolioSnapshots: 1 },
    })
    expect(rpc).toHaveBeenCalledWith('import_investment_data', { p_payload: validExport() })
  })

  it('accepts a raw JSON body too', async () => {
    authorize()
    rpc.mockResolvedValue({
      data: { accounts: 1, holdings: 1, transactions: 1, portfolioSnapshots: 1 },
      error: null,
    })
    const response = await importPost(
      jsonRequest('http://localhost/api/investments/import', 'POST', validExport()),
    )
    expect(response.status).toBe(200)
    expect(rpc).toHaveBeenCalledTimes(1)
  })

  it('maps a non-empty portfolio conflict to 409 without leaking the raw error', async () => {
    authorize()
    rpc.mockResolvedValue({
      data: null,
      error: { code: 'P0001', message: 'investment_portfolio_not_empty' },
    })
    const response = await importPost(uploadRequest(validExport()))
    expect(response.status).toBe(409)
    const body = await response.json()
    expect(body.success).toBe(false)
    expect(body.error).toContain('not empty')
    expect(body.error).not.toContain('investment_portfolio_not_empty')
  })

  it('maps unexpected RPC failures to a safe 500', async () => {
    authorize()
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    rpc.mockResolvedValue({
      data: null,
      error: { code: 'XX000', message: 'internal detail leaked here' },
    })
    const response = await importPost(uploadRequest(validExport()))
    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({ success: false, error: 'Failed to import investment data' })
    errorSpy.mockRestore()
  })

  it('forwards decimal strings unchanged so no digit is lost before the RPC', async () => {
    authorize()
    rpc.mockResolvedValue({
      data: { accounts: 1, holdings: 1, transactions: 1, portfolioSnapshots: 1 },
      error: null,
    })
    const payload = validExport()
    const [holding] = payload.holdings as Record<string, unknown>[]
    holding.quantity = '9999999999999999.99999999'
    holding.avg_buy_price = null
    const [snapshot] = payload.portfolioSnapshots as Record<string, unknown>[]
    snapshot.total_value = '12345678901234567890.12'

    const response = await importPost(uploadRequest(payload))

    expect(response.status).toBe(200)
    expect(rpc).toHaveBeenCalledWith('import_investment_data', { p_payload: payload })
  })

  it.each([
    ['too many fraction digits for the column scale', 'quantity', '1.123456789'],
    ['too many integer digits for the column', 'quantity', '12345678901234567'],
    ['a snapshot value over its scale', 'total_value', '1.001'],
    ['exponent notation', 'quantity', '1e3'],
    ['leading or trailing whitespace', 'quantity', ' 1'],
    ['an empty string', 'quantity', ''],
    ['a non-finite word', 'quantity', 'NaN'],
  ])('rejects %s before writing', async (_label, field, value) => {
    authorize()
    const payload = validExport()
    if (field === 'quantity') {
      ;(payload.holdings as Record<string, unknown>[])[0].quantity = value
    } else {
      ;(payload.portfolioSnapshots as Record<string, unknown>[])[0].total_value = value
    }

    const response = await importPost(uploadRequest(payload))

    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ success: false, error: 'Invalid investment export file' })
    expect(rpc).not.toHaveBeenCalled()
  })
})

describe('DELETE /api/investments/data', () => {
  beforeEach(() => {
    authorizeInvestmentRequest.mockReset()
  })

  it('rejects missing or wrong confirmation tokens without calling the RPC', async () => {
    authorize()
    for (const body of [{}, { confirmation: 'delete' }, { confirmation: 'DELETE', extra: true }]) {
      const response = await deleteAll(
        jsonRequest('http://localhost/api/investments/data', 'DELETE', body),
      )
      expect(response.status).toBe(400)
      expect((await response.json()).success).toBe(false)
    }
    expect(rpc).not.toHaveBeenCalled()
  })

  it('deletes through the owner-scoped RPC when DELETE is confirmed', async () => {
    authorize()
    rpc.mockResolvedValue({ data: { accounts: 2, portfolioSnapshots: 5 }, error: null })
    const response = await deleteAll(
      jsonRequest('http://localhost/api/investments/data', 'DELETE', { confirmation: 'DELETE' }),
    )
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      success: true,
      data: { accounts: 2, portfolioSnapshots: 5 },
    })
    expect(rpc).toHaveBeenCalledWith('delete_investment_data')
  })

  it('rejects unauthenticated requests', async () => {
    authorizeInvestmentRequest.mockResolvedValue({
      ok: false,
      failure: { ok: false, status: 403, error: 'Forbidden' },
    })
    const response = await deleteAll(
      jsonRequest('http://localhost/api/investments/data', 'DELETE', { confirmation: 'DELETE' }),
    )
    expect(response.status).toBe(403)
  })

  it('returns a safe error when the RPC fails', async () => {
    authorize()
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    rpc.mockResolvedValue({
      data: null,
      error: { code: 'XX000', message: 'delete failed with internal detail' },
    })
    const response = await deleteAll(
      jsonRequest('http://localhost/api/investments/data', 'DELETE', { confirmation: 'DELETE' }),
    )
    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({ success: false, error: 'Failed to delete investment data' })
    errorSpy.mockRestore()
  })
})
