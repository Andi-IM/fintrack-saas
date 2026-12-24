import { describe, it, expect, vi, beforeEach } from 'vitest'
import { cookies } from 'next/headers'
import { POST } from '../reset/route'
import { resetDB } from '@/lib/repositories/fs-mock-db'

vi.mock('next/headers', () => ({ cookies: vi.fn() }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/lib/repositories/fs-mock-db', () => ({ resetDB: vi.fn() }))

const SECRET = 'run-secret'

function mockCookies(value?: string) {
  vi.mocked(cookies).mockResolvedValue({
    get: (name: string) =>
      name === 'fintrack_fake_session' && value !== undefined ? { name, value } : undefined,
  } as never)
}

function request(authorization?: string) {
  return new Request('http://localhost:3000/api/e2e/reset', {
    method: 'POST',
    headers: authorization ? { authorization } : {},
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  process.env.FINTRACK_E2E = 'true'
  process.env.FINTRACK_E2E_RESET_SECRET = SECRET
  mockCookies('valid_test_session')
})

describe('POST /api/e2e/reset', () => {
  it('returns 404 outside E2E mode', async () => {
    delete process.env.FINTRACK_E2E
    const res = await POST(request(`Bearer ${SECRET}`))
    expect(res.status).toBe(404)
    expect(resetDB).not.toHaveBeenCalled()
  })

  it('returns 404 in production even with the flag set', async () => {
    process.env.NODE_ENV = 'production'
    try {
      const res = await POST(request(`Bearer ${SECRET}`))
      expect(res.status).toBe(404)
      expect(resetDB).not.toHaveBeenCalled()
    } finally {
      process.env.NODE_ENV = 'test'
    }
  })

  it('returns 401 without the bearer secret', async () => {
    const res = await POST(request())
    expect(res.status).toBe(401)
    expect(resetDB).not.toHaveBeenCalled()
  })

  it('returns 401 with a wrong secret', async () => {
    const res = await POST(request('Bearer wrong'))
    expect(res.status).toBe(401)
    expect(resetDB).not.toHaveBeenCalled()
  })

  it('returns 401 when the fake session cookie is missing', async () => {
    mockCookies()
    const res = await POST(request(`Bearer ${SECRET}`))
    expect(res.status).toBe(401)
    expect(resetDB).not.toHaveBeenCalled()
  })

  it('resets the fake DB with a valid secret and fake session', async () => {
    const res = await POST(request(`Bearer ${SECRET}`))
    expect(res.status).toBe(200)
    expect(resetDB).toHaveBeenCalledTimes(1)
  })
})
