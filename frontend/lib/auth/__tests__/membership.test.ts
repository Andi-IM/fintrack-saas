import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { NextRequest } from 'next/server'
import { createServerClient } from '@supabase/ssr'
import { isAuthorizedEmail, normalizeEmail } from '../authorized-email'
import { requireVaultSession, requireVaultMemberForUser } from '../vault-guard'
import { updateSession } from '@/lib/supabase/middleware'
import { createAdminClient } from '@/lib/supabase/admin'

vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: vi.fn(),
}))

vi.mock('@supabase/ssr', () => ({
  createServerClient: vi.fn(),
}))

interface SessionUser {
  id: string
  email: string | null
  email_confirmed_at?: string | null
  confirmed_at?: string | null
}

function makeSessionClient(options: {
  user?: SessionUser | null
  getUserError?: unknown
  member?: boolean | null
  rpcError?: unknown
}) {
  const rpc = vi.fn().mockResolvedValue({ data: options.member ?? null, error: options.rpcError ?? null })
  const client = {
    auth: {
      getUser: vi.fn().mockResolvedValue({
        data: { user: options.user ?? null },
        error: options.getUserError ?? null,
      }),
      signOut: vi.fn().mockResolvedValue({ error: null }),
    },
    rpc,
  } as unknown as SupabaseClient
  return { client, rpc }
}

const ORIGINAL_ENV = { ...process.env }

describe('Allowlist normalization', () => {
  beforeEach(() => {
    process.env = { ...ORIGINAL_ENV }
  })

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV }
  })

  it('fails closed when AUTHORIZED_EMAIL is missing or blank', () => {
    delete process.env.AUTHORIZED_EMAIL
    expect(isAuthorizedEmail('owner@example.com')).toBe(false)
    expect(isAuthorizedEmail(null)).toBe(false)

    process.env.AUTHORIZED_EMAIL = '   '
    expect(isAuthorizedEmail('owner@example.com')).toBe(false)
  })

  it('normalizes case and whitespace', () => {
    process.env.AUTHORIZED_EMAIL = '  Owner@Example.COM '
    expect(normalizeEmail(' OWNER@example.com ')).toBe('owner@example.com')
    expect(isAuthorizedEmail(' OWNER@example.com ')).toBe(true)
    expect(isAuthorizedEmail('other@example.com')).toBe(false)
  })
})

describe('requireVaultSession', () => {
  beforeEach(() => {
    process.env = { ...ORIGINAL_ENV, AUTHORIZED_EMAIL: 'owner@example.com' }
    vi.clearAllMocks()
  })

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV }
  })

  it('denies a nonmember with a valid verified Supabase session', async () => {
    const { client, rpc } = makeSessionClient({
      user: {
        id: 'user-1',
        email: 'owner@example.com',
        email_confirmed_at: '2026-01-01T00:00:00Z',
      },
      member: false,
    })

    const guard = await requireVaultSession(client)

    expect(guard).toEqual({ ok: false, status: 403, error: 'Forbidden' })
    expect(rpc).toHaveBeenCalledWith('is_fintrack_vault_member')
  })

  it('allows a verified member', async () => {
    const { client } = makeSessionClient({
      user: {
        id: 'user-1',
        email: 'Owner@Example.com',
        email_confirmed_at: '2026-01-01T00:00:00Z',
      },
      member: true,
    })

    const guard = await requireVaultSession(client)

    expect(guard).toEqual({ ok: true, userId: 'user-1', email: 'Owner@Example.com' })
  })

  it('denies an unverified email before membership lookup', async () => {
    const { client, rpc } = makeSessionClient({
      user: { id: 'user-1', email: 'owner@example.com', email_confirmed_at: null },
      member: true,
    })

    const guard = await requireVaultSession(client)

    expect(guard).toEqual({ ok: false, status: 403, error: 'Forbidden' })
    expect(rpc).not.toHaveBeenCalled()
  })

  it('denies a valid session when AUTHORIZED_EMAIL is missing', async () => {
    delete process.env.AUTHORIZED_EMAIL
    const { client, rpc } = makeSessionClient({
      user: {
        id: 'user-1',
        email: 'owner@example.com',
        email_confirmed_at: '2026-01-01T00:00:00Z',
      },
      member: true,
    })

    const guard = await requireVaultSession(client)

    expect(guard).toEqual({ ok: false, status: 403, error: 'Forbidden' })
    expect(rpc).not.toHaveBeenCalled()
  })

  it('returns 401 with no principal', async () => {
    const { client } = makeSessionClient({ user: null })

    const guard = await requireVaultSession(client)

    expect(guard).toEqual({ ok: false, status: 401, error: 'Unauthorized' })
  })

  it('returns 503 when the membership lookup fails', async () => {
    const { client } = makeSessionClient({
      user: {
        id: 'user-1',
        email: 'owner@example.com',
        email_confirmed_at: '2026-01-01T00:00:00Z',
      },
      rpcError: { message: 'db down' },
    })

    const guard = await requireVaultSession(client)

    expect(guard).toEqual({ ok: false, status: 503, error: 'Authorization service unavailable' })
  })

  it('checks membership for the bearer principal, not the cookie session', async () => {
    const { client, rpc } = makeSessionClient({
      user: {
        id: 'user-1',
        email: 'owner@example.com',
        email_confirmed_at: '2026-01-01T00:00:00Z',
      },
      member: false,
    })
    const adminRpc = vi.fn().mockResolvedValue({ data: true, error: null })
    vi.mocked(createAdminClient).mockReturnValue({ rpc: adminRpc } as unknown as SupabaseClient)

    const guard = await requireVaultSession(client, 'bearer-token')

    expect(guard).toEqual({ ok: true, userId: 'user-1', email: 'owner@example.com' })
    expect(adminRpc).toHaveBeenCalledWith('is_fintrack_vault_member_for_user', { p_user_id: 'user-1' })
    expect(rpc).not.toHaveBeenCalled()
  })

  it('denies a bearer principal that is not a vault member', async () => {
    const { client } = makeSessionClient({
      user: {
        id: 'user-1',
        email: 'owner@example.com',
        email_confirmed_at: '2026-01-01T00:00:00Z',
      },
      member: true,
    })
    const adminRpc = vi.fn().mockResolvedValue({ data: false, error: null })
    vi.mocked(createAdminClient).mockReturnValue({ rpc: adminRpc } as unknown as SupabaseClient)

    const guard = await requireVaultSession(client, 'bearer-token')

    expect(guard).toEqual({ ok: false, status: 403, error: 'Forbidden' })
  })
})

describe('requireVaultMemberForUser', () => {
  beforeEach(() => {
    process.env = { ...ORIGINAL_ENV, AUTHORIZED_EMAIL: 'owner@example.com' }
    vi.clearAllMocks()
  })

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV }
  })

  function mockAdmin(options: { user?: SessionUser | null; member?: boolean | null }) {
    const getUserById = vi.fn().mockResolvedValue({ data: { user: options.user ?? null }, error: null })
    const rpc = vi.fn().mockResolvedValue({ data: options.member ?? null, error: null })
    vi.mocked(createAdminClient).mockReturnValue({
      auth: { admin: { getUserById } },
      rpc,
    } as unknown as SupabaseClient)
    return { getUserById, rpc }
  }

  it('denies a nonmember key owner', async () => {
    const { rpc } = mockAdmin({
      user: {
        id: 'user-1',
        email: 'owner@example.com',
        email_confirmed_at: '2026-01-01T00:00:00Z',
      },
      member: false,
    })

    const guard = await requireVaultMemberForUser('user-1')

    expect(guard).toEqual({ ok: false, status: 403, error: 'Forbidden' })
    expect(rpc).toHaveBeenCalledWith('is_fintrack_vault_member_for_user', { p_user_id: 'user-1' })
  })

  it('allows a verified member key owner', async () => {
    mockAdmin({
      user: {
        id: 'user-1',
        email: 'owner@example.com',
        email_confirmed_at: '2026-01-01T00:00:00Z',
      },
      member: true,
    })

    const guard = await requireVaultMemberForUser('user-1')

    expect(guard).toEqual({ ok: true, userId: 'user-1', email: 'owner@example.com' })
  })

  it('denies an unverified key owner', async () => {
    const { rpc } = mockAdmin({
      user: { id: 'user-1', email: 'owner@example.com', email_confirmed_at: null },
      member: true,
    })

    const guard = await requireVaultMemberForUser('user-1')

    expect(guard).toEqual({ ok: false, status: 403, error: 'Forbidden' })
    expect(rpc).not.toHaveBeenCalled()
  })
})

describe('middleware membership enforcement', () => {
  beforeEach(() => {
    process.env = { ...ORIGINAL_ENV, AUTHORIZED_EMAIL: 'owner@example.com' }
    vi.clearAllMocks()
  })

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV }
  })

  function makeMiddlewareSupabase(options: { email?: string; member?: boolean }) {
    const signOut = vi.fn().mockResolvedValue({ error: null })
    const rpc = vi.fn().mockResolvedValue({ data: options.member ?? false, error: null })
    const supabase = {
      auth: {
        getClaims: vi.fn().mockResolvedValue({
          data: {
            claims: {
              sub: 'user-1',
              email: options.email ?? 'owner@example.com',
            },
          },
          error: null,
        }),
        getUser: vi.fn().mockResolvedValue({ data: { user: null }, error: null }),
        signOut,
      },
      rpc,
    }
    vi.mocked(createServerClient).mockReturnValue(supabase as unknown as ReturnType<typeof createServerClient>)
    return { supabase, signOut, rpc }
  }

  it('signs out and redirects a nonmember even with a valid session claims', async () => {
    const { signOut, rpc } = makeMiddlewareSupabase({ member: false })
    const request = new NextRequest('http://localhost:3000/dashboard')

    const response = await updateSession(request)

    expect(signOut).toHaveBeenCalledTimes(1)
    expect(rpc).toHaveBeenCalledWith('is_fintrack_vault_member')
    expect(response.status).toBe(307)
    const location = new URL(response.headers.get('location') ?? '')
    expect(location.pathname).toBe('/login')
    expect(location.searchParams.get('message')).toBe('Unauthorized vault access')
  })

  it('denies unauthorized email before membership lookup', async () => {
    const { signOut, rpc } = makeMiddlewareSupabase({ email: 'other@example.com', member: true })
    const request = new NextRequest('http://localhost:3000/dashboard')

    const response = await updateSession(request)

    expect(signOut).toHaveBeenCalledTimes(1)
    expect(rpc).not.toHaveBeenCalled()
    expect(response.headers.get('location')).toContain('/login')
  })

  it('allows a verified member without forwarding identity headers', async () => {
    const { signOut, rpc } = makeMiddlewareSupabase({ member: true })
    const request = new NextRequest('http://localhost:3000/dashboard', {
      headers: { 'x-user-id': 'attacker-id', 'x-user-email': 'attacker@example.com' },
    })

    const response = await updateSession(request)

    expect(signOut).not.toHaveBeenCalled()
    expect(rpc).toHaveBeenCalledWith('is_fintrack_vault_member')
    expect(response.status).toBe(200)
    expect(response.headers.get('x-middleware-request-x-user-id')).toBeNull()
    expect(response.headers.get('x-middleware-request-x-user-email')).toBeNull()
    expect(Array.from(response.headers.values()).join(' ')).not.toContain('attacker')
  })
})
