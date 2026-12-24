import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const createAdminClient = vi.fn()

vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: (...args: unknown[]) => createAdminClient(...args),
}))

import { POST as refreshPrices } from '@/app/api/investments/refresh-prices/route'

const JOB_SECRET = 'refresh-job-secret-0123456789abcdef'
const INGESTION_SECRET = 'ingestion-job-secret-0123456789abcdef'
const SUPABASE_URL = 'https://project.supabase.co'

const rpc = vi.fn()
let holdingsRows: Array<{ asset_class: string }> = []
let rangeCalls: Array<[number, number]> = []

function postRequest(authorization?: string): Request {
  const headers: Record<string, string> = {}
  if (authorization) headers.authorization = authorization
  return new Request('http://localhost/api/investments/refresh-prices', { method: 'POST', headers })
}

function createAdminFake() {
  const query = {
    select: vi.fn(() => query),
    order: vi.fn(() => query),
    range: vi.fn(async (from: number, to: number) => {
      rangeCalls.push([from, to])
      return { data: holdingsRows.slice(from, to + 1), error: null }
    }),
  }
  return {
    rpc,
    from: vi.fn(() => query),
  }
}

let originalEnv: Record<string, string | undefined>
let fetchMock: ReturnType<typeof vi.fn>

beforeEach(() => {
  originalEnv = {
    PRICE_REFRESH_JOB_SECRET: process.env.PRICE_REFRESH_JOB_SECRET,
    PRICE_INGESTION_JOB_SECRET: process.env.PRICE_INGESTION_JOB_SECRET,
    NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
  }
  process.env.PRICE_REFRESH_JOB_SECRET = JOB_SECRET
  process.env.PRICE_INGESTION_JOB_SECRET = INGESTION_SECRET
  process.env.NEXT_PUBLIC_SUPABASE_URL = SUPABASE_URL

  createAdminClient.mockReset()
  createAdminClient.mockReturnValue(createAdminFake())
  rpc.mockReset()
  holdingsRows = [{ asset_class: 'equity' }, { asset_class: 'crypto' }, { asset_class: 'cash' }]
  rangeCalls = []
  rpc.mockImplementation(async (fn: string) => {
    if (fn === 'consume_price_refresh_attempt') {
      return { data: [{ allowed: true, retry_after_seconds: 0 }], error: null }
    }
    if (fn === 'refresh_all_portfolio_snapshots') {
      return { data: null, error: null }
    }
    return { data: null, error: null }
  })
  fetchMock = vi.fn(async () => new Response('{"success":true}', { status: 200 }))
  vi.stubGlobal('fetch', fetchMock)
  const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
  // Restored after each test through vi.restoreAllMocks in afterEach.
  void errorSpy
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  process.env.PRICE_REFRESH_JOB_SECRET = originalEnv.PRICE_REFRESH_JOB_SECRET
  process.env.PRICE_INGESTION_JOB_SECRET = originalEnv.PRICE_INGESTION_JOB_SECRET
  process.env.NEXT_PUBLIC_SUPABASE_URL = originalEnv.NEXT_PUBLIC_SUPABASE_URL
})

describe('POST /api/investments/refresh-prices', () => {
  it('returns 401 without a bearer token', async () => {
    const response = await refreshPrices(postRequest())
    expect(response.status).toBe(401)
    expect(await response.json()).toEqual({ success: false, error: 'Unauthorized' })
    expect(createAdminClient).not.toHaveBeenCalled()
  })

  it('returns 401 with a wrong secret or JWT-shaped token', async () => {
    const wrong = await refreshPrices(postRequest('Bearer wrong-secret-value-0123456789abcdef'))
    expect(wrong.status).toBe(401)

    const jwt = await refreshPrices(
      postRequest('Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyIn0.signature'),
    )
    expect(jwt.status).toBe(401)
    expect(rpc).not.toHaveBeenCalled()
  })

  it('returns 503 when the refresh job secret is not configured', async () => {
    delete process.env.PRICE_REFRESH_JOB_SECRET
    const response = await refreshPrices(postRequest(`Bearer ${JOB_SECRET}`))
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ success: false, error: 'Refresh job not configured' })
  })

  it('returns 429 with Retry-After when rate limited', async () => {
    rpc.mockImplementation(async (fn: string) => {
      if (fn === 'consume_price_refresh_attempt') {
        return { data: [{ allowed: false, retry_after_seconds: 42 }], error: null }
      }
      return { data: null, error: null }
    })
    const response = await refreshPrices(postRequest(`Bearer ${JOB_SECRET}`))
    expect(response.status).toBe(429)
    expect(response.headers.get('Retry-After')).toBe('42')
    expect(await response.json()).toEqual({ success: false, error: 'Price refresh is rate limited' })
    expect(fetchMock).not.toHaveBeenCalled()
    expect(rpc).toHaveBeenCalledWith('consume_price_refresh_attempt', {
      p_scope: 'investment-price-refresh',
    })
  })

  it('triggers matching ingestion functions with the server secret and refreshes snapshots', async () => {
    const response = await refreshPrices(postRequest(`Bearer ${JOB_SECRET}`))
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body).toEqual({
      success: true,
      data: {
        triggered: ['price-ingestion-idx', 'price-ingestion-crypto'],
        failed: [],
        snapshotsRefreshed: true,
      },
    })

    const urls = fetchMock.mock.calls.map(([url]) => String(url))
    expect(urls.sort()).toEqual([
      `${SUPABASE_URL}/functions/v1/price-ingestion-crypto`,
      `${SUPABASE_URL}/functions/v1/price-ingestion-idx`,
    ])
    for (const [, init] of fetchMock.mock.calls) {
      expect((init as RequestInit).headers).toMatchObject({
        Authorization: `Bearer ${INGESTION_SECRET}`,
      })
    }
    expect(rpc).toHaveBeenCalledWith('refresh_all_portfolio_snapshots')
    expect(JSON.stringify(body)).not.toContain(JOB_SECRET)
    expect(JSON.stringify(body)).not.toContain(INGESTION_SECRET)
  })

  it('pages past the 1000-row cap so a later asset class is not dropped', async () => {
    holdingsRows = [
      ...Array.from({ length: 1000 }, () => ({ asset_class: 'equity' })),
      { asset_class: 'crypto' },
    ]
    const response = await refreshPrices(postRequest(`Bearer ${JOB_SECRET}`))
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.data.triggered).toEqual(['price-ingestion-idx', 'price-ingestion-crypto'])
    expect(rangeCalls).toEqual([
      [0, 999],
      [1000, 1999],
    ])
    const urls = fetchMock.mock.calls.map(([url]) => String(url))
    expect(urls).toContain(`${SUPABASE_URL}/functions/v1/price-ingestion-crypto`)
  })

  it('reports a partial failure without exposing provider output', async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (String(url).endsWith('price-ingestion-crypto')) {
        return new Response('provider internal stack', { status: 502 })
      }
      return new Response('{"success":true}', { status: 200 })
    })
    const response = await refreshPrices(postRequest(`Bearer ${JOB_SECRET}`))
    expect(response.status).toBe(502)
    const body = await response.json()
    expect(body.success).toBe(false)
    expect(body.data.failed).toEqual(['price-ingestion-crypto'])
    expect(JSON.stringify(body)).not.toContain('provider internal stack')
  })

  it('treats a 200 without success, or an IDX run that wrote no prices, as failed', async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (String(url).endsWith('price-ingestion-idx')) {
        return new Response(JSON.stringify({ success: true, updated: 0, totalSymbols: 3 }), { status: 200 })
      }
      return new Response('{"ok":true}', { status: 200 })
    })
    const response = await refreshPrices(postRequest(`Bearer ${JOB_SECRET}`))
    expect(response.status).toBe(502)
    const body = await response.json()
    expect(body.data.failed).toEqual(['price-ingestion-idx', 'price-ingestion-crypto'])
  })
})
