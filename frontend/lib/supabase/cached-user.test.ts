import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { User } from '@supabase/supabase-js'
import { getAuthService } from '@/lib/auth'
import { FakeAuthService } from '@/lib/auth/fake-auth'
import { getCachedUser } from './cached-user'

const mockCookies = vi.hoisted(() => vi.fn())
const mockHeaders = vi.hoisted(() => vi.fn())

vi.mock('react', () => ({ cache: (fn: unknown) => fn }))
vi.mock('next/headers', () => ({ cookies: mockCookies, headers: mockHeaders }))
vi.mock('@/lib/auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/auth')>()
  return { ...actual, getAuthService: vi.fn() }
})

const ORIGINAL_ENV = { ...process.env }

function makeUser(overrides: Record<string, unknown> = {}): User {
  return {
    id: 'user-1',
    email: 'owner@example.com',
    email_confirmed_at: '2026-01-01T00:00:00Z',
    ...overrides,
  } as User
}

function mockAuthService(options: {
  user?: User | null
  getUserError?: unknown
  member?: boolean | null
  memberError?: unknown
} = {}) {
  const getUser = vi.fn().mockResolvedValue({
    data: { user: options.user === undefined ? makeUser() : options.user },
    error: options.getUserError ?? null,
  })
  const isVaultMember = vi.fn().mockResolvedValue({
    data: options.member === undefined ? true : options.member,
    error: options.memberError ?? null,
  })
  vi.mocked(getAuthService).mockReturnValue({ getUser, isVaultMember } as never)
  return { getUser, isVaultMember }
}

describe('getCachedUser', () => {
  beforeEach(() => {
    process.env = { ...ORIGINAL_ENV, AUTHORIZED_EMAIL: 'owner@example.com' }
    vi.clearAllMocks()
    mockHeaders.mockReturnValue(new Headers({ 'x-user-id': 'attacker-id', 'x-user-email': 'attacker@example.com' }))
  })

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV }
  })

  it('returns null without a session even when spoofed identity headers are present', async () => {
    mockAuthService({ user: null, getUserError: { message: 'Auth session missing!' } })

    await expect(getCachedUser()).resolves.toBeNull()
    expect(mockHeaders).not.toHaveBeenCalled()
  })

  it('returns the verified session identity when spoofed headers conflict', async () => {
    mockAuthService({
      user: makeUser({ id: 'session-user', email: 'owner@example.com' }),
      member: true,
    })

    await expect(getCachedUser()).resolves.toEqual({ id: 'session-user', email: 'owner@example.com' })
    expect(mockHeaders).not.toHaveBeenCalled()
  })

  it.each([
    { label: 'unverified email', user: makeUser({ email_confirmed_at: null }), member: true },
    { label: 'unauthorized email', user: makeUser({ email: 'other@example.com' }), member: true },
    { label: 'missing email', user: makeUser({ email: undefined }), member: true },
    { label: 'nonmember', user: makeUser(), member: false },
    { label: 'membership error', user: makeUser(), member: null, memberError: { message: 'db down' } },
    { label: 'session error', user: makeUser(), member: true, getUserError: { message: 'token revoked' } },
  ])('returns null for $label', async ({ user, member, memberError, getUserError }) => {
    mockAuthService({ user, member, memberError, getUserError })

    await expect(getCachedUser()).resolves.toBeNull()
  })

  it('works with the FakeAuthService through the same AuthService interface', async () => {
    vi.mocked(getAuthService).mockReturnValue(new FakeAuthService())

    mockCookies.mockResolvedValue({ has: () => true, get: () => undefined })
    await expect(getCachedUser()).resolves.toEqual({ id: 'mock-user-id', email: 'owner@example.com' })

    mockCookies.mockResolvedValue({ has: () => false, get: () => undefined })
    await expect(getCachedUser()).resolves.toBeNull()
  })
})
