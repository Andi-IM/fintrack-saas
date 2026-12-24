import { beforeEach, describe, expect, it, vi } from 'vitest'

const authorize = vi.fn()
const repoRefresh = vi.fn()
const adminRpc = vi.fn()
const holdingsPage = vi.fn()
const fetchMock = vi.fn()

vi.mock('../_auth', () => ({
  authorizeInvestmentRequest: (...args: unknown[]) => authorize(...args),
}))

vi.mock('@/lib/auth/vault-guard', () => ({
  vaultGuardResponse: (failure: { status: number; error: string }) =>
    new Response(JSON.stringify({ success: false, error: failure.error }), { status: failure.status }),
}))

vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => ({ rpc: (...args: unknown[]) => adminRpc(...args) }),
}))

import { POST } from '../refresh-prices/manual/route'

const APP_ORIGIN = 'https://app.example.test'
const SECRET = 'a'.repeat(40)
const USER_ID = '11111111-1111-4111-8111-111111111111'

function request(headers: Record<string, string> = { origin: APP_ORIGIN }): Request {
  return new Request(`${APP_ORIGIN}/api/investments/refresh-prices/manual`, { method: 'POST', headers })
}

function allowAuth() {
  authorize.mockResolvedValue({
    ok: true,
    userId: USER_ID,
    repo: { refreshPortfolioSnapshot: repoRefresh },
    supabase: {
      from: () => ({
        select: () => ({
          order: () => ({ range: (...args: unknown[]) => holdingsPage(...args) }),
        }),
      }),
    },
  })
}

function ingestionResponse(status = 200, body: unknown = { success: true, updated: 1, totalSymbols: 1 }) {
  return new Response(JSON.stringify(body), { status })
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv('APP_URL', APP_ORIGIN)
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://project.supabase.co')
  vi.stubEnv('PRICE_INGESTION_JOB_SECRET', SECRET)
  vi.stubGlobal('fetch', fetchMock)
  adminRpc.mockResolvedValue({ data: [{ allowed: true, retry_after_seconds: 0 }], error: null })
  holdingsPage.mockResolvedValue({ data: [{ asset_class: 'equity' }], error: null })
  repoRefresh.mockResolvedValue(undefined)
  fetchMock.mockResolvedValue(ingestionResponse())
  allowAuth()
})

describe('POST /api/investments/refresh-prices/manual', () => {
  it('rejects a cross-origin request before any work', async () => {
    const response = await POST(request({ origin: 'https://evil.example' }))
    expect(response.status).toBe(403)
    expect(authorize).not.toHaveBeenCalled()
    expect(adminRpc).not.toHaveBeenCalled()
  })

  it('returns the auth failure when there is no verified session', async () => {
    authorize.mockResolvedValue({ ok: false, failure: { ok: false, status: 401, error: 'Unauthorized' } })
    const response = await POST(request())
    expect(response.status).toBe(401)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('returns 503 without spending a rate-limit attempt when the job secret is unset', async () => {
    vi.stubEnv('PRICE_INGESTION_JOB_SECRET', '')
    const response = await POST(request())
    expect(response.status).toBe(503)
    expect(adminRpc).not.toHaveBeenCalled()
  })

  it('returns 429 with Retry-After when the owner window is still open', async () => {
    adminRpc.mockResolvedValueOnce({ data: [{ allowed: false, retry_after_seconds: 42 }], error: null })
    const response = await POST(request())
    expect(response.status).toBe(429)
    expect(response.headers.get('Retry-After')).toBe('42')
    expect(fetchMock).not.toHaveBeenCalled()
    expect(repoRefresh).not.toHaveBeenCalled()
  })

  it('calls only the ingestion function for held asset classes and refreshes the owner snapshot', async () => {
    const response = await POST(request())
    expect(response.status).toBe(200)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('https://project.supabase.co/functions/v1/price-ingestion-idx')
    expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${SECRET}`)
    expect(repoRefresh).toHaveBeenCalledWith(USER_ID)
  })

  it('returns 502 and no success when a provider function fails', async () => {
    fetchMock.mockResolvedValueOnce(ingestionResponse(500, { error: 'provider stack trace' }))
    const response = await POST(request())
    const body = (await response.json()) as { success: boolean; error: string }
    expect(response.status).toBe(502)
    expect(body.success).toBe(false)
    expect(body.error).toBe('Some price providers failed')
    expect(JSON.stringify(body)).not.toContain('stack trace')
  })

  it('maps a held ingestion lease (409) to 429 busy', async () => {
    fetchMock.mockResolvedValueOnce(ingestionResponse(409, { error: 'Job already running' }))
    const response = await POST(request())
    expect(response.status).toBe(429)
    expect(response.headers.get('Retry-After')).toBe('60')
  })
})
