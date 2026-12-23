import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import {
  hashApiKey,
  generateApiKey,
  verifyApiKey,
  listApiKeys,
  revokeApiKey,
  API_KEY_PREFIX,
  API_KEY_PATTERN,
} from '../api-keys'

// Mock createAdminClient
vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: vi.fn(),
}))

import { createAdminClient } from '@/lib/supabase/admin'

const VALID_KEY_A = `${API_KEY_PREFIX}${'a'.repeat(64)}`
const VALID_KEY_B = `${API_KEY_PREFIX}${'b'.repeat(64)}`
const VALID_KEY_C = `${API_KEY_PREFIX}${'c'.repeat(64)}`
const VALID_KEY_D = `${API_KEY_PREFIX}${'d'.repeat(64)}`
const VALID_KEY_E = `${API_KEY_PREFIX}${'e'.repeat(64)}`

interface VerifyClientOptions {
  lookupData?: unknown[]
  lookupError?: unknown
  consumeData?: unknown
  consumeError?: unknown
  verifyData?: unknown
  verifyError?: unknown
}

function makeVerifyClient(options: VerifyClientOptions = {}) {
  const limit = vi
    .fn()
    .mockResolvedValue({ data: options.lookupData ?? [{ id: 'key-1' }], error: options.lookupError ?? null })
  const contains = vi.fn().mockReturnValue({ limit })
  const secondEq = vi.fn().mockReturnValue({ contains })
  const firstEq = vi.fn().mockReturnValue({ eq: secondEq })
  const select = vi.fn().mockReturnValue({ eq: firstEq })
  const from = vi.fn().mockReturnValue({ select })

  const consumeRpc = vi.fn().mockResolvedValue({
    data: options.consumeData ?? [{ allowed: true, retry_after_seconds: 0 }],
    error: options.consumeError ?? null,
  })
  const verifyRpc = vi.fn().mockResolvedValue({
    data: options.verifyData ?? [{ valid: true, user_id: 'user-789', key_id: 'key-123', name: 'Bibit Extension' }],
    error: options.verifyError ?? null,
  })
  const rpc = vi.fn((name: string, args: unknown) => {
    if (name === 'consume_api_key_attempt') return consumeRpc(args)
    if (name === 'verify_and_use_api_key') return verifyRpc(args)
    return Promise.resolve({ data: null, error: { message: `unexpected rpc ${name}` } })
  })

  const client = { from, rpc } as unknown as SupabaseClient
  return { client, from, rpc, consumeRpc, verifyRpc }
}

describe('API Keys Authentication', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('hashApiKey generates consistent 64-char hex hash asynchronously', async () => {
    const raw = VALID_KEY_A
    const hash1 = await hashApiKey(raw)
    const hash2 = await hashApiKey(raw)
    expect(hash1).toBe(hash2)
    expect(hash1).toMatch(/^[0-9a-f]{64}$/)
  })

  it('API_KEY_PATTERN requires exact lowercase ft_sync_ + 64 hex chars', () => {
    expect(API_KEY_PATTERN.test(VALID_KEY_A)).toBe(true)
    expect(API_KEY_PATTERN.test(`${API_KEY_PREFIX}${'A'.repeat(64)}`)).toBe(false)
    expect(API_KEY_PATTERN.test(`${API_KEY_PREFIX}${'a'.repeat(63)}`)).toBe(false)
    expect(API_KEY_PATTERN.test(`${API_KEY_PREFIX}${'a'.repeat(65)}`)).toBe(false)
    expect(API_KEY_PATTERN.test(` ${VALID_KEY_A}`)).toBe(false)
  })

  it('generateApiKey generates key with correct prefix and stores hash', async () => {
    const mockInsert = vi.fn().mockReturnValue({
      select: vi.fn().mockReturnValue({
        single: vi.fn().mockResolvedValue({
          data: {
            id: 'key-123',
            user_id: 'user-456',
            name: 'Bibit Extension',
            key_prefix: 'ft_sync_12345678...',
            scopes: ['investments:sync'],
            last_used_at: null,
            is_active: true,
            created_at: '2026-10-04T00:00:00Z',
          },
          error: null,
        }),
      }),
    })

    const mockSupabase = {
      from: vi.fn().mockReturnValue({
        insert: mockInsert,
      }),
    }
    vi.mocked(createAdminClient).mockReturnValue(mockSupabase as unknown as SupabaseClient)

    const result = await generateApiKey('user-456', 'Bibit Extension')

    expect(result.rawKey).toMatch(new RegExp(`^${API_KEY_PREFIX}`))
    expect(API_KEY_PATTERN.test(result.rawKey)).toBe(true)
    const stored = mockInsert.mock.calls[0][0] as { key_hash: string; key_prefix: string }
    expect(stored.key_hash).toBe(await hashApiKey(result.rawKey))
    expect(stored.key_prefix).toBe(result.rawKey.slice(0, 16))
    expect(result.id).toBe('key-123')
    expect(result.userId).toBe('user-456')
    expect(mockSupabase.from).toHaveBeenCalledWith('api_keys')
  })

  it('rejects malformed keys without DB or hashing work', async () => {
    const results = await Promise.all([
      verifyApiKey('invalid_key_prefix'),
      verifyApiKey(`${API_KEY_PREFIX}${'A'.repeat(64)}`),
      verifyApiKey(`${API_KEY_PREFIX}${'a'.repeat(64)}0`),
      verifyApiKey(`${API_KEY_PREFIX}${'a'.repeat(10_000)}`),
      verifyApiKey(''),
    ])

    for (const result of results) {
      expect(result.valid).toBe(false)
      expect(result.status).toBe(401)
      expect(result.error).toBe('Invalid API key')
    }
    expect(createAdminClient).not.toHaveBeenCalled()
  })

  it('returns the same generic 401 for unknown/revoked prefix without hashing or RPC', async () => {
    const { client, rpc } = makeVerifyClient({ lookupData: [] })
    vi.mocked(createAdminClient).mockReturnValue(client)

    const result = await verifyApiKey(VALID_KEY_A, 'investments:sync')

    expect(result).toEqual({ valid: false, error: 'Invalid API key', status: 401 })
    expect(rpc).not.toHaveBeenCalled()
  })

  it('queries indexed prefix with active + scope, rate limits, then verifies via RPC', async () => {
    const { client, from, consumeRpc, verifyRpc } = makeVerifyClient()
    vi.mocked(createAdminClient).mockReturnValue(client)

    const result = await verifyApiKey(VALID_KEY_A, 'investments:sync')

    expect(result).toEqual({
      valid: true,
      userId: 'user-789',
      keyId: 'key-123',
      name: 'Bibit Extension',
    })
    expect(from).toHaveBeenCalledWith('api_keys')
    expect(consumeRpc).toHaveBeenCalledTimes(1)
    expect(verifyRpc).toHaveBeenCalledWith({
      p_key_hash: await hashApiKey(VALID_KEY_A),
      p_required_scope: 'investments:sync',
    })
    expect(consumeRpc).toHaveBeenCalledWith({
      p_key_prefix: VALID_KEY_A.slice(0, 16),
    })
  })

  it('returns generic 401 when the atomic RPC rejects (revoked/scope/invalid)', async () => {
    const { client, verifyRpc } = makeVerifyClient({
      verifyData: [{ valid: false, user_id: null, key_id: null, name: null }],
    })
    vi.mocked(createAdminClient).mockReturnValue(client)

    const result = await verifyApiKey(VALID_KEY_A, 'investments:sync')

    expect(result).toEqual({ valid: false, error: 'Invalid API key', status: 401 })
    expect(verifyRpc).toHaveBeenCalledTimes(1)
  })

  it('returns 429 with retry after when the DB rate limit denies', async () => {
    const { client, verifyRpc } = makeVerifyClient({
      consumeData: [{ allowed: false, retry_after_seconds: 12 }],
    })
    vi.mocked(createAdminClient).mockReturnValue(client)

    const result = await verifyApiKey(VALID_KEY_A, 'investments:sync')

    expect(result.valid).toBe(false)
    expect(result.status).toBe(429)
    expect(result.retryAfterSeconds).toBe(12)
    expect(verifyRpc).not.toHaveBeenCalled()
  })

  it('returns generic 503 when prefix lookup fails', async () => {
    const { client, rpc } = makeVerifyClient({ lookupError: { message: 'db down' } })
    vi.mocked(createAdminClient).mockReturnValue(client)

    const result = await verifyApiKey(VALID_KEY_A, 'investments:sync')

    expect(result).toEqual({ valid: false, error: 'API key verification unavailable', status: 503 })
    expect(rpc).not.toHaveBeenCalled()
  })

  it('returns generic 503 when the rate limit RPC fails', async () => {
    const { client, verifyRpc } = makeVerifyClient({ consumeError: { message: 'db down' } })
    vi.mocked(createAdminClient).mockReturnValue(client)

    const result = await verifyApiKey(VALID_KEY_A, 'investments:sync')

    expect(result).toEqual({ valid: false, error: 'API key verification unavailable', status: 503 })
    expect(verifyRpc).not.toHaveBeenCalled()
  })

  it('returns generic 503 when the verification RPC fails', async () => {
    const { client } = makeVerifyClient({ verifyError: { message: 'db down' } })
    vi.mocked(createAdminClient).mockReturnValue(client)

    const result = await verifyApiKey(VALID_KEY_A, 'investments:sync')

    expect(result).toEqual({ valid: false, error: 'API key verification unavailable', status: 503 })
  })

  it('rejects excess concurrent PBKDF work with 429 and accepts four', async () => {
    const { client } = makeVerifyClient()
    vi.mocked(createAdminClient).mockReturnValue(client)

    const results = await Promise.all([
      verifyApiKey(VALID_KEY_A, 'investments:sync'),
      verifyApiKey(VALID_KEY_B, 'investments:sync'),
      verifyApiKey(VALID_KEY_C, 'investments:sync'),
      verifyApiKey(VALID_KEY_D, 'investments:sync'),
      verifyApiKey(VALID_KEY_E, 'investments:sync'),
    ])

    const accepted = results.filter((r) => r.valid)
    const rejected = results.filter((r) => !r.valid)

    expect(accepted).toHaveLength(4)
    expect(rejected).toHaveLength(1)
    expect(rejected[0].status).toBe(429)
    expect(rejected[0].retryAfterSeconds).toBe(1)
  })

  it('listApiKeys queries only active keys for user', async () => {
    const mockSelect = vi.fn().mockReturnValue({
      eq: vi.fn().mockReturnValue({
        eq: vi.fn().mockReturnValue({
          order: vi.fn().mockResolvedValue({
            data: [
              {
                id: 'key-1',
                user_id: 'user-1',
                name: 'Key 1',
                key_prefix: 'ft_sync_abc...',
                scopes: ['investments:sync'],
                last_used_at: null,
                is_active: true,
                created_at: '2026-10-04T00:00:00Z',
              },
            ],
            error: null,
          }),
        }),
      }),
    })

    const mockSupabase = {
      from: vi.fn().mockReturnValue({ select: mockSelect }),
    }
    vi.mocked(createAdminClient).mockReturnValue(mockSupabase as unknown as SupabaseClient)

    const keys = await listApiKeys('user-1')
    expect(keys).toHaveLength(1)
    expect(keys[0].name).toBe('Key 1')
  })

  it('revokeApiKey sets is_active to false', async () => {
    const mockUpdate = vi.fn().mockReturnValue({
      eq: vi.fn().mockReturnValue({
        eq: vi.fn().mockResolvedValue({ error: null }),
      }),
    })

    const mockSupabase = {
      from: vi.fn().mockReturnValue({ update: mockUpdate }),
    }
    vi.mocked(createAdminClient).mockReturnValue(mockSupabase as unknown as SupabaseClient)

    const success = await revokeApiKey('user-1', 'key-1')
    expect(success).toBe(true)
    expect(mockSupabase.from).toHaveBeenCalledWith('api_keys')
  })
})
