import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { GET } from './route'

const mockCreateClient = vi.hoisted(() => vi.fn())

vi.mock('@/lib/supabase/server', () => ({
  createClient: mockCreateClient,
}))

const ORIGINAL_ENV = { ...process.env }

interface ExchangeOptions {
  email?: string | null
  emailConfirmedAt?: string | null
  exchangeError?: unknown
  member?: boolean | null
  memberError?: unknown
}

function mockSupabase(options: ExchangeOptions = {}) {
  const signOut = vi.fn().mockResolvedValue({ error: null })
  const exchangeCodeForSession = vi.fn().mockResolvedValue({
    data: options.exchangeError
      ? null
      : {
          user: {
            id: 'user-1',
            email: options.email === undefined ? 'owner@example.com' : options.email,
            email_confirmed_at: options.emailConfirmedAt === undefined ? '2026-01-01T00:00:00Z' : options.emailConfirmedAt,
          },
        },
    error: options.exchangeError ?? null,
  })
  const rpc = vi.fn().mockResolvedValue({
    data: options.member === undefined ? true : options.member,
    error: options.memberError ?? null,
  })
  mockCreateClient.mockResolvedValue({
    auth: { exchangeCodeForSession, signOut },
    rpc,
  } as unknown as SupabaseClient)
  return { exchangeCodeForSession, signOut, rpc }
}

function callbackRequest(query: string, headers: Record<string, string> = {}) {
  return new Request(`http://localhost:3000/auth/callback?${query}`, { headers })
}

function redirectUrl(response: Response): URL {
  const location = response.headers.get('location')
  expect(location).toBeTruthy()
  return new URL(location as string)
}

describe('auth callback redirect', () => {
  beforeEach(() => {
    process.env = { ...ORIGINAL_ENV, AUTHORIZED_EMAIL: 'owner@example.com' }
    delete process.env.APP_URL
    vi.clearAllMocks()
  })

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV }
  })

  it('redirects a valid member to the requested relative path with query and hash', async () => {
    mockSupabase({ member: true })
    const response = await GET(callbackRequest('code=abc&next=%2Finvestments%3Ftab%3D1%23x'))
    const target = redirectUrl(response)
    expect(target.origin).toBe('http://localhost:3000')
    expect(target.pathname).toBe('/investments')
    expect(target.search).toBe('?tab=1')
    expect(target.hash).toBe('#x')
  })

  it('defaults to the root path when next is absent', async () => {
    mockSupabase({ member: true })
    const target = redirectUrl(await GET(callbackRequest('code=abc')))
    expect(target.origin).toBe('http://localhost:3000')
    expect(target.pathname).toBe('/')
  })

  it.each([
    { label: 'userinfo-like host', next: '@evil.example' },
    { label: 'dot host', next: '.evil.example' },
    { label: 'protocol-relative', next: '//evil.example' },
    { label: 'backslash-prefixed', next: '/\\evil.example' },
    { label: 'absolute url', next: 'https://evil.example' },
    { label: 'tab control char', next: '/\t/evil.example' },
  ])('falls back to root for unsafe next ($label)', async ({ next }) => {
    mockSupabase({ member: true })
    const target = redirectUrl(await GET(callbackRequest(`code=abc&next=${encodeURIComponent(next)}`)))
    expect(target.origin).toBe('http://localhost:3000')
    expect(target.pathname).toBe('/')
  })

  it('keeps encoded backslashes relative on the same origin without decoding again', async () => {
    mockSupabase({ member: true })
    const target = redirectUrl(await GET(callbackRequest(`code=abc&next=${encodeURIComponent('/%5c%5cevil.example')}`)))
    expect(target.origin).toBe('http://localhost:3000')
    expect(target.pathname).toBe('/%5c%5cevil.example')
  })

  it('ignores a forged forwarded host header', async () => {
    mockSupabase({ member: true })
    const target = redirectUrl(
      await GET(callbackRequest('code=abc&next=%2Finvestments', { 'x-forwarded-host': 'evil.example' }))
    )
    expect(target.origin).toBe('http://localhost:3000')
    expect(target.pathname).toBe('/investments')
  })

  it('uses a valid configured APP_URL as the redirect base', async () => {
    process.env.APP_URL = 'https://app.example.com/some/path'
    mockSupabase({ member: true })
    const target = redirectUrl(await GET(callbackRequest('code=abc&next=%2Finvestments%3Ftab%3D1%23x')))
    expect(target.origin).toBe('https://app.example.com')
    expect(target.pathname).toBe('/investments')
    expect(target.search).toBe('?tab=1')
    expect(target.hash).toBe('#x')
  })

  it('falls back to the request origin when APP_URL is invalid', async () => {
    process.env.APP_URL = 'javascript:alert(1)'
    mockSupabase({ member: true })
    const target = redirectUrl(await GET(callbackRequest('code=abc&next=%2Finvestments')))
    expect(target.origin).toBe('http://localhost:3000')
    expect(target.pathname).toBe('/investments')
  })

  it('signs out a nonmember and redirects to the login error page', async () => {
    const { signOut } = mockSupabase({ member: false })
    const target = redirectUrl(await GET(callbackRequest('code=abc&next=%2Finvestments')))
    expect(signOut).toHaveBeenCalledTimes(1)
    expect(target.origin).toBe('http://localhost:3000')
    expect(target.pathname).toBe('/login')
    expect(target.searchParams.get('message')).toBe('Unauthorized vault access')
  })

  it('redirects to the login error page when code exchange fails', async () => {
    mockSupabase({ exchangeError: { message: 'bad code' } })
    const target = redirectUrl(await GET(callbackRequest('code=abc')))
    expect(target.origin).toBe('http://localhost:3000')
    expect(target.pathname).toBe('/login')
    expect(target.searchParams.get('message')).toBe('Could not authenticate user')
  })
})
