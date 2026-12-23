import crypto from 'crypto'
import { promisify } from 'util'
import type { SupabaseClient } from '@supabase/supabase-js'
import { createAdminClient } from '@/lib/supabase/admin'

export const API_KEY_PREFIX = 'ft_sync_'
export const DEFAULT_KEY_SCOPE = 'investments:sync'
export const API_KEY_PATTERN = /^ft_sync_[0-9a-f]{64}$/
const API_KEY_HASH_ITERATIONS = 210_000
const API_KEY_HASH_KEYLEN = 32
const API_KEY_HASH_DIGEST = 'sha256'
const API_KEY_HASH_PEPPER = process.env.API_KEY_HASH_PEPPER || 'fintrack_api_key_hash_v1'
const MAX_CONCURRENT_HASHES = 4

const INVALID_API_KEY_ERROR = 'Invalid API key'
const UNAVAILABLE_ERROR = 'API key verification unavailable'
const RATE_LIMIT_ERROR = 'Too many requests'

const pbkdf2Async = promisify(crypto.pbkdf2)

let activeHashes = 0

export interface ApiKeyRecord {
  id: string
  userId: string
  name: string
  keyPrefix: string
  scopes: string[]
  lastUsedAt: string | null
  isActive: boolean
  createdAt: string
}

export interface GeneratedApiKey extends ApiKeyRecord {
  rawKey: string // Plaintext, ONLY exposed once during generation
}

export interface VerifyApiKeyResult {
  valid: boolean
  userId?: string
  keyId?: string
  name?: string
  error?: string
  status?: 401 | 429 | 503
  retryAfterSeconds?: number
}

interface ApiKeyRow {
  id: string
  user_id: string
  name: string
  key_prefix: string
  scopes: string[]
  last_used_at: string | null
  is_active: boolean
  created_at: string
}

interface VerifyRpcRow {
  valid: boolean
  user_id: string | null
  key_id: string | null
  name: string | null
}

interface ConsumeAttemptRow {
  allowed: boolean
  retry_after_seconds: number
}

export class ApiKeyHashOverloadError extends Error {
  constructor() {
    super('API key hashing capacity exceeded')
    this.name = 'ApiKeyHashOverloadError'
  }
}

async function computeHash(rawKey: string): Promise<string> {
  const derived = await pbkdf2Async(
    rawKey,
    API_KEY_HASH_PEPPER,
    API_KEY_HASH_ITERATIONS,
    API_KEY_HASH_KEYLEN,
    API_KEY_HASH_DIGEST
  )
  return derived.toString('hex')
}

export async function hashApiKey(rawKey: string): Promise<string> {
  if (activeHashes >= MAX_CONCURRENT_HASHES) {
    throw new ApiKeyHashOverloadError()
  }
  activeHashes += 1
  try {
    return await computeHash(rawKey)
  } finally {
    activeHashes -= 1
  }
}

function invalidResult(): VerifyApiKeyResult {
  return { valid: false, error: INVALID_API_KEY_ERROR, status: 401 }
}

function unavailableResult(): VerifyApiKeyResult {
  return { valid: false, error: UNAVAILABLE_ERROR, status: 503 }
}

function rateLimitResult(retryAfterSeconds: number): VerifyApiKeyResult {
  return {
    valid: false,
    error: RATE_LIMIT_ERROR,
    status: 429,
    retryAfterSeconds: Math.max(1, Math.ceil(retryAfterSeconds)),
  }
}

function resolveClient(client?: SupabaseClient): SupabaseClient {
  // Use privileged admin client (service_role) to execute verify_and_use_api_key
  // securely from server-side handlers without granting execute rights to public anon.
  // API key management routes always pass the user's session client explicitly.
  return client ?? createAdminClient()
}

/**
 * Generate a cryptographically secure API key for a user.
 * The plaintext key is returned ONLY once and never stored in the database.
 */
export async function generateApiKey(
  userId: string,
  name: string = 'Browser Extension Sync',
  scopes: string[] = [DEFAULT_KEY_SCOPE],
  client?: SupabaseClient
): Promise<GeneratedApiKey> {
  const entropy = crypto.randomBytes(32).toString('hex')
  const rawKey = `${API_KEY_PREFIX}${entropy}`
  const keyHash = await hashApiKey(rawKey)
  const keyPrefix = rawKey.slice(0, 16) // VARCHAR(16) in DB

  const supabase = resolveClient(client)
  const { data, error } = await supabase
    .from('api_keys')
    .insert({
      user_id: userId,
      name,
      key_hash: keyHash,
      key_prefix: keyPrefix,
      scopes,
      is_active: true,
    })
    .select('id, user_id, name, key_prefix, scopes, last_used_at, is_active, created_at')
    .single()

  if (error || !data) {
    throw new Error(error?.message || 'Failed to save generated API key')
  }

  const row = data as ApiKeyRow
  return {
    id: row.id,
    userId: row.user_id,
    name: row.name,
    keyPrefix: row.key_prefix,
    scopes: row.scopes,
    lastUsedAt: row.last_used_at,
    isActive: row.is_active,
    createdAt: row.created_at,
    rawKey,
  }
}

/**
 * Verify an incoming API key.
 *
 * Order of checks:
 * 1. Exact lowercase format (no DB or PBKDF work for malformed input).
 * 2. Indexed lookup for an active key with the prefix and required scope.
 * 3. Shared per-prefix DB rate limit.
 * 4. Concurrency-bounded PBKDF2 hashing.
 * 5. Atomic full-hash/scope/revocation check via verify_and_use_api_key.
 */
export async function verifyApiKey(
  providedKey: string,
  requiredScope: string = DEFAULT_KEY_SCOPE,
  client?: SupabaseClient
): Promise<VerifyApiKeyResult> {
  if (typeof providedKey !== 'string' || !API_KEY_PATTERN.test(providedKey)) {
    return invalidResult()
  }

  let supabase: SupabaseClient
  try {
    supabase = resolveClient(client)
  } catch {
    return unavailableResult()
  }

  const keyPrefix = providedKey.slice(0, 16)

  const { data: candidates, error: lookupError } = await supabase
    .from('api_keys')
    .select('id')
    .eq('key_prefix', keyPrefix)
    .eq('is_active', true)
    .contains('scopes', [requiredScope])
    .limit(1)

  if (lookupError) {
    console.error('[FinTrack Auth] API key prefix lookup failed')
    return unavailableResult()
  }

  if (!Array.isArray(candidates) || candidates.length === 0) {
    return invalidResult()
  }

  const { data: limitData, error: limitError } = await supabase.rpc('consume_api_key_attempt', {
    p_key_prefix: keyPrefix,
  })

  if (limitError) {
    console.error('[FinTrack Auth] API key rate limit check failed')
    return unavailableResult()
  }

  const attempt = (Array.isArray(limitData) ? limitData[0] : limitData) as ConsumeAttemptRow | null | undefined
  if (!attempt || attempt.allowed !== true) {
    const retryAfter = typeof attempt?.retry_after_seconds === 'number' ? attempt.retry_after_seconds : 1
    return rateLimitResult(retryAfter)
  }

  let keyHash: string
  try {
    keyHash = await hashApiKey(providedKey)
  } catch (error) {
    if (error instanceof ApiKeyHashOverloadError) {
      return rateLimitResult(1)
    }
    console.error('[FinTrack Auth] API key hashing failed')
    return unavailableResult()
  }

  const { data, error } = await supabase.rpc('verify_and_use_api_key', {
    p_key_hash: keyHash,
    p_required_scope: requiredScope,
  })

  if (error) {
    console.error('[FinTrack Auth] API key verification RPC failed')
    return unavailableResult()
  }

  const result = (Array.isArray(data) ? data[0] : data) as VerifyRpcRow | null | undefined
  if (!result || !result.valid) {
    return invalidResult()
  }

  return {
    valid: true,
    userId: result.user_id ?? undefined,
    keyId: result.key_id ?? undefined,
    name: result.name ?? undefined,
  }
}

/**
 * List all active API keys for a user (without exposing secret hashes or plaintext keys).
 */
export async function listApiKeys(userId: string, client?: SupabaseClient): Promise<ApiKeyRecord[]> {
  const supabase = resolveClient(client)
  const { data, error } = await supabase
    .from('api_keys')
    .select('id, user_id, name, key_prefix, scopes, last_used_at, is_active, created_at')
    .eq('user_id', userId)
    .eq('is_active', true)
    .order('created_at', { ascending: false })

  if (error) {
    throw new Error(error.message || 'Failed to list API keys')
  }

  return ((data ?? []) as ApiKeyRow[]).map((row) => ({
    id: row.id,
    userId: row.user_id,
    name: row.name,
    keyPrefix: row.key_prefix,
    scopes: row.scopes,
    lastUsedAt: row.last_used_at,
    isActive: row.is_active,
    createdAt: row.created_at,
  }))
}

/**
 * Revoke an API key immediately.
 */
export async function revokeApiKey(userId: string, keyId: string, client?: SupabaseClient): Promise<boolean> {
  const supabase = resolveClient(client)
  const { error } = await supabase
    .from('api_keys')
    .update({ is_active: false, updated_at: new Date().toISOString() })
    .eq('id', keyId)
    .eq('user_id', userId)

  if (error) {
    throw new Error(error.message || 'Failed to revoke API key')
  }

  return true
}
